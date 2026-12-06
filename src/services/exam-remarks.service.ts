/**
 * Report-card remarks: one overall remark per student per exam (trn_exam_remarks), written by the class teacher of
 * the student's class / section (or admin / principal). Subject teachers write per-subject remarks on the marks sheet.
 * A class teacher can change remarks until the results are published; admin and principal at any time.
 */
import { Op } from 'sequelize';
import { sequelize, MstSchlClass, MstSchlClassSection, MstStudent, TrnExam, TrnExamClass, TrnExamRemark, TrnExamResult, TrnExamSchedule, TrnStudentClass, TrnStudentMark } from '../models';
import { FieldError } from '../middlewares/validate.middleware';
import { AuthTokenPayload } from '../types';
import { ApiError } from '../utils';
import type { ExamRemarksQuery, SaveExamRemarksInput } from '../validators/marks.validator';
import type { SchoolHeaders } from '../validators/student.validator';
import { entryAccess } from './marks.service';
import { assertSchoolAccess } from './school-access.service';

const invalid = (errors: FieldError[]) => ApiError.badRequest('Validation failed', errors);

/** The exam, class and section, and whether this user may write remarks for them. */
const loadTarget = async (input: { exam_id: number; class_id: number; section_id?: number }, headers: SchoolHeaders, actor: AuthTokenPayload) => {
  const school = await assertSchoolAccess(headers, actor, 'You can only manage remarks of your own school');
  const exam = await TrnExam.findOne({ where: { exam_id: input.exam_id, school_id: school.school_id } });
  if (!exam) throw ApiError.notFound(`Exam ${input.exam_id} not found in this school`);
  if (!(await TrnExamClass.findOne({ where: { exam_id: exam.exam_id, class_id: input.class_id } }))) {
    throw invalid([{ field: 'class_id', message: `Class ${input.class_id} does not write ${exam.exam_name}` }]);
  }
  const cls = (await MstSchlClass.findOne({ where: { class_id: input.class_id, school_id: school.school_id } })) as MstSchlClass;
  const sections = await MstSchlClassSection.findAll({ where: { class_id: cls.class_id, status: 'Active' }, order: [['section_name', 'ASC']] });
  let section: MstSchlClassSection | null = null;
  if (input.section_id !== undefined) {
    section = sections.find((s) => s.section_id === input.section_id) ?? null;
    if (!section) throw invalid([{ field: 'section_id', message: `Section ${input.section_id} is not an active section of class ${cls.class_name}` }]);
  } else if (sections.length > 0) {
    throw invalid([{ field: 'section_id', message: `section_id is required: class ${cls.class_name} has sections ${sections.map((s) => s.section_name).join(', ')}` }]);
  }
  const label = `${cls.class_name}${section ? `-${section.section_name}` : ''}`;
  const access = await entryAccess(school.school_id, actor, exam.academic_year_id);
  const manager = access === null;
  if (!manager && !access.classes.some((c) => c.class_id === cls.class_id && (c.section_id ?? null) === (section?.section_id ?? null))) {
    const mine = access.classes.map((c) => c.label);
    throw ApiError.forbidden(
      mine.length
        ? `Only the class teacher writes report-card remarks. You are class teacher of ${mine.join(', ')}, not ${label}`
        : `Only the class teacher of ${label} (or the principal) writes its report-card remarks. Subject remarks go on the marks sheet.`,
    );
  }
  // class teachers until the results are published; admin / principal any time
  const editable = manager || exam.results_status !== 'Published';
  return { school, exam, cls, section, label, manager, editable };
};

const studentsOf = (schoolId: number, yearId: number, classId: number, sectionId: number | null) =>
  TrnStudentClass.findAll({
    where: { school_id: schoolId, academic_year_id: yearId, class_id: classId, section_id: sectionId },
    include: [{ model: MstStudent, as: 'student', attributes: ['id', 'st_registration_no', 'first_name'], required: true }],
    order: [
      [sequelize.literal('`TrnStudentClass`.`roll_no` IS NULL'), 'ASC'],
      ['roll_no', 'ASC'],
      [{ model: MstStudent, as: 'student' }, 'first_name', 'ASC'],
    ],
  });

export const examRemarksService = {
  /** GET /getExamRemarks: every student of the class / section with their remark (and result, once locked). */
  async getExamRemarks(query: ExamRemarksQuery, headers: SchoolHeaders, actor: AuthTokenPayload) {
    const tg = await loadTarget(query, headers, actor);
    const students = await studentsOf(tg.school.school_id, tg.exam.academic_year_id, tg.cls.class_id, tg.section?.section_id ?? null);
    const ids = students.map((s) => s.student_id);
    const [remarks, results, papers, marks] = await Promise.all([
      TrnExamRemark.findAll({ where: { exam_id: tg.exam.exam_id, student_id: ids } }),
      TrnExamResult.findAll({ where: { exam_id: tg.exam.exam_id, student_id: ids }, attributes: ['student_id', 'percentage', 'grade', 'result'] }),
      TrnExamSchedule.findAll({ where: { exam_id: tg.exam.exam_id, class_id: tg.cls.class_id, status: { [Op.ne]: 'Cancelled' } }, attributes: ['schedule_id', 'max_marks'] }),
      TrnStudentMark.findAll({ where: { exam_id: tg.exam.exam_id, student_id: ids }, attributes: ['student_id', 'schedule_id', 'attendance', 'marks_obtained'] }),
    ]);
    const remarkOf = new Map(remarks.map((r) => [r.student_id, r]));
    const resultOf = new Map(results.map((r) => [r.student_id, r]));
    // before the results are locked: marks entered so far (Present and Absent papers count, Medical / Exempted don't)
    const maxOf = new Map(papers.map((p) => [p.schedule_id, Number(p.max_marks)]));
    const soFar = new Map<number, { obtained: number; max: number; papers_entered: number }>();
    for (const m of marks) {
      const max = maxOf.get(m.schedule_id);
      if (max === undefined) continue;
      const x = soFar.get(m.student_id) ?? { obtained: 0, max: 0, papers_entered: 0 };
      x.papers_entered += 1;
      if (m.attendance === 'Present' || m.attendance === 'Absent') {
        x.obtained += Number(m.marks_obtained ?? 0);
        x.max += max;
      }
      soFar.set(m.student_id, x);
    }
    return {
      exam: { exam_id: tg.exam.exam_id, exam_name: tg.exam.exam_name, results_status: tg.exam.results_status },
      class: { class_id: tg.cls.class_id, class_name: tg.cls.class_name, section_id: tg.section?.section_id ?? null, section_name: tg.section?.section_name ?? null, label: tg.label },
      editable: tg.editable,
      written: remarks.length,
      students: students.map((s) => {
        const r = resultOf.get(s.student_id);
        return {
          student_id: s.student_id,
          roll_no: s.roll_no,
          first_name: s.student?.first_name ?? null,
          st_registration_no: s.student?.st_registration_no ?? null,
          status: s.status,
          result: r ? { percentage: Number(r.percentage), grade: r.grade, result: r.result } : null,
          marks_so_far: (() => {
            const x = soFar.get(s.student_id);
            if (r || !x) return null;
            return { obtained: x.obtained, max: x.max, percentage: x.max ? Math.round((x.obtained / x.max) * 10000) / 100 : null, papers_entered: x.papers_entered, papers_total: papers.length };
          })(),
          remarks: remarkOf.get(s.student_id)?.remarks ?? null,
        };
      }),
    };
  },

  /** PUT /saveExamRemarks: the remarks sent are saved; an empty remark removes it. Students not sent are unchanged. */
  async saveExamRemarks(input: SaveExamRemarksInput, headers: SchoolHeaders, actor: AuthTokenPayload) {
    const tg = await loadTarget(input, headers, actor);
    if (!tg.editable) throw ApiError.conflict(`${tg.exam.exam_name} results are published: ask the principal to change remarks`);
    const students = await studentsOf(tg.school.school_id, tg.exam.academic_year_id, tg.cls.class_id, tg.section?.section_id ?? null);
    const inClass = new Set(students.map((s) => s.student_id));
    const errors: FieldError[] = [];
    input.remarks.forEach((r, i) => {
      if (!inClass.has(r.student_id)) errors.push({ field: `remarks.${i}.student_id`, message: `Student ${r.student_id} is not in ${tg.label} for ${tg.exam.exam_name}` });
    });
    if (errors.length) throw invalid(errors);

    return sequelize.transaction(async (t) => {
      const ids = input.remarks.map((r) => r.student_id);
      const stored = new Map((await TrnExamRemark.findAll({ where: { exam_id: tg.exam.exam_id, student_id: ids }, transaction: t, lock: t.LOCK.UPDATE })).map((r) => [r.student_id, r]));
      let added = 0, updated = 0, removed = 0;
      for (const r of input.remarks) {
        const old = stored.get(r.student_id);
        if (!r.remarks) {
          if (old) { await old.destroy({ transaction: t }); removed += 1; }
        } else if (!old) {
          await TrnExamRemark.create({ school_id: tg.school.school_id, academic_year_id: tg.exam.academic_year_id, exam_id: tg.exam.exam_id, student_id: r.student_id, remarks: r.remarks, created_by: actor.id }, { transaction: t });
          added += 1;
        } else if (old.remarks !== r.remarks) {
          await old.update({ remarks: r.remarks, updated_by: actor.id }, { transaction: t });
          updated += 1;
        }
      }
      const written = await TrnExamRemark.count({ where: { exam_id: tg.exam.exam_id, student_id: { [Op.in]: [...inClass] } }, transaction: t });
      return { class: tg.label, exam_name: tg.exam.exam_name, added, updated, removed, written, students: students.length };
    });
  },
};
