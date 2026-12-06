import { DataTypes, Model, Optional, Sequelize } from 'sequelize';

/** Shared by mst_schl_classes and mst_schl_class_sections. "Deleting" a row sets it to InActive. */
export const MST_SCHL_CLASS_STATUSES = ['Active', 'InActive'] as const;
export type MstSchlClassStatus = (typeof MST_SCHL_CLASS_STATUSES)[number];

/**
 * Audit columns used by both tables:
 * - created_on / modified_on: when (set by Sequelize on create / every update)
 * - created_at / modified_at: who, as mst_users.id
 */
const auditColumns = {
  created_on: { type: DataTypes.DATE, allowNull: false },
  modified_on: { type: DataTypes.DATE, allowNull: false },
  created_at: { type: DataTypes.INTEGER, allowNull: false },
  modified_at: { type: DataTypes.INTEGER, allowNull: true, defaultValue: null },
};

const auditOptions = {
  freezeTableName: true,
  timestamps: true,
  createdAt: 'created_on',
  updatedAt: 'modified_on',
} as const;

// ---------------------------------------------------------- mst_schl_classes

export interface MstSchlClassAttributes {
  class_id: number;
  school_id: number;
  class_name: string;
  /** Position in the school (LKG = 1, UKG = 2, 1 = 3, ...). Promotion moves students to the next class in this order. */
  class_order: number | null;
  status: MstSchlClassStatus;
  created_on: Date;
  modified_on: Date;
  created_at: number;
  modified_at: number | null;
}

export type MstSchlClassCreationAttributes = Optional<
  MstSchlClassAttributes,
  'class_id' | 'class_order' | 'status' | 'created_on' | 'modified_on' | 'modified_at'
>;

export class MstSchlClass
  extends Model<MstSchlClassAttributes, MstSchlClassCreationAttributes>
  implements MstSchlClassAttributes
{
  declare class_id: number;
  declare school_id: number;
  declare class_name: string;
  declare class_order: number | null;
  declare status: MstSchlClassStatus;
  declare created_on: Date;
  declare modified_on: Date;
  declare created_at: number;
  declare modified_at: number | null;

  static initModel(sequelize: Sequelize): typeof MstSchlClass {
    MstSchlClass.init(
      {
        class_id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
        school_id: {
          type: DataTypes.INTEGER,
          allowNull: false,
          references: { model: 'mst_schools', key: 'school_id' },
          onUpdate: 'CASCADE',
          onDelete: 'RESTRICT',
        },
        class_name: { type: DataTypes.STRING(50), allowNull: false },
        class_order: { type: DataTypes.INTEGER, allowNull: true, defaultValue: null },
        status: { type: DataTypes.ENUM(...MST_SCHL_CLASS_STATUSES), allowNull: false, defaultValue: 'Active' },
        ...auditColumns,
      },
      {
        sequelize,
        modelName: 'MstSchlClass',
        tableName: 'mst_schl_classes',
        ...auditOptions,
        // Not unique: an InActive "5" must not block creating "5" again. The service rejects
        // a name that an Active class of the same school already has.
        indexes: [{ name: 'idx_mst_schl_classes_school_status', fields: ['school_id', 'status'] }],
      },
    );
    return MstSchlClass;
  }
}

// --------------------------------------------------- mst_schl_class_sections

export interface MstSchlClassSectionAttributes {
  section_id: number;
  class_id: number;
  section_name: string;
  /** Most students the section takes (Studying, current year); NULL = no limit. */
  max_strength: number | null;
  status: MstSchlClassStatus;
  created_on: Date;
  modified_on: Date;
  created_at: number;
  modified_at: number | null;
}

export type MstSchlClassSectionCreationAttributes = Optional<
  MstSchlClassSectionAttributes,
  'section_id' | 'max_strength' | 'status' | 'created_on' | 'modified_on' | 'modified_at'
>;

export class MstSchlClassSection
  extends Model<MstSchlClassSectionAttributes, MstSchlClassSectionCreationAttributes>
  implements MstSchlClassSectionAttributes
{
  declare section_id: number;
  declare class_id: number;
  declare section_name: string;
  declare max_strength: number | null;
  declare status: MstSchlClassStatus;
  declare created_on: Date;
  declare modified_on: Date;
  declare created_at: number;
  declare modified_at: number | null;

  /** Present only when the query includes it. */
  declare class?: MstSchlClass;

  static initModel(sequelize: Sequelize): typeof MstSchlClassSection {
    MstSchlClassSection.init(
      {
        section_id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
        class_id: {
          type: DataTypes.INTEGER,
          allowNull: false,
          references: { model: 'mst_schl_classes', key: 'class_id' },
          onUpdate: 'CASCADE',
          onDelete: 'RESTRICT',
        },
        section_name: { type: DataTypes.STRING(20), allowNull: false },
        max_strength: { type: DataTypes.SMALLINT.UNSIGNED, allowNull: true, defaultValue: null },
        status: { type: DataTypes.ENUM(...MST_SCHL_CLASS_STATUSES), allowNull: false, defaultValue: 'Active' },
        ...auditColumns,
      },
      {
        sequelize,
        modelName: 'MstSchlClassSection',
        tableName: 'mst_schl_class_sections',
        ...auditOptions,
        indexes: [{ name: 'idx_mst_schl_class_sections_class_status', fields: ['class_id', 'status'] }],
      },
    );
    return MstSchlClassSection;
  }
}
