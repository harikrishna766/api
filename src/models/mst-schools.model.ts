import { DataTypes, Model, Optional, Sequelize } from 'sequelize';

export const MST_SCHOOL_STATUSES = ['Active', 'InActive'] as const;
export type MstSchoolStatus = (typeof MST_SCHOOL_STATUSES)[number];

export interface MstSchoolAttributes {
  school_id: number;
  school_code: string;
  school_name: string;
  logo: string | null;
  banner: string | null;
  address: string;
  state_id: number;
  district_id: number;
  city_id: number;
  pincode: string;
  school_reg_no: string | null;
  banner_text_color: string;
  banner_background_color: string;
  school_emailid: string;
  founder_name: string;
  founder_phone_no: string;
  status: MstSchoolStatus;
  created_on: Date;
  created_by: number | null;
  updated_on: Date;
  updated_by: number | null;
}

export type MstSchoolCreationAttributes = Optional<
  MstSchoolAttributes,
  | 'school_id'
  | 'logo'
  | 'banner'
  | 'school_reg_no'
  | 'status'
  | 'created_on'
  | 'created_by'
  | 'updated_on'
  | 'updated_by'
>;

export class MstSchool
  extends Model<MstSchoolAttributes, MstSchoolCreationAttributes>
  implements MstSchoolAttributes
{
  declare school_id: number;
  declare school_code: string;
  declare school_name: string;
  declare logo: string | null;
  declare banner: string | null;
  declare address: string;
  declare state_id: number;
  declare district_id: number;
  declare city_id: number;
  declare pincode: string;
  declare school_reg_no: string | null;
  declare banner_text_color: string;
  declare banner_background_color: string;
  declare school_emailid: string;
  declare founder_name: string;
  declare founder_phone_no: string;
  declare status: MstSchoolStatus;
  declare created_on: Date;
  declare created_by: number | null;
  declare updated_on: Date;
  declare updated_by: number | null;

  static initModel(sequelize: Sequelize): typeof MstSchool {
    MstSchool.init(
      {
        school_id: {
          type: DataTypes.INTEGER,
          primaryKey: true,
          autoIncrement: true,
          allowNull: false,
        },
        school_code: {
          type: DataTypes.STRING(20),
          allowNull: false,
          unique: 'uq_mst_schools_school_code',
        },
        school_name: {
          type: DataTypes.STRING(200),
          allowNull: false,
        },
        logo: {
          type: DataTypes.STRING(500),
          allowNull: true,
          defaultValue: null,
        },
        banner: {
          type: DataTypes.STRING(500),
          allowNull: true,
          defaultValue: null,
        },
        address: {
          type: DataTypes.STRING(500),
          allowNull: false,
        },
        state_id: {
          type: DataTypes.INTEGER,
          allowNull: false,
          references: { model: 'mst_states', key: 'state_id' },
          onUpdate: 'CASCADE',
          onDelete: 'RESTRICT',
        },
        district_id: {
          type: DataTypes.INTEGER,
          allowNull: false,
          references: { model: 'mst_districts', key: 'district_id' },
          onUpdate: 'CASCADE',
          onDelete: 'RESTRICT',
        },
        city_id: {
          type: DataTypes.INTEGER,
          allowNull: false,
          references: { model: 'mst_citys', key: 'city_id' },
          onUpdate: 'CASCADE',
          onDelete: 'RESTRICT',
        },
        pincode: {
          type: DataTypes.STRING(10),
          allowNull: false,
        },
        school_reg_no: {
          type: DataTypes.STRING(100),
          allowNull: true,
          defaultValue: null,
        },
        banner_text_color: {
          type: DataTypes.STRING(20),
          allowNull: false,
        },
        banner_background_color: {
          type: DataTypes.STRING(20),
          allowNull: false,
        },
        school_emailid: {
          type: DataTypes.STRING(255),
          allowNull: false,
          validate: { isEmail: true },
        },
        founder_name: {
          type: DataTypes.STRING(150),
          allowNull: false,
        },
        founder_phone_no: {
          type: DataTypes.STRING(15),
          allowNull: false,
        },
        status: {
          type: DataTypes.ENUM(...MST_SCHOOL_STATUSES),
          allowNull: false,
          defaultValue: 'Active',
        },
        created_on: {
          type: DataTypes.DATE,
          allowNull: false,
          defaultValue: Sequelize.literal('CURRENT_TIMESTAMP'),
        },
        // mst_users.id of the creator. No FK: users also reference schools.
        created_by: {
          type: DataTypes.INTEGER,
          allowNull: true,
          defaultValue: null,
        },
        updated_on: {
          type: DataTypes.DATE,
          allowNull: false,
          defaultValue: Sequelize.literal('CURRENT_TIMESTAMP'),
        },
        updated_by: {
          type: DataTypes.INTEGER,
          allowNull: true,
          defaultValue: null,
        },
      },
      {
        sequelize,
        modelName: 'MstSchool',
        tableName: 'mst_schools',
        freezeTableName: true,
        // Sequelize fills created_on / updated_on itself (also on bulk update).
        // The DB defaults below cover rows written outside the app.
        timestamps: true,
        createdAt: 'created_on',
        updatedAt: 'updated_on',
      },
    );
    return MstSchool;
  }
}
