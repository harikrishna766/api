import { DataTypes, Model, Optional, Sequelize } from 'sequelize';

export const ROLE_NAMES = {
  SUPER_ADMIN: 'superAdmin',
  ADMIN: 'admin',
  PRINCIPAL: 'principal',
  TEACHER: 'teacher',
  PARENT: 'parent',
  CLASS_TEACHER: 'classTeacher',
  STUDENT: 'student',
  /** Fee collection and fee reports, no academic access. */
  ACCOUNTANT: 'accountant',
} as const;
export type RoleName = (typeof ROLE_NAMES)[keyof typeof ROLE_NAMES];

/** Seeded by `npm run migrate`, in this order. */
export const DEFAULT_ROLES: readonly RoleName[] = Object.values(ROLE_NAMES);

export const MST_ROLE_STATUSES = ['Active', 'InActive'] as const;
export type MstRoleStatus = (typeof MST_ROLE_STATUSES)[number];

export interface MstRoleAttributes {
  role_id: number;
  role_name: string;
  status: MstRoleStatus;
  created_on: Date;
  updated_on: Date;
}

export type MstRoleCreationAttributes = Optional<
  MstRoleAttributes,
  'role_id' | 'status' | 'created_on' | 'updated_on'
>;

export class MstRole extends Model<MstRoleAttributes, MstRoleCreationAttributes> implements MstRoleAttributes {
  declare role_id: number;
  declare role_name: string;
  declare status: MstRoleStatus;
  declare created_on: Date;
  declare updated_on: Date;

  static initModel(sequelize: Sequelize): typeof MstRole {
    MstRole.init(
      {
        role_id: {
          type: DataTypes.INTEGER,
          primaryKey: true,
          autoIncrement: true,
          allowNull: false,
        },
        role_name: {
          type: DataTypes.STRING(50),
          allowNull: false,
          unique: 'uq_mst_roles_role_name',
        },
        status: {
          type: DataTypes.ENUM(...MST_ROLE_STATUSES),
          allowNull: false,
          defaultValue: 'Active',
        },
        created_on: {
          type: DataTypes.DATE,
          allowNull: false,
          defaultValue: Sequelize.literal('CURRENT_TIMESTAMP'),
        },
        updated_on: {
          type: DataTypes.DATE,
          allowNull: false,
          defaultValue: Sequelize.literal('CURRENT_TIMESTAMP'),
        },
      },
      {
        sequelize,
        modelName: 'MstRole',
        tableName: 'mst_roles',
        freezeTableName: true,
        // Sequelize fills created_on / updated_on itself (also on bulk update).
        // The DB defaults below cover rows written outside the app.
        timestamps: true,
        createdAt: 'created_on',
        updatedAt: 'updated_on',
      },
    );
    return MstRole;
  }
}
