/**
 * Periods and timetables:
 *  - mst_bell_schedules: a school's day timings for a school year ("Regular", "Saturday half day", "Primary" ...)
 *  - mst_bell_slots: the rows of a schedule in order: periods, breaks, lunch, assembly, each with start / end time
 *  - mst_school_days: which schedule each weekday uses (no schedule = holiday)
 *  - mst_class_day_schedules: a class using another schedule on chosen weekdays (e.g. LKG-2 -> "Primary")
 *  - trn_timetables: one per section (or class without sections) and year: Draft -> Published
 *  - trn_timetable_entries: one cell = day + period slot -> subject, teacher, room
 *  - trn_timetable_changes: cell changes after publishing, with who / when / reason (only ever added to)
 */
import { DataTypes, Model, Optional, Sequelize } from 'sequelize';
import type { MstSchlClass, MstSchlClassSection } from './mst-schl-classes.model';
import type { MstSchoolSubject } from './mst-school-masters.model';
import type { MstStaff } from './mst-staff.model';

const fk = (model: string, key: string, allowNull = false) => ({
  type: DataTypes.INTEGER,
  allowNull,
  references: { model, key },
  onUpdate: 'CASCADE',
  onDelete: 'RESTRICT',
});

const auditColumns = () => ({
  created_by: { type: DataTypes.INTEGER, allowNull: false },
  created_on: { type: DataTypes.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
  updated_by: { type: DataTypes.INTEGER, allowNull: true, defaultValue: null },
  updated_on: { type: DataTypes.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
});
const auditOptions = { freezeTableName: true, timestamps: true, createdAt: 'created_on', updatedAt: 'updated_on' } as const;
type AuditOptional = 'created_on' | 'updated_by' | 'updated_on';
interface Audit {
  created_by: number;
  created_on: Date;
  updated_by: number | null;
  updated_on: Date;
}

export const SLOT_TYPES = ['Period', 'Break', 'Lunch', 'Assembly'] as const;
export type SlotType = (typeof SLOT_TYPES)[number];
export const TIMETABLE_STATUSES = ['Draft', 'Published'] as const;
export type TimetableStatus = (typeof TIMETABLE_STATUSES)[number];
/** 1 = Monday ... 7 = Sunday (ISO). */
export const DAY_NAMES = ['', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'] as const;

// ------------------------------------------------------- mst_bell_schedules

export interface MstBellScheduleAttributes extends Audit {
  schedule_id: number;
  school_id: number;
  academic_year_id: number;
  schedule_name: string;
  is_default: boolean;
}
export type MstBellScheduleCreationAttributes = Optional<MstBellScheduleAttributes, 'schedule_id' | 'is_default' | AuditOptional>;

export class MstBellSchedule
  extends Model<MstBellScheduleAttributes, MstBellScheduleCreationAttributes>
  implements MstBellScheduleAttributes
{
  declare schedule_id: number;
  declare school_id: number;
  declare academic_year_id: number;
  declare schedule_name: string;
  declare is_default: boolean;
  declare created_by: number;
  declare created_on: Date;
  declare updated_by: number | null;
  declare updated_on: Date;

  declare slots?: MstBellSlot[];

  static initModel(sequelize: Sequelize): typeof MstBellSchedule {
    MstBellSchedule.init(
      {
        schedule_id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
        school_id: fk('mst_schools', 'school_id'),
        academic_year_id: fk('mst_academic_years', 'academic_year_id'),
        schedule_name: { type: DataTypes.STRING(60), allowNull: false },
        is_default: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
        ...auditColumns(),
      },
      {
        sequelize,
        modelName: 'MstBellSchedule',
        tableName: 'mst_bell_schedules',
        ...auditOptions,
        indexes: [
          { name: 'uq_mst_bell_schedules_name', unique: true, fields: ['academic_year_id', 'schedule_name'] },
          { name: 'idx_mst_bell_schedules_school', fields: ['school_id', 'academic_year_id'] },
        ],
      },
    );
    return MstBellSchedule;
  }
}

// ----------------------------------------------------------- mst_bell_slots

export interface MstBellSlotAttributes {
  slot_id: number;
  schedule_id: number;
  slot_order: number;
  slot_type: SlotType;
  /** 1, 2, 3 ... for Period slots (in order); null for breaks. */
  period_no: number | null;
  label: string;
  start_time: string;
  end_time: string;
}
export type MstBellSlotCreationAttributes = Optional<MstBellSlotAttributes, 'slot_id' | 'period_no'>;

export class MstBellSlot extends Model<MstBellSlotAttributes, MstBellSlotCreationAttributes> implements MstBellSlotAttributes {
  declare slot_id: number;
  declare schedule_id: number;
  declare slot_order: number;
  declare slot_type: SlotType;
  declare period_no: number | null;
  declare label: string;
  declare start_time: string;
  declare end_time: string;

  static initModel(sequelize: Sequelize): typeof MstBellSlot {
    MstBellSlot.init(
      {
        slot_id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
        schedule_id: { ...fk('mst_bell_schedules', 'schedule_id'), onDelete: 'CASCADE' },
        slot_order: { type: DataTypes.SMALLINT.UNSIGNED, allowNull: false },
        slot_type: { type: DataTypes.ENUM(...SLOT_TYPES), allowNull: false },
        period_no: { type: DataTypes.SMALLINT.UNSIGNED, allowNull: true, defaultValue: null },
        label: { type: DataTypes.STRING(40), allowNull: false },
        start_time: { type: DataTypes.TIME, allowNull: false },
        end_time: { type: DataTypes.TIME, allowNull: false },
      },
      {
        sequelize,
        modelName: 'MstBellSlot',
        tableName: 'mst_bell_slots',
        freezeTableName: true,
        timestamps: false,
        indexes: [{ name: 'idx_mst_bell_slots_schedule', fields: ['schedule_id', 'slot_order'] }],
      },
    );
    return MstBellSlot;
  }
}

// ---------------------------------------------------------- mst_school_days

export interface MstSchoolDayAttributes {
  school_day_id: number;
  school_id: number;
  academic_year_id: number;
  day_of_week: number;
  /** null = holiday. */
  schedule_id: number | null;
  updated_by: number;
  updated_on: Date;
}
export type MstSchoolDayCreationAttributes = Optional<MstSchoolDayAttributes, 'school_day_id' | 'schedule_id' | 'updated_on'>;

export class MstSchoolDay extends Model<MstSchoolDayAttributes, MstSchoolDayCreationAttributes> implements MstSchoolDayAttributes {
  declare school_day_id: number;
  declare school_id: number;
  declare academic_year_id: number;
  declare day_of_week: number;
  declare schedule_id: number | null;
  declare updated_by: number;
  declare updated_on: Date;

  static initModel(sequelize: Sequelize): typeof MstSchoolDay {
    MstSchoolDay.init(
      {
        school_day_id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
        school_id: fk('mst_schools', 'school_id'),
        academic_year_id: fk('mst_academic_years', 'academic_year_id'),
        day_of_week: { type: DataTypes.TINYINT.UNSIGNED, allowNull: false },
        schedule_id: fk('mst_bell_schedules', 'schedule_id', true),
        updated_by: { type: DataTypes.INTEGER, allowNull: false },
        updated_on: { type: DataTypes.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
      },
      {
        sequelize,
        modelName: 'MstSchoolDay',
        tableName: 'mst_school_days',
        freezeTableName: true,
        timestamps: true,
        createdAt: false,
        updatedAt: 'updated_on',
        indexes: [{ name: 'uq_mst_school_days', unique: true, fields: ['academic_year_id', 'day_of_week'] }],
      },
    );
    return MstSchoolDay;
  }
}

// -------------------------------------------------- mst_class_day_schedules

export interface MstClassDayScheduleAttributes {
  class_day_schedule_id: number;
  school_id: number;
  academic_year_id: number;
  class_id: number;
  day_of_week: number;
  schedule_id: number;
  updated_by: number;
  updated_on: Date;
}
export type MstClassDayScheduleCreationAttributes = Optional<MstClassDayScheduleAttributes, 'class_day_schedule_id' | 'updated_on'>;

export class MstClassDaySchedule
  extends Model<MstClassDayScheduleAttributes, MstClassDayScheduleCreationAttributes>
  implements MstClassDayScheduleAttributes
{
  declare class_day_schedule_id: number;
  declare school_id: number;
  declare academic_year_id: number;
  declare class_id: number;
  declare day_of_week: number;
  declare schedule_id: number;
  declare updated_by: number;
  declare updated_on: Date;

  static initModel(sequelize: Sequelize): typeof MstClassDaySchedule {
    MstClassDaySchedule.init(
      {
        class_day_schedule_id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
        school_id: fk('mst_schools', 'school_id'),
        academic_year_id: fk('mst_academic_years', 'academic_year_id'),
        class_id: fk('mst_schl_classes', 'class_id'),
        day_of_week: { type: DataTypes.TINYINT.UNSIGNED, allowNull: false },
        schedule_id: fk('mst_bell_schedules', 'schedule_id'),
        updated_by: { type: DataTypes.INTEGER, allowNull: false },
        updated_on: { type: DataTypes.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
      },
      {
        sequelize,
        modelName: 'MstClassDaySchedule',
        tableName: 'mst_class_day_schedules',
        freezeTableName: true,
        timestamps: true,
        createdAt: false,
        updatedAt: 'updated_on',
        indexes: [{ name: 'uq_mst_class_day_schedules', unique: true, fields: ['academic_year_id', 'class_id', 'day_of_week'] }],
      },
    );
    return MstClassDaySchedule;
  }
}

// ----------------------------------------------------------- trn_timetables

export interface TrnTimetableAttributes extends Audit {
  timetable_id: number;
  school_id: number;
  academic_year_id: number;
  class_id: number;
  section_id: number | null;
  status: TimetableStatus;
  published_on: Date | null;
  published_by: number | null;
}
export type TrnTimetableCreationAttributes = Optional<
  TrnTimetableAttributes,
  'timetable_id' | 'section_id' | 'status' | 'published_on' | 'published_by' | AuditOptional
>;

export class TrnTimetable extends Model<TrnTimetableAttributes, TrnTimetableCreationAttributes> implements TrnTimetableAttributes {
  declare timetable_id: number;
  declare school_id: number;
  declare academic_year_id: number;
  declare class_id: number;
  declare section_id: number | null;
  declare status: TimetableStatus;
  declare published_on: Date | null;
  declare published_by: number | null;
  declare created_by: number;
  declare created_on: Date;
  declare updated_by: number | null;
  declare updated_on: Date;

  declare class?: MstSchlClass;
  declare section?: MstSchlClassSection | null;
  declare entries?: TrnTimetableEntry[];

  static initModel(sequelize: Sequelize): typeof TrnTimetable {
    TrnTimetable.init(
      {
        timetable_id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
        school_id: fk('mst_schools', 'school_id'),
        // RESTRICT on update: MySQL doesn't allow cascading keys under the generated section_key column / its index.
        academic_year_id: { ...fk('mst_academic_years', 'academic_year_id'), onUpdate: 'RESTRICT' },
        class_id: { ...fk('mst_schl_classes', 'class_id'), onUpdate: 'RESTRICT' },
        section_id: { ...fk('mst_schl_class_sections', 'section_id', true), onUpdate: 'RESTRICT' },
        status: { type: DataTypes.ENUM(...TIMETABLE_STATUSES), allowNull: false, defaultValue: 'Draft' },
        published_on: { type: DataTypes.DATE, allowNull: true, defaultValue: null },
        published_by: { type: DataTypes.INTEGER, allowNull: true, defaultValue: null },
        ...auditColumns(),
      },
      {
        sequelize,
        modelName: 'TrnTimetable',
        tableName: 'trn_timetables',
        ...auditOptions,
        // One timetable per (year, class, section): unique index on a generated section_key, added by the migration.
        indexes: [{ name: 'idx_trn_timetables_school', fields: ['school_id', 'academic_year_id', 'class_id'] }],
      },
    );
    return TrnTimetable;
  }
}

// --------------------------------------------------- trn_timetable_entries

export interface TrnTimetableEntryAttributes {
  entry_id: number;
  timetable_id: number;
  school_id: number;
  academic_year_id: number;
  day_of_week: number;
  slot_id: number;
  subject_id: number;
  staff_id: number | null;
  room: string | null;
}
export type TrnTimetableEntryCreationAttributes = Optional<TrnTimetableEntryAttributes, 'entry_id' | 'staff_id' | 'room'>;

export class TrnTimetableEntry
  extends Model<TrnTimetableEntryAttributes, TrnTimetableEntryCreationAttributes>
  implements TrnTimetableEntryAttributes
{
  declare entry_id: number;
  declare timetable_id: number;
  declare school_id: number;
  declare academic_year_id: number;
  declare day_of_week: number;
  declare slot_id: number;
  declare subject_id: number;
  declare staff_id: number | null;
  declare room: string | null;

  declare slot?: MstBellSlot;
  declare subject?: MstSchoolSubject;
  declare staff?: MstStaff | null;
  declare timetable?: TrnTimetable;

  static initModel(sequelize: Sequelize): typeof TrnTimetableEntry {
    TrnTimetableEntry.init(
      {
        entry_id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
        timetable_id: { ...fk('trn_timetables', 'timetable_id'), onDelete: 'CASCADE' },
        school_id: fk('mst_schools', 'school_id'),
        academic_year_id: fk('mst_academic_years', 'academic_year_id'),
        day_of_week: { type: DataTypes.TINYINT.UNSIGNED, allowNull: false },
        slot_id: fk('mst_bell_slots', 'slot_id'),
        subject_id: fk('mst_school_subjects', 'subject_id'),
        staff_id: fk('mst_staff', 'staff_id', true),
        room: { type: DataTypes.STRING(50), allowNull: true, defaultValue: null },
      },
      {
        sequelize,
        modelName: 'TrnTimetableEntry',
        tableName: 'trn_timetable_entries',
        freezeTableName: true,
        timestamps: false,
        indexes: [
          { name: 'uq_trn_timetable_entries_cell', unique: true, fields: ['timetable_id', 'day_of_week', 'slot_id'] },
          { name: 'idx_trn_timetable_entries_staff', fields: ['academic_year_id', 'staff_id', 'day_of_week'] },
          { name: 'idx_trn_timetable_entries_slot', fields: ['slot_id'] },
        ],
      },
    );
    return TrnTimetableEntry;
  }
}

// --------------------------------------------------- trn_timetable_changes

export interface TrnTimetableChangeAttributes {
  change_id: number;
  timetable_id: number;
  school_id: number;
  day_of_week: number | null;
  slot_id: number | null;
  /** "Maths · Anitha Reddy · Room 4" or null (empty cell). */
  old_value: string | null;
  new_value: string | null;
  reason: string | null;
  changed_by: number;
  changed_on: Date;
}
export type TrnTimetableChangeCreationAttributes = Optional<
  TrnTimetableChangeAttributes,
  'change_id' | 'day_of_week' | 'slot_id' | 'old_value' | 'new_value' | 'reason' | 'changed_on'
>;

export class TrnTimetableChange
  extends Model<TrnTimetableChangeAttributes, TrnTimetableChangeCreationAttributes>
  implements TrnTimetableChangeAttributes
{
  declare change_id: number;
  declare timetable_id: number;
  declare school_id: number;
  declare day_of_week: number | null;
  declare slot_id: number | null;
  declare old_value: string | null;
  declare new_value: string | null;
  declare reason: string | null;
  declare changed_by: number;
  declare changed_on: Date;

  static initModel(sequelize: Sequelize): typeof TrnTimetableChange {
    TrnTimetableChange.init(
      {
        change_id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
        timetable_id: { ...fk('trn_timetables', 'timetable_id'), onDelete: 'CASCADE' },
        school_id: fk('mst_schools', 'school_id'),
        day_of_week: { type: DataTypes.TINYINT.UNSIGNED, allowNull: true, defaultValue: null },
        slot_id: { type: DataTypes.INTEGER, allowNull: true, defaultValue: null },
        old_value: { type: DataTypes.STRING(200), allowNull: true, defaultValue: null },
        new_value: { type: DataTypes.STRING(200), allowNull: true, defaultValue: null },
        reason: { type: DataTypes.STRING(500), allowNull: true, defaultValue: null },
        changed_by: { type: DataTypes.INTEGER, allowNull: false },
        changed_on: { type: DataTypes.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
      },
      {
        sequelize,
        modelName: 'TrnTimetableChange',
        tableName: 'trn_timetable_changes',
        freezeTableName: true,
        timestamps: false,
        indexes: [{ name: 'idx_trn_timetable_changes_tt', fields: ['timetable_id', 'changed_on'] }],
      },
    );
    return TrnTimetableChange;
  }
}
