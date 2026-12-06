/**
 * Class teachers, year by year:
 *  - trn_class_teachers: who is the class teacher of each class (or section) in a school year. One row per
 *    year + class + section (a unique index on a generated section_key, added by the migration); a teacher may
 *    have any number of rows, so one teacher can look after several classes.
 *  - trn_class_teacher_changes: every assignment, replacement and removal, with who / when / why (only ever added to).
 *
 * mst_staff.class_teacher_class_id / class_teacher_section_id are kept in step (the teacher's first class of the
 * current year) for one release, for older readers; this register is what the app reads.
 */
import { DataTypes, Model, Optional, Sequelize } from 'sequelize';
import type { MstSchlClass, MstSchlClassSection } from './mst-schl-classes.model';
import type { MstStaff } from './mst-staff.model';

const fk = (model: string, key: string, allowNull = false) => ({
  type: DataTypes.INTEGER,
  allowNull,
  references: { model, key },
  // RESTRICT on update: MySQL doesn't allow cascading keys under the generated section_key column / its index.
  onUpdate: 'RESTRICT',
  onDelete: 'RESTRICT',
});

// ------------------------------------------------------- trn_class_teachers

export interface TrnClassTeacherAttributes {
  id: number;
  school_id: number;
  academic_year_id: number;
  class_id: number;
  section_id: number | null;
  staff_id: number;
  assigned_by: number;
  assigned_on: Date;
}
export type TrnClassTeacherCreationAttributes = Optional<TrnClassTeacherAttributes, 'id' | 'section_id' | 'assigned_on'>;

export class TrnClassTeacher extends Model<TrnClassTeacherAttributes, TrnClassTeacherCreationAttributes> implements TrnClassTeacherAttributes {
  declare id: number;
  declare school_id: number;
  declare academic_year_id: number;
  declare class_id: number;
  declare section_id: number | null;
  declare staff_id: number;
  declare assigned_by: number;
  declare assigned_on: Date;

  declare staff?: MstStaff;
  declare class?: MstSchlClass;
  declare section?: MstSchlClassSection | null;

  static initModel(sequelize: Sequelize): typeof TrnClassTeacher {
    TrnClassTeacher.init(
      {
        id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
        school_id: { ...fk('mst_schools', 'school_id'), onUpdate: 'CASCADE' },
        academic_year_id: fk('mst_academic_years', 'academic_year_id'),
        class_id: fk('mst_schl_classes', 'class_id'),
        section_id: fk('mst_schl_class_sections', 'section_id', true),
        staff_id: { ...fk('mst_staff', 'staff_id'), onUpdate: 'CASCADE' },
        assigned_by: { type: DataTypes.INTEGER, allowNull: false },
        assigned_on: { type: DataTypes.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
      },
      {
        sequelize,
        modelName: 'TrnClassTeacher',
        tableName: 'trn_class_teachers',
        freezeTableName: true,
        timestamps: false,
        // Unique (academic_year_id, class_id, section_key): added by the migration (section_key = IFNULL(section_id, 0)).
        indexes: [
          { name: 'idx_trn_class_teachers_school_year', fields: ['school_id', 'academic_year_id'] },
          { name: 'idx_trn_class_teachers_staff', fields: ['staff_id', 'academic_year_id'] },
        ],
      },
    );
    return TrnClassTeacher;
  }
}

// ------------------------------------------------ trn_class_teacher_changes

export const CLASS_TEACHER_ACTIONS = ['Assigned', 'Replaced', 'Removed', 'Copied'] as const;
export type ClassTeacherAction = (typeof CLASS_TEACHER_ACTIONS)[number];

export interface TrnClassTeacherChangeAttributes {
  change_id: number;
  school_id: number;
  academic_year_id: number;
  class_id: number;
  section_id: number | null;
  action: ClassTeacherAction;
  /** The teacher before the change (null when the class had none). */
  old_staff_id: number | null;
  /** The teacher after the change (null when removed). */
  new_staff_id: number | null;
  reason: string | null;
  changed_by: number;
  changed_on: Date;
}
export type TrnClassTeacherChangeCreationAttributes = Optional<
  TrnClassTeacherChangeAttributes,
  'change_id' | 'section_id' | 'old_staff_id' | 'new_staff_id' | 'reason' | 'changed_on'
>;

export class TrnClassTeacherChange
  extends Model<TrnClassTeacherChangeAttributes, TrnClassTeacherChangeCreationAttributes>
  implements TrnClassTeacherChangeAttributes
{
  declare change_id: number;
  declare school_id: number;
  declare academic_year_id: number;
  declare class_id: number;
  declare section_id: number | null;
  declare action: ClassTeacherAction;
  declare old_staff_id: number | null;
  declare new_staff_id: number | null;
  declare reason: string | null;
  declare changed_by: number;
  declare changed_on: Date;

  static initModel(sequelize: Sequelize): typeof TrnClassTeacherChange {
    TrnClassTeacherChange.init(
      {
        change_id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
        school_id: { ...fk('mst_schools', 'school_id'), onUpdate: 'CASCADE' },
        academic_year_id: { type: DataTypes.INTEGER, allowNull: false },
        class_id: { type: DataTypes.INTEGER, allowNull: false },
        section_id: { type: DataTypes.INTEGER, allowNull: true, defaultValue: null },
        action: { type: DataTypes.ENUM(...CLASS_TEACHER_ACTIONS), allowNull: false },
        old_staff_id: { type: DataTypes.INTEGER, allowNull: true, defaultValue: null },
        new_staff_id: { type: DataTypes.INTEGER, allowNull: true, defaultValue: null },
        reason: { type: DataTypes.STRING(200), allowNull: true, defaultValue: null },
        changed_by: { type: DataTypes.INTEGER, allowNull: false },
        changed_on: { type: DataTypes.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
      },
      {
        sequelize,
        modelName: 'TrnClassTeacherChange',
        tableName: 'trn_class_teacher_changes',
        freezeTableName: true,
        timestamps: false,
        indexes: [{ name: 'idx_trn_class_teacher_changes_year', fields: ['school_id', 'academic_year_id', 'changed_on'] }],
      },
    );
    return TrnClassTeacherChange;
  }
}
