import { Model, ModelStatic, Op, WhereOptions } from 'sequelize';
import { sequelize } from '../config/database';
import type { MstMasterStatus } from '../models';

/** Any per-school master table (mst_departments, mst_teacher_roles, mst_school_subjects). */
export type MasterModel = ModelStatic<Model>;

export interface MasterListFilter {
  schoolId: number;
  page: number;
  limit: number;
  search?: string;
  status?: MstMasterStatus;
}

/** Makes % and _ in user input match literally inside LIKE. */
const escapeLike = (value: string): string => value.replace(/[\\%_]/g, (c) => `\\${c}`);

/** Generic queries, given the table's model and primary key column. */
export const createMasterRepository = (model: MasterModel, idField: string) => ({
  /**
   * A row of this school with `field` = `value` (case-insensitive under the table's collation),
   * other than `exceptId` when given.
   */
  findByField(schoolId: number, field: string, value: string, exceptId?: number): Promise<Model | null> {
    return model.findOne({
      where: {
        school_id: schoolId,
        [field]: value,
        ...(exceptId !== undefined ? { [idField]: { [Op.ne]: exceptId } } : {}),
      },
    });
  },

  /** Rows of this school whose `field` is any of `values` (case-insensitive under the table's collation). */
  findByFieldValues(schoolId: number, field: string, values: string[]): Promise<Model[]> {
    if (values.length === 0) return Promise.resolve([]);
    return model.findAll({ where: { school_id: schoolId, [field]: { [Op.in]: values } } });
  },

  /** One page of a school's rows, newest first. */
  findPageBySchool(filter: MasterListFilter, searchFields: readonly string[]) {
    const where: WhereOptions = {
      school_id: filter.schoolId,
      ...(filter.status ? { status: filter.status } : {}),
    };
    if (filter.search) {
      const like = { [Op.like]: `%${escapeLike(filter.search)}%` };
      Object.assign(where, { [Op.or]: searchFields.map((field) => ({ [field]: like })) });
    }
    return model.findAndCountAll({
      where,
      order: [
        ['created_on', 'DESC'],
        [idField, 'DESC'],
      ],
      limit: filter.limit,
      offset: (filter.page - 1) * filter.limit,
    });
  },

  findInSchool(id: number, schoolId: number): Promise<Model | null> {
    return model.findOne({ where: { [idField]: id, school_id: schoolId } });
  },

  create(data: Record<string, unknown>): Promise<Model> {
    return model.create(data);
  },

  /** Inserts every row in one transaction: all are saved or none. */
  bulkCreate(rows: Record<string, unknown>[]): Promise<Model[]> {
    return sequelize.transaction((transaction) => model.bulkCreate(rows, { transaction, validate: true }));
  },
});
