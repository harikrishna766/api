import { Op, QueryTypes, Transaction, WhereOptions } from 'sequelize';
import {
  sequelize,
  MstCity,
  MstDistrict,
  MstParent,
  MstSchlClass,
  MstSchlClassSection,
  MstState,
  MstStudent,
  MstStudentAttributes,
  MstStudentCreationAttributes,
  MstStudentStatus,
} from '../models';

export interface StudentListFilter {
  schoolId: number;
  schoolCode: string;
  page: number;
  limit: number;
  search?: string;
  /** Current class / section (mst_student.current_class_id / current_section_id). */
  classId?: number;
  sectionId?: number;
  status?: MstStudentStatus;
}

/** Makes % and _ in user input match literally inside LIKE. */
const escapeLike = (value: string): string => value.replace(/[\\%_]/g, (c) => `\\${c}`);

export const studentRepository = {
  async existsByAadhaar(
    schoolId: number,
    schoolCode: string,
    aadhaarNo: string,
    transaction?: Transaction,
  ): Promise<boolean> {
    const count = await MstStudent.count({
      where: { school_id: schoolId, school_code: schoolCode, st_addhar_no: aadhaarNo },
      transaction,
    });
    return count > 0;
  },

  /**
   * Highest sequence number used in this school's registration numbers ("<prefix>0007" -> 7), 0 if none.
   * Call inside a transaction that has locked the school row, so two saves can't get the same number.
   */
  async maxRegistrationSequence(schoolId: number, prefix: string, transaction: Transaction): Promise<number> {
    const [row] = await sequelize.query<{ max_seq: number | string | null }>(
      `SELECT MAX(CAST(SUBSTRING(st_registration_no, :start) AS UNSIGNED)) AS max_seq
         FROM mst_student
        WHERE school_id = :schoolId
          AND st_registration_no LIKE :pattern
          AND SUBSTRING(st_registration_no, :start) REGEXP '^[0-9]+$'`,
      {
        replacements: { schoolId, start: prefix.length + 1, pattern: `${prefix}%` },
        type: QueryTypes.SELECT,
        transaction,
      },
    );
    return Number(row?.max_seq ?? 0);
  },

  /** One page of a school's students, newest first, with parent details and state / district / city names. */
  findPageBySchool(filter: StudentListFilter): Promise<{ rows: MstStudent[]; count: number }> {
    const where: WhereOptions<MstStudentAttributes> = {
      school_id: filter.schoolId,
      school_code: filter.schoolCode,
      ...(filter.classId ? { current_class_id: filter.classId } : {}),
      ...(filter.sectionId ? { current_section_id: filter.sectionId } : {}),
      ...(filter.status ? { status: filter.status } : {}),
    };
    if (filter.search) {
      const like = { [Op.like]: `%${escapeLike(filter.search)}%` };
      Object.assign(where, {
        [Op.or]: [
          { first_name: like },
          { '$parent.father_name$': like },
          { '$parent.mother_name$': like },
          { st_registration_no: like },
          { '$parent.father_ph_no$': like },
        ],
      });
    }

    return MstStudent.findAndCountAll({
      where,
      include: [
        { model: MstParent, as: 'parent' },
        { model: MstState, as: 'state', attributes: ['state_name'] },
        { model: MstDistrict, as: 'district', attributes: ['district_name'] },
        { model: MstCity, as: 'city', attributes: ['city_name'] },
        { model: MstSchlClass, as: 'currentClass', attributes: ['class_id', 'class_name'] },
        { model: MstSchlClassSection, as: 'currentSection', attributes: ['section_id', 'section_name'] },
      ],
      order: [
        ['created_on', 'DESC'],
        ['id', 'DESC'],
      ],
      limit: filter.limit,
      offset: (filter.page - 1) * filter.limit,
      distinct: true,
    });
  },

  /** The student, only if it belongs to the given school. Locks the row when a transaction is given. */
  findInSchool(id: number, schoolId: number, schoolCode: string, transaction?: Transaction): Promise<MstStudent | null> {
    return MstStudent.findOne({
      where: { id, school_id: schoolId, school_code: schoolCode },
      transaction,
      lock: transaction ? transaction.LOCK.UPDATE : undefined,
    });
  },

  /** These students of the school, keyed by id (missing ids are simply absent). Locks them when a transaction is given. */
  async findManyInSchool(ids: number[], schoolId: number, schoolCode: string, transaction?: Transaction) {
    if (ids.length === 0) return new Map<number, MstStudent>();
    const rows = await MstStudent.findAll({
      where: { id: ids, school_id: schoolId, school_code: schoolCode },
      transaction,
      lock: transaction ? transaction.LOCK.UPDATE : undefined,
    });
    return new Map(rows.map((row) => [row.id, row]));
  },

  /** Is the Aadhaar number used by another student (not `exceptId`) of the same school? */
  async aadhaarUsedByOther(
    schoolId: number,
    schoolCode: string,
    aadhaarNo: string,
    exceptId: number,
    transaction?: Transaction,
  ): Promise<boolean> {
    const count = await MstStudent.count({
      where: { school_id: schoolId, school_code: schoolCode, st_addhar_no: aadhaarNo, id: { [Op.ne]: exceptId } },
      transaction,
    });
    return count > 0;
  },

  /** Registration numbers of all students of this parent (siblings). */
  async registrationNosOfParent(parentId: number, transaction?: Transaction): Promise<string[]> {
    const rows = await MstStudent.findAll({ where: { parent_id: parentId }, attributes: ['st_registration_no'], transaction });
    return rows.map((row) => row.st_registration_no);
  },

  /** Which of these Aadhaar numbers already belong to a student of the school. */
  async existingAadhaars(schoolId: number, schoolCode: string, aadhaarNos: string[]): Promise<Set<string>> {
    if (aadhaarNos.length === 0) return new Set();
    const rows = await MstStudent.findAll({
      where: { school_id: schoolId, school_code: schoolCode, st_addhar_no: aadhaarNos },
      attributes: ['st_addhar_no'],
    });
    return new Set(rows.map((row) => row.st_addhar_no));
  },

  /** Locks the row when a transaction is given. */
  findById(id: number, transaction?: Transaction): Promise<MstStudent | null> {
    return MstStudent.findByPk(id, { transaction, lock: transaction ? transaction.LOCK.UPDATE : undefined });
  },

  create(data: MstStudentCreationAttributes, transaction?: Transaction): Promise<MstStudent> {
    return MstStudent.create(data, { transaction });
  },
};
