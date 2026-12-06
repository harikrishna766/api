/**
 * Per-school master tables: departments, teacher roles and subjects.
 * Each name (and subject code) is unique within a school; the unique indexes below enforce it in the database,
 * case-insensitively under the default utf8mb4_unicode_ci collation ("Maths" and "maths" are the same record).
 */
import { DataTypes, Model, Optional, Sequelize } from 'sequelize';

/** A = Active, I = Inactive. */
export const MST_MASTER_STATUSES = ['A', 'I'] as const;
export type MstMasterStatus = (typeof MST_MASTER_STATUSES)[number];

/** Columns every master table has. */
interface AuditAttributes {
  school_id: number;
  status: MstMasterStatus;
  created_on: Date;
  modified_on: Date;
  /** mst_users.id of who created / last changed the row. */
  created_by: number;
  updated_by: number | null;
}

type AuditOptional = 'status' | 'created_on' | 'modified_on' | 'updated_by';

const schoolIdColumn = () => ({
  school_id: {
    type: DataTypes.INTEGER,
    allowNull: false,
    references: { model: 'mst_schools', key: 'school_id' },
    onUpdate: 'CASCADE' as const,
    onDelete: 'RESTRICT' as const,
  },
});

const auditColumns = () => ({
  status: { type: DataTypes.ENUM(...MST_MASTER_STATUSES), allowNull: false, defaultValue: 'A' },
  created_on: { type: DataTypes.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
  modified_on: { type: DataTypes.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
  created_by: { type: DataTypes.INTEGER, allowNull: false },
  updated_by: { type: DataTypes.INTEGER, allowNull: true, defaultValue: null },
});

const tableOptions = (sequelize: Sequelize, modelName: string, tableName: string) => ({
  sequelize,
  modelName,
  tableName,
  freezeTableName: true,
  timestamps: true,
  createdAt: 'created_on',
  updatedAt: 'modified_on',
});

const id = () => ({ type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false });

// ------------------------------------------------------------ mst_departments

export interface MstDepartmentAttributes extends AuditAttributes {
  department_id: number;
  department_name: string;
}
export type MstDepartmentCreationAttributes = Optional<MstDepartmentAttributes, 'department_id' | AuditOptional>;

export class MstDepartment
  extends Model<MstDepartmentAttributes, MstDepartmentCreationAttributes>
  implements MstDepartmentAttributes
{
  declare department_id: number;
  declare school_id: number;
  declare department_name: string;
  declare status: MstMasterStatus;
  declare created_on: Date;
  declare modified_on: Date;
  declare created_by: number;
  declare updated_by: number | null;

  static initModel(sequelize: Sequelize): typeof MstDepartment {
    MstDepartment.init(
      {
        department_id: id(),
        ...schoolIdColumn(),
        department_name: { type: DataTypes.STRING(100), allowNull: false },
        ...auditColumns(),
      },
      {
        ...tableOptions(sequelize, 'MstDepartment', 'mst_departments'),
        indexes: [{ name: 'uq_mst_departments_school_name', unique: true, fields: ['school_id', 'department_name'] }],
      },
    );
    return MstDepartment;
  }
}

// ---------------------------------------------------------- mst_teacher_roles

export interface MstTeacherRoleAttributes extends AuditAttributes {
  teacher_role_id: number;
  teacher_role_name: string;
}
export type MstTeacherRoleCreationAttributes = Optional<MstTeacherRoleAttributes, 'teacher_role_id' | AuditOptional>;

export class MstTeacherRole
  extends Model<MstTeacherRoleAttributes, MstTeacherRoleCreationAttributes>
  implements MstTeacherRoleAttributes
{
  declare teacher_role_id: number;
  declare school_id: number;
  declare teacher_role_name: string;
  declare status: MstMasterStatus;
  declare created_on: Date;
  declare modified_on: Date;
  declare created_by: number;
  declare updated_by: number | null;

  static initModel(sequelize: Sequelize): typeof MstTeacherRole {
    MstTeacherRole.init(
      {
        teacher_role_id: id(),
        ...schoolIdColumn(),
        teacher_role_name: { type: DataTypes.STRING(100), allowNull: false },
        ...auditColumns(),
      },
      {
        ...tableOptions(sequelize, 'MstTeacherRole', 'mst_teacher_roles'),
        indexes: [{ name: 'uq_mst_teacher_roles_school_name', unique: true, fields: ['school_id', 'teacher_role_name'] }],
      },
    );
    return MstTeacherRole;
  }
}

// ------------------------------------------------------- mst_school_subjects

export interface MstSchoolSubjectAttributes extends AuditAttributes {
  subject_id: number;
  subject_name: string;
  subject_code: string;
}
export type MstSchoolSubjectCreationAttributes = Optional<MstSchoolSubjectAttributes, 'subject_id' | AuditOptional>;

export class MstSchoolSubject
  extends Model<MstSchoolSubjectAttributes, MstSchoolSubjectCreationAttributes>
  implements MstSchoolSubjectAttributes
{
  declare subject_id: number;
  declare school_id: number;
  declare subject_name: string;
  declare subject_code: string;
  declare status: MstMasterStatus;
  declare created_on: Date;
  declare modified_on: Date;
  declare created_by: number;
  declare updated_by: number | null;

  static initModel(sequelize: Sequelize): typeof MstSchoolSubject {
    MstSchoolSubject.init(
      {
        subject_id: id(),
        ...schoolIdColumn(),
        subject_name: { type: DataTypes.STRING(100), allowNull: false },
        subject_code: { type: DataTypes.STRING(20), allowNull: false },
        ...auditColumns(),
      },
      {
        ...tableOptions(sequelize, 'MstSchoolSubject', 'mst_school_subjects'),
        indexes: [
          { name: 'uq_mst_school_subjects_school_name', unique: true, fields: ['school_id', 'subject_name'] },
          { name: 'uq_mst_school_subjects_school_code', unique: true, fields: ['school_id', 'subject_code'] },
        ],
      },
    );
    return MstSchoolSubject;
  }
}
