/**
 * Results: lock (calculate totals, grades, pass / fail, ranks), unlock, publish, corrections after locking,
 * rank lists and report cards.
 *
 * Rules
 *  - Present: marks count. Absent: counts as 0 out of max and as a fail (optional subjects: left out).
 *    Medical / Exempted: left out of the total and the max.
 *  - Fail when below the pass mark (or absent) in any compulsory subject. Optional subjects add to the total only.
 *  - Withheld when no paper was counted.
 *  - Percentage = total / max x 100 (2 decimals). Ranks by percentage within the section and the class;
 *    equal percentages share a rank (1, 1, 3). Withheld students get no rank.
 */
import { Transaction } from 'sequelize';
import {
  sequelize,
  MstAcademicYear,
  MstClassSubject,
  MstSchlClass,
  MstSchlClassSection,
  MstSchoolSubject,
  MstStudent,
  TrnExam,
  TrnExamClass,
  TrnExamRemark,
  TrnExamResult,
  TrnExamSchedule,
  TrnMarksChange,
  TrnStudentClass,
  TrnStudentMark,
} from '../models';
import type { ExamResult, MstSchool } from '../models';
import { FieldError } from '../middlewares/validate.middleware';
import { examRepository } from '../repositories/exam.repository';
import { schoolRepository } from '../repositories/school.repository';
import { AuthTokenPayload } from '../types';
import { ApiError, logger } from '../utils';
import type { CorrectMarksInput, ExamResultsQuery, MyResultsQuery, ReportCardQuery } from '../validators/marks.validator';
import type { SchoolHeaders } from '../validators/student.validator';
import { academicYearService } from './academic-year.service';
import { resolveChild } from './exam-family.service';
import { mailService, TableSection } from './mail.service';
import { marksService } from './marks.service';
import { GradeBand, gradeFor, resultSettingsService } from './result-settings.service';
import { assertSchoolAccess as assertSchoolAccessFor } from './school-access.service';

const FORBIDDEN = 'You can only manage results of your own school';
const assertSchoolAccess = (headers: SchoolHeaders, actor: AuthTokenPayload) => assertSchoolAccessFor(headers, actor, FORBIDDEN);
const round2 = (n: number) => Math.round(n * 100) / 100;
const num = (v: number | string | null) => (v === null ? null : Number(v));

/** Competition ranking by percentage: 1, 1, 3. */
const rankBy = <T extends { percentage: number }>(rows: T[], set: (row: T, rank: number) => void) => {
  const sorted = [...rows].sort((a, b) => b.percentage - a.percentage);
  let rank = 0;
  sorted.forEach((row, i) => {
    if (i === 0 || sorted[i - 1].percentage !== row.percentage) rank = i + 1;
    set(row, rank);
  });
};

/**
 * Calculates and stores the results of one class for an exam (replacing earlier ones), and the subject grades on
 * the marks. Runs inside the caller's transaction.
 */
const computeClassResults = async (exam: TrnExam, classId: number, scale: GradeBand[], t: Transaction) => {
  const papers = await TrnExamSchedule.findAll({
    where: { exam_id: exam.exam_id, class_id: classId },
    transaction: t,
  }).then((list) => list.filter((p) => p.status !== 'Cancelled'));
  const optional = new Set(
    (await MstClassSubject.findAll({ where: { academic_year_id: exam.academic_year_id, class_id: classId, is_optional: true }, transaction: t })).map(
      (s) => s.subject_id,
    ),
  );
  const placements = await TrnStudentClass.findAll({
    where: { school_id: exam.school_id, academic_year_id: exam.academic_year_id, class_id: classId },
    transaction: t,
  });
  const marks = papers.length
    ? await TrnStudentMark.findAll({ where: { schedule_id: papers.map((p) => p.schedule_id) }, transaction: t })
    : [];
  const byKey = new Map(marks.map((m) => [`${m.student_id}:${m.schedule_id}`, m]));
  const withMarks = new Set(marks.map((m) => m.student_id));
  const students = placements.filter((p) => p.status !== 'Left' || withMarks.has(p.student_id));

  type Row = {
    student_id: number;
    section_id: number | null;
    total_obtained: number;
    total_max: number;
    percentage: number;
    grade: string | null;
    result: ExamResult;
    failed_subjects: number;
    papers_counted: number;
    rank_section: number | null;
    rank_class: number | null;
  };
  const rows: Row[] = [];
  const grades: Array<{ id: number; grade: string | null }> = [];
  for (const st of students) {
    let total = 0;
    let max = 0;
    let failed = 0;
    let counted = 0;
    for (const paper of papers) {
      const m = byKey.get(`${st.student_id}:${paper.schedule_id}`);
      if (!m) continue;
      const isOptional = optional.has(paper.subject_id);
      const paperMax = Number(paper.max_marks);
      let grade: string | null = null;
      if (m.attendance === 'Present') {
        const got = Number(m.marks_obtained);
        total += got;
        max += paperMax;
        counted += 1;
        grade = gradeFor(scale, paperMax > 0 ? (got / paperMax) * 100 : 0);
        if (!isOptional && got < Number(paper.pass_marks)) failed += 1;
      } else if (m.attendance === 'Absent') {
        grade = 'AB';
        if (!isOptional) {
          max += paperMax;
          counted += 1;
          failed += 1;
        }
      }
      if (m.grade !== grade) grades.push({ id: m.mark_id, grade });
    }
    const percentage = max > 0 ? round2((total / max) * 100) : 0;
    const result: ExamResult = counted === 0 ? 'Withheld' : failed > 0 ? 'Fail' : 'Pass';
    rows.push({
      student_id: st.student_id,
      section_id: st.section_id,
      total_obtained: round2(total),
      total_max: round2(max),
      percentage,
      grade: result === 'Withheld' ? null : gradeFor(scale, percentage),
      result,
      failed_subjects: failed,
      papers_counted: counted,
      rank_section: null,
      rank_class: null,
    });
  }

  // Ranks (Withheld students get none).
  const rankable = rows.filter((r) => r.result !== 'Withheld');
  rankBy(rankable, (r, rank) => (r.rank_class = rank));
  const bySection = new Map<string, Row[]>();
  for (const r of rankable) bySection.set(String(r.section_id), [...(bySection.get(String(r.section_id)) ?? []), r]);
  for (const group of bySection.values()) rankBy(group, (r, rank) => (r.rank_section = rank));

  await TrnExamResult.destroy({ where: { exam_id: exam.exam_id, class_id: classId }, transaction: t });
  const now = new Date();
  await TrnExamResult.bulkCreate(
    rows.map((r) => ({
      school_id: exam.school_id,
      academic_year_id: exam.academic_year_id,
      exam_id: exam.exam_id,
      class_id: classId,
      student_id: r.student_id,
      section_id: r.section_id,
      total_obtained: r.total_obtained,
      total_max: r.total_max,
      percentage: r.percentage,
      grade: r.grade,
      result: r.result,
      failed_subjects: r.failed_subjects,
      papers_counted: r.papers_counted,
      rank_section: r.rank_section,
      rank_class: r.rank_class,
      computed_on: now,
    })),
    { transaction: t },
  );
  for (let i = 0; i < grades.length; i += 500) {
    const chunk = grades.slice(i, i + 500);
    await sequelize.query(
      `UPDATE trn_student_marks SET grade = CASE mark_id ${chunk.map(() => 'WHEN ? THEN ?').join(' ')} END
        WHERE mark_id IN (${chunk.map(() => '?').join(', ')})`,
      { replacements: [...chunk.flatMap((g) => [g.id, g.grade]), ...chunk.map((g) => g.id)], transaction: t },
    );
  }
  return {
    class_id: classId,
    students: rows.length,
    passed: rows.filter((r) => r.result === 'Pass').length,
    failed: rows.filter((r) => r.result === 'Fail').length,
    withheld: rows.filter((r) => r.result === 'Withheld').length,
    average_percentage: rankable.length ? round2(rankable.reduce((s, r) => s + r.percentage, 0) / rankable.length) : null,
  };
};

const lockExam = async (examId: number, schoolId: number, t: Transaction) => {
  await schoolRepository.findByIdForUpdate(schoolId, t);
  const exam = await TrnExam.findOne({ where: { exam_id: examId, school_id: schoolId }, transaction: t, lock: t.LOCK.UPDATE });
  if (!exam) throw ApiError.notFound(`Exam ${examId} not found in this school`);
  return exam;
};

const examView = (exam: TrnExam) => ({
  exam_id: exam.exam_id,
  exam_name: exam.exam_name,
  exam_type: exam.exam_type,
  start_date: exam.start_date,
  end_date: exam.end_date,
  status: exam.status,
  results_status: exam.results_status,
  results_locked_on: exam.results_locked_on,
  results_published_on: exam.results_published_on,
});

// ------------------------------------------------------------ report cards

interface ReportOptions {
  /** Families: only published results. Staff: locked too. */
  publishedOnly: boolean;
  showRanks: boolean;
}

/** One student's results for a school year: each exam with total, grade, result, (ranks) and subject marks. */
const buildReportCard = async (student: MstStudent, year: MstAcademicYear, opts: ReportOptions) => {
  const placement = await TrnStudentClass.findOne({ where: { student_id: student.id, academic_year_id: year.academic_year_id } });
  const [cls, section] = await Promise.all([
    placement ? MstSchlClass.findByPk(placement.class_id, { attributes: ['class_id', 'class_name'] }) : null,
    placement?.section_id ? MstSchlClassSection.findByPk(placement.section_id, { attributes: ['section_id', 'section_name'] }) : null,
  ]);
  const results = await TrnExamResult.findAll({ where: { student_id: student.id, academic_year_id: year.academic_year_id } });
  const exams = results.length
    ? await TrnExam.findAll({
        where: {
          exam_id: results.map((r) => r.exam_id),
          status: 'Published',
          results_status: opts.publishedOnly ? ['Published'] : ['Locked', 'Published'],
        },
        order: [['start_date', 'ASC']],
      })
    : [];
  const marks = exams.length
    ? await TrnStudentMark.findAll({ where: { student_id: student.id, exam_id: exams.map((e) => e.exam_id) } })
    : [];
  const papers = marks.length
    ? await TrnExamSchedule.findAll({
        where: { schedule_id: marks.map((m) => m.schedule_id) },
        include: [{ model: MstSchoolSubject, as: 'subject', attributes: ['subject_name', 'subject_code'] }],
        order: [
          ['exam_date', 'ASC'],
          ['start_time', 'ASC'],
        ],
      })
    : [];
  const markOf = new Map(marks.map((m) => [m.schedule_id, m]));
  const remarkOf = new Map(
    (exams.length ? await TrnExamRemark.findAll({ where: { student_id: student.id, exam_id: exams.map((e) => e.exam_id) } }) : []).map((r) => [r.exam_id, r.remarks]),
  );
  return {
    student: { id: student.id, st_registration_no: student.st_registration_no, first_name: student.first_name },
    academic_year: { academic_year_id: year.academic_year_id, year_name: year.year_name },
    class: cls ? { class_id: cls.class_id, class_name: cls.class_name, section_name: section?.section_name ?? null, roll_no: placement?.roll_no ?? null } : null,
    exams: exams.map((exam) => {
      const r = results.find((x) => x.exam_id === exam.exam_id) as TrnExamResult;
      return {
        exam_id: exam.exam_id,
        exam_name: exam.exam_name,
        exam_type: exam.exam_type,
        start_date: exam.start_date,
        end_date: exam.end_date,
        results_status: exam.results_status,
        total_obtained: Number(r.total_obtained),
        total_max: Number(r.total_max),
        percentage: Number(r.percentage),
        grade: r.grade,
        result: r.result,
        failed_subjects: r.failed_subjects,
        ...(opts.showRanks ? { rank_section: r.rank_section, rank_class: r.rank_class } : {}),
        /** The class teacher's overall remark. */
        remarks: remarkOf.get(exam.exam_id) ?? null,
        subjects: papers
          .filter((p) => p.exam_id === exam.exam_id)
          .map((p) => {
            const m = markOf.get(p.schedule_id) as TrnStudentMark;
            const got = num(m.marks_obtained);
            return {
              subject_name: p.subject?.subject_name ?? null,
              subject_code: p.subject?.subject_code ?? null,
              exam_date: p.exam_date,
              max_marks: Number(p.max_marks),
              pass_marks: Number(p.pass_marks),
              attendance: m.attendance,
              marks_obtained: got,
              grade: m.grade,
              passed: m.attendance === 'Present' ? (got as number) >= Number(p.pass_marks) : m.attendance === 'Absent' ? false : null,
              remarks: m.remarks,
            };
          }),
      };
    }),
  };
};

// ------------------------------------------------------------------ emails

/** Results email: one section per child (in `studentIds`), sent in the background after the response. */
const emailResults = async (school: Pick<MstSchool, 'school_id' | 'school_name'>, exam: TrnExam, classIds: number[], onlyStudentIds?: number[]) => {
  const parents = (await examRepository.parentsOfClasses(school.school_id, exam.academic_year_id, classIds))
    .map((p) => ({ ...p, children: p.children.filter((c) => !onlyStudentIds || onlyStudentIds.includes(c.student_id)) }))
    .filter((p) => p.children.length > 0);
  if (parents.length === 0) return 0;
  const showRanks = await resultSettingsService.showRankToFamilies(school.school_id);
  const year = (await MstAcademicYear.findByPk(exam.academic_year_id)) as MstAcademicYear;
  void (async () => {
    let sent = 0;
    for (const parent of parents) {
      const sections: TableSection[] = [];
      for (const child of parent.children) {
        const student = await MstStudent.findByPk(child.student_id);
        if (!student) continue;
        const card = await buildReportCard(student, year, { publishedOnly: true, showRanks });
        const e = card.exams.find((x) => x.exam_id === exam.exam_id);
        if (!e) continue;
        const rank = showRanks && 'rank_section' in e && e.rank_section ? `, rank ${e.rank_section} in section` : '';
        sections.push({
          title: `${child.first_name} - Class ${card.class?.class_name ?? ''}${card.class?.section_name ? `-${card.class.section_name}` : ''}`,
          columns: ['Subject', 'Marks', 'Grade'],
          rows: e.subjects.map((s) => [
            s.subject_name ?? '',
            s.attendance === 'Present' ? `${s.marks_obtained} / ${s.max_marks}` : s.attendance,
            s.grade ?? '-',
          ]),
          footer: `Total ${e.total_obtained} / ${e.total_max} (${e.percentage}%), grade ${e.grade ?? '-'}, ${e.result}${rank}`,
        });
      }
      if (sections.length === 0) continue;
      if (
        await mailService.sendTableNotice({
          to: parent.emailid,
          parentName: parent.father_name,
          schoolName: school.school_name,
          subject: `${exam.exam_name} results - ${school.school_name}`,
          intro: onlyStudentIds ? `The ${exam.exam_name} results have been corrected.` : `The ${exam.exam_name} results have been published.`,
          sections,
        })
      ) {
        sent += 1;
      }
    }
    logger.info(`Results email for ${exam.exam_name}: ${sent} of ${parents.length} parent(s) emailed`);
  })().catch((error) => logger.error('Results emails failed', (error as Error).message));
  return parents.length;
};

// ------------------------------------------------------------------ service

export const resultsService = {
  /**
   * Freezes marks and calculates the results of every class of the exam. Every marks sheet (paper x section with
   * students) must be submitted.
   */
  async lockExamResults(examId: number, headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await assertSchoolAccess(headers, actor);
    return sequelize.transaction(async (t) => {
      const exam = await lockExam(examId, school.school_id, t);
      if (exam.status !== 'Published') throw ApiError.conflict('Only a published exam has results');
      if (exam.results_status !== 'Pending') throw ApiError.conflict(`Results are already ${exam.results_status}`);
      const sheets = await marksService.progress(exam.exam_id, school.school_id, t);
      if (sheets.length === 0) throw ApiError.conflict('This exam has no papers with students');
      const notReady = sheets.filter((s) => s.sheet_status !== 'Submitted');
      if (notReady.length > 0) {
        const errors: FieldError[] = notReady.slice(0, 50).map((s) => ({
          field: 'sheets',
          message: `${s.class_name}${s.section_name ? `-${s.section_name}` : ''} ${s.subject_name}: ${s.entered} of ${s.students} entered, sheet ${s.sheet_status}`,
        }));
        throw ApiError.badRequest(`${notReady.length} marks sheet(s) are not submitted (see GET /getMarksProgress)`, errors);
      }
      const scale = await resultSettingsService.gradeScale(school.school_id, t);
      const classes = await TrnExamClass.findAll({ where: { exam_id: exam.exam_id }, include: [{ model: MstSchlClass, as: 'class', attributes: ['class_name'] }], transaction: t });
      const summary = [];
      for (const c of classes) summary.push({ class_name: c.class?.class_name ?? null, ...(await computeClassResults(exam, c.class_id, scale, t)) });
      await exam.update({ results_status: 'Locked', results_locked_on: new Date(), results_locked_by: actor.id, updated_by: actor.id }, { transaction: t });
      return { exam: examView(exam), classes: summary };
    });
  },

  /** Locked -> Pending (not once published): calculated results are removed so marks can be edited again. */
  async unlockExamResults(examId: number, headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await assertSchoolAccess(headers, actor);
    return sequelize.transaction(async (t) => {
      const exam = await lockExam(examId, school.school_id, t);
      if (exam.results_status !== 'Locked') {
        throw ApiError.conflict(exam.results_status === 'Published' ? 'Published results can only be corrected with /correctMarks' : 'Results are not locked');
      }
      await TrnExamResult.destroy({ where: { exam_id: exam.exam_id }, transaction: t });
      await TrnStudentMark.update({ grade: null }, { where: { exam_id: exam.exam_id }, transaction: t });
      await exam.update({ results_status: 'Pending', results_locked_on: null, results_locked_by: null, updated_by: actor.id }, { transaction: t });
      return { exam: examView(exam) };
    });
  },

  /** Locked -> Published: parents and students see the results; parents are emailed. */
  async publishExamResults(examId: number, headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await assertSchoolAccess(headers, actor);
    const exam = await sequelize.transaction(async (t) => {
      const e = await lockExam(examId, school.school_id, t);
      if (e.results_status !== 'Locked') {
        throw ApiError.conflict(e.results_status === 'Published' ? 'Results are already published' : 'Lock the results first');
      }
      await e.update({ results_status: 'Published', results_published_on: new Date(), results_published_by: actor.id, updated_by: actor.id }, { transaction: t });
      return e;
    });
    const classIds = (await TrnExamClass.findAll({ where: { exam_id: exam.exam_id } })).map((c) => c.class_id);
    const parentsEmailed = await emailResults(school, exam, classIds).catch(() => 0);
    return { exam: examView(exam), parents_emailed: parentsEmailed };
  },

  /**
   * After locking: changes one student's mark with a reason (logged), then recalculates that class (ranks of others
   * can move). When results are published, that student's parent is emailed.
   */
  async correctMarks(input: CorrectMarksInput, headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await assertSchoolAccess(headers, actor);
    const outcome = await sequelize.transaction(async (t) => {
      const paperPeek = await TrnExamSchedule.findOne({ where: { schedule_id: input.schedule_id, school_id: school.school_id } });
      if (!paperPeek) throw ApiError.notFound(`Paper ${input.schedule_id} not found in this school`);
      const exam = await lockExam(paperPeek.exam_id, school.school_id, t);
      if (exam.results_status === 'Pending') throw ApiError.conflict('Results are not locked: change marks with /saveMarksSheet');
      const paper = (await TrnExamSchedule.findByPk(input.schedule_id, {
        include: [{ model: MstSchoolSubject, as: 'subject', attributes: ['subject_name'] }],
        transaction: t,
      })) as TrnExamSchedule;
      if (paper.status === 'Cancelled') throw ApiError.conflict('This paper is cancelled');
      const placement = await TrnStudentClass.findOne({
        where: { student_id: input.student_id, academic_year_id: exam.academic_year_id, class_id: paper.class_id },
        transaction: t,
      });
      if (!placement) throw ApiError.badRequest('Validation failed', [{ field: 'student_id', message: `Student ${input.student_id} is not in this paper's class` }]);
      const max = Number(paper.max_marks);
      if (input.marks_obtained != null && input.marks_obtained > max) {
        throw ApiError.badRequest('Validation failed', [{ field: 'marks_obtained', message: `marks_obtained can't be more than ${max}` }]);
      }
      const value = input.attendance === 'Present' ? (input.marks_obtained as number) : null;
      let mark = await TrnStudentMark.findOne({ where: { schedule_id: paper.schedule_id, student_id: input.student_id }, transaction: t, lock: t.LOCK.UPDATE });
      const before = mark ? { marks: num(mark.marks_obtained), attendance: mark.attendance } : null;
      if (before && before.marks === value && before.attendance === input.attendance) return { exam, paper, changed: false, studentId: input.student_id };
      if (!mark) {
        mark = await TrnStudentMark.create(
          {
            school_id: school.school_id,
            academic_year_id: exam.academic_year_id,
            exam_id: exam.exam_id,
            schedule_id: paper.schedule_id,
            student_id: input.student_id,
            class_id: paper.class_id,
            section_id: placement.section_id,
            marks_obtained: value,
            attendance: input.attendance,
            created_by: actor.id,
            updated_by: actor.id,
          },
          { transaction: t },
        );
      } else {
        await mark.update({ marks_obtained: value, attendance: input.attendance, updated_by: actor.id }, { transaction: t });
      }
      await TrnMarksChange.create(
        {
          school_id: school.school_id,
          mark_id: mark.mark_id,
          old_marks: before?.marks ?? null,
          old_attendance: before?.attendance ?? input.attendance,
          new_marks: value,
          new_attendance: input.attendance,
          reason: input.reason,
          changed_by: actor.id,
          changed_on: new Date(),
        },
        { transaction: t },
      );
      const scale = await resultSettingsService.gradeScale(school.school_id, t);
      await computeClassResults(exam, paper.class_id, scale, t);
      return { exam, paper, changed: true, studentId: input.student_id, before };
    });

    const result = await TrnExamResult.findOne({ where: { exam_id: outcome.exam.exam_id, student_id: outcome.studentId } });
    const mark = await TrnStudentMark.findOne({ where: { schedule_id: outcome.paper.schedule_id, student_id: outcome.studentId } });
    const parentsEmailed =
      outcome.changed && outcome.exam.results_status === 'Published'
        ? await emailResults(school, outcome.exam, [outcome.paper.class_id], [outcome.studentId]).catch(() => 0)
        : 0;
    return {
      changed: outcome.changed,
      subject_name: outcome.paper.subject?.subject_name ?? null,
      previous: outcome.changed ? (outcome as { before: { marks: number | null; attendance: string } | null }).before : null,
      mark: mark ? { attendance: mark.attendance, marks_obtained: num(mark.marks_obtained), grade: mark.grade } : null,
      result: result
        ? {
            total_obtained: Number(result.total_obtained),
            total_max: Number(result.total_max),
            percentage: Number(result.percentage),
            grade: result.grade,
            result: result.result,
            rank_section: result.rank_section,
            rank_class: result.rank_class,
          }
        : null,
      parents_emailed: parentsEmailed,
    };
  },

  /** Rank list of a class (or section): each student's total, %, grade, result, ranks and marks per paper. */
  async getExamResults(query: ExamResultsQuery, headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await assertSchoolAccess(headers, actor);
    const exam = await TrnExam.findOne({ where: { exam_id: query.exam_id, school_id: school.school_id } });
    if (!exam) throw ApiError.notFound(`Exam ${query.exam_id} not found in this school`);
    if (exam.results_status === 'Pending') throw ApiError.conflict('Results are not calculated yet: lock them with /lockExamResults');
    const examClass = await TrnExamClass.findOne({
      where: { exam_id: exam.exam_id, class_id: query.class_id },
      include: [{ model: MstSchlClass, as: 'class', attributes: ['class_id', 'class_name'] }],
    });
    if (!examClass) throw ApiError.notFound(`Class ${query.class_id} doesn't sit this exam`);
    const section = query.section_id ? await MstSchlClassSection.findOne({ where: { section_id: query.section_id, class_id: query.class_id } }) : null;
    if (query.section_id && !section) throw ApiError.notFound(`Section ${query.section_id} not found in this class`);

    const results = await TrnExamResult.findAll({
      where: { exam_id: exam.exam_id, class_id: query.class_id, ...(section ? { section_id: section.section_id } : {}) },
      include: [{ model: MstStudent, as: 'student', attributes: ['id', 'st_registration_no', 'first_name'] }],
    });
    const studentIds = results.map((r) => r.student_id);
    const [papers, marks, placements, sections] = await Promise.all([
      TrnExamSchedule.findAll({
        where: { exam_id: exam.exam_id, class_id: query.class_id },
        include: [{ model: MstSchoolSubject, as: 'subject', attributes: ['subject_name', 'subject_code'] }],
        order: [
          ['exam_date', 'ASC'],
          ['start_time', 'ASC'],
        ],
      }).then((list) => list.filter((p) => p.status !== 'Cancelled')),
      studentIds.length ? TrnStudentMark.findAll({ where: { exam_id: exam.exam_id, student_id: studentIds } }) : [],
      studentIds.length ? TrnStudentClass.findAll({ where: { academic_year_id: exam.academic_year_id, student_id: studentIds } }) : [],
      MstSchlClassSection.findAll({ where: { class_id: query.class_id }, attributes: ['section_id', 'section_name'] }),
    ]);
    const markOf = new Map(marks.map((m) => [`${m.student_id}:${m.schedule_id}`, m]));
    const rollOf = new Map(placements.map((p) => [p.student_id, p.roll_no]));
    const sectionName = new Map(sections.map((s) => [s.section_id, s.section_name]));
    const rankKey = section ? 'rank_section' : 'rank_class';
    const sorted = [...results].sort((a, b) => (a[rankKey] ?? 1e9) - (b[rankKey] ?? 1e9) || (rollOf.get(a.student_id) ?? 1e9) - (rollOf.get(b.student_id) ?? 1e9));
    const counted = results.filter((r) => r.result !== 'Withheld');
    return {
      exam: examView(exam),
      class: { class_id: examClass.class_id, class_name: examClass.class?.class_name ?? null },
      section: section ? { section_id: section.section_id, section_name: section.section_name } : null,
      papers: papers.map((p) => ({
        schedule_id: p.schedule_id,
        subject_name: p.subject?.subject_name ?? null,
        subject_code: p.subject?.subject_code ?? null,
        max_marks: Number(p.max_marks),
        pass_marks: Number(p.pass_marks),
      })),
      summary: {
        students: results.length,
        passed: results.filter((r) => r.result === 'Pass').length,
        failed: results.filter((r) => r.result === 'Fail').length,
        withheld: results.filter((r) => r.result === 'Withheld').length,
        average_percentage: counted.length ? round2(counted.reduce((s, r) => s + Number(r.percentage), 0) / counted.length) : null,
        highest_percentage: counted.length ? Math.max(...counted.map((r) => Number(r.percentage))) : null,
      },
      students: sorted.map((r) => ({
        student_id: r.student_id,
        st_registration_no: r.student?.st_registration_no,
        first_name: r.student?.first_name,
        section_name: r.section_id ? sectionName.get(r.section_id) ?? null : null,
        roll_no: rollOf.get(r.student_id) ?? null,
        total_obtained: Number(r.total_obtained),
        total_max: Number(r.total_max),
        percentage: Number(r.percentage),
        grade: r.grade,
        result: r.result,
        failed_subjects: r.failed_subjects,
        rank_section: r.rank_section,
        rank_class: r.rank_class,
        /** Same order as `papers`. */
        marks: papers.map((p) => {
          const m = markOf.get(`${r.student_id}:${p.schedule_id}`);
          return m ? { attendance: m.attendance, marks_obtained: num(m.marks_obtained), grade: m.grade } : null;
        }),
      })),
    };
  },

  /** Staff: a student's report card for a year (locked and published results, with ranks). */
  async getReportCard(studentId: number, query: ReportCardQuery, headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await assertSchoolAccess(headers, actor);
    const student = await MstStudent.findOne({ where: { id: studentId, school_id: school.school_id } });
    if (!student) throw ApiError.notFound(`Student ${studentId} not found in this school`);
    const year = await academicYearService.resolve(school.school_id, query.academic_year_id);
    return buildReportCard(student, year, { publishedOnly: false, showRanks: true });
  },

  /** Parent / student: published results for a year (default current); ranks only if the school shows them. */
  async getMyResults(query: MyResultsQuery, actor: AuthTokenPayload) {
    const child = await resolveChild(actor, query.student_id);
    const year = await academicYearService.resolve(child.school_id, query.academic_year_id).catch(() => null);
    if (!year) throw ApiError.notFound('Academic year not found');
    return buildReportCard(child, year, {
      publishedOnly: true,
      showRanks: await resultSettingsService.showRankToFamilies(child.school_id),
    });
  },
};
