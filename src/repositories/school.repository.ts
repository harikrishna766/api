import { Op, Transaction, WhereOptions } from 'sequelize';
import { MstCity, MstDistrict, MstSchool, MstSchoolAttributes, MstSchoolCreationAttributes, MstSchoolStatus, MstState } from '../models';

export interface SchoolListFilter {
  page: number;
  limit: number;
  search?: string;
  status?: MstSchoolStatus;
}

/** Makes % and _ in user input match literally inside LIKE. */
const escapeLike = (value: string): string => value.replace(/[\\%_]/g, (c) => `\\${c}`);

export const schoolRepository = {
  /** One page of schools, newest first, with state / district / city names. For the super admin only. */
  findPage(filter: SchoolListFilter): Promise<{ rows: MstSchool[]; count: number }> {
    const where: WhereOptions<MstSchoolAttributes> = {
      ...(filter.status ? { status: filter.status } : {}),
    };
    if (filter.search) {
      const like = { [Op.like]: `%${escapeLike(filter.search)}%` };
      Object.assign(where, {
        [Op.or]: [{ school_name: like }, { school_code: like }, { school_emailid: like }, { founder_name: like }],
      });
    }
    return MstSchool.findAndCountAll({
      where,
      include: [
        { model: MstState, as: 'state', attributes: ['state_name'] },
        { model: MstDistrict, as: 'district', attributes: ['district_name'] },
        { model: MstCity, as: 'city', attributes: ['city_name'] },
      ],
      order: [['created_on', 'DESC'], ['school_id', 'DESC']],
      limit: filter.limit,
      offset: (filter.page - 1) * filter.limit,
      distinct: true,
    });
  },

  async existsByCode(schoolCode: string, transaction?: Transaction): Promise<boolean> {
    const count = await MstSchool.count({ where: { school_code: schoolCode }, transaction });
    return count > 0;
  },

  /** All school codes that start with `prefix` (prefix must be A-Z only). */
  async findCodesStartingWith(prefix: string, transaction?: Transaction): Promise<string[]> {
    const rows = await MstSchool.findAll({
      attributes: ['school_code'],
      where: { school_code: { [Op.like]: `${prefix}%` } },
      transaction,
      lock: transaction ? transaction.LOCK.UPDATE : undefined,
    });
    return rows.map((row) => row.school_code);
  },

  findById(schoolId: number, transaction?: Transaction): Promise<MstSchool | null> {
    return MstSchool.findByPk(schoolId, {
      attributes: ['school_id', 'school_code', 'school_name', 'status'],
      transaction,
    });
  },

  /** One school with state / district / city names (all columns). */
  findDetailById(schoolId: number): Promise<MstSchool | null> {
    return MstSchool.findByPk(schoolId, {
      include: [
        { model: MstState, as: 'state', attributes: ['state_name'] },
        { model: MstDistrict, as: 'district', attributes: ['district_name'] },
        { model: MstCity, as: 'city', attributes: ['city_name'] },
      ],
    });
  },

  /** The whole school row, locked until the transaction ends (for updates). */
  findFullForUpdate(schoolId: number, transaction: Transaction): Promise<MstSchool | null> {
    return MstSchool.findByPk(schoolId, { transaction, lock: transaction.LOCK.UPDATE });
  },

  /** Public branding fields of a school, by code (case-insensitive). */
  findBrandingByCode(schoolCode: string): Promise<MstSchool | null> {
    return MstSchool.findOne({
      where: { school_code: schoolCode },
      attributes: ['school_id', 'school_code', 'school_name', 'logo', 'banner_text_color', 'banner_background_color', 'status'],
    });
  },

  /** Locks the school row until the transaction ends (serialises per-school number generation). */
  findByIdForUpdate(schoolId: number, transaction: Transaction): Promise<MstSchool | null> {
    return MstSchool.findByPk(schoolId, {
      attributes: ['school_id', 'school_code', 'school_name', 'status'],
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
  },

  create(data: MstSchoolCreationAttributes, transaction?: Transaction): Promise<MstSchool> {
    return MstSchool.create(data, { transaction });
  },
};
