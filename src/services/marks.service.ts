/**
 * Marks entry: one marks sheet per paper and section. Teachers save (partially), then submit; the principal can
 * reopen. Excel download / upload of a sheet.
 *
 * Locks: a save takes a SHARE lock on the exam row and an UPDATE lock on the paper row. Teachers working on different
 * papers don't wait for each other; locking the results (UPDATE on the exam) waits for saves in progress.
 */
import ExcelJS from 'exceljs';
import { QueryTypes, Transaction } from 'sequelize';
import {
  sequelize,
  MstSchlClass,
  MstSchlClassSection,
  MstSchoolSubject,
  MstStudent,
  TrnExam,
  TrnExamSchedule,
  TrnMarksSheet,
  TrnStudentClass,
  TrnStudentMark,
  MstStaff,
  MstStaffSubjectMapping,
  ROLE_NAMES,
} from '../models';
import { FieldError, formatZodError } from '../middlewares/validate.middleware';
import { AuthTokenPayload } from '../types';
import { ApiError } from '../utils';
import { readSheetRows } from '../utils/excel';
import { markEntrySchema } from '../validators/marks.validator';
import type { MarkEntryInput, MarksProgressQuery, MarksSheetActionInput, MarksSheetQuery, SaveMarksSheetInput } from '../validators/marks.validator';
import type { SchoolHeaders } from '../validators/student.validator';
import { todayInIndia } from '../validators/student.validator';
import { classTeacherService } from './class-teacher.service';
import { roleService } from './role.service';
import { assertSchoolAccess as assertSchoolAccessFor } from './school-access.service';

const FORBIDDEN = 'You can only manage marks of your own school';
const assertSchoolAccess = (headers: SchoolHeaders, actor: AuthTokenPayload) => assertSchoolAccessFor(headers, actor, FORBIDDEN);
const invalid = (errors: FieldError[]) => ApiError.badRequest('Validation failed', errors);
const num = (v: number | string | null) => (v === null ? null : Number(v));

/** Everything about one marks sheet: exam, paper, section, students, stored marks and the sheet row. */
export interface SheetContext {
  exam: TrnExam;
  paper: TrnExamSchedule;
  cls: MstSchlClass;
  section: MstSchlClassSection | null;
  students: TrnStudentClass[];
  marks: Map<number, TrnStudentMark>;
  sheet: TrnMarksSheet | null;
}

/**
 * Loads a sheet. With a transaction: SHARE lock on the exam, UPDATE lock on the paper and the sheet.
 * Students: everyone placed in the class / section in the exam's year (students who left are listed too).
 */
export const loadSheet = async (
  scheduleId: number,
  sectionId: number | undefined,
  schoolId: number,
  t?: Transaction,
  examLock: 'share' | 'update' = 'share',
): Promise<SheetContext> => {
  const peek = await TrnExamSchedule.findOne({ where: { schedule_id: scheduleId, school_id: schoolId }, attributes: ['exam_id'] });
  if (!peek) throw ApiError.notFound(`Paper ${scheduleId} not found in this school`);
  const exam = await TrnExam.findByPk(peek.exam_id, {
    transaction: t,
    lock: t ? (examLock === 'share' ? t.LOCK.SHARE : t.LOCK.UPDATE) : undefined,
  });
  const paper = await TrnExamSchedule.findOne({
    where: { schedule_id: scheduleId },
    include: [{ model: MstSchoolSubject, as: 'subject', attributes: ['subject_id', 'subject_name', 'subject_code'] }],
    transaction: t,
    lock: t ? { level: t.LOCK.UPDATE, of: TrnExamSchedule } : undefined,
  });
  if (!exam || !paper) throw ApiError.notFound(`Paper ${scheduleId} not found in this school`);
  const cls = (await MstSchlClass.findByPk(paper.class_id, { transaction: t })) as MstSchlClass;

  const sections = await MstSchlClassSection.findAll({ where: { class_id: cls.class_id, status: 'Active' }, order: [['section_id', 'ASC']], transaction: t });
  let section: MstSchlClassSection | null = null;
  if (sectionId !== undefined) {
    section = sections.find((s) => s.section_id === sectionId) ?? null;
    if (!section) throw invalid([{ field: 'section_id', message: `Section ${sectionId} is not an active section of class ${cls.class_name}` }]);
  } else if (sections.length > 0) {
    throw invalid([{ field: 'section_id', message: `section_id is required: class ${cls.class_name} has sections ${sections.map((s) => s.section_name).join(', ')}` }]);
  }

  const students = await TrnStudentClass.findAll({
    where: { school_id: schoolId, academic_year_id: exam.academic_year_id, class_id: cls.class_id, section_id: section?.section_id ?? null },
    include: [{ model: MstStudent, as: 'student', attributes: ['id', 'st_registration_no', 'first_name', 'status'], required: true }],
    order: [
      [sequelize.literal('`TrnStudentClass`.`roll_no` IS NULL'), 'ASC'],
      ['roll_no', 'ASC'],
      [{ model: MstStudent, as: 'student' }, 'first_name', 'ASC'],
    ],
    transaction: t,
  });
  const marks = new Map(
    (
      await TrnStudentMark.findAll({
        where: { schedule_id: paper.schedule_id, student_id: students.map((s) => s.student_id) },
        transaction: t,
        lock: t ? t.LOCK.UPDATE : undefined,
      })
    ).map((m) => [m.student_id, m]),
  );
  const sheet = await TrnMarksSheet.findOne({
    where: { schedule_id: paper.schedule_id, section_id: section?.section_id ?? null },
    transaction: t,
    lock: t ? t.LOCK.UPDATE : undefined,
  });
  return { exam, paper, cls, section, students, marks, sheet };
};

/** Students who must have marks before the sheet can be submitted: all except those who left with no marks. */
const expectedStudents = (ctx: SheetContext) => ctx.students.filter((s) => s.status !== 'Left' || ctx.marks.has(s.student_id));

/** Marks can be entered for a published exam, results not locked, paper held (not cancelled, date reached). */
const assertCanEnter = (ctx: SheetContext) => {
  if (ctx.exam.status !== 'Published') throw ApiError.conflict('Marks can be entered only for a published exam');
  if (ctx.exam.results_status !== 'Pending') {
    throw ApiError.conflict(`Results of ${ctx.exam.exam_name} are ${ctx.exam.results_status}: use /correctMarks with a reason`);
  }
  if (ctx.paper.status === 'Cancelled') throw ApiError.conflict('This paper is cancelled');
  if (ctx.paper.exam_date > todayInIndia()) throw ApiError.conflict(`The ${ctx.paper.subject?.subject_name} paper is on ${ctx.paper.exam_date}: marks can be entered from that day`);
};

const label = (ctx: Pick<SheetContext, 'cls' | 'section'>) => (ctx.section ? `${ctx.cls.class_name}-${ctx.section.section_name}` : ctx.cls.class_name);

export const toSheetView = (ctx: SheetContext) => {
  const expected = expectedStudents(ctx);
  return {
    exam: { exam_id: ctx.exam.exam_id, exam_name: ctx.exam.exam_name, results_status: ctx.exam.results_status },
    paper: {
      schedule_id: ctx.paper.schedule_id,
      subject_id: ctx.paper.subject_id,
      subject_name: ctx.paper.subject?.subject_name ?? null,
      exam_date: ctx.paper.exam_date,
      max_marks: Number(ctx.paper.max_marks),
      pass_marks: Number(ctx.paper.pass_marks),
      status: ctx.paper.status,
    },
    class: { class_id: ctx.cls.class_id, class_name: ctx.cls.class_name },
    section: ctx.section ? { section_id: ctx.section.section_id, section_name: ctx.section.section_name } : null,
    sheet: {
      sheet_id: ctx.sheet?.sheet_id ?? null,
      /** Not started until the first save. */
      status: ctx.sheet?.status ?? 'Not started',
      submitted_by: ctx.sheet?.submitted_by ?? null,
      submitted_on: ctx.sheet?.submitted_on ?? null,
    },
    total_students: expected.length,
    entered: expected.filter((s) => ctx.marks.has(s.student_id)).length,
    students: ctx.students.map((s) => {
      const m = ctx.marks.get(s.student_id);
      return {
        student_id: s.student_id,
        st_registration_no: s.student?.st_registration_no,
        first_name: s.student?.first_name,
        roll_no: s.roll_no,
        /** Studying / Left / ... in that year. */
        placement_status: s.status,
        attendance: m?.attendance ?? null,
        marks_obtained: m ? num(m.marks_obtained) : null,
        remarks: m?.remarks ?? null,
        grade: m?.grade ?? null,
      };
    }),
  };
};

/**
 * Applies entries to a loaded sheet (inside the transaction). Errors use `fieldOf(i)` so the JSON and the Excel upload
 * can name the request field / row.
 */
const applyEntries = async (
  ctx: SheetContext,
  entries: MarkEntryInput[],
  fieldOf: (i: number) => string,
  schoolId: number,
  actor: AuthTokenPayload,
  t: Transaction,
) => {
  const placed = new Map(ctx.students.map((s) => [s.student_id, s]));
  const max = Number(ctx.paper.max_marks);
  const errors: FieldError[] = [];
  entries.forEach((e, i) => {
    if (!placed.has(e.student_id)) {
      errors.push({ field: `${fieldOf(i)}.student_id`, message: `Student ${e.student_id} is not in ${label(ctx)} in this exam's year` });
    }
    if (e.marks_obtained !== undefined && e.marks_obtained !== null && e.marks_obtained > max) {
      errors.push({ field: `${fieldOf(i)}.marks_obtained`, message: `marks_obtained can't be more than ${max}` });
    }
  });
  if (errors.length > 0) throw invalid(errors);

  let sheet = ctx.sheet;
  if (!sheet) {
    sheet = await TrnMarksSheet.create(
      {
        school_id: schoolId,
        exam_id: ctx.exam.exam_id,
        schedule_id: ctx.paper.schedule_id,
        class_id: ctx.cls.class_id,
        section_id: ctx.section?.section_id ?? null,
        status: 'Open',
        created_by: actor.id,
        updated_by: actor.id,
      },
      { transaction: t },
    );
    ctx.sheet = sheet;
  }

  let added = 0;
  let updated = 0;
  const toCreate = [];
  for (const e of entries) {
    const value = e.attendance === 'Present' ? (e.marks_obtained as number) : null;
    const stored = ctx.marks.get(e.student_id);
    if (!stored) {
      toCreate.push({
        school_id: schoolId,
        academic_year_id: ctx.exam.academic_year_id,
        exam_id: ctx.exam.exam_id,
        schedule_id: ctx.paper.schedule_id,
        student_id: e.student_id,
        class_id: ctx.cls.class_id,
        section_id: ctx.section?.section_id ?? null,
        marks_obtained: value,
        attendance: e.attendance,
        remarks: e.remarks ?? null,
        created_by: actor.id,
        updated_by: actor.id,
      });
      added += 1;
    } else if (num(stored.marks_obtained) !== value || stored.attendance !== e.attendance || (stored.remarks ?? null) !== (e.remarks ?? null)) {
      await stored.update({ marks_obtained: value, attendance: e.attendance, remarks: e.remarks ?? null, updated_by: actor.id }, { transaction: t });
      updated += 1;
    }
  }
  if (toCreate.length > 0) {
    for (const m of await TrnStudentMark.bulkCreate(toCreate, { transaction: t })) ctx.marks.set(m.student_id, m);
  }
  if (added + updated > 0) await sheet.update({ updated_by: actor.id }, { transaction: t });
  return { added, updated, unchanged: entries.length - added - updated };
};

/**
 * Who may enter marks on a sheet (paper + section):
 *  - admin, principal (and superAdmin): every sheet;
 *  - the class teacher of the class / section in the exam's year (trn_class_teachers): every subject of it;
 *  - a subject teacher: only the subject in the class (and section, or every section) they are mapped to
 *    (mst_staff_subject_mappings). A class teacher who also teaches a subject elsewhere gets that sheet too.
 */
const isTeacherRole = async (actor: AuthTokenPayload) =>
  actor.role_id === (await roleService.getRoleIdByName(ROLE_NAMES.CLASS_TEACHER)) || actor.role_id === (await roleService.getRoleIdByName(ROLE_NAMES.TEACHER));

/** The teacher's own sheets in a year: class-teacher classes (any subject) and subject mappings. null = every sheet. */
export const entryAccess = async (schoolId: number, actor: AuthTokenPayload, yearId: number) => {
  if (!(await isTeacherRole(actor))) return null;
  const staff = await MstStaff.findOne({ where: { school_id: schoolId, user_id: actor.id }, attributes: ['staff_id'] });
  if (!staff) return { classes: [] as { class_id: number; section_id: number | null; label: string }[], subjects: [] as { class_id: number; section_id: number | null; subject_id: number; label: string }[] };
  const [own, maps] = await Promise.all([
    classTeacherService.classesOfUser(schoolId, actor.id, yearId),
    MstStaffSubjectMapping.findAll({
      where: { school_id: schoolId, staff_id: staff.staff_id },
      include: [
        { model: MstSchlClass, as: 'class', attributes: ['class_name'] },
        { model: MstSchlClassSection, as: 'section', attributes: ['section_name'], required: false },
        { model: MstSchoolSubject, as: 'subject', attributes: ['subject_name'], required: false },
      ],
    }),
  ]);
  return {
    classes: own,
    subjects: maps.map((m) => {
      const subject = (m as unknown as { subject?: MstSchoolSubject }).subject?.subject_name ?? `subject ${m.subject_id}`;
      return { class_id: m.class_id, section_id: m.section_id, subject_id: m.subject_id, label: `${subject} in ${m.class?.class_name ?? m.class_id}${m.section ? `-${m.section.section_name}` : ''}` };
    }),
  };
};

const assertCanEnterSheet = async (ctx: SheetContext, schoolId: number, actor: AuthTokenPayload): Promise<void> => {
  const access = await entryAccess(schoolId, actor, ctx.exam.academic_year_id);
  if (!access) return;
  const sectionId = ctx.section?.section_id ?? null;
  if (access.classes.some((c) => c.class_id === ctx.cls.class_id && (c.section_id ?? null) === sectionId)) return;
  if (access.subjects.some((m) => m.class_id === ctx.cls.class_id && m.subject_id === ctx.paper.subject_id && (m.section_id === null || m.section_id === sectionId))) return;
  const sheet = `${ctx.paper.subject?.subject_name ?? 'this subject'} in ${ctx.cls.class_name}${ctx.section ? `-${ctx.section.section_name}` : ''}`;
  const mine = [...access.classes.map((c) => `${c.label} (all subjects)`), ...access.subjects.map((m) => m.label)];
  throw ApiError.forbidden(
    mine.length
      ? `You can't enter marks for ${sheet}. You can enter: ${mine.slice(0, 8).join(', ')}${mine.length > 8 ? '…' : ''}`
      : `You can't enter marks for ${sheet}: you are not its class teacher and not mapped to teach it. Ask the principal.`,
  );
};

/** File name characters that are safe everywhere. */
const safe = (s: string) => s.replace(/[^A-Za-z0-9-]+/g, '_').replace(/^_|_$/g, '');

export const marksService = {
  /** GET /getMarksAccess: the sheets the signed-in user may enter in a year (all: true for admin / principal). */
  async getMarksAccess(query: { academic_year_id?: number }, headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await assertSchoolAccess(headers, actor);
    const { academicYearService } = await import('./academic-year.service');
    const year = await academicYearService.resolve(school.school_id, query.academic_year_id);
    const access = await entryAccess(school.school_id, actor, year.academic_year_id);
    return {
      academic_year_id: year.academic_year_id,
      all: access === null,
      class_teacher_of: access?.classes.map(({ class_id, section_id, label }) => ({ class_id, section_id, label })) ?? [],
      subjects: access?.subjects ?? [],
    };
  },

  async getMarksSheet(query: MarksSheetQuery, headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await assertSchoolAccess(headers, actor);
    const ctx = await loadSheet(query.schedule_id, query.section_id, school.school_id);
    await assertCanEnterSheet(ctx, school.school_id, actor);
    return toSheetView(ctx);
  },

  /** Saves marks for some or all students of the sheet (partial saves are fine). */
  async saveMarksSheet(input: SaveMarksSheetInput, headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await assertSchoolAccess(headers, actor);
    return sequelize.transaction(async (t) => {
      const ctx = await loadSheet(input.schedule_id, input.section_id, school.school_id, t);
      await assertCanEnterSheet(ctx, school.school_id, actor);
      assertCanEnter(ctx);
      if (ctx.sheet?.status === 'Submitted') {
        throw ApiError.conflict(`The ${label(ctx)} ${ctx.paper.subject?.subject_name} sheet is submitted: ask the principal to reopen it`);
      }
      const counts = await applyEntries(ctx, input.marks, (i) => `marks.${i}`, school.school_id, actor, t);
      return { ...counts, ...toSheetView(ctx) };
    });
  },

  /** The teacher is done: every expected student needs marks. The sheet becomes read-only. */
  async submitMarksSheet(input: MarksSheetActionInput, headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await assertSchoolAccess(headers, actor);
    return sequelize.transaction(async (t) => {
      const ctx = await loadSheet(input.schedule_id, input.section_id, school.school_id, t);
      await assertCanEnterSheet(ctx, school.school_id, actor);
      assertCanEnter(ctx);
      if (!ctx.sheet) throw ApiError.conflict('No marks have been saved on this sheet yet');
      if (ctx.sheet.status === 'Submitted') throw ApiError.conflict('This sheet is already submitted');
      const missing = expectedStudents(ctx).filter((s) => !ctx.marks.has(s.student_id));
      if (missing.length > 0) {
        throw invalid(
          missing.map((s) => ({
            field: 'marks',
            message: `No marks for ${s.student?.first_name} (${s.student?.st_registration_no}): enter marks or mark them Absent / Medical / Exempted`,
          })),
        );
      }
      await ctx.sheet.update({ status: 'Submitted', submitted_by: actor.id, submitted_on: new Date(), updated_by: actor.id }, { transaction: t });
      return toSheetView(ctx);
    });
  },

  /** Principal: a submitted sheet becomes editable again (results must not be locked). */
  async reopenMarksSheet(input: MarksSheetActionInput, headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await assertSchoolAccess(headers, actor);
    return sequelize.transaction(async (t) => {
      const ctx = await loadSheet(input.schedule_id, input.section_id, school.school_id, t);
      if (ctx.exam.results_status !== 'Pending') throw ApiError.conflict(`Results are ${ctx.exam.results_status}: unlock them first, or use /correctMarks`);
      if (ctx.sheet?.status !== 'Submitted') throw ApiError.conflict('This sheet is not submitted');
      await ctx.sheet.update({ status: 'Open', submitted_by: null, submitted_on: null, updated_by: actor.id }, { transaction: t });
      return toSheetView(ctx);
    });
  },

  /**
   * Every paper x section of the exam with students, how many have marks, and the sheet status.
   * One query; used by the principal before locking.
   */
  async progress(examId: number, schoolId: number, t?: Transaction) {
    const rows = await sequelize.query<{
      schedule_id: number;
      class_id: number;
      class_name: string;
      class_order: number | null;
      section_id: number | null;
      section_name: string | null;
      subject_name: string;
      exam_date: string;
      students: number;
      entered: number;
      sheet_status: string | null;
    }>(
      `SELECT p.schedule_id, p.class_id, c.class_name, c.class_order, t.section_id, sec.section_name, sub.subject_name, p.exam_date,
              SUM(t.status <> 'Left' OR m.mark_id IS NOT NULL) AS students,
              COUNT(m.mark_id) AS entered,
              (SELECT ms.status FROM trn_marks_sheets ms
                WHERE ms.schedule_id = p.schedule_id AND ms.section_id <=> t.section_id LIMIT 1) AS sheet_status
         FROM trn_exam_schedule p
         JOIN trn_exams e ON e.exam_id = p.exam_id
         JOIN mst_schl_classes c ON c.class_id = p.class_id
         JOIN mst_school_subjects sub ON sub.subject_id = p.subject_id
         JOIN trn_student_class t ON t.school_id = p.school_id AND t.academic_year_id = e.academic_year_id AND t.class_id = p.class_id
         LEFT JOIN mst_schl_class_sections sec ON sec.section_id = t.section_id
         LEFT JOIN trn_student_marks m ON m.schedule_id = p.schedule_id AND m.student_id = t.student_id
        WHERE p.exam_id = :examId AND p.school_id = :schoolId AND p.status <> 'Cancelled'
        GROUP BY p.schedule_id, t.section_id
        ORDER BY c.class_order, c.class_id, sec.section_name, p.exam_date, p.start_time`,
      { replacements: { examId, schoolId }, type: QueryTypes.SELECT, transaction: t },
    );
    return rows
      .filter((r) => Number(r.students) > 0)
      .map((r) => ({
        schedule_id: r.schedule_id,
        class_id: r.class_id,
        class_name: r.class_name,
        section_id: r.section_id,
        section_name: r.section_name,
        subject_name: r.subject_name,
        exam_date: r.exam_date,
        students: Number(r.students),
        entered: Number(r.entered),
        sheet_status: r.sheet_status ?? 'Not started',
      }));
  },

  async getMarksProgress(query: MarksProgressQuery, headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await assertSchoolAccess(headers, actor);
    const exam = await TrnExam.findOne({ where: { exam_id: query.exam_id, school_id: school.school_id } });
    if (!exam) throw ApiError.notFound(`Exam ${query.exam_id} not found in this school`);
    const sheets = await marksService.progress(exam.exam_id, school.school_id);
    const count = (s: string) => sheets.filter((x) => x.sheet_status === s).length;
    return {
      exam: { exam_id: exam.exam_id, exam_name: exam.exam_name, status: exam.status, results_status: exam.results_status },
      summary: {
        sheets: sheets.length,
        submitted: count('Submitted'),
        open: count('Open'),
        not_started: count('Not started'),
        ready_to_lock: sheets.length > 0 && count('Submitted') === sheets.length,
      },
      sheets,
    };
  },

  // ------------------------------------------------------------------ Excel

  /** The sheet as .xlsx: one row per student, pre-filled with stored marks. */
  async downloadMarksSheet(query: MarksSheetQuery, headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await assertSchoolAccess(headers, actor);
    const ctx = await loadSheet(query.schedule_id, query.section_id, school.school_id);
    await assertCanEnterSheet(ctx, school.school_id, actor);
    const view = toSheetView(ctx);
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Marks');
    ws.columns = [
      { header: 'student_id', key: 'student_id', width: 11 },
      { header: 'roll_no', key: 'roll_no', width: 8 },
      { header: 'st_registration_no', key: 'reg', width: 18 },
      { header: 'first_name', key: 'name', width: 22 },
      { header: 'attendance', key: 'attendance', width: 12 },
      { header: 'marks_obtained', key: 'marks', width: 15 },
      { header: 'remarks', key: 'remarks', width: 30 },
    ];
    ws.getRow(1).font = { bold: true };
    for (const s of view.students) {
      ws.addRow({
        student_id: s.student_id,
        roll_no: s.roll_no ?? '',
        reg: s.st_registration_no,
        name: s.first_name,
        attendance: s.attendance ?? '',
        marks: s.marks_obtained ?? '',
        remarks: s.remarks ?? '',
      });
    }
    for (let r = 2; r <= view.students.length + 1; r += 1) {
      ws.getCell(`E${r}`).dataValidation = { type: 'list', allowBlank: true, formulae: ['"Present,Absent,Medical,Exempted"'] };
      ws.getCell(`F${r}`).dataValidation = {
        type: 'decimal',
        operator: 'between',
        allowBlank: true,
        formulae: [0, view.paper.max_marks],
        error: `Marks must be 0-${view.paper.max_marks}`,
        showErrorMessage: true,
      };
    }
    const info = wb.addWorksheet('Instructions');
    info.columns = [{ width: 24 }, { width: 70 }];
    [
      ['Exam', view.exam.exam_name],
      ['Class', label(ctx)],
      ['Subject', view.paper.subject_name ?? ''],
      ['Paper date', view.paper.exam_date],
      ['Max marks', String(view.paper.max_marks)],
      ['Pass marks', String(view.paper.pass_marks)],
      ['', ''],
      ['attendance', 'Present (default when marks are filled), Absent, Medical or Exempted'],
      ['marks_obtained', `0-${view.paper.max_marks}, up to 2 decimals. Leave empty for Absent / Medical / Exempted`],
      ['Rows', 'Keep student_id as it is. Rows with no attendance and no marks are skipped (not entered yet).'],
      ['Upload', 'POST /uploadMarksSheet with the same schedule_id and section_id. All rows are checked first; nothing is saved if any row is wrong.'],
    ].forEach((r) => info.addRow(r));
    const fileName = `marks_${safe(view.exam.exam_name)}_${safe(label(ctx))}_${safe(view.paper.subject_name ?? 'paper')}.xlsx`;
    return { fileName, buffer: Buffer.from(await wb.xlsx.writeBuffer()) };
  },

  /** Saves a filled sheet. All rows are checked first (errors per row); then saved like /saveMarksSheet. */
  async uploadMarksSheet(query: MarksSheetQuery, file: Buffer, headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await assertSchoolAccess(headers, actor);
    const rows = await readSheetRows(file, {
      required: ['student_id', 'attendance', 'marks_obtained'],
      optional: ['remarks', 'roll_no', 'st_registration_no', 'first_name'],
      sheetName: 'Marks',
      maxRows: 300,
    });
    const errors: FieldError[] = [];
    const entries: Array<{ row: number; entry: MarkEntryInput }> = [];
    for (const row of rows) {
      const v = row.values;
      if (!v.attendance && !v.marks_obtained) continue; // not entered yet
      const parsed = markEntrySchema.safeParse({
        student_id: v.student_id,
        attendance: v.attendance || 'Present',
        marks_obtained: v.marks_obtained ?? null,
        remarks: v.remarks,
      });
      if (parsed.success) entries.push({ row: row.rowNumber, entry: parsed.data });
      else errors.push(...formatZodError(parsed.error, `row ${row.rowNumber}`));
    }
    if (errors.length > 0) throw invalid(errors);
    if (entries.length === 0) throw invalid([{ field: 'file', message: 'No marks in the file: fill attendance and / or marks_obtained' }]);
    const seen = new Map<number, number>();
    for (const { row, entry } of entries) {
      const first = seen.get(entry.student_id);
      if (first !== undefined) errors.push({ field: `row ${row}.student_id`, message: `Student ${entry.student_id} is already in row ${first}` });
      else seen.set(entry.student_id, row);
    }
    if (errors.length > 0) throw invalid(errors);

    return sequelize.transaction(async (t) => {
      const ctx = await loadSheet(query.schedule_id, query.section_id, school.school_id, t);
      await assertCanEnterSheet(ctx, school.school_id, actor);
      assertCanEnter(ctx);
      if (ctx.sheet?.status === 'Submitted') throw ApiError.conflict('This sheet is submitted: ask the principal to reopen it');
      const counts = await applyEntries(ctx, entries.map((e) => e.entry), (i) => `row ${entries[i].row}`, school.school_id, actor, t);
      return { ...counts, ...toSheetView(ctx) };
    });
  },
};

