/**
 * Class subjects, exams and exam schedules (staff side). Every write locks the school row first, like the other
 * school-wide writes, so checks such as "no clash for this class" can't race.
 * Parents are emailed in the background when a published schedule appears or changes.
 */
import { Transaction } from 'sequelize';
import { sequelize, MstSchlClass, MstAcademicYear, TrnExam, TrnExamClass, TrnExamSchedule, TrnStudentMark, TrnTimetable, TrnTimetableEntry } from '../models';
import type { MstSchool } from '../models';
import { FieldError } from '../middlewares/validate.middleware';
import { examRepository } from '../repositories/exam.repository';
import { schoolRepository } from '../repositories/school.repository';
import { AuthTokenPayload } from '../types';
import { ApiError, logger } from '../utils';
import type {
  CancelInput,
  CopyExamScheduleInput,
  CreateExamInput,
  ClassSubjectsQuery,
  ExamScheduleQuery,
  ExamsQuery,
  PaperInput,
  ReschedulePaperInput,
  SaveClassSubjectsInput,
  SaveExamScheduleInput,
  UpdateExamInput,
} from '../validators/exam.validator';
import { minutesOf } from '../validators/exam.validator';
import type { SchoolHeaders } from '../validators/student.validator';
import { todayInIndia } from '../validators/student.validator';
import { academicYearService } from './academic-year.service';
import { ExamNoticeSection, mailService } from './mail.service';
import { assertSchoolAccess as assertSchoolAccessFor } from './school-access.service';

const assertSchoolAccess = (headers: SchoolHeaders, actor: AuthTokenPayload) =>
  assertSchoolAccessFor(headers, actor, 'You can only manage exams of your own school');

const invalid = (errors: FieldError[]) => ApiError.badRequest('Validation failed', errors);

// ------------------------------------------------------------------ formatting

/** "09:30:00" -> "09:30" */
export const hhmm = (time: string | null): string | null => (time ? time.slice(0, 5) : null);

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** "2026-10-06" -> "Tue 06 Oct 2026" (for emails). */
export const longDate = (iso: string): string => {
  const d = new Date(`${iso}T00:00:00Z`);
  return `${WEEKDAYS[d.getUTCDay()]} ${iso.slice(8, 10)} ${MONTHS[d.getUTCMonth()]} ${iso.slice(0, 4)}`;
};

/** Upcoming / Ongoing / Completed from today's date (India); Draft and Cancelled as stored. */
export const examState = (exam: Pick<TrnExam, 'status' | 'start_date' | 'end_date'>) => {
  if (exam.status !== 'Published') return exam.status;
  const today = todayInIndia();
  if (today < exam.start_date) return 'Upcoming';
  return today > exam.end_date ? 'Completed' : 'Ongoing';
};

export const toPaperView = (p: TrnExamSchedule) => {
  const lastMove = [...(p.changes ?? [])].reverse().find((c) => c.change_type === 'Rescheduled');
  return {
    schedule_id: p.schedule_id,
    exam_id: p.exam_id,
    class_id: p.class_id,
    subject_id: p.subject_id,
    subject_name: p.subject?.subject_name ?? null,
    subject_code: p.subject?.subject_code ?? null,
    exam_date: p.exam_date,
    start_time: hhmm(p.start_time),
    end_time: hhmm(p.end_time),
    max_marks: Number(p.max_marks),
    pass_marks: Number(p.pass_marks),
    venue: p.venue,
    status: p.status,
    /** Where it was before the latest reschedule (null if never moved). */
    moved_from: lastMove
      ? { exam_date: lastMove.old_date, start_time: hhmm(lastMove.old_start_time), end_time: hhmm(lastMove.old_end_time), reason: lastMove.reason }
      : null,
  };
};

const toExamView = (exam: TrnExam, classes: TrnExamClass[], counts?: Map<string, number>) => ({
  exam_id: exam.exam_id,
  academic_year_id: exam.academic_year_id,
  exam_name: exam.exam_name,
  exam_type: exam.exam_type,
  start_date: exam.start_date,
  end_date: exam.end_date,
  status: exam.status,
  /** Upcoming / Ongoing / Completed for a published exam, else the status. */
  state: examState(exam),
  published_on: exam.published_on,
  cancel_reason: exam.cancel_reason,
  /** Marks / results: Pending, Locked or Published. */
  results_status: exam.results_status,
  classes: [...classes]
    .sort((a, b) => (a.class?.class_order ?? 0) - (b.class?.class_order ?? 0))
    .map((c) => ({
      class_id: c.class_id,
      class_name: c.class?.class_name ?? null,
      ...(counts ? { papers: counts.get(`${exam.exam_id}:${c.class_id}`) ?? 0 } : {}),
    })),
  created_by: exam.created_by,
  created_on: exam.created_on,
  updated_by: exam.updated_by,
  updated_on: exam.updated_on,
});

// ---------------------------------------------------------------- shared checks

const lockSchool = async (schoolId: number, t: Transaction) => {
  await schoolRepository.findByIdForUpdate(schoolId, t);
};

/** A paper that already has marks can't be moved or cancelled. */
const assertNoMarks = async (scheduleId: number, action: string, t: Transaction) => {
  const count = await TrnStudentMark.count({ where: { schedule_id: scheduleId }, transaction: t });
  if (count > 0) throw ApiError.conflict(`Marks have been entered for ${count} student(s) on this paper: it can't be ${action}`);
};

/** The exam of the school; 404 / 409 when missing or cancelled. */
const loadExam = async (examId: number, schoolId: number, t?: Transaction, allowCancelled = false) => {
  const exam = await examRepository.findExam(examId, schoolId, t);
  if (!exam) throw ApiError.notFound(`Exam ${examId} not found in this school`);
  if (!allowCancelled && exam.status === 'Cancelled') throw ApiError.conflict(`Exam ${exam.exam_name} is cancelled`);
  return exam;
};

/** Active classes of the school among `ids`; errors for the others at `field.i`. */
const activeClasses = async (schoolId: number, ids: number[], field: string, t?: Transaction) => {
  const rows = await MstSchlClass.findAll({ where: { school_id: schoolId, class_id: ids, status: 'Active' }, transaction: t });
  const found = new Map(rows.map((c) => [c.class_id, c]));
  const errors = ids
    .map((id, i) => ({ id, i }))
    .filter(({ id }) => !found.has(id))
    .map(({ id, i }) => ({ field: `${field}.${i}`, message: `Class ${id} is not an active class of this school` }));
  return { found, errors };
};

const dateRangeErrors = (start: string, end: string, year: MstAcademicYear): FieldError[] => {
  const errors: FieldError[] = [];
  if (end < start) errors.push({ field: 'end_date', message: 'end_date must be on or after start_date' });
  if (start < year.start_date || end > year.end_date) {
    errors.push({
      field: 'start_date',
      message: `The exam must fall within ${year.year_name} (${year.start_date} to ${year.end_date})`,
    });
  }
  return errors;
};

interface Slot {
  exam_date: string;
  start_time: string; // HH:MM
  end_time: string;
}
const overlaps = (a: Slot, b: Slot) =>
  a.exam_date === b.exam_date && minutesOf(a.start_time) < minutesOf(b.end_time) && minutesOf(b.start_time) < minutesOf(a.end_time);
const slotText = (s: Slot) => `${s.exam_date} ${s.start_time}-${s.end_time}`;

/** A planned paper of one class, with where it came from for error messages. */
interface PlannedPaper extends Slot {
  subject_id: number;
  label: string;
  /** Request field prefix ("papers.2"); '' for a single-paper request; null for a stored paper not in the request. */
  field: string | null;
  schedule_id?: number;
}

/**
 * Clash checks for one class: the planned papers among themselves, and against the class's other stored papers that
 * day (all exams). `skip` leaves out stored papers that `planned` already stands for: a whole exam class (its timetable
 * is being replaced) or one paper (it is being moved).
 */
const clashErrors = async (
  schoolId: number,
  classId: number,
  skip: { examClassId?: number; scheduleId?: number },
  planned: PlannedPaper[],
  t: Transaction,
  fieldPrefix = '',
): Promise<FieldError[]> => {
  const errors: FieldError[] = [];
  const fieldOf = (p: PlannedPaper) =>
    fieldPrefix + (p.field === null ? `schedule_id ${p.schedule_id}` : p.field === '' ? 'start_time' : `${p.field}.start_time`);
  for (let i = 0; i < planned.length; i += 1) {
    for (let j = 0; j < i; j += 1) {
      if (overlaps(planned[i], planned[j])) {
        errors.push({ field: fieldOf(planned[i]), message: `${planned[i].label} clashes with ${planned[j].label} (${slotText(planned[j])})` });
      }
    }
  }
  const others = (await examRepository.classPapersOnDates(schoolId, classId, planned.map((p) => p.exam_date), t)).filter(
    (p) => p.exam_class_id !== skip.examClassId && p.schedule_id !== skip.scheduleId,
  );
  for (const p of planned) {
    for (const o of others) {
      const slot = { exam_date: o.exam_date, start_time: hhmm(o.start_time) as string, end_time: hhmm(o.end_time) as string };
      if (overlaps(p, slot)) {
        errors.push({
          field: fieldOf(p),
          message: `${p.label} clashes with ${o.subject?.subject_name ?? 'a paper'} of ${o.exam?.exam_name ?? 'another exam'} (${slotText(slot)})`,
        });
      }
    }
  }
  return errors;
};

// ------------------------------------------------------------------ emails

/**
 * Emails every parent of students studying in `classIds` (exam's year), after the response. Each parent gets one
 * email with a section per child, built by `sectionFor(classId)`. Never throws.
 */
const notifyParents = (opts: {
  school: Pick<MstSchool, 'school_id' | 'school_name'>;
  exam: TrnExam;
  classIds: number[];
  subject: string;
  intro: string;
  /** Paper rows for one class; null = no table (e.g. a cancellation). */
  rowsForClass: (classId: number) => Promise<ExamNoticeSection['rows'] | null>;
}): Promise<number> => {
  return (async () => {
    const parents = await examRepository.parentsOfClasses(opts.school.school_id, opts.exam.academic_year_id, opts.classIds);
    if (parents.length === 0) return 0;
    void (async () => {
      const classNames = new Map(
        (await MstSchlClass.findAll({ where: { class_id: opts.classIds }, attributes: ['class_id', 'class_name'] })).map((c) => [
          c.class_id,
          c.class_name,
        ]),
      );
      const rowsCache = new Map<number, ExamNoticeSection['rows'] | null>();
      for (const classId of opts.classIds) rowsCache.set(classId, await opts.rowsForClass(classId));
      const results = await Promise.all(
        parents.map((parent) =>
          mailService.sendExamNotice({
            to: parent.emailid,
            parentName: parent.father_name,
            schoolName: opts.school.school_name,
            subject: opts.subject,
            intro: opts.intro,
            sections: parent.children
              .map((child) => ({
                title: `${child.first_name} - Class ${classNames.get(child.class_id) ?? child.class_id}`,
                rows: rowsCache.get(child.class_id) ?? null,
              }))
              .filter((s): s is ExamNoticeSection => s.rows !== null),
          }),
        ),
      );
      const sent = results.filter(Boolean).length;
      logger.info(`Exam notice "${opts.subject}": ${sent} of ${parents.length} parent email(s) sent`);
    })().catch((error) => logger.error('Exam notice emails failed', (error as Error).message));
    return parents.length;
  })().catch((error) => {
    logger.error('Could not find parents for exam notice', (error as Error).message);
    return 0;
  });
};

/** Email rows for a class's papers in an exam (cancelled papers left out). */
const classRows = (examId: number) => async (classId: number) =>
  (await examRepository.papersOfExam(examId, classId, false)).map((p) => {
    const view = toPaperView(p);
    return {
      date: longDate(view.exam_date),
      time: `${view.start_time} - ${view.end_time}`,
      subject: view.subject_name ?? '',
      note: [view.venue, view.moved_from ? `moved from ${longDate(view.moved_from.exam_date)}` : null].filter(Boolean).join(', '),
    };
  });

// ------------------------------------------------------------------ service

export const examService = {
  // --------------------------------------------------------- class subjects

  /**
   * Sets the subjects a class studies in a year (default: current). The list sent replaces the stored one; a subject
   * that already has papers in an exam can't be removed.
   */
  async saveClassSubjects(input: SaveClassSubjectsInput, headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await assertSchoolAccess(headers, actor);
    return sequelize.transaction(async (t) => {
      await lockSchool(school.school_id, t);
      const year = await academicYearService.resolve(school.school_id, input.academic_year_id, t);
      const { found, errors } = await activeClasses(school.school_id, [input.class_id], 'class_id', t);
      if (errors.length > 0) throw invalid([{ field: 'class_id', message: errors[0].message }]);
      const cls = found.get(input.class_id) as MstSchlClass;

      const subjects = await examRepository.activeSubjects(school.school_id, input.subjects.map((s) => s.subject_id), t);
      const subjectErrors = input.subjects
        .map((s, i) => ({ s, i }))
        .filter(({ s }) => !subjects.has(s.subject_id))
        .map(({ s, i }) => ({ field: `subjects.${i}.subject_id`, message: `Subject ${s.subject_id} is not an active subject of this school` }));
      if (subjectErrors.length > 0) throw invalid(subjectErrors);

      const existing = await examRepository.listClassSubjects(year.academic_year_id, cls.class_id, t);
      const wanted = new Set(input.subjects.map((s) => s.subject_id));
      const toRemove = existing.filter((e) => !wanted.has(e.subject_id));
      const inUse = await examRepository.activePapersForSubjects(year.academic_year_id, cls.class_id, toRemove.map((e) => e.subject_id), t);
      if (inUse.length > 0) {
        throw ApiError.conflict(
          'Subject has exam papers',
          inUse.map((p) => ({
            field: 'subjects',
            message: `${subjects.get(p.subject_id)?.subject_name ?? toRemove.find((e) => e.subject_id === p.subject_id)?.subject?.subject_name ?? p.subject_id} has a paper in ${p.exam?.exam_name}: cancel the paper before removing the subject`,
          })),
        );
      }
      // A subject still placed in this class's timetable can't be removed.
      const placed = toRemove.length
        ? await TrnTimetableEntry.findAll({
            attributes: ['subject_id'],
            where: { subject_id: toRemove.map((e) => e.subject_id), academic_year_id: year.academic_year_id },
            include: [{ model: TrnTimetable, as: 'timetable', attributes: [], where: { class_id: cls.class_id }, required: true }],
            group: ['TrnTimetableEntry.subject_id'],
            transaction: t,
          })
        : [];
      if (placed.length > 0) {
        throw ApiError.conflict(
          'Subject is in the timetable',
          placed.map((p) => ({
            field: 'subjects',
            message: `${toRemove.find((e) => e.subject_id === p.subject_id)?.subject?.subject_name ?? p.subject_id} has periods in the class timetable: remove them before removing the subject`,
          })),
        );
      }
      await examRepository.deleteClassSubjects(toRemove.map((e) => e.class_subject_id), t);

      const byId = new Map(existing.map((e) => [e.subject_id, e]));
      const toCreate = [];
      for (const [i, s] of input.subjects.entries()) {
        const row = byId.get(s.subject_id);
        if (!row) {
          toCreate.push({
            school_id: school.school_id,
            academic_year_id: year.academic_year_id,
            class_id: cls.class_id,
            subject_id: s.subject_id,
            is_optional: s.is_optional,
            display_order: i + 1,
            periods_per_week: s.periods_per_week ?? 0,
            created_by: actor.id,
            updated_by: actor.id,
          });
        } else {
          const periods = s.periods_per_week ?? row.periods_per_week;
          if (row.is_optional !== s.is_optional || row.display_order !== i + 1 || row.periods_per_week !== periods) {
            await row.update({ is_optional: s.is_optional, display_order: i + 1, periods_per_week: periods, updated_by: actor.id }, { transaction: t });
          }
        }
      }
      await examRepository.bulkCreateClassSubjects(toCreate, t);
      const list = await examRepository.listClassSubjects(year.academic_year_id, cls.class_id, t);
      return {
        academic_year: { academic_year_id: year.academic_year_id, year_name: year.year_name },
        class: { class_id: cls.class_id, class_name: cls.class_name },
        added: toCreate.length,
        removed: toRemove.length,
        subjects: list.map(toClassSubjectView),
      };
    });
  },

  async getClassSubjects(query: ClassSubjectsQuery, headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await assertSchoolAccess(headers, actor);
    const year = await academicYearService.resolve(school.school_id, query.academic_year_id);
    const { found } = await activeClasses(school.school_id, [query.class_id], 'class_id');
    const cls = found.get(query.class_id);
    if (!cls) throw ApiError.notFound(`Class ${query.class_id} not found in this school`);
    const list = await examRepository.listClassSubjects(year.academic_year_id, cls.class_id);
    return {
      academic_year: { academic_year_id: year.academic_year_id, year_name: year.year_name },
      class: { class_id: cls.class_id, class_name: cls.class_name },
      subjects: list.map(toClassSubjectView),
    };
  },

  // ------------------------------------------------------------------ exams

  /** A new exam (Draft) for some classes of the school year (default: current). */
  async createExam(input: CreateExamInput, headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await assertSchoolAccess(headers, actor);
    const exam = await sequelize.transaction(async (t) => {
      await lockSchool(school.school_id, t);
      const year = await academicYearService.resolve(school.school_id, input.academic_year_id, t);
      const { errors } = await activeClasses(school.school_id, input.class_ids, 'class_ids', t);
      errors.push(...dateRangeErrors(input.start_date, input.end_date, year));
      if (errors.length > 0) throw invalid(errors);
      if ((await examRepository.findExamsNamed(school.school_id, year.academic_year_id, input.exam_name, undefined, t)).length > 0) {
        throw ApiError.conflict('Exam already exists', [
          { field: 'exam_name', message: `${input.exam_name} already exists in ${year.year_name}` },
        ]);
      }
      const created = await examRepository.createExam(
        {
          school_id: school.school_id,
          academic_year_id: year.academic_year_id,
          exam_name: input.exam_name,
          exam_type: input.exam_type,
          start_date: input.start_date,
          end_date: input.end_date,
          status: 'Draft',
          created_by: actor.id,
          updated_by: actor.id,
        },
        t,
      );
      await examRepository.bulkCreateExamClasses(
        input.class_ids.map((class_id) => ({ school_id: school.school_id, exam_id: created.exam_id, class_id, created_by: actor.id })),
        t,
      );
      return created;
    });
    return toExamView(exam, [...(await examRepository.examClasses(exam.exam_id)).values()], new Map());
  },

  /** Exams of the school year (default: current), with their classes and paper counts. */
  async getExams(query: ExamsQuery, headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await assertSchoolAccess(headers, actor);
    const year = await academicYearService.resolve(school.school_id, query.academic_year_id);
    const exams = await examRepository.listExams({
      schoolId: school.school_id,
      academicYearId: year.academic_year_id,
      classId: query.class_id,
      status: query.status,
    });
    const counts = await examRepository.paperCounts(exams.map((e) => e.exam_id));
    return {
      academic_year: { academic_year_id: year.academic_year_id, year_name: year.year_name },
      exams: exams.map((e) => toExamView(e, e.examClasses ?? [], counts)),
    };
  },

  /**
   * Name, type, dates and / or classes. Dates must still contain every paper. Draft: removing a class also removes
   * its papers. Published: classes can be added, not removed.
   */
  async updateExam(examId: number, input: UpdateExamInput, headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await assertSchoolAccess(headers, actor);
    const result = await sequelize.transaction(async (t) => {
      await lockSchool(school.school_id, t);
      const exam = await loadExam(examId, school.school_id, t);
      const year = await academicYearService.resolve(school.school_id, exam.academic_year_id, t);
      const merged = {
        exam_name: input.exam_name ?? exam.exam_name,
        exam_type: input.exam_type ?? exam.exam_type,
        start_date: input.start_date ?? exam.start_date,
        end_date: input.end_date ?? exam.end_date,
      };
      const errors = input.start_date || input.end_date ? dateRangeErrors(merged.start_date, merged.end_date, year) : [];

      const current = await examRepository.examClasses(exam.exam_id, t);
      const wanted = input.class_ids ? new Set(input.class_ids) : new Set(current.keys());
      const removed = [...current.values()].filter((c) => !wanted.has(c.class_id));
      const addedIds = [...wanted].filter((id) => !current.has(id));
      if (input.class_ids) {
        const { errors: classErrors } = await activeClasses(school.school_id, input.class_ids, 'class_ids', t);
        errors.push(...classErrors.filter((e) => addedIds.includes(input.class_ids?.[Number(e.field.split('.')[1])] as number)));
        if (removed.length > 0 && exam.status === 'Published') {
          errors.push({
            field: 'class_ids',
            message: `Classes can't be removed from a published exam (${removed.map((c) => c.class?.class_name).join(', ')}). Cancel their papers instead`,
          });
        }
        if (wanted.size === 0) errors.push({ field: 'class_ids', message: 'An exam needs at least one class' });
      }
      if (errors.length > 0) throw invalid(errors);

      // Papers outside the new dates.
      const papers = (await examRepository.papersOfExam(exam.exam_id)).filter(
        (p) => p.status !== 'Cancelled' && wanted.has(p.class_id) && (p.exam_date < merged.start_date || p.exam_date > merged.end_date),
      );
      if (papers.length > 0) {
        throw ApiError.conflict(
          'Papers fall outside the new dates',
          papers.map((p) => ({
            field: 'start_date',
            message: `${p.subject?.subject_name} of class ${p.class?.class_name} is on ${p.exam_date}: reschedule it first`,
          })),
        );
      }
      if (merged.exam_name !== exam.exam_name) {
        if ((await examRepository.findExamsNamed(school.school_id, exam.academic_year_id, merged.exam_name, exam.exam_id, t)).length > 0) {
          throw ApiError.conflict('Exam already exists', [{ field: 'exam_name', message: `${merged.exam_name} already exists in ${year.year_name}` }]);
        }
      }

      const changed = (Object.keys(merged) as Array<keyof typeof merged>).filter((k) => merged[k] !== exam[k]) as string[];
      if (changed.length > 0) await exam.update({ ...merged, updated_by: actor.id }, { transaction: t });
      let papersRemoved = 0;
      if (removed.length > 0) {
        const removedPapers = (await examRepository.papersOfExam(exam.exam_id)).filter((p) => removed.some((c) => c.class_id === p.class_id));
        papersRemoved = removedPapers.length;
        await examRepository.deletePapers(removedPapers.map((p) => p.schedule_id), t);
        await examRepository.deleteExamClasses(removed.map((c) => c.exam_class_id), t);
      }
      if (addedIds.length > 0) {
        await examRepository.bulkCreateExamClasses(
          addedIds.map((class_id) => ({ school_id: school.school_id, exam_id: exam.exam_id, class_id, created_by: actor.id })),
          t,
        );
      }
      if (input.class_ids && (removed.length > 0 || addedIds.length > 0)) changed.push('class_ids');
      return { exam, changed, papersRemoved };
    });
    const counts = await examRepository.paperCounts([examId]);
    return {
      exam: toExamView(result.exam, [...(await examRepository.examClasses(examId)).values()], counts),
      changed_fields: result.changed,
      papers_removed: result.papersRemoved,
    };
  },

  /**
   * Draft -> Published: parents and students can now see it. Every class needs at least one paper; compulsory class
   * subjects without a paper are returned as warnings. Parents of the classes are emailed after the response.
   */
  async publishExam(examId: number, headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await assertSchoolAccess(headers, actor);
    const { exam, classes, warnings } = await sequelize.transaction(async (t) => {
      await lockSchool(school.school_id, t);
      const exam = await loadExam(examId, school.school_id, t);
      if (exam.status !== 'Draft') throw ApiError.conflict(`Exam ${exam.exam_name} is already published`);
      const classes = [...(await examRepository.examClasses(exam.exam_id, t)).values()];
      const papers = (await examRepository.papersOfExam(exam.exam_id)).filter((p) => p.status !== 'Cancelled');
      const errors: FieldError[] = [];
      const warnings: string[] = [];
      for (const c of classes) {
        const own = papers.filter((p) => p.class_id === c.class_id);
        if (own.length === 0) {
          errors.push({ field: 'papers', message: `Class ${c.class?.class_name} has no papers: add them with /saveExamSchedule or remove the class` });
          continue;
        }
        const scheduled = new Set(own.map((p) => p.subject_id));
        const missing = (await examRepository.listClassSubjects(exam.academic_year_id, c.class_id, t)).filter(
          (s) => !s.is_optional && !scheduled.has(s.subject_id),
        );
        if (missing.length > 0) {
          warnings.push(`Class ${c.class?.class_name} has no paper for ${missing.map((s) => s.subject?.subject_name).join(', ')}`);
        }
      }
      if (errors.length > 0) throw invalid(errors);
      await exam.update({ status: 'Published', published_on: new Date(), published_by: actor.id, updated_by: actor.id }, { transaction: t });
      return { exam, classes, warnings };
    });

    const parentsEmailed = await notifyParents({
      school,
      exam,
      classIds: classes.map((c) => c.class_id),
      subject: `${exam.exam_name} schedule - ${school.school_name}`,
      intro: `The ${exam.exam_name} exam schedule (${longDate(exam.start_date)} to ${longDate(exam.end_date)}) has been published.`,
      rowsForClass: classRows(exam.exam_id),
    });
    const counts = await examRepository.paperCounts([exam.exam_id]);
    return { exam: toExamView(exam, classes, counts), warnings, parents_emailed: parentsEmailed };
  },

  /** Cancels the exam (kept for the record). Parents are emailed when it was published. */
  async cancelExam(examId: number, input: CancelInput, headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await assertSchoolAccess(headers, actor);
    const { exam, wasPublished, classes } = await sequelize.transaction(async (t) => {
      await lockSchool(school.school_id, t);
      const exam = await loadExam(examId, school.school_id, t);
      if (exam.results_status !== 'Pending') {
        throw ApiError.conflict(`Results of ${exam.exam_name} are ${exam.results_status}: the exam can't be cancelled`);
      }
      const wasPublished = exam.status === 'Published';
      await exam.update(
        { status: 'Cancelled', cancel_reason: input.reason, cancelled_on: new Date(), updated_by: actor.id },
        { transaction: t },
      );
      return { exam, wasPublished, classes: [...(await examRepository.examClasses(exam.exam_id, t)).values()] };
    });
    const parentsEmailed = wasPublished
      ? await notifyParents({
          school,
          exam,
          classIds: classes.map((c) => c.class_id),
          subject: `${exam.exam_name} cancelled - ${school.school_name}`,
          intro: `The ${exam.exam_name} exam has been cancelled. Reason: ${input.reason}`,
          rowsForClass: async () => null,
        })
      : 0;
    return { exam: toExamView(exam, classes), parents_emailed: parentsEmailed };
  },

  // --------------------------------------------------------------- schedule

  /**
   * The timetable of one class for one exam.
   *  - Draft: the papers sent replace the class's papers (changed ones updated, new ones added, missing ones removed).
   *  - Published: new subjects are added (parents emailed); papers already there keep their date / time (use
   *    /rescheduleExamPaper), but max / pass marks and venue can change; papers not sent are left as they are.
   */
  async saveExamSchedule(input: SaveExamScheduleInput, headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await assertSchoolAccess(headers, actor);
    const outcome = await sequelize.transaction(async (t) => {
      await lockSchool(school.school_id, t);
      const exam = await loadExam(input.exam_id, school.school_id, t);
      const examClass = (await examRepository.examClasses(exam.exam_id, t)).get(input.class_id);
      if (!examClass) {
        throw invalid([{ field: 'class_id', message: `Class ${input.class_id} doesn't sit this exam: add it with /updateExam` }]);
      }
      const classSubjects = new Map(
        (await examRepository.listClassSubjects(exam.academic_year_id, input.class_id, t)).map((s) => [s.subject_id, s]),
      );
      const existing = new Map((await examRepository.papersOfExamClass(examClass.exam_class_id, t)).map((p) => [p.subject_id, p]));
      const published = exam.status === 'Published';
      const nameOf = (subjectId: number) => classSubjects.get(subjectId)?.subject?.subject_name ?? `Subject ${subjectId}`;

      const errors: FieldError[] = [];
      input.papers.forEach((p, i) => {
        if (!classSubjects.has(p.subject_id)) {
          errors.push({
            field: `papers.${i}.subject_id`,
            message: `Subject ${p.subject_id} is not a subject of class ${examClass.class?.class_name} this year: add it with /saveClassSubjects`,
          });
        }
        if (p.exam_date < exam.start_date || p.exam_date > exam.end_date) {
          errors.push({ field: `papers.${i}.exam_date`, message: `exam_date must be within the exam (${exam.start_date} to ${exam.end_date})` });
        }
        const stored = existing.get(p.subject_id);
        if (published && stored && stored.status !== 'Cancelled' && (stored.exam_date !== p.exam_date || hhmm(stored.start_time) !== p.start_time || hhmm(stored.end_time) !== p.end_time)) {
          errors.push({
            field: `papers.${i}.exam_date`,
            message: `${nameOf(p.subject_id)} is already published for ${stored.exam_date} ${hhmm(stored.start_time)}: change it with /rescheduleExamPaper/${stored.schedule_id}`,
          });
        }
      });
      if (errors.length > 0) throw invalid(errors);

      // The class's papers in this exam after saving: what was sent, plus (published) untouched stored papers.
      const sent = new Set(input.papers.map((p) => p.subject_id));
      const planned: PlannedPaper[] = input.papers.map((p, i) => ({ ...p, label: nameOf(p.subject_id), field: `papers.${i}` }));
      if (published) {
        for (const stored of existing.values()) {
          if (stored.status === 'Cancelled' || sent.has(stored.subject_id)) continue;
          planned.push({
            subject_id: stored.subject_id,
            exam_date: stored.exam_date,
            start_time: hhmm(stored.start_time) as string,
            end_time: hhmm(stored.end_time) as string,
            label: nameOf(stored.subject_id),
            field: null,
            schedule_id: stored.schedule_id,
          });
        }
      }
      const clashes = await clashErrors(school.school_id, input.class_id, { examClassId: examClass.exam_class_id }, planned, t);
      if (clashes.length > 0) throw ApiError.conflict('Exam papers clash', clashes);

      const counts = { added: 0, updated: 0, removed: 0, unchanged: 0 };
      const newlyVisible: string[] = [];
      const fields = (p: PaperInput) => ({
        exam_date: p.exam_date,
        start_time: `${p.start_time}:00`,
        end_time: `${p.end_time}:00`,
        max_marks: p.max_marks,
        pass_marks: p.pass_marks,
        venue: p.venue ?? null,
      });
      const toCreate = [];
      for (const p of input.papers) {
        const stored = existing.get(p.subject_id);
        if (!stored) {
          toCreate.push({
            school_id: school.school_id,
            exam_id: exam.exam_id,
            exam_class_id: examClass.exam_class_id,
            class_id: input.class_id,
            subject_id: p.subject_id,
            ...fields(p),
            status: 'Scheduled' as const,
            created_by: actor.id,
            updated_by: actor.id,
          });
          counts.added += 1;
          newlyVisible.push(nameOf(p.subject_id));
          continue;
        }
        const next = fields(p);
        const same =
          stored.exam_date === next.exam_date &&
          stored.start_time === next.start_time &&
          stored.end_time === next.end_time &&
          Number(stored.max_marks) === next.max_marks &&
          Number(stored.pass_marks) === next.pass_marks &&
          (stored.venue ?? null) === next.venue &&
          stored.status !== 'Cancelled';
        if (same) {
          counts.unchanged += 1;
          continue;
        }
        if (stored.status === 'Cancelled') {
          // Published: a cancelled paper of this subject is brought back with the new date / time.
          await examRepository.createChange(
            {
              school_id: school.school_id,
              schedule_id: stored.schedule_id,
              change_type: 'Rescheduled',
              old_date: stored.exam_date,
              old_start_time: stored.start_time,
              old_end_time: stored.end_time,
              new_date: next.exam_date,
              new_start_time: next.start_time,
              new_end_time: next.end_time,
              reason: 'Cancelled paper scheduled again',
              changed_by: actor.id,
              changed_on: new Date(),
            },
            t,
          );
          newlyVisible.push(nameOf(p.subject_id));
        }
        await stored.update({ ...next, status: stored.status === 'Cancelled' ? 'Rescheduled' : stored.status, updated_by: actor.id }, { transaction: t });
        counts.updated += 1;
      }
      await examRepository.bulkCreatePapers(toCreate, t);
      if (!published) {
        const gone = [...existing.values()].filter((p) => !sent.has(p.subject_id));
        await examRepository.deletePapers(gone.map((p) => p.schedule_id), t);
        counts.removed = gone.length;
      }
      return { exam, examClass, counts, newlyVisible: published ? newlyVisible : [] };
    });

    const parentsEmailed =
      outcome.newlyVisible.length > 0
        ? await notifyParents({
            school,
            exam: outcome.exam,
            classIds: [input.class_id],
            subject: `${outcome.exam.exam_name} schedule updated - ${school.school_name}`,
            intro: `New papers were added to the ${outcome.exam.exam_name} schedule: ${outcome.newlyVisible.join(', ')}. The full schedule is below.`,
            rowsForClass: classRows(outcome.exam.exam_id),
          })
        : 0;
    const papers = await examRepository.papersOfExam(outcome.exam.exam_id, input.class_id);
    return {
      exam: { exam_id: outcome.exam.exam_id, exam_name: outcome.exam.exam_name, status: outcome.exam.status },
      class: { class_id: input.class_id, class_name: outcome.examClass.class?.class_name ?? null },
      ...outcome.counts,
      parents_emailed: parentsEmailed,
      papers: papers.map(toPaperView),
    };
  },

  /**
   * Copies one class's papers to other classes of the exam (those with no papers yet), for the subjects each target
   * class studies. Clash checks run for every target class.
   */
  async copyExamSchedule(input: CopyExamScheduleInput, headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await assertSchoolAccess(headers, actor);
    const outcome = await sequelize.transaction(async (t) => {
      await lockSchool(school.school_id, t);
      const exam = await loadExam(input.exam_id, school.school_id, t);
      const examClasses = await examRepository.examClasses(exam.exam_id, t);
      const from = examClasses.get(input.from_class_id);
      const errors: FieldError[] = [];
      if (!from) errors.push({ field: 'from_class_id', message: `Class ${input.from_class_id} doesn't sit this exam` });
      input.to_class_ids.forEach((id, i) => {
        if (!examClasses.has(id)) errors.push({ field: `to_class_ids.${i}`, message: `Class ${id} doesn't sit this exam: add it with /updateExam` });
      });
      if (errors.length > 0) throw invalid(errors);
      const source = (await examRepository.papersOfExamClass((from as TrnExamClass).exam_class_id, t)).filter((p) => p.status !== 'Cancelled');
      if (source.length === 0) throw invalid([{ field: 'from_class_id', message: `Class ${from?.class?.class_name} has no papers to copy` }]);

      const results = [];
      for (const [i, classId] of input.to_class_ids.entries()) {
        const target = examClasses.get(classId) as TrnExamClass;
        const existing = await examRepository.papersOfExamClass(target.exam_class_id, t);
        if (existing.some((p) => p.status !== 'Cancelled')) {
          errors.push({ field: `to_class_ids.${i}`, message: `Class ${target.class?.class_name} already has papers: edit it with /saveExamSchedule` });
          continue;
        }
        const subjects = new Set((await examRepository.listClassSubjects(exam.academic_year_id, classId, t)).map((s) => s.subject_id));
        const copy = source.filter((p) => subjects.has(p.subject_id));
        const skipped = source.filter((p) => !subjects.has(p.subject_id)).map((p) => p.subject?.subject_name ?? String(p.subject_id));
        const planned: PlannedPaper[] = copy.map((p) => ({
          subject_id: p.subject_id,
          exam_date: p.exam_date,
          start_time: hhmm(p.start_time) as string,
          end_time: hhmm(p.end_time) as string,
          label: p.subject?.subject_name ?? String(p.subject_id),
          field: `to_class_ids.${i}`,
        }));
        errors.push(...(await clashErrors(school.school_id, classId, { examClassId: target.exam_class_id }, planned, t)));
        results.push({ target, copy, skipped, cancelled: new Map(existing.map((p) => [p.subject_id, p])) });
      }
      if (errors.length > 0) throw invalid(errors);

      for (const r of results) {
        const toCreate = [];
        for (const p of r.copy) {
          const values = {
            exam_date: p.exam_date,
            start_time: p.start_time,
            end_time: p.end_time,
            max_marks: Number(p.max_marks),
            pass_marks: Number(p.pass_marks),
            venue: p.venue,
          };
          const old = r.cancelled.get(p.subject_id);
          if (old) await old.update({ ...values, status: 'Rescheduled', updated_by: actor.id }, { transaction: t });
          else {
            toCreate.push({
              school_id: school.school_id,
              exam_id: exam.exam_id,
              exam_class_id: r.target.exam_class_id,
              class_id: r.target.class_id,
              subject_id: p.subject_id,
              ...values,
              status: 'Scheduled' as const,
              created_by: actor.id,
              updated_by: actor.id,
            });
          }
        }
        await examRepository.bulkCreatePapers(toCreate, t);
      }
      return { exam, results };
    });

    const parentsEmailed =
      outcome.exam.status === 'Published'
        ? await notifyParents({
            school,
            exam: outcome.exam,
            classIds: outcome.results.filter((r) => r.copy.length > 0).map((r) => r.target.class_id),
            subject: `${outcome.exam.exam_name} schedule - ${school.school_name}`,
            intro: `The ${outcome.exam.exam_name} exam schedule for your child's class has been published.`,
            rowsForClass: classRows(outcome.exam.exam_id),
          })
        : 0;
    return {
      exam: { exam_id: outcome.exam.exam_id, exam_name: outcome.exam.exam_name, status: outcome.exam.status },
      from_class_id: input.from_class_id,
      parents_emailed: parentsEmailed,
      classes: outcome.results.map((r) => ({
        class_id: r.target.class_id,
        class_name: r.target.class?.class_name ?? null,
        copied: r.copy.length,
        skipped_subjects: r.skipped,
      })),
    };
  },

  /** Papers of an exam (all classes, or one), grouped by class. Staff see drafts too. */
  async getExamSchedule(query: ExamScheduleQuery, headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await assertSchoolAccess(headers, actor);
    const exam = await loadExam(query.exam_id, school.school_id, undefined, true);
    const classes = [...(await examRepository.examClasses(exam.exam_id)).values()]
      .filter((c) => query.class_id === undefined || c.class_id === query.class_id)
      .sort((a, b) => (a.class?.class_order ?? 0) - (b.class?.class_order ?? 0));
    if (query.class_id !== undefined && classes.length === 0) {
      throw ApiError.notFound(`Class ${query.class_id} doesn't sit this exam`);
    }
    const papers = await examRepository.papersOfExam(exam.exam_id, query.class_id);
    return {
      exam: toExamView(exam, classes, await examRepository.paperCounts([exam.exam_id])),
      classes: classes.map((c) => ({
        class_id: c.class_id,
        class_name: c.class?.class_name ?? null,
        papers: papers.filter((p) => p.class_id === c.class_id).map(toPaperView),
      })),
    };
  },

  /** New date / time for a paper, with a reason (logged). Parents of the class are emailed when the exam is published. */
  async rescheduleExamPaper(scheduleId: number, input: ReschedulePaperInput, headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await assertSchoolAccess(headers, actor);
    const outcome = await sequelize.transaction(async (t) => {
      await lockSchool(school.school_id, t);
      const paper = await examRepository.findPaper(scheduleId, school.school_id, t);
      if (!paper) throw ApiError.notFound(`Paper ${scheduleId} not found in this school`);
      if (paper.status === 'Cancelled') {
        throw ApiError.conflict('This paper is cancelled: schedule it again with /saveExamSchedule');
      }
      const exam = await loadExam(paper.exam_id, school.school_id, t);
      await assertNoMarks(paper.schedule_id, 'rescheduled', t);
      if (input.exam_date < exam.start_date || input.exam_date > exam.end_date) {
        throw invalid([
          { field: 'exam_date', message: `exam_date must be within the exam (${exam.start_date} to ${exam.end_date}); widen the exam dates with /updateExam first` },
        ]);
      }
      const old = { exam_date: paper.exam_date, start_time: paper.start_time, end_time: paper.end_time };
      const next = { exam_date: input.exam_date, start_time: `${input.start_time}:00`, end_time: `${input.end_time}:00` };
      if (old.exam_date === next.exam_date && old.start_time === next.start_time && old.end_time === next.end_time) {
        return { exam, paper, change: null };
      }
      const label = paper.subject?.subject_name ?? `Subject ${paper.subject_id}`;
      const clashes = await clashErrors(
        school.school_id,
        paper.class_id,
        { scheduleId: paper.schedule_id },
        [{ subject_id: paper.subject_id, exam_date: input.exam_date, start_time: input.start_time, end_time: input.end_time, label, field: '' }],
        t,
      );
      if (clashes.length > 0) throw ApiError.conflict('Exam papers clash', clashes);

      const change = await examRepository.createChange(
        {
          school_id: school.school_id,
          schedule_id: paper.schedule_id,
          change_type: 'Rescheduled',
          old_date: old.exam_date,
          old_start_time: old.start_time,
          old_end_time: old.end_time,
          new_date: next.exam_date,
          new_start_time: next.start_time,
          new_end_time: next.end_time,
          reason: input.reason,
          changed_by: actor.id,
          changed_on: new Date(),
        },
        t,
      );
      await paper.update({ ...next, status: 'Rescheduled', updated_by: actor.id }, { transaction: t });
      return { exam, paper, change };
    });

    const { exam, paper, change } = outcome;
    const label = paper.subject?.subject_name ?? `Subject ${paper.subject_id}`;
    const parentsEmailed =
      change && exam.status === 'Published'
        ? await notifyParents({
            school,
            exam,
            classIds: [paper.class_id],
            subject: `${exam.exam_name}: ${label} paper moved - ${school.school_name}`,
            intro: `The ${label} paper of ${exam.exam_name} has moved from ${longDate(change.old_date)} ${hhmm(change.old_start_time)} to ${longDate(
              change.new_date as string,
            )} ${hhmm(change.new_start_time)}. Reason: ${change.reason}. The updated schedule is below.`,
            rowsForClass: classRows(exam.exam_id),
          })
        : 0;
    const [fresh] = await examRepository.papersOfExam(exam.exam_id, paper.class_id).then((list) => list.filter((p) => p.schedule_id === paper.schedule_id));
    return { paper: toPaperView(fresh ?? paper), changed: !!change, parents_emailed: parentsEmailed };
  },

  /** Draft: the paper is removed. Published: marked Cancelled with a reason (logged) and parents are emailed. */
  async cancelExamPaper(scheduleId: number, input: CancelInput, headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await assertSchoolAccess(headers, actor);
    const outcome = await sequelize.transaction(async (t) => {
      await lockSchool(school.school_id, t);
      const paper = await examRepository.findPaper(scheduleId, school.school_id, t);
      if (!paper) throw ApiError.notFound(`Paper ${scheduleId} not found in this school`);
      if (paper.status === 'Cancelled') throw ApiError.conflict('This paper is already cancelled');
      const exam = await loadExam(paper.exam_id, school.school_id, t);
      await assertNoMarks(paper.schedule_id, 'cancelled', t);
      if (exam.status === 'Draft') {
        await examRepository.deletePapers([paper.schedule_id], t);
        return { exam, paper, deleted: true };
      }
      await examRepository.createChange(
        {
          school_id: school.school_id,
          schedule_id: paper.schedule_id,
          change_type: 'Cancelled',
          old_date: paper.exam_date,
          old_start_time: paper.start_time,
          old_end_time: paper.end_time,
          reason: input.reason,
          changed_by: actor.id,
          changed_on: new Date(),
        },
        t,
      );
      await paper.update({ status: 'Cancelled', updated_by: actor.id }, { transaction: t });
      return { exam, paper, deleted: false };
    });
    const { exam, paper, deleted } = outcome;
    const label = paper.subject?.subject_name ?? `Subject ${paper.subject_id}`;
    const parentsEmailed = !deleted
      ? await notifyParents({
          school,
          exam,
          classIds: [paper.class_id],
          subject: `${exam.exam_name}: ${label} paper cancelled - ${school.school_name}`,
          intro: `The ${label} paper of ${exam.exam_name} on ${longDate(paper.exam_date)} has been cancelled. Reason: ${input.reason}. The updated schedule is below.`,
          rowsForClass: classRows(exam.exam_id),
        })
      : 0;
    return {
      schedule_id: paper.schedule_id,
      subject_name: label,
      deleted,
      status: deleted ? 'Deleted' : 'Cancelled',
      parents_emailed: parentsEmailed,
    };
  },
};

const toClassSubjectView = (s: { class_subject_id: number; subject_id: number; is_optional: boolean; display_order: number; periods_per_week?: number; subject?: { subject_name: string; subject_code: string } | null }) => ({
  class_subject_id: s.class_subject_id,
  subject_id: s.subject_id,
  subject_name: s.subject?.subject_name ?? null,
  subject_code: s.subject?.subject_code ?? null,
  is_optional: !!s.is_optional,
  display_order: s.display_order,
  periods_per_week: Number(s.periods_per_week ?? 0),
});
