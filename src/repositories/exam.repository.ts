import { Op, QueryTypes, Transaction } from 'sequelize';
import {
  sequelize,
  MstClassSubject,
  MstClassSubjectCreationAttributes,
  MstSchlClass,
  MstSchoolSubject,
  TrnExam,
  TrnExamClass,
  TrnExamCreationAttributes,
  TrnExamSchedule,
  TrnExamScheduleChange,
  TrnExamScheduleChangeCreationAttributes,
  TrnExamScheduleCreationAttributes,
} from '../models';
import type { ExamStatus } from '../models';

const lockOf = (t?: Transaction) => (t ? t.LOCK.UPDATE : undefined);
const SUBJECT_ATTRIBUTES = ['subject_id', 'subject_name', 'subject_code'];

/** A parent to email about one or more of their children's classes. */
export interface ParentRecipient {
  parent_id: number;
  emailid: string;
  father_name: string;
  children: Array<{ student_id: number; first_name: string; class_id: number }>;
}

export const examRepository = {
  // ------------------------------------------------------- class subjects

  /** Subjects of a class in a year, in display order, with names. */
  listClassSubjects(academicYearId: number, classId: number, transaction?: Transaction): Promise<MstClassSubject[]> {
    return MstClassSubject.findAll({
      where: { academic_year_id: academicYearId, class_id: classId },
      include: [{ model: MstSchoolSubject, as: 'subject', attributes: SUBJECT_ATTRIBUTES }],
      order: [['display_order', 'ASC']],
      transaction,
    });
  },

  /** Active subjects of the school among `ids`, keyed by id. */
  async activeSubjects(schoolId: number, ids: number[], transaction?: Transaction) {
    const rows = await MstSchoolSubject.findAll({
      where: { school_id: schoolId, subject_id: ids, status: 'A' },
      attributes: SUBJECT_ATTRIBUTES,
      transaction,
    });
    return new Map(rows.map((r) => [r.subject_id, r]));
  },

  bulkCreateClassSubjects(rows: MstClassSubjectCreationAttributes[], transaction: Transaction) {
    return MstClassSubject.bulkCreate(rows, { transaction });
  },

  deleteClassSubjects(ids: number[], transaction: Transaction) {
    return MstClassSubject.destroy({ where: { class_subject_id: ids }, transaction });
  },

  /** Papers (not cancelled, in exams not cancelled) of a class for these subjects in a year. */
  activePapersForSubjects(academicYearId: number, classId: number, subjectIds: number[], transaction?: Transaction) {
    if (subjectIds.length === 0) return Promise.resolve([] as TrnExamSchedule[]);
    return TrnExamSchedule.findAll({
      where: { class_id: classId, subject_id: subjectIds, status: { [Op.ne]: 'Cancelled' } },
      include: [
        {
          model: TrnExam,
          as: 'exam',
          attributes: ['exam_id', 'exam_name'],
          where: { academic_year_id: academicYearId, status: { [Op.ne]: 'Cancelled' } },
          required: true,
        },
      ],
      transaction,
    });
  },

  // ---------------------------------------------------------------- exams

  /** The exam, only if it belongs to the school. Locks it when a transaction is given. */
  findExam(examId: number, schoolId: number, transaction?: Transaction): Promise<TrnExam | null> {
    return TrnExam.findOne({ where: { exam_id: examId, school_id: schoolId }, transaction, lock: lockOf(transaction) });
  },

  /** Exams of the school year with this name that aren't cancelled (optionally ignoring one). */
  findExamsNamed(schoolId: number, academicYearId: number, name: string, exceptId?: number, transaction?: Transaction) {
    return TrnExam.findAll({
      where: {
        school_id: schoolId,
        academic_year_id: academicYearId,
        exam_name: name,
        status: { [Op.ne]: 'Cancelled' },
        ...(exceptId ? { exam_id: { [Op.ne]: exceptId } } : {}),
      },
      transaction,
    });
  },

  createExam(data: TrnExamCreationAttributes, transaction: Transaction) {
    return TrnExam.create(data, { transaction });
  },

  /** Exams of a school year with their classes; one class / status when given. Newest start date last. */
  listExams(filter: { schoolId: number; academicYearId: number; classId?: number; status?: ExamStatus }) {
    return TrnExam.findAll({
      where: {
        school_id: filter.schoolId,
        academic_year_id: filter.academicYearId,
        ...(filter.status ? { status: filter.status } : {}),
        ...(filter.classId
          ? { exam_id: { [Op.in]: sequelize.literal(`(SELECT exam_id FROM trn_exam_classes WHERE class_id = ${Number(filter.classId)})`) } }
          : {}),
      },
      include: [
        {
          model: TrnExamClass,
          as: 'examClasses',
          include: [{ model: MstSchlClass, as: 'class', attributes: ['class_id', 'class_name', 'class_order'] }],
        },
      ],
      order: [
        ['start_date', 'ASC'],
        ['exam_id', 'ASC'],
      ],
    });
  },

  /** Classes of an exam, keyed by class id. */
  async examClasses(examId: number, transaction?: Transaction) {
    const rows = await TrnExamClass.findAll({
      where: { exam_id: examId },
      include: [{ model: MstSchlClass, as: 'class', attributes: ['class_id', 'class_name', 'class_order'] }],
      transaction,
    });
    return new Map(rows.map((r) => [r.class_id, r]));
  },

  bulkCreateExamClasses(rows: Array<{ school_id: number; exam_id: number; class_id: number; created_by: number }>, transaction: Transaction) {
    return TrnExamClass.bulkCreate(rows, { transaction });
  },

  deleteExamClasses(examClassIds: number[], transaction: Transaction) {
    return TrnExamClass.destroy({ where: { exam_class_id: examClassIds }, transaction });
  },

  /** Non-cancelled papers per exam and class: Map "examId:classId" -> count. */
  async paperCounts(examIds: number[]): Promise<Map<string, number>> {
    if (examIds.length === 0) return new Map();
    const rows = await sequelize.query<{ exam_id: number; class_id: number; n: number }>(
      `SELECT exam_id, class_id, COUNT(*) AS n FROM trn_exam_schedule
        WHERE exam_id IN (:examIds) AND status <> 'Cancelled' GROUP BY exam_id, class_id`,
      { replacements: { examIds }, type: QueryTypes.SELECT },
    );
    return new Map(rows.map((r) => [`${r.exam_id}:${r.class_id}`, Number(r.n)]));
  },

  // ------------------------------------------------------------- schedule

  /** All papers of one exam class (any status), with subject names. Locks them when a transaction is given. */
  papersOfExamClass(examClassId: number, transaction?: Transaction): Promise<TrnExamSchedule[]> {
    return TrnExamSchedule.findAll({
      where: { exam_class_id: examClassId },
      include: [{ model: MstSchoolSubject, as: 'subject', attributes: SUBJECT_ATTRIBUTES }],
      order: [
        ['exam_date', 'ASC'],
        ['start_time', 'ASC'],
      ],
      transaction,
      lock: transaction ? { level: transaction.LOCK.UPDATE, of: TrnExamSchedule } : undefined,
    });
  },

  /**
   * Papers of a class on these dates, across all exams, that will be held (paper and exam not cancelled).
   * For clash checks. Uses idx_trn_exam_schedule_class_date.
   */
  classPapersOnDates(schoolId: number, classId: number, dates: string[], transaction?: Transaction) {
    if (dates.length === 0) return Promise.resolve([] as TrnExamSchedule[]);
    return TrnExamSchedule.findAll({
      where: { school_id: schoolId, class_id: classId, exam_date: [...new Set(dates)], status: { [Op.ne]: 'Cancelled' } },
      include: [
        { model: TrnExam, as: 'exam', attributes: ['exam_id', 'exam_name'], where: { status: { [Op.ne]: 'Cancelled' } }, required: true },
        { model: MstSchoolSubject, as: 'subject', attributes: SUBJECT_ATTRIBUTES },
      ],
      transaction,
    });
  },

  /** Papers of an exam (one class when given), with subject / class names and their changes. */
  papersOfExam(examId: number, classId?: number, includeCancelled = true): Promise<TrnExamSchedule[]> {
    return TrnExamSchedule.findAll({
      where: {
        exam_id: examId,
        ...(classId ? { class_id: classId } : {}),
        ...(includeCancelled ? {} : { status: { [Op.ne]: 'Cancelled' } }),
      },
      include: [
        { model: MstSchoolSubject, as: 'subject', attributes: SUBJECT_ATTRIBUTES },
        { model: MstSchlClass, as: 'class', attributes: ['class_id', 'class_name', 'class_order'] },
        { model: TrnExamScheduleChange, as: 'changes', required: false },
      ],
      order: [
        [{ model: MstSchlClass, as: 'class' }, 'class_order', 'ASC'],
        ['exam_date', 'ASC'],
        ['start_time', 'ASC'],
        [{ model: TrnExamScheduleChange, as: 'changes' }, 'changed_on', 'ASC'],
      ],
    });
  },

  /** The paper, only if it belongs to the school. Locks it when a transaction is given. */
  findPaper(scheduleId: number, schoolId: number, transaction?: Transaction) {
    return TrnExamSchedule.findOne({
      where: { schedule_id: scheduleId, school_id: schoolId },
      include: [{ model: MstSchoolSubject, as: 'subject', attributes: SUBJECT_ATTRIBUTES }],
      transaction,
      lock: transaction ? { level: transaction.LOCK.UPDATE, of: TrnExamSchedule } : undefined,
    });
  },

  bulkCreatePapers(rows: TrnExamScheduleCreationAttributes[], transaction: Transaction) {
    return TrnExamSchedule.bulkCreate(rows, { transaction });
  },

  createChange(data: TrnExamScheduleChangeCreationAttributes, transaction: Transaction) {
    return TrnExamScheduleChange.create(data, { transaction });
  },

  /** Draft clean-up: removes papers and their change rows. */
  async deletePapers(scheduleIds: number[], transaction: Transaction): Promise<void> {
    if (scheduleIds.length === 0) return;
    await TrnExamScheduleChange.destroy({ where: { schedule_id: scheduleIds }, transaction });
    await TrnExamSchedule.destroy({ where: { schedule_id: scheduleIds }, transaction });
  },

  // ---------------------------------------------------------- family view

  /** Published exams that a class sits in a year, with that class's exam_class row. */
  publishedExamsOfClass(schoolId: number, academicYearId: number, classId: number) {
    return TrnExamClass.findAll({
      where: { school_id: schoolId, class_id: classId },
      include: [
        {
          model: TrnExam,
          as: 'exam',
          required: true,
          where: { academic_year_id: academicYearId, status: 'Published' },
        },
      ],
      order: [[{ model: TrnExam, as: 'exam' }, 'start_date', 'ASC']],
    });
  },

  /**
   * Parents of students studying in these classes in the year (active students only), one entry per parent with
   * their children in those classes. Used for exam emails.
   */
  async parentsOfClasses(schoolId: number, academicYearId: number, classIds: number[]): Promise<ParentRecipient[]> {
    if (classIds.length === 0) return [];
    const rows = await sequelize.query<{
      parent_id: number;
      emailid: string;
      father_name: string;
      student_id: number;
      first_name: string;
      class_id: number;
    }>(
      `SELECT p.parent_id, p.emailid, p.father_name, s.id AS student_id, s.first_name, t.class_id
         FROM trn_student_class t
         JOIN mst_student s ON s.id = t.student_id AND s.status = 'Active'
         JOIN mst_parent p ON p.parent_id = s.parent_id
        WHERE t.school_id = :schoolId AND t.academic_year_id = :academicYearId
          AND t.class_id IN (:classIds) AND t.status = 'Studying'
        ORDER BY p.parent_id, s.first_name`,
      { replacements: { schoolId, academicYearId, classIds }, type: QueryTypes.SELECT },
    );
    const byParent = new Map<number, ParentRecipient>();
    for (const r of rows) {
      const entry = byParent.get(r.parent_id) ?? { parent_id: r.parent_id, emailid: r.emailid, father_name: r.father_name, children: [] };
      entry.children.push({ student_id: r.student_id, first_name: r.first_name, class_id: r.class_id });
      byParent.set(r.parent_id, entry);
    }
    return [...byParent.values()];
  },
};
