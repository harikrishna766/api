import { DataTypes, Model, Optional, Sequelize } from 'sequelize';

export const MST_ACADEMIC_YEAR_STATUSES = ['Active', 'InActive'] as const;
export type MstAcademicYearStatus = (typeof MST_ACADEMIC_YEAR_STATUSES)[number];

/**
 * A school year of one school, e.g. "2026-27" from 2026-04-01 to 2027-03-31. Each school has its own years
 * (schools start on different dates). Exactly one year per school is current (`is_current`): new admissions,
 * class lists and section moves use it unless another year is asked for.
 *
 * `npm run migrate` also adds a generated column `current_school_key` (= school_id when is_current, else NULL)
 * with a unique index, so the database itself refuses a second current year for a school.
 */
export interface MstAcademicYearAttributes {
  academic_year_id: number;
  school_id: number;
  year_name: string;
  /** YYYY-MM-DD */
  start_date: string;
  /** YYYY-MM-DD */
  end_date: string;
  is_current: boolean;
  status: MstAcademicYearStatus;
  created_on: Date;
  modified_on: Date;
  /** mst_users.id; 0 when created by `npm run migrate`. */
  created_at: number;
  modified_at: number | null;
}

export type MstAcademicYearCreationAttributes = Optional<
  MstAcademicYearAttributes,
  'academic_year_id' | 'is_current' | 'status' | 'created_on' | 'modified_on' | 'modified_at'
>;

export class MstAcademicYear
  extends Model<MstAcademicYearAttributes, MstAcademicYearCreationAttributes>
  implements MstAcademicYearAttributes
{
  declare academic_year_id: number;
  declare school_id: number;
  declare year_name: string;
  declare start_date: string;
  declare end_date: string;
  declare is_current: boolean;
  declare status: MstAcademicYearStatus;
  declare created_on: Date;
  declare modified_on: Date;
  declare created_at: number;
  declare modified_at: number | null;

  static initModel(sequelize: Sequelize): typeof MstAcademicYear {
    MstAcademicYear.init(
      {
        academic_year_id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
        school_id: {
          type: DataTypes.INTEGER,
          allowNull: false,
          references: { model: 'mst_schools', key: 'school_id' },
          // RESTRICT: MySQL doesn't allow CASCADE on a column a stored generated column (current_school_key) uses.
          onUpdate: 'RESTRICT',
          onDelete: 'RESTRICT',
        },
        year_name: { type: DataTypes.STRING(20), allowNull: false },
        start_date: { type: DataTypes.DATEONLY, allowNull: false },
        end_date: { type: DataTypes.DATEONLY, allowNull: false },
        is_current: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
        status: { type: DataTypes.ENUM(...MST_ACADEMIC_YEAR_STATUSES), allowNull: false, defaultValue: 'Active' },
        created_on: { type: DataTypes.DATE, allowNull: false },
        modified_on: { type: DataTypes.DATE, allowNull: false },
        created_at: { type: DataTypes.INTEGER, allowNull: false },
        modified_at: { type: DataTypes.INTEGER, allowNull: true, defaultValue: null },
      },
      {
        sequelize,
        modelName: 'MstAcademicYear',
        tableName: 'mst_academic_years',
        freezeTableName: true,
        timestamps: true,
        createdAt: 'created_on',
        updatedAt: 'modified_on',
        indexes: [
          { name: 'uq_mst_academic_years_school_name', unique: true, fields: ['school_id', 'year_name'] },
          { name: 'idx_mst_academic_years_school_current', fields: ['school_id', 'is_current'] },
        ],
      },
    );
    return MstAcademicYear;
  }
}
