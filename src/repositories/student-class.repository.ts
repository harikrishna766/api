import { QueryTypes, Transaction, WhereOptions } from 'sequelize';
import {
  sequelize,
  MstAcademicYear,
  MstSchlClass,
  MstSchlClassSection,
  MstStudent,
  SectionChangeReason,
  StudentClassStatus,
  TrnStudentClass,
  TrnStudentClassAttributes,
  TrnStudentClassCreationAttributes,
  TrnStudentSectionChange,
  TrnStudentSectionChangeAttributes,
  TrnStudentSectionChangeCreationAttributes,
} from '../models';

/** One class, or one section of it (`sectionId` null = the class has no sections / the section-less part). */
export interface ClassSlot {
  schoolId: number;
  academicYearId: number;
  classId: number;
  sectionId: number | null;
}

const slotWhere = (slot: ClassSlot): WhereOptions<TrnStudentClassAttributes> => ({
  school_id: slot.schoolId,
  academic_year_id: slot.academicYearId,
  class_id: slot.classId,
  section_id: slot.sectionId,
});

const STUDENT_LIST_ATTRIBUTES = ['id', 'st_registration_no', 'first_name', 'gender', 'st_dob', 'admission_date', 'status'];

export const studentClassRepository = {
  /** The student's row for a year. Locks it when a transaction is given. */
  findByStudentYear(studentId: number, academicYearId: number, transaction?: Transaction) {
    return TrnStudentClass.findOne({
      where: { student_id: studentId, academic_year_id: academicYearId },
      transaction,
      lock: transaction ? transaction.LOCK.UPDATE : undefined,
    });
  },

  /** Rows of these students for a year (any status), keyed by student id. */
  async findByStudentsYear(studentIds: number[], academicYearId: number, transaction?: Transaction) {
    if (studentIds.length === 0) return new Map<number, TrnStudentClass>();
    const rows = await TrnStudentClass.findAll({
      where: { student_id: studentIds, academic_year_id: academicYearId },
      transaction,
      lock: transaction ? transaction.LOCK.UPDATE : undefined,
    });
    return new Map(rows.map((row) => [row.student_id, row]));
  },

  /** Highest roll number used in the class / section this year (any status: numbers of students who left aren't reused). */
  async maxRoll(slot: ClassSlot, transaction?: Transaction): Promise<number> {
    const max = await TrnStudentClass.max<number | null, TrnStudentClass>('roll_no', {
      where: slotWhere(slot),
      transaction,
    });
    return Number(max ?? 0);
  },

  /** The row holding `rollNo` in the class / section this year, if any. Locks it. */
  findByRoll(slot: ClassSlot, rollNo: number, transaction: Transaction) {
    return TrnStudentClass.findOne({
      where: { ...slotWhere(slot), roll_no: rollNo },
      include: [{ model: MstStudent, as: 'student', attributes: ['id', 'st_registration_no', 'first_name'] }],
      transaction,
      lock: { level: transaction.LOCK.UPDATE, of: TrnStudentClass },
    });
  },

  /** Students studying in the section this year (for max_strength). */
  countStudyingInSection(academicYearId: number, sectionId: number, transaction?: Transaction): Promise<number> {
    return TrnStudentClass.count({
      where: { academic_year_id: academicYearId, section_id: sectionId, status: 'Studying' },
      transaction,
    });
  },

  /** Studying students in a class (any year), used before a class is deleted. */
  countStudyingInClass(classId: number, transaction?: Transaction): Promise<number> {
    return TrnStudentClass.count({ where: { class_id: classId, status: 'Studying' }, transaction });
  },

  /** Studying students in a section (any year), used before a section is deleted. */
  countStudyingInSectionAnyYear(sectionId: number, transaction?: Transaction): Promise<number> {
    return TrnStudentClass.count({ where: { section_id: sectionId, status: 'Studying' }, transaction });
  },

  /**
   * Class / section list for a year with the students' names. `sectionId` undefined = the whole class.
   * Uses idx_trn_student_class_list; at most one class of one school is read.
   */
  listClass(
    filter: { schoolId: number; academicYearId: number; classId: number; sectionId?: number; status?: StudentClassStatus },
  ): Promise<TrnStudentClass[]> {
    return TrnStudentClass.findAll({
      where: {
        school_id: filter.schoolId,
        academic_year_id: filter.academicYearId,
        class_id: filter.classId,
        ...(filter.sectionId !== undefined ? { section_id: filter.sectionId } : {}),
        ...(filter.status ? { status: filter.status } : {}),
      },
      attributes: ['id', 'student_id', 'class_id', 'section_id', 'roll_no', 'status'],
      include: [
        { model: MstStudent, as: 'student', attributes: STUDENT_LIST_ATTRIBUTES, required: true },
        { model: MstSchlClassSection, as: 'section', attributes: ['section_id', 'section_name'], required: false },
      ],
      order: [
        ['section_id', 'ASC'],
        [sequelize.literal('`TrnStudentClass`.`roll_no` IS NULL'), 'ASC'],
        ['roll_no', 'ASC'],
        [{ model: MstStudent, as: 'student' }, 'first_name', 'ASC'],
      ],
    });
  },

  /** Rows of one class / section with what roll-number ordering needs. Locks the rows. */
  listSlotForRolls(slot: ClassSlot, transaction: Transaction): Promise<TrnStudentClass[]> {
    return TrnStudentClass.findAll({
      where: slotWhere(slot),
      include: [{ model: MstStudent, as: 'student', attributes: STUDENT_LIST_ATTRIBUTES, required: true }],
      transaction,
      lock: { level: transaction.LOCK.UPDATE, of: TrnStudentClass },
    });
  },

  /** Studying rows of a class (optionally one section) in a year. Locks them. */
  listStudying(
    schoolId: number,
    academicYearId: number,
    classId: number,
    sectionId: number | undefined,
    transaction: Transaction,
  ): Promise<TrnStudentClass[]> {
    return TrnStudentClass.findAll({
      where: {
        school_id: schoolId,
        academic_year_id: academicYearId,
        class_id: classId,
        status: 'Studying',
        ...(sectionId !== undefined ? { section_id: sectionId } : {}),
      },
      include: [{ model: MstSchlClassSection, as: 'section', attributes: ['section_id', 'section_name'], required: false }],
      transaction,
      lock: { level: transaction.LOCK.UPDATE, of: TrnStudentClass },
    });
  },

  /** Every year of the student, latest first, with year / class / section names. */
  historyOfStudent(studentId: number): Promise<TrnStudentClass[]> {
    return TrnStudentClass.findAll({
      where: { student_id: studentId },
      include: [
        { model: MstAcademicYear, as: 'academicYear', attributes: ['academic_year_id', 'year_name', 'start_date', 'end_date'] },
        { model: MstSchlClass, as: 'class', attributes: ['class_id', 'class_name'] },
        { model: MstSchlClassSection, as: 'section', attributes: ['section_id', 'section_name'], required: false },
      ],
      order: [[{ model: MstAcademicYear, as: 'academicYear' }, 'start_date', 'DESC']],
    });
  },

  create(data: TrnStudentClassCreationAttributes, transaction: Transaction): Promise<TrnStudentClass> {
    return TrnStudentClass.create(data, { transaction });
  },

  bulkCreate(rows: TrnStudentClassCreationAttributes[], transaction: Transaction): Promise<TrnStudentClass[]> {
    return TrnStudentClass.bulkCreate(rows, { transaction });
  },

  /**
   * Sets roll numbers in one statement per call. Clears the given rows first so numbers can be shuffled between
   * them without hitting the unique index halfway through.
   */
  async setRolls(rolls: Array<{ id: number; roll_no: number | null }>, actorId: number, transaction: Transaction) {
    if (rolls.length === 0) return;
    const ids = rolls.map((r) => r.id);
    await TrnStudentClass.update({ roll_no: null, updated_by: actorId }, { where: { id: ids }, transaction });
    const numbered = rolls.filter((r) => r.roll_no !== null);
    if (numbered.length === 0) return;
    await sequelize.query(
      `UPDATE trn_student_class
          SET roll_no = CASE id ${numbered.map(() => 'WHEN ? THEN ?').join(' ')} END
        WHERE id IN (${numbered.map(() => '?').join(', ')})`,
      {
        replacements: [...numbered.flatMap((r) => [r.id, r.roll_no]), ...numbered.map((r) => r.id)],
        transaction,
      },
    );
  },

  /**
   * Copies each student's class / section in the school's current year onto mst_student.current_class_id /
   * current_section_id (NULL when not placed). One statement; `studentIds` limits it to those students.
   */
  async syncCurrent(schoolId: number, studentIds: number[] | null, transaction?: Transaction): Promise<void> {
    if (studentIds && studentIds.length === 0) return;
    await sequelize.query(
      `UPDATE mst_student s
         LEFT JOIN mst_academic_years y
                ON y.school_id = s.school_id AND y.is_current = 1 AND y.status = 'Active'
         LEFT JOIN trn_student_class t
                ON t.student_id = s.id AND t.academic_year_id = y.academic_year_id
          SET s.current_class_id = t.class_id, s.current_section_id = t.section_id
        WHERE s.school_id = :schoolId${studentIds ? ' AND s.id IN (:studentIds)' : ''}`,
      { replacements: { schoolId, studentIds: studentIds ?? [] }, type: QueryTypes.UPDATE, transaction },
    );
  },

  // ---------------------------------------------------------- section changes

  createSectionChange(
    data: TrnStudentSectionChangeCreationAttributes,
    transaction: Transaction,
  ): Promise<TrnStudentSectionChange> {
    return TrnStudentSectionChange.create(data, { transaction });
  },

  /** Moves of one student, newest first; one year when given. */
  sectionChangesOfStudent(studentId: number, academicYearId?: number): Promise<TrnStudentSectionChange[]> {
    return TrnStudentSectionChange.findAll({
      where: { student_id: studentId, ...(academicYearId ? { academic_year_id: academicYearId } : {}) },
      include: sectionChangeIncludes(false),
      order: [['changed_on', 'DESC'], ['change_id', 'DESC']],
    });
  },

  /** One page of a school's moves in a year, newest first. */
  sectionChangesPage(filter: {
    schoolId: number;
    academicYearId: number;
    classId?: number;
    reasonCode?: SectionChangeReason;
    page: number;
    limit: number;
  }): Promise<{ rows: TrnStudentSectionChange[]; count: number }> {
    const where: WhereOptions<TrnStudentSectionChangeAttributes> = {
      school_id: filter.schoolId,
      academic_year_id: filter.academicYearId,
      ...(filter.classId ? { class_id: filter.classId } : {}),
      ...(filter.reasonCode ? { reason_code: filter.reasonCode } : {}),
    };
    return TrnStudentSectionChange.findAndCountAll({
      where,
      include: sectionChangeIncludes(true),
      order: [['changed_on', 'DESC'], ['change_id', 'DESC']],
      limit: filter.limit,
      offset: (filter.page - 1) * filter.limit,
      distinct: true,
    });
  },
};

const sectionChangeIncludes = (withStudent: boolean) => [
  { model: MstAcademicYear, as: 'academicYear', attributes: ['academic_year_id', 'year_name'] },
  { model: MstSchlClass, as: 'class', attributes: ['class_id', 'class_name'] },
  { model: MstSchlClassSection, as: 'fromSection', attributes: ['section_id', 'section_name'] },
  { model: MstSchlClassSection, as: 'toSection', attributes: ['section_id', 'section_name'] },
  ...(withStudent ? [{ model: MstStudent, as: 'student', attributes: ['id', 'st_registration_no', 'first_name'] }] : []),
];

