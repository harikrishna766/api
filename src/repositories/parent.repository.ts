import { Op, Transaction } from 'sequelize';
import { MstParent, MstParentAttributes, MstParentCreationAttributes, MstStudent } from '../models';

export const parentRepository = {
  /**
   * Families in this school whose father's Aadhaar OR mother's Aadhaar matches. Normally 0 or 1 rows; 2 means the
   * two numbers belong to different families. Locks the rows when a transaction is given.
   */
  findByParentAadhaar(
    schoolId: number,
    fatherAadharNo: string,
    motherAadharNo: string,
    transaction?: Transaction,
  ): Promise<MstParent[]> {
    return MstParent.findAll({
      where: {
        school_id: schoolId,
        [Op.or]: [{ father_aadhar_no: fatherAadharNo }, { mother_aadhar_no: motherAadharNo }],
      },
      transaction,
      lock: transaction ? transaction.LOCK.UPDATE : undefined,
    });
  },

  /** Families in this school with this Aadhaar number as father's or mother's. */
  findByAadhaar(schoolId: number, aadharNo: string): Promise<MstParent[]> {
    return MstParent.findAll({
      where: { school_id: schoolId, [Op.or]: [{ father_aadhar_no: aadharNo }, { mother_aadhar_no: aadharNo }] },
      order: [['parent_id', 'ASC']],
    });
  },

  /** Locks the row when a transaction is given. */
  findById(parentId: number, transaction?: Transaction): Promise<MstParent | null> {
    return MstParent.findByPk(parentId, { transaction, lock: transaction ? transaction.LOCK.UPDATE : undefined });
  },

  /** Is this father's / mother's Aadhaar number used by another family (not `exceptParentId`) of the same school? */
  async aadhaarUsedByOther(
    column: 'father_aadhar_no' | 'mother_aadhar_no',
    schoolId: number,
    aadharNo: string,
    exceptParentId: number,
    transaction?: Transaction,
  ): Promise<boolean> {
    const count = await MstParent.count({
      where: { school_id: schoolId, [column]: aadharNo, parent_id: { [Op.ne]: exceptParentId } },
      transaction,
    });
    return count > 0;
  },

  /** Number of this parent's students, other than `exceptStudentId`, that are still Active. */
  countOtherActiveStudents(parentId: number, exceptStudentId: number, transaction?: Transaction): Promise<number> {
    return MstStudent.count({
      where: { parent_id: parentId, status: 'Active', id: { [Op.ne]: exceptStudentId } },
      transaction,
    });
  },

  /** Re-read after insert so DB-generated values (created_on / updated_on) are real dates, not the SQL default. */
  async create(data: MstParentCreationAttributes, transaction?: Transaction): Promise<MstParent> {
    const parent = await MstParent.create(data, { transaction });
    return parent.reload({ transaction });
  },

  async update(
    parentId: number,
    changes: Partial<Omit<MstParentAttributes, 'parent_id' | 'school_id' | 'user_id'>>,
    transaction?: Transaction,
  ): Promise<void> {
    if (Object.keys(changes).length === 0) return;
    await MstParent.update(changes, { where: { parent_id: parentId }, transaction });
  },
};
