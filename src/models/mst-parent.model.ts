import { DataTypes, Model, Optional, Sequelize } from 'sequelize';
import type { MstUser } from './mst-users.model';

/** Shape of a row in `mst_parent`. One row per family in a school, shared by siblings. */
export interface MstParentAttributes {
  parent_id: number;
  school_id: number;
  /** mst_users.id of the parent's login. */
  user_id: number;
  father_name: string;
  mother_name: string;
  father_ph_no: string;
  mother_ph_no: string;
  /** Father's and mother's Aadhaar each identify the family: both are unique within a school. */
  father_aadhar_no: string;
  mother_aadhar_no: string;
  address: string;
  /** Where the parent's login details are emailed; kept in step with mst_users.emailid. */
  emailid: string;
  created_on: Date;
  updated_on: Date;
}

export type MstParentCreationAttributes = Optional<MstParentAttributes, 'parent_id' | 'created_on' | 'updated_on'>;

export class MstParent extends Model<MstParentAttributes, MstParentCreationAttributes> implements MstParentAttributes {
  declare parent_id: number;
  declare school_id: number;
  declare user_id: number;
  declare father_name: string;
  declare mother_name: string;
  declare father_ph_no: string;
  declare mother_ph_no: string;
  declare father_aadhar_no: string;
  declare mother_aadhar_no: string;
  declare address: string;
  declare emailid: string;
  declare created_on: Date;
  declare updated_on: Date;

  declare user?: MstUser;

  static initModel(sequelize: Sequelize): typeof MstParent {
    const text = (length: number) => ({ type: DataTypes.STRING(length), allowNull: false });

    MstParent.init(
      {
        parent_id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
        school_id: {
          type: DataTypes.INTEGER,
          allowNull: false,
          references: { model: 'mst_schools', key: 'school_id' },
          onUpdate: 'CASCADE',
          onDelete: 'RESTRICT',
        },
        user_id: {
          type: DataTypes.INTEGER,
          allowNull: false,
          unique: 'uq_mst_parent_user_id',
          references: { model: 'mst_users', key: 'id' },
          onUpdate: 'CASCADE',
          onDelete: 'RESTRICT',
        },
        father_name: text(150),
        mother_name: text(150),
        father_ph_no: text(10),
        mother_ph_no: text(10),
        father_aadhar_no: text(12),
        mother_aadhar_no: text(12),
        address: text(500),
        emailid: { ...text(255), validate: { isEmail: true } },
        created_on: { type: DataTypes.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
        updated_on: { type: DataTypes.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
      },
      {
        sequelize,
        modelName: 'MstParent',
        tableName: 'mst_parent',
        freezeTableName: true,
        timestamps: true,
        createdAt: 'created_on',
        updatedAt: 'updated_on',
        indexes: [
          { name: 'uq_mst_parent_school_father_aadhar', unique: true, fields: ['school_id', 'father_aadhar_no'] },
          { name: 'uq_mst_parent_school_mother_aadhar', unique: true, fields: ['school_id', 'mother_aadhar_no'] },
        ],
      },
    );
    return MstParent;
  }
}
