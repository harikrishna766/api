import { DataTypes, Model, Optional, Sequelize } from 'sequelize';

/** Shared by mst_states, mst_districts and mst_citys. */
export const MST_LOCATION_STATUSES = ['Active', 'InActive'] as const;
export type MstLocationStatus = (typeof MST_LOCATION_STATUSES)[number];

export const MST_STATE_TYPES = ['State', 'UT'] as const;
export type MstStateType = (typeof MST_STATE_TYPES)[number];

const timestampColumns = {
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
};

const modelOptions = {
  freezeTableName: true,
  timestamps: true,
  createdAt: 'created_on',
  updatedAt: 'updated_on',
} as const;

// ---------------------------------------------------------------- mst_states

export interface MstStateAttributes {
  state_id: number;
  /** State code in the Local Government Directory (LGD). */
  lgd_code: number;
  state_name: string;
  state_type: MstStateType;
  status: MstLocationStatus;
  created_on: Date;
  updated_on: Date;
}

export type MstStateCreationAttributes = Optional<MstStateAttributes, 'state_id' | 'status' | 'created_on' | 'updated_on'>;

export class MstState extends Model<MstStateAttributes, MstStateCreationAttributes> implements MstStateAttributes {
  declare state_id: number;
  declare lgd_code: number;
  declare state_name: string;
  declare state_type: MstStateType;
  declare status: MstLocationStatus;
  declare created_on: Date;
  declare updated_on: Date;

  static initModel(sequelize: Sequelize): typeof MstState {
    MstState.init(
      {
        state_id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
        lgd_code: { type: DataTypes.INTEGER, allowNull: false, unique: 'uq_mst_states_lgd_code' },
        state_name: { type: DataTypes.STRING(100), allowNull: false, unique: 'uq_mst_states_state_name' },
        state_type: { type: DataTypes.ENUM(...MST_STATE_TYPES), allowNull: false },
        status: { type: DataTypes.ENUM(...MST_LOCATION_STATUSES), allowNull: false, defaultValue: 'Active' },
        ...timestampColumns,
      },
      { sequelize, modelName: 'MstState', tableName: 'mst_states', ...modelOptions },
    );
    return MstState;
  }
}

// ------------------------------------------------------------- mst_districts

export interface MstDistrictAttributes {
  district_id: number;
  state_id: number;
  /** District code in the Local Government Directory (LGD). */
  lgd_code: number;
  district_name: string;
  status: MstLocationStatus;
  created_on: Date;
  updated_on: Date;
}

export type MstDistrictCreationAttributes = Optional<
  MstDistrictAttributes,
  'district_id' | 'status' | 'created_on' | 'updated_on'
>;

export class MstDistrict
  extends Model<MstDistrictAttributes, MstDistrictCreationAttributes>
  implements MstDistrictAttributes
{
  declare district_id: number;
  declare state_id: number;
  declare lgd_code: number;
  declare district_name: string;
  declare status: MstLocationStatus;
  declare created_on: Date;
  declare updated_on: Date;

  static initModel(sequelize: Sequelize): typeof MstDistrict {
    MstDistrict.init(
      {
        district_id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
        state_id: {
          type: DataTypes.INTEGER,
          allowNull: false,
          references: { model: 'mst_states', key: 'state_id' },
          onUpdate: 'CASCADE',
          onDelete: 'RESTRICT',
        },
        lgd_code: { type: DataTypes.INTEGER, allowNull: false, unique: 'uq_mst_districts_lgd_code' },
        district_name: { type: DataTypes.STRING(100), allowNull: false },
        status: { type: DataTypes.ENUM(...MST_LOCATION_STATUSES), allowNull: false, defaultValue: 'Active' },
        ...timestampColumns,
      },
      {
        sequelize,
        modelName: 'MstDistrict',
        tableName: 'mst_districts',
        ...modelOptions,
        indexes: [{ name: 'idx_mst_districts_state_id', fields: ['state_id'] }],
      },
    );
    return MstDistrict;
  }
}

// ----------------------------------------------------------------- mst_citys

export interface MstCityAttributes {
  city_id: number;
  /** Kept alongside district_id so city lists can be filtered by state directly. */
  state_id: number;
  district_id: number;
  city_name: string;
  status: MstLocationStatus;
  created_on: Date;
  updated_on: Date;
}

export type MstCityCreationAttributes = Optional<MstCityAttributes, 'city_id' | 'status' | 'created_on' | 'updated_on'>;

export class MstCity extends Model<MstCityAttributes, MstCityCreationAttributes> implements MstCityAttributes {
  declare city_id: number;
  declare state_id: number;
  declare district_id: number;
  declare city_name: string;
  declare status: MstLocationStatus;
  declare created_on: Date;
  declare updated_on: Date;

  static initModel(sequelize: Sequelize): typeof MstCity {
    MstCity.init(
      {
        city_id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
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
        city_name: { type: DataTypes.STRING(100), allowNull: false },
        status: { type: DataTypes.ENUM(...MST_LOCATION_STATUSES), allowNull: false, defaultValue: 'Active' },
        ...timestampColumns,
      },
      {
        sequelize,
        modelName: 'MstCity',
        tableName: 'mst_citys',
        ...modelOptions,
        indexes: [
          { name: 'uq_mst_citys_district_city', unique: true, fields: ['district_id', 'city_name'] },
          { name: 'idx_mst_citys_state_id', fields: ['state_id'] },
        ],
      },
    );
    return MstCity;
  }
}
