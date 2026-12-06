/**
 * Marks and results:
 *  - mst_result_settings: per-school result options (show ranks to parents / students)
 *  - mst_grade_scales: the school's grade bands (percentage from -> grade)
 *  - trn_marks_sheets: one per paper per section; tracks Open / Submitted
 *  - trn_student_marks: one row per student per paper
 *  - trn_exam_results: per exam per student, calculated when the principal locks the results
 *  - trn_marks_changes: corrections made after locking, with reasons (only ever added to)
 */
import { DataTypes, Model, Optional, Sequelize } from 'sequelize';
import type { MstStudent } from './mst-student.model';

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

// ------------------------------------------------------ mst_result_settings

export interface MstResultSettingsAttributes {
  school_id: number;
  /** Ranks are always calculated; this decides whether parents / students see them. */
  show_rank_to_families: boolean;
  updated_by: number | null;
  updated_on: Date;
}

export class MstResultSettings
  extends Model<MstResultSettingsAttributes, Optional<MstResultSettingsAttributes, 'show_rank_to_families' | 'updated_by' | 'updated_on'>>
  implements MstResultSettingsAttributes
{
  declare school_id: number;
  declare show_rank_to_families: boolean;
  declare updated_by: number | null;
  declare updated_on: Date;

  static initModel(sequelize: Sequelize): typeof MstResultSettings {
    MstResultSettings.init(
      {
        school_id: { ...fk('mst_schools', 'school_id'), primaryKey: true },
        show_rank_to_families: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
        updated_by: { type: DataTypes.INTEGER, allowNull: true, defaultValue: null },
        updated_on: { type: DataTypes.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
      },
      { sequelize, modelName: 'MstResultSettings', tableName: 'mst_result_settings', freezeTableName: true, timestamps: true, createdAt: false, updatedAt: 'updated_on' },
    );
    return MstResultSettings;
  }
}

// --------------------------------------------------------- mst_grade_scales

/** One band: a percentage at or above `min_percent` (and below the next band) gets `grade`. */
export interface MstGradeScaleAttributes {
  grade_scale_id: number;
  school_id: number;
  min_percent: number;
  grade: string;
  grade_point: number | null;
  remark: string | null;
  updated_by: number | null;
  updated_on: Date;
}

export class MstGradeScale
  extends Model<MstGradeScaleAttributes, Optional<MstGradeScaleAttributes, 'grade_scale_id' | 'grade_point' | 'remark' | 'updated_by' | 'updated_on'>>
  implements MstGradeScaleAttributes
{
  declare grade_scale_id: number;
  declare school_id: number;
  declare min_percent: number;
  declare grade: string;
  declare grade_point: number | null;
  declare remark: string | null;
  declare updated_by: number | null;
  declare updated_on: Date;

  static initModel(sequelize: Sequelize): typeof MstGradeScale {
    MstGradeScale.init(
      {
        grade_scale_id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
        school_id: fk('mst_schools', 'school_id'),
        min_percent: { type: DataTypes.DECIMAL(5, 2), allowNull: false },
        grade: { type: DataTypes.STRING(5), allowNull: false },
        grade_point: { type: DataTypes.DECIMAL(4, 1), allowNull: true, defaultValue: null },
        remark: { type: DataTypes.STRING(50), allowNull: true, defaultValue: null },
        updated_by: { type: DataTypes.INTEGER, allowNull: true, defaultValue: null },
        updated_on: { type: DataTypes.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
      },
      {
        sequelize,
        modelName: 'MstGradeScale',
        tableName: 'mst_grade_scales',
        freezeTableName: true,
        timestamps: true,
        createdAt: false,
        updatedAt: 'updated_on',
        indexes: [{ name: 'uq_mst_grade_scales_band', unique: true, fields: ['school_id', 'min_percent'] }],
      },
    );
    return MstGradeScale;
  }
}

// --------------------------------------------------------- trn_marks_sheets

export const MARKS_SHEET_STATUSES = ['Open', 'Submitted'] as const;
export type MarksSheetStatus = (typeof MARKS_SHEET_STATUSES)[number];

/** One paper, one section (section_id NULL for a class without sections). Created when marks are first saved. */
export interface TrnMarksSheetAttributes extends Audit {
  sheet_id: number;
  school_id: number;
  exam_id: number;
  schedule_id: number;
  class_id: number;
  section_id: number | null;
  status: MarksSheetStatus;
  submitted_by: number | null;
  submitted_on: Date | null;
}

export class TrnMarksSheet
  extends Model<TrnMarksSheetAttributes, Optional<TrnMarksSheetAttributes, 'sheet_id' | 'section_id' | 'status' | 'submitted_by' | 'submitted_on' | AuditOptional>>
  implements TrnMarksSheetAttributes
{
  declare sheet_id: number;
  declare school_id: number;
  declare exam_id: number;
  declare schedule_id: number;
  declare class_id: number;
  declare section_id: number | null;
  declare status: MarksSheetStatus;
  declare submitted_by: number | null;
  declare submitted_on: Date | null;
  declare created_by: number;
  declare created_on: Date;
  declare updated_by: number | null;
  declare updated_on: Date;

  static initModel(sequelize: Sequelize): typeof TrnMarksSheet {
    TrnMarksSheet.init(
      {
        sheet_id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
        school_id: fk('mst_schools', 'school_id'),
        exam_id: fk('trn_exams', 'exam_id'),
        schedule_id: fk('trn_exam_schedule', 'schedule_id'),
        class_id: fk('mst_schl_classes', 'class_id'),
        section_id: { ...fk('mst_schl_class_sections', 'section_id', true), defaultValue: null },
        status: { type: DataTypes.ENUM(...MARKS_SHEET_STATUSES), allowNull: false, defaultValue: 'Open' },
        submitted_by: { type: DataTypes.INTEGER, allowNull: true, defaultValue: null },
        submitted_on: { type: DataTypes.DATE, allowNull: true, defaultValue: null },
        ...auditColumns(),
      },
      {
        sequelize,
        modelName: 'TrnMarksSheet',
        tableName: 'trn_marks_sheets',
        ...auditOptions,
        // One sheet per paper and section: created under a lock on the paper row (section_id can be NULL).
        indexes: [
          { name: 'idx_trn_marks_sheets_paper', fields: ['schedule_id', 'section_id'] },
          { name: 'idx_trn_marks_sheets_exam', fields: ['exam_id', 'status'] },
        ],
      },
    );
    return TrnMarksSheet;
  }
}

// -------------------------------------------------------- trn_student_marks

/** Present: marks required. Absent: counts as 0 and a fail. Medical / Exempted: left out of the totals. */
export const MARK_ATTENDANCE = ['Present', 'Absent', 'Medical', 'Exempted'] as const;
export type MarkAttendance = (typeof MARK_ATTENDANCE)[number];

export interface TrnStudentMarkAttributes extends Audit {
  mark_id: number;
  school_id: number;
  academic_year_id: number;
  exam_id: number;
  schedule_id: number;
  student_id: number;
  /** The student's class / section when the mark was entered. */
  class_id: number;
  section_id: number | null;
  marks_obtained: number | null;
  attendance: MarkAttendance;
  remarks: string | null;
  /** Subject grade, set when the results are locked. */
  grade: string | null;
}

export class TrnStudentMark
  extends Model<TrnStudentMarkAttributes, Optional<TrnStudentMarkAttributes, 'mark_id' | 'section_id' | 'marks_obtained' | 'remarks' | 'grade' | AuditOptional>>
  implements TrnStudentMarkAttributes
{
  declare mark_id: number;
  declare school_id: number;
  declare academic_year_id: number;
  declare exam_id: number;
  declare schedule_id: number;
  declare student_id: number;
  declare class_id: number;
  declare section_id: number | null;
  declare marks_obtained: number | null;
  declare attendance: MarkAttendance;
  declare remarks: string | null;
  declare grade: string | null;
  declare created_by: number;
  declare created_on: Date;
  declare updated_by: number | null;
  declare updated_on: Date;

  declare student?: MstStudent;

  static initModel(sequelize: Sequelize): typeof TrnStudentMark {
    TrnStudentMark.init(
      {
        mark_id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
        school_id: fk('mst_schools', 'school_id'),
        academic_year_id: fk('mst_academic_years', 'academic_year_id'),
        exam_id: fk('trn_exams', 'exam_id'),
        schedule_id: fk('trn_exam_schedule', 'schedule_id'),
        student_id: fk('mst_student', 'id'),
        class_id: fk('mst_schl_classes', 'class_id'),
        section_id: { ...fk('mst_schl_class_sections', 'section_id', true), defaultValue: null },
        marks_obtained: { type: DataTypes.DECIMAL(6, 2), allowNull: true, defaultValue: null },
        attendance: { type: DataTypes.ENUM(...MARK_ATTENDANCE), allowNull: false },
        remarks: { type: DataTypes.STRING(200), allowNull: true, defaultValue: null },
        grade: { type: DataTypes.STRING(5), allowNull: true, defaultValue: null },
        ...auditColumns(),
      },
      {
        sequelize,
        modelName: 'TrnStudentMark',
        tableName: 'trn_student_marks',
        ...auditOptions,
        indexes: [
          { name: 'uq_trn_student_marks_paper_student', unique: true, fields: ['schedule_id', 'student_id'] },
          // Report cards: one student's marks in a year.
          { name: 'idx_trn_student_marks_student', fields: ['student_id', 'academic_year_id', 'exam_id'] },
          { name: 'idx_trn_student_marks_exam', fields: ['exam_id', 'class_id'] },
        ],
      },
    );
    return TrnStudentMark;
  }
}

// --------------------------------------------------------- trn_exam_results

/** Withheld: no paper counted (all Medical / Exempted). */
export const EXAM_RESULTS = ['Pass', 'Fail', 'Withheld'] as const;
export type ExamResult = (typeof EXAM_RESULTS)[number];

export interface TrnExamResultAttributes {
  result_id: number;
  school_id: number;
  academic_year_id: number;
  exam_id: number;
  student_id: number;
  class_id: number;
  section_id: number | null;
  total_obtained: number;
  total_max: number;
  percentage: number;
  grade: string | null;
  result: ExamResult;
  failed_subjects: number;
  papers_counted: number;
  rank_section: number | null;
  rank_class: number | null;
  computed_on: Date;
}

export class TrnExamResult
  extends Model<TrnExamResultAttributes, Optional<TrnExamResultAttributes, 'result_id' | 'section_id' | 'grade' | 'rank_section' | 'rank_class'>>
  implements TrnExamResultAttributes
{
  declare result_id: number;
  declare school_id: number;
  declare academic_year_id: number;
  declare exam_id: number;
  declare student_id: number;
  declare class_id: number;
  declare section_id: number | null;
  declare total_obtained: number;
  declare total_max: number;
  declare percentage: number;
  declare grade: string | null;
  declare result: ExamResult;
  declare failed_subjects: number;
  declare papers_counted: number;
  declare rank_section: number | null;
  declare rank_class: number | null;
  declare computed_on: Date;

  declare student?: MstStudent;

  static initModel(sequelize: Sequelize): typeof TrnExamResult {
    TrnExamResult.init(
      {
        result_id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
        school_id: fk('mst_schools', 'school_id'),
        academic_year_id: fk('mst_academic_years', 'academic_year_id'),
        exam_id: fk('trn_exams', 'exam_id'),
        student_id: fk('mst_student', 'id'),
        class_id: fk('mst_schl_classes', 'class_id'),
        section_id: { ...fk('mst_schl_class_sections', 'section_id', true), defaultValue: null },
        total_obtained: { type: DataTypes.DECIMAL(8, 2), allowNull: false },
        total_max: { type: DataTypes.DECIMAL(8, 2), allowNull: false },
        percentage: { type: DataTypes.DECIMAL(5, 2), allowNull: false },
        grade: { type: DataTypes.STRING(5), allowNull: true, defaultValue: null },
        result: { type: DataTypes.ENUM(...EXAM_RESULTS), allowNull: false },
        failed_subjects: { type: DataTypes.SMALLINT.UNSIGNED, allowNull: false },
        papers_counted: { type: DataTypes.SMALLINT.UNSIGNED, allowNull: false },
        rank_section: { type: DataTypes.SMALLINT.UNSIGNED, allowNull: true, defaultValue: null },
        rank_class: { type: DataTypes.SMALLINT.UNSIGNED, allowNull: true, defaultValue: null },
        computed_on: { type: DataTypes.DATE, allowNull: false },
      },
      {
        sequelize,
        modelName: 'TrnExamResult',
        tableName: 'trn_exam_results',
        freezeTableName: true,
        timestamps: false,
        indexes: [
          { name: 'uq_trn_exam_results_student', unique: true, fields: ['exam_id', 'student_id'] },
          // Rank lists.
          { name: 'idx_trn_exam_results_rank', fields: ['exam_id', 'class_id', 'section_id', 'rank_section'] },
          // Report cards.
          { name: 'idx_trn_exam_results_student_year', fields: ['student_id', 'academic_year_id'] },
        ],
      },
    );
    return TrnExamResult;
  }
}

// -------------------------------------------------------- trn_marks_changes

export interface TrnMarksChangeAttributes {
  change_id: number;
  school_id: number;
  mark_id: number;
  old_marks: number | null;
  old_attendance: MarkAttendance;
  new_marks: number | null;
  new_attendance: MarkAttendance;
  reason: string;
  changed_by: number;
  changed_on: Date;
}

export class TrnMarksChange
  extends Model<TrnMarksChangeAttributes, Optional<TrnMarksChangeAttributes, 'change_id' | 'old_marks' | 'new_marks'>>
  implements TrnMarksChangeAttributes
{
  declare change_id: number;
  declare school_id: number;
  declare mark_id: number;
  declare old_marks: number | null;
  declare old_attendance: MarkAttendance;
  declare new_marks: number | null;
  declare new_attendance: MarkAttendance;
  declare reason: string;
  declare changed_by: number;
  declare changed_on: Date;

  static initModel(sequelize: Sequelize): typeof TrnMarksChange {
    TrnMarksChange.init(
      {
        change_id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
        school_id: fk('mst_schools', 'school_id'),
        mark_id: fk('trn_student_marks', 'mark_id'),
        old_marks: { type: DataTypes.DECIMAL(6, 2), allowNull: true, defaultValue: null },
        old_attendance: { type: DataTypes.ENUM(...MARK_ATTENDANCE), allowNull: false },
        new_marks: { type: DataTypes.DECIMAL(6, 2), allowNull: true, defaultValue: null },
        new_attendance: { type: DataTypes.ENUM(...MARK_ATTENDANCE), allowNull: false },
        reason: { type: DataTypes.STRING(500), allowNull: false },
        changed_by: { type: DataTypes.INTEGER, allowNull: false },
        changed_on: { type: DataTypes.DATE, allowNull: false },
      },
      {
        sequelize,
        modelName: 'TrnMarksChange',
        tableName: 'trn_marks_changes',
        freezeTableName: true,
        timestamps: false,
        indexes: [{ name: 'idx_trn_marks_changes_mark', fields: ['mark_id', 'changed_on'] }],
      },
    );
    return TrnMarksChange;
  }
}

// --------------------------------------------------------- trn_exam_remarks

/** The class teacher's overall remark on a student for one exam (shown on the report card). */
export interface TrnExamRemarkAttributes extends Audit {
  remark_id: number;
  school_id: number;
  academic_year_id: number;
  exam_id: number;
  student_id: number;
  remarks: string;
}

export class TrnExamRemark
  extends Model<TrnExamRemarkAttributes, Optional<TrnExamRemarkAttributes, 'remark_id' | AuditOptional>>
  implements TrnExamRemarkAttributes
{
  declare remark_id: number;
  declare school_id: number;
  declare academic_year_id: number;
  declare exam_id: number;
  declare student_id: number;
  declare remarks: string;
  declare created_by: number;
  declare created_on: Date;
  declare updated_by: number | null;
  declare updated_on: Date;

  static initModel(sequelize: Sequelize): typeof TrnExamRemark {
    TrnExamRemark.init(
      {
        remark_id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
        school_id: fk('mst_schools', 'school_id'),
        academic_year_id: fk('mst_academic_years', 'academic_year_id'),
        exam_id: fk('trn_exams', 'exam_id'),
        student_id: fk('mst_student', 'id'),
        remarks: { type: DataTypes.STRING(500), allowNull: false },
        ...auditColumns(),
      },
      {
        sequelize,
        modelName: 'TrnExamRemark',
        tableName: 'trn_exam_remarks',
        ...auditOptions,
        indexes: [
          { name: 'uq_trn_exam_remarks_exam_student', unique: true, fields: ['exam_id', 'student_id'] },
          { name: 'idx_trn_exam_remarks_student', fields: ['student_id', 'academic_year_id'] },
        ],
      },
    );
    return TrnExamRemark;
  }
}
