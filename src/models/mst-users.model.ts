import { DataTypes, Model, Optional, Sequelize } from 'sequelize';
import type { MstRole } from './mst-roles.model';
import type { MstSchool } from './mst-schools.model';

/** Allowed values for `mst_users.status`. */
export const MST_USER_STATUSES = ['Active', 'InActive', 'Hold'] as const;
export type MstUserStatus = (typeof MST_USER_STATUSES)[number];

/** Shape of a row in `mst_users`. */
export interface MstUserAttributes {
  id: number;
  user_id: string;
  password: string;
  name: string;
  emailid: string | null;
  isemailsent: boolean;
  /** true = user has changed their generated password. While false, only /auth/change-password is allowed. */
  ischangepassword: boolean;
  /** NULL only for platform-level users (superAdmin) that belong to no school. */
  school_id: number | null;
  role_id: number;
  status: MstUserStatus;
  created_on: Date;
  updated_on: Date;
  lastlogin: Date | null;
}

/** Attributes that may be omitted on create (DB generates / defaults them). */
export type MstUserCreationAttributes = Optional<
  MstUserAttributes,
  'id' | 'school_id' | 'emailid' | 'isemailsent' | 'ischangepassword' | 'status' | 'created_on' | 'updated_on' | 'lastlogin'
>;

export class MstUser
  extends Model<MstUserAttributes, MstUserCreationAttributes>
  implements MstUserAttributes
{
  declare id: number;
  declare user_id: string;
  declare password: string;
  declare name: string;
  declare emailid: string | null;
  declare isemailsent: boolean;
  declare ischangepassword: boolean;
  declare school_id: number | null;
  declare role_id: number;
  declare status: MstUserStatus;
  declare created_on: Date;
  declare updated_on: Date;
  declare lastlogin: Date | null;

  declare role?: MstRole;
  declare school?: MstSchool | null;

  static initModel(sequelize: Sequelize): typeof MstUser {
    MstUser.init(
      {
        id: {
          type: DataTypes.INTEGER,
          primaryKey: true,
          autoIncrement: true,
          allowNull: false,
        },
        user_id: {
          type: DataTypes.STRING(100),
          allowNull: false,
          unique: 'uq_mst_users_user_id',
        },
        password: {
          type: DataTypes.STRING(255),
          allowNull: false,
        },
        name: {
          type: DataTypes.STRING(150),
          allowNull: false,
        },
        emailid: {
          type: DataTypes.STRING(255),
          allowNull: true,
          defaultValue: null,
          validate: { isEmail: true },
        },
        isemailsent: {
          type: DataTypes.BOOLEAN, // TINYINT(1) in MySQL
          allowNull: false,
          defaultValue: false,
        },
        ischangepassword: {
          type: DataTypes.BOOLEAN, // TINYINT(1) in MySQL
          allowNull: false,
          defaultValue: false,
        },
        school_id: {
          type: DataTypes.INTEGER,
          allowNull: true,
          defaultValue: null,
          references: { model: 'mst_schools', key: 'school_id' },
          onUpdate: 'CASCADE',
          onDelete: 'RESTRICT',
        },
        role_id: {
          type: DataTypes.INTEGER,
          allowNull: false,
          references: { model: 'mst_roles', key: 'role_id' },
          onUpdate: 'CASCADE',
          onDelete: 'RESTRICT',
        },
        status: {
          type: DataTypes.ENUM(...MST_USER_STATUSES),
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
        lastlogin: {
          type: DataTypes.DATE,
          allowNull: true,
          defaultValue: null,
        },
      },
      {
        sequelize,
        modelName: 'MstUser',
        tableName: 'mst_users',
        freezeTableName: true,
        // Sequelize fills created_on / updated_on itself (also on bulk update).
        // The DB defaults below cover rows written outside the app.
        timestamps: true,
        createdAt: 'created_on',
        updatedAt: 'updated_on',
        underscored: false,
      },
    );
    return MstUser;
  }
}
