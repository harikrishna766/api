/**
 * Exams and exam schedules:
 *  - mst_class_subjects: which subjects a class studies in a school year (a schedule can only use these)
 *  - trn_exams: an exam of a school year (Half Yearly, Unit Test 1 ...)
 *  - trn_exam_classes: the classes that sit an exam
 *  - trn_exam_schedule: one paper = exam + class + subject + date + start / end time (+ max / pass marks for marks entry)
 *  - trn_exam_schedule_changes: reschedules and cancellations of papers, with reasons (only ever added to)
 */
import { DataTypes, Model, Optional, Sequelize } from 'sequelize';
import type { MstSchlClass } from './mst-schl-classes.model';
import type { MstSchoolSubject } from './mst-school-masters.model';

const fk = (model: string, key: string, allowNull = false) => ({
  type: DataTypes.INTEGER,
  allowNull,
  references: { model, key },
  onUpdate: 'CASCADE',
  onDelete: 'RESTRICT',
});

/** created_by / created_on / updated_by / updated_on, as on mst_student. */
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

// ------------------------------------------------------- mst_class_subjects

export interface MstClassSubjectAttributes extends Audit {
  class_subject_id: number;
  school_id: number;
  academic_year_id: number;
  class_id: number;
  subject_id: number;
  is_optional: boolean;
  display_order: number;
  /** Timetable: periods a week this subject should get (0 = not set). */
  periods_per_week: number;
}
export type MstClassSubjectCreationAttributes = Optional<
  MstClassSubjectAttributes,
  'class_subject_id' | 'is_optional' | 'periods_per_week' | AuditOptional
>;

export class MstClassSubject
  extends Model<MstClassSubjectAttributes, MstClassSubjectCreationAttributes>
  implements MstClassSubjectAttributes
{
  declare class_subject_id: number;
  declare school_id: number;
  declare academic_year_id: number;
  declare class_id: number;
  declare subject_id: number;
  declare is_optional: boolean;
  declare display_order: number;
  declare periods_per_week: number;
  declare created_by: number;
  declare created_on: Date;
  declare updated_by: number | null;
  declare updated_on: Date;

  declare subject?: MstSchoolSubject;

  static initModel(sequelize: Sequelize): typeof MstClassSubject {
    MstClassSubject.init(
      {
        class_subject_id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
        school_id: fk('mst_schools', 'school_id'),
        academic_year_id: fk('mst_academic_years', 'academic_year_id'),
        class_id: fk('mst_schl_classes', 'class_id'),
        subject_id: fk('mst_school_subjects', 'subject_id'),
        is_optional: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
        display_order: { type: DataTypes.SMALLINT.UNSIGNED, allowNull: false },
        periods_per_week: { type: DataTypes.TINYINT.UNSIGNED, allowNull: false, defaultValue: 0 },
        ...auditColumns(),
      },
      {
        sequelize,
        modelName: 'MstClassSubject',
        tableName: 'mst_class_subjects',
        ...auditOptions,
        indexes: [
          { name: 'uq_mst_class_subjects', unique: true, fields: ['academic_year_id', 'class_id', 'subject_id'] },
          { name: 'idx_mst_class_subjects_school', fields: ['school_id', 'academic_year_id', 'class_id'] },
        ],
      },
    );
    return MstClassSubject;
  }
}

// ---------------------------------------------------------------- trn_exams

export const EXAM_TYPES = ['Unit Test', 'Term', 'Annual', 'Practical', 'Other'] as const;
export type ExamType = (typeof EXAM_TYPES)[number];

/** Draft: staff only. Published: families see it. Cancelled: kept for the record. */
export const EXAM_STATUSES = ['Draft', 'Published', 'Cancelled'] as const;
export type ExamStatus = (typeof EXAM_STATUSES)[number];

/** Pending: marks being entered. Locked: frozen, results calculated. Published: families see results. */
export const RESULTS_STATUSES = ['Pending', 'Locked', 'Published'] as const;
export type ResultsStatus = (typeof RESULTS_STATUSES)[number];

export interface TrnExamAttributes extends Audit {
  exam_id: number;
  school_id: number;
  academic_year_id: number;
  exam_name: string;
  exam_type: ExamType;
  /** YYYY-MM-DD */
  start_date: string;
  end_date: string;
  status: ExamStatus;
  published_on: Date | null;
  published_by: number | null;
  cancel_reason: string | null;
  cancelled_on: Date | null;
  results_status: ResultsStatus;
  results_locked_on: Date | null;
  results_locked_by: number | null;
  results_published_on: Date | null;
  results_published_by: number | null;
}
export type TrnExamCreationAttributes = Optional<
  TrnExamAttributes,
  | 'exam_id'
  | 'status'
  | 'published_on'
  | 'published_by'
  | 'cancel_reason'
  | 'cancelled_on'
  | 'results_status'
  | 'results_locked_on'
  | 'results_locked_by'
  | 'results_published_on'
  | 'results_published_by'
  | AuditOptional
>;

export class TrnExam extends Model<TrnExamAttributes, TrnExamCreationAttributes> implements TrnExamAttributes {
  declare exam_id: number;
  declare school_id: number;
  declare academic_year_id: number;
  declare exam_name: string;
  declare exam_type: ExamType;
  declare start_date: string;
  declare end_date: string;
  declare status: ExamStatus;
  declare published_on: Date | null;
  declare published_by: number | null;
  declare cancel_reason: string | null;
  declare cancelled_on: Date | null;
  declare results_status: ResultsStatus;
  declare results_locked_on: Date | null;
  declare results_locked_by: number | null;
  declare results_published_on: Date | null;
  declare results_published_by: number | null;
  declare created_by: number;
  declare created_on: Date;
  declare updated_by: number | null;
  declare updated_on: Date;

  declare examClasses?: TrnExamClass[];

  static initModel(sequelize: Sequelize): typeof TrnExam {
    TrnExam.init(
      {
        exam_id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
        school_id: fk('mst_schools', 'school_id'),
        academic_year_id: fk('mst_academic_years', 'academic_year_id'),
        exam_name: { type: DataTypes.STRING(100), allowNull: false },
        exam_type: { type: DataTypes.ENUM(...EXAM_TYPES), allowNull: false },
        start_date: { type: DataTypes.DATEONLY, allowNull: false },
        end_date: { type: DataTypes.DATEONLY, allowNull: false },
        status: { type: DataTypes.ENUM(...EXAM_STATUSES), allowNull: false, defaultValue: 'Draft' },
        published_on: { type: DataTypes.DATE, allowNull: true, defaultValue: null },
        published_by: { type: DataTypes.INTEGER, allowNull: true, defaultValue: null },
        cancel_reason: { type: DataTypes.STRING(500), allowNull: true, defaultValue: null },
        cancelled_on: { type: DataTypes.DATE, allowNull: true, defaultValue: null },
        results_status: { type: DataTypes.ENUM(...RESULTS_STATUSES), allowNull: false, defaultValue: 'Pending' },
        results_locked_on: { type: DataTypes.DATE, allowNull: true, defaultValue: null },
        results_locked_by: { type: DataTypes.INTEGER, allowNull: true, defaultValue: null },
        results_published_on: { type: DataTypes.DATE, allowNull: true, defaultValue: null },
        results_published_by: { type: DataTypes.INTEGER, allowNull: true, defaultValue: null },
        ...auditColumns(),
      },
      {
        sequelize,
        modelName: 'TrnExam',
        tableName: 'trn_exams',
        ...auditOptions,
        // Name uniqueness (among exams that aren't cancelled) is checked by the service.
        indexes: [{ name: 'idx_trn_exams_school_year', fields: ['school_id', 'academic_year_id', 'status', 'start_date'] }],
      },
    );
    return TrnExam;
  }
}

// --------------------------------------------------------- trn_exam_classes

export interface TrnExamClassAttributes {
  exam_class_id: number;
  school_id: number;
  exam_id: number;
  class_id: number;
  created_by: number;
  created_on: Date;
}
export type TrnExamClassCreationAttributes = Optional<TrnExamClassAttributes, 'exam_class_id' | 'created_on'>;

export class TrnExamClass
  extends Model<TrnExamClassAttributes, TrnExamClassCreationAttributes>
  implements TrnExamClassAttributes
{
  declare exam_class_id: number;
  declare school_id: number;
  declare exam_id: number;
  declare class_id: number;
  declare created_by: number;
  declare created_on: Date;

  declare class?: MstSchlClass;
  declare exam?: TrnExam;

  static initModel(sequelize: Sequelize): typeof TrnExamClass {
    TrnExamClass.init(
      {
        exam_class_id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
        school_id: fk('mst_schools', 'school_id'),
        exam_id: fk('trn_exams', 'exam_id'),
        class_id: fk('mst_schl_classes', 'class_id'),
        created_by: { type: DataTypes.INTEGER, allowNull: false },
        created_on: { type: DataTypes.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
      },
      {
        sequelize,
        modelName: 'TrnExamClass',
        tableName: 'trn_exam_classes',
        freezeTableName: true,
        timestamps: true,
        createdAt: 'created_on',
        updatedAt: false,
        indexes: [
          { name: 'uq_trn_exam_classes', unique: true, fields: ['exam_id', 'class_id'] },
          // "Which exams does class X sit?" (family view).
          { name: 'idx_trn_exam_classes_class', fields: ['class_id', 'exam_id'] },
        ],
      },
    );
    return TrnExamClass;
  }
}

// -------------------------------------------------------- trn_exam_schedule

/** Scheduled: as first set. Rescheduled: date / time changed (see trn_exam_schedule_changes). Cancelled: won't be held. */
export const PAPER_STATUSES = ['Scheduled', 'Rescheduled', 'Cancelled'] as const;
export type PaperStatus = (typeof PAPER_STATUSES)[number];

export interface TrnExamScheduleAttributes extends Audit {
  schedule_id: number;
  school_id: number;
  exam_id: number;
  exam_class_id: number;
  /** Copy of trn_exam_classes.class_id, for clash checks across exams. */
  class_id: number;
  subject_id: number;
  /** YYYY-MM-DD */
  exam_date: string;
  /** HH:MM:SS */
  start_time: string;
  end_time: string;
  max_marks: number;
  pass_marks: number;
  venue: string | null;
  status: PaperStatus;
}
export type TrnExamScheduleCreationAttributes = Optional<
  TrnExamScheduleAttributes,
  'schedule_id' | 'venue' | 'status' | AuditOptional
>;

export class TrnExamSchedule
  extends Model<TrnExamScheduleAttributes, TrnExamScheduleCreationAttributes>
  implements TrnExamScheduleAttributes
{
  declare schedule_id: number;
  declare school_id: number;
  declare exam_id: number;
  declare exam_class_id: number;
  declare class_id: number;
  declare subject_id: number;
  declare exam_date: string;
  declare start_time: string;
  declare end_time: string;
  declare max_marks: number;
  declare pass_marks: number;
  declare venue: string | null;
  declare status: PaperStatus;
  declare created_by: number;
  declare created_on: Date;
  declare updated_by: number | null;
  declare updated_on: Date;

  declare subject?: MstSchoolSubject;
  declare exam?: TrnExam;
  declare class?: MstSchlClass;
  declare changes?: TrnExamScheduleChange[];

  static initModel(sequelize: Sequelize): typeof TrnExamSchedule {
    TrnExamSchedule.init(
      {
        schedule_id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
        school_id: fk('mst_schools', 'school_id'),
        exam_id: fk('trn_exams', 'exam_id'),
        exam_class_id: fk('trn_exam_classes', 'exam_class_id'),
        class_id: fk('mst_schl_classes', 'class_id'),
        subject_id: fk('mst_school_subjects', 'subject_id'),
        exam_date: { type: DataTypes.DATEONLY, allowNull: false },
        start_time: { type: DataTypes.TIME, allowNull: false },
        end_time: { type: DataTypes.TIME, allowNull: false },
        max_marks: { type: DataTypes.DECIMAL(6, 2), allowNull: false },
        pass_marks: { type: DataTypes.DECIMAL(6, 2), allowNull: false },
        venue: { type: DataTypes.STRING(100), allowNull: true, defaultValue: null },
        status: { type: DataTypes.ENUM(...PAPER_STATUSES), allowNull: false, defaultValue: 'Scheduled' },
        ...auditColumns(),
      },
      {
        sequelize,
        modelName: 'TrnExamSchedule',
        tableName: 'trn_exam_schedule',
        ...auditOptions,
        indexes: [
          // One paper per subject per exam per class.
          { name: 'uq_trn_exam_schedule_paper', unique: true, fields: ['exam_class_id', 'subject_id'] },
          // Clash checks: a class's papers on a date, across exams.
          { name: 'idx_trn_exam_schedule_class_date', fields: ['school_id', 'class_id', 'exam_date'] },
          { name: 'idx_trn_exam_schedule_exam', fields: ['exam_id', 'class_id', 'exam_date'] },
        ],
      },
    );
    return TrnExamSchedule;
  }
}

// ------------------------------------------------ trn_exam_schedule_changes

export const PAPER_CHANGE_TYPES = ['Rescheduled', 'Cancelled'] as const;
export type PaperChangeType = (typeof PAPER_CHANGE_TYPES)[number];

export interface TrnExamScheduleChangeAttributes {
  change_id: number;
  school_id: number;
  schedule_id: number;
  change_type: PaperChangeType;
  old_date: string;
  old_start_time: string;
  old_end_time: string;
  /** NULL for a cancellation. */
  new_date: string | null;
  new_start_time: string | null;
  new_end_time: string | null;
  reason: string;
  changed_by: number;
  changed_on: Date;
}
export type TrnExamScheduleChangeCreationAttributes = Optional<
  TrnExamScheduleChangeAttributes,
  'change_id' | 'new_date' | 'new_start_time' | 'new_end_time'
>;

export class TrnExamScheduleChange
  extends Model<TrnExamScheduleChangeAttributes, TrnExamScheduleChangeCreationAttributes>
  implements TrnExamScheduleChangeAttributes
{
  declare change_id: number;
  declare school_id: number;
  declare schedule_id: number;
  declare change_type: PaperChangeType;
  declare old_date: string;
  declare old_start_time: string;
  declare old_end_time: string;
  declare new_date: string | null;
  declare new_start_time: string | null;
  declare new_end_time: string | null;
  declare reason: string;
  declare changed_by: number;
  declare changed_on: Date;

  static initModel(sequelize: Sequelize): typeof TrnExamScheduleChange {
    TrnExamScheduleChange.init(
      {
        change_id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
        school_id: fk('mst_schools', 'school_id'),
        schedule_id: fk('trn_exam_schedule', 'schedule_id'),
        change_type: { type: DataTypes.ENUM(...PAPER_CHANGE_TYPES), allowNull: false },
        old_date: { type: DataTypes.DATEONLY, allowNull: false },
        old_start_time: { type: DataTypes.TIME, allowNull: false },
        old_end_time: { type: DataTypes.TIME, allowNull: false },
        new_date: { type: DataTypes.DATEONLY, allowNull: true, defaultValue: null },
        new_start_time: { type: DataTypes.TIME, allowNull: true, defaultValue: null },
        new_end_time: { type: DataTypes.TIME, allowNull: true, defaultValue: null },
        reason: { type: DataTypes.STRING(500), allowNull: false },
        changed_by: { type: DataTypes.INTEGER, allowNull: false },
        changed_on: { type: DataTypes.DATE, allowNull: false },
      },
      {
        sequelize,
        modelName: 'TrnExamScheduleChange',
        tableName: 'trn_exam_schedule_changes',
        freezeTableName: true,
        timestamps: false,
        indexes: [{ name: 'idx_trn_exam_schedule_changes_paper', fields: ['schedule_id', 'changed_on'] }],
      },
    );
    return TrnExamScheduleChange;
  }
}
