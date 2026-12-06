import { Op, Transaction } from 'sequelize';
import { MstAcademicYear, MstAcademicYearCreationAttributes } from '../models';

export const academicYearRepository = {
  /** The school's current year (Active), null if none. */
  findCurrent(schoolId: number, transaction?: Transaction): Promise<MstAcademicYear | null> {
    return MstAcademicYear.findOne({ where: { school_id: schoolId, is_current: true, status: 'Active' }, transaction });
  },

  /** An Active year of this school. Locks the row when a transaction is given. */
  findInSchool(academicYearId: number, schoolId: number, transaction?: Transaction): Promise<MstAcademicYear | null> {
    return MstAcademicYear.findOne({
      where: { academic_year_id: academicYearId, school_id: schoolId, status: 'Active' },
      transaction,
      lock: transaction ? transaction.LOCK.UPDATE : undefined,
    });
  },

  /** Active years of the school, latest first. */
  list(schoolId: number): Promise<MstAcademicYear[]> {
    return MstAcademicYear.findAll({ where: { school_id: schoolId, status: 'Active' }, order: [['start_date', 'DESC']] });
  },

  /** Any year of the school (Active or not) with this name, optionally ignoring one. The name is unique per school. */
  findNamed(schoolId: number, yearName: string, exceptId?: number, transaction?: Transaction) {
    return MstAcademicYear.findOne({
      where: {
        school_id: schoolId,
        year_name: yearName,
        ...(exceptId ? { academic_year_id: { [Op.ne]: exceptId } } : {}),
      },
      transaction,
    });
  },

  /** Active years of the school whose dates overlap [start, end], optionally ignoring one. */
  findOverlapping(schoolId: number, start: string, end: string, exceptId?: number, transaction?: Transaction) {
    return MstAcademicYear.findAll({
      where: {
        school_id: schoolId,
        status: 'Active',
        start_date: { [Op.lte]: end },
        end_date: { [Op.gte]: start },
        ...(exceptId ? { academic_year_id: { [Op.ne]: exceptId } } : {}),
      },
      transaction,
    });
  },

  create(data: MstAcademicYearCreationAttributes, transaction: Transaction): Promise<MstAcademicYear> {
    return MstAcademicYear.create(data, { transaction });
  },

  /** Makes `academicYearId` the only current year of the school (clears the old one first: one current per school). */
  async setCurrent(schoolId: number, academicYearId: number, actorId: number, transaction: Transaction): Promise<void> {
    await MstAcademicYear.update(
      { is_current: false, modified_at: actorId },
      { where: { school_id: schoolId, is_current: true }, transaction },
    );
    await MstAcademicYear.update(
      { is_current: true, modified_at: actorId },
      { where: { school_id: schoolId, academic_year_id: academicYearId }, transaction },
    );
  },
};
