import { DataTypes, Model, Optional, Sequelize } from 'sequelize';
import type { MstAcademicYear } from './mst-academic-years.model';
import type { MstSchlClass, MstSchlClassSection } from './mst-schl-classes.model';
import type { MstStudent } from './mst-student.model';

const fk = (model: string, key: string, allowNull = false) => ({
  type: DataTypes.INTEGER,
  allowNull,
  references: { model, key },
  onUpdate: 'CASCADE',
  onDelete: 'RESTRICT',
});

// ------------------------------------------------------------ trn_student_class

/**
 * - Studying: in this class this year.
 * - Promoted / Detained: the year is over; the student moved up / repeats the class (a row exists for the next year).
 * - Left: left the school during or at the end of this year. Their roll number is not given to anyone else.
 */
export const STUDENT_CLASS_STATUSES = ['Studying', 'Promoted', 'Detained', 'Left'] as const;
export type StudentClassStatus = (typeof STUDENT_CLASS_STATUSES)[number];

/**
 * Where a student studies in one school year: class, section (NULL when the class has no sections) and roll number.
 * One row per student per year (unique student_id + academic_year_id); past years stay as the student's history.
 *
 * `npm run migrate` also adds a generated column `section_key` (= IFNULL(section_id, 0)) and the unique index
 * uq_trn_student_class_roll (school_id, academic_year_id, class_id, section_key, roll_no): roll numbers can't repeat
 * within a section, or within a class that has no sections (a plain index on section_id would allow repeats there,
 * because MySQL treats NULLs as all different).
 */
export interface TrnStudentClassAttributes {
  id: number;
  school_id: number;
  student_id: number;
  academic_year_id: number;
  class_id: number;
  section_id: number | null;
  roll_no: number | null;
  status: StudentClassStatus;
  created_by: number;
  created_on: Date;
  updated_by: number | null;
  updated_on: Date;
}

export type TrnStudentClassCreationAttributes = Optional<
  TrnStudentClassAttributes,
  'id' | 'section_id' | 'roll_no' | 'status' | 'created_on' | 'updated_by' | 'updated_on'
>;

export class TrnStudentClass
  extends Model<TrnStudentClassAttributes, TrnStudentClassCreationAttributes>
  implements TrnStudentClassAttributes
{
  declare id: number;
  declare school_id: number;
  declare student_id: number;
  declare academic_year_id: number;
  declare class_id: number;
  declare section_id: number | null;
  declare roll_no: number | null;
  declare status: StudentClassStatus;
  declare created_by: number;
  declare created_on: Date;
  declare updated_by: number | null;
  declare updated_on: Date;

  /** Present only when the query includes them. */
  declare student?: MstStudent;
  declare academicYear?: MstAcademicYear;
  declare class?: MstSchlClass;
  declare section?: MstSchlClassSection | null;

  static initModel(sequelize: Sequelize): typeof TrnStudentClass {
    TrnStudentClass.init(
      {
        id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
        school_id: { ...fk('mst_schools', 'school_id'), onUpdate: 'RESTRICT' },
        student_id: fk('mst_student', 'id'),
        academic_year_id: { ...fk('mst_academic_years', 'academic_year_id'), onUpdate: 'RESTRICT' },
        class_id: { ...fk('mst_schl_classes', 'class_id'), onUpdate: 'RESTRICT' },
        // ON UPDATE RESTRICT: MySQL doesn't allow CASCADE on a column a stored generated column (section_key) uses.
        section_id: { ...fk('mst_schl_class_sections', 'section_id', true), onUpdate: 'RESTRICT', defaultValue: null },
        roll_no: { type: DataTypes.SMALLINT.UNSIGNED, allowNull: true, defaultValue: null },
        status: { type: DataTypes.ENUM(...STUDENT_CLASS_STATUSES), allowNull: false, defaultValue: 'Studying' },
        created_by: { type: DataTypes.INTEGER, allowNull: false },
        created_on: { type: DataTypes.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
        updated_by: { type: DataTypes.INTEGER, allowNull: true, defaultValue: null },
        updated_on: { type: DataTypes.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
      },
      {
        sequelize,
        modelName: 'TrnStudentClass',
        tableName: 'trn_student_class',
        freezeTableName: true,
        timestamps: true,
        createdAt: 'created_on',
        updatedAt: 'updated_on',
        indexes: [
          // One class per student per year; also "which class is this student in" (student_id first).
          { name: 'uq_trn_student_class_student_year', unique: true, fields: ['student_id', 'academic_year_id'] },
          // Class / section lists in roll order; every query starts with school + year.
          {
            name: 'idx_trn_student_class_list',
            fields: ['school_id', 'academic_year_id', 'class_id', 'section_id', 'roll_no'],
          },
          // Counts by status, promotion.
          { name: 'idx_trn_student_class_status', fields: ['school_id', 'academic_year_id', 'status'] },
        ],
      },
    );
    return TrnStudentClass;
  }
}

// --------------------------------------------------- trn_student_section_change

/** Why a student was moved to another section. OTHER needs remarks. */
export const SECTION_CHANGE_REASONS = [
  'PARENT_REQUEST',
  'BALANCE_STRENGTH',
  'DISCIPLINE',
  'MEDIUM_CHANGE',
  'ACADEMIC',
  'OTHER',
] as const;
export type SectionChangeReason = (typeof SECTION_CHANGE_REASONS)[number];

/** Log of section moves within a year. Rows are only added, never changed or deleted. */
export interface TrnStudentSectionChangeAttributes {
  change_id: number;
  school_id: number;
  student_id: number;
  academic_year_id: number;
  /** trn_student_class.id of the year the move happened in. */
  student_class_id: number;
  class_id: number;
  from_section_id: number;
  to_section_id: number;
  from_roll_no: number | null;
  to_roll_no: number | null;
  reason_code: SectionChangeReason;
  remarks: string | null;
  /** YYYY-MM-DD: the day the student started in the new section. */
  effective_date: string;
  changed_by: number;
  changed_on: Date;
}

export type TrnStudentSectionChangeCreationAttributes = Optional<
  TrnStudentSectionChangeAttributes,
  'change_id' | 'from_roll_no' | 'to_roll_no' | 'remarks' | 'changed_on'
>;

export class TrnStudentSectionChange
  extends Model<TrnStudentSectionChangeAttributes, TrnStudentSectionChangeCreationAttributes>
  implements TrnStudentSectionChangeAttributes
{
  declare change_id: number;
  declare school_id: number;
  declare student_id: number;
  declare academic_year_id: number;
  declare student_class_id: number;
  declare class_id: number;
  declare from_section_id: number;
  declare to_section_id: number;
  declare from_roll_no: number | null;
  declare to_roll_no: number | null;
  declare reason_code: SectionChangeReason;
  declare remarks: string | null;
  declare effective_date: string;
  declare changed_by: number;
  declare changed_on: Date;

  /** Present only when the query includes them. */
  declare student?: MstStudent;
  declare class?: MstSchlClass;
  declare fromSection?: MstSchlClassSection;
  declare toSection?: MstSchlClassSection;
  declare academicYear?: MstAcademicYear;

  static initModel(sequelize: Sequelize): typeof TrnStudentSectionChange {
    TrnStudentSectionChange.init(
      {
        change_id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
        school_id: fk('mst_schools', 'school_id'),
        student_id: fk('mst_student', 'id'),
        academic_year_id: fk('mst_academic_years', 'academic_year_id'),
        student_class_id: fk('trn_student_class', 'id'),
        class_id: fk('mst_schl_classes', 'class_id'),
        from_section_id: fk('mst_schl_class_sections', 'section_id'),
        to_section_id: fk('mst_schl_class_sections', 'section_id'),
        from_roll_no: { type: DataTypes.SMALLINT.UNSIGNED, allowNull: true, defaultValue: null },
        to_roll_no: { type: DataTypes.SMALLINT.UNSIGNED, allowNull: true, defaultValue: null },
        reason_code: { type: DataTypes.ENUM(...SECTION_CHANGE_REASONS), allowNull: false },
        remarks: { type: DataTypes.STRING(500), allowNull: true, defaultValue: null },
        effective_date: { type: DataTypes.DATEONLY, allowNull: false },
        changed_by: { type: DataTypes.INTEGER, allowNull: false },
        changed_on: { type: DataTypes.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
      },
      {
        sequelize,
        modelName: 'TrnStudentSectionChange',
        tableName: 'trn_student_section_change',
        freezeTableName: true,
        timestamps: false,
        indexes: [
          { name: 'idx_trn_section_change_student', fields: ['student_id', 'academic_year_id'] },
          { name: 'idx_trn_section_change_school', fields: ['school_id', 'academic_year_id', 'changed_on'] },
        ],
      },
    );
    return TrnStudentSectionChange;
  }
}
