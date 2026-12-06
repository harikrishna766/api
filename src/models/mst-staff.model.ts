/**
 * School staff (teachers, class teachers, admins, principals) and the classes / subjects a teacher teaches.
 *
 * Every mst_staff row has its own login in mst_users (user_id = employee_no). The staff member's role is the
 * login's role (mst_users.role_id), so it is not stored here a second time.
 */
import { DataTypes, Model, Optional, Sequelize } from 'sequelize';
import { BLOOD_GROUPS, GENDERS } from './mst-student.model';
import type { BloodGroup, Gender } from './mst-student.model';
import type { MstCity, MstDistrict, MstState } from './mst-locations.model';
import type { MstSchlClass, MstSchlClassSection } from './mst-schl-classes.model';
import type { MstDepartment, MstSchoolSubject, MstTeacherRole } from './mst-school-masters.model';
import type { MstUser } from './mst-users.model';

export const MST_STAFF_STATUSES = ['Active', 'Inactive'] as const;
export type MstStaffStatus = (typeof MST_STAFF_STATUSES)[number];

export const MARITAL_STATUSES = ['Single', 'Married', 'Divorced', 'Widowed'] as const;
export type MaritalStatus = (typeof MARITAL_STATUSES)[number];

const fk = (model: string, key: string, allowNull = false) => ({
  type: DataTypes.INTEGER,
  allowNull,
  ...(allowNull ? { defaultValue: null } : {}),
  references: { model, key },
  onUpdate: 'CASCADE',
  onDelete: 'RESTRICT',
});
const text = (length: number) => ({ type: DataTypes.STRING(length), allowNull: false });
const optionalText = (length: number) => ({ type: DataTypes.STRING(length), allowNull: true, defaultValue: null });

// ------------------------------------------------------------------ mst_staff

export interface MstStaffAttributes {
  staff_id: number;
  school_id: number;
  /** "<school_code>SF<4-digit sequence>", e.g. HPS001SF0001. Also the login user_id. */
  employee_no: string;
  /** mst_users.id of the staff member's login. */
  user_id: number;
  first_name: string;
  last_name: string | null;
  gender: Gender;
  /** YYYY-MM-DD */
  dob: string;
  blood_group: BloodGroup | null;
  marital_status: MaritalStatus;
  phone_no: string;
  alt_phone_no: string | null;
  /** Login details are emailed here. */
  email_id: string;
  aadhar_no: string;
  pan_no: string | null;
  qualification: string;
  experience_years: number;
  /** Monthly salary. DECIMAL comes back from MySQL as a string. */
  salary: string | null;
  department_id: number | null;
  /** Designation from mst_teacher_roles (e.g. "Head of Department"); not the login role. */
  teacher_role_id: number | null;
  /** YYYY-MM-DD */
  joining_date: string;
  address: string;
  state_id: number;
  district_id: number;
  city_id: number;
  pin_code: string;
  /** Storage key (not a public URL). NULL until a photo is uploaded. */
  photo_path: string | null;
  /** Only for the classTeacher role: the class (and section) this staff member is class teacher of. */
  class_teacher_class_id: number | null;
  class_teacher_section_id: number | null;
  status: MstStaffStatus;
  created_by: number;
  created_on: Date;
  updated_by: number | null;
  updated_on: Date;
}

export type MstStaffCreationAttributes = Optional<
  MstStaffAttributes,
  | 'staff_id'
  | 'last_name'
  | 'blood_group'
  | 'alt_phone_no'
  | 'pan_no'
  | 'experience_years'
  | 'salary'
  | 'department_id'
  | 'teacher_role_id'
  | 'photo_path'
  | 'class_teacher_class_id'
  | 'class_teacher_section_id'
  | 'status'
  | 'created_on'
  | 'updated_by'
  | 'updated_on'
>;

export class MstStaff extends Model<MstStaffAttributes, MstStaffCreationAttributes> implements MstStaffAttributes {
  declare staff_id: number;
  declare school_id: number;
  declare employee_no: string;
  declare user_id: number;
  declare first_name: string;
  declare last_name: string | null;
  declare gender: Gender;
  declare dob: string;
  declare blood_group: BloodGroup | null;
  declare marital_status: MaritalStatus;
  declare phone_no: string;
  declare alt_phone_no: string | null;
  declare email_id: string;
  declare aadhar_no: string;
  declare pan_no: string | null;
  declare qualification: string;
  declare experience_years: number;
  declare salary: string | null;
  declare department_id: number | null;
  declare teacher_role_id: number | null;
  declare joining_date: string;
  declare address: string;
  declare state_id: number;
  declare district_id: number;
  declare city_id: number;
  declare pin_code: string;
  declare photo_path: string | null;
  declare class_teacher_class_id: number | null;
  declare class_teacher_section_id: number | null;
  declare status: MstStaffStatus;
  declare created_by: number;
  declare created_on: Date;
  declare updated_by: number | null;
  declare updated_on: Date;

  /** Present only when the query includes them. */
  declare user?: MstUser;
  declare department?: MstDepartment | null;
  declare designation?: MstTeacherRole | null;
  declare classTeacherClass?: MstSchlClass | null;
  declare classTeacherSection?: MstSchlClassSection | null;
  declare state?: MstState;
  declare district?: MstDistrict;
  declare city?: MstCity;
  declare subjectMappings?: MstStaffSubjectMapping[];

  static initModel(sequelize: Sequelize): typeof MstStaff {
    MstStaff.init(
      {
        staff_id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
        school_id: fk('mst_schools', 'school_id'),
        employee_no: { ...text(40), unique: 'uq_mst_staff_employee_no' },
        user_id: { ...fk('mst_users', 'id'), unique: 'uq_mst_staff_user_id' },
        first_name: text(100),
        last_name: optionalText(100),
        gender: { type: DataTypes.ENUM(...GENDERS), allowNull: false },
        dob: { type: DataTypes.DATEONLY, allowNull: false },
        blood_group: { type: DataTypes.ENUM(...BLOOD_GROUPS), allowNull: true, defaultValue: null },
        marital_status: { type: DataTypes.ENUM(...MARITAL_STATUSES), allowNull: false },
        phone_no: text(10),
        alt_phone_no: optionalText(10),
        email_id: text(255),
        aadhar_no: text(12),
        pan_no: optionalText(10),
        qualification: text(150),
        experience_years: { type: DataTypes.TINYINT.UNSIGNED, allowNull: false, defaultValue: 0 },
        salary: { type: DataTypes.DECIMAL(10, 2), allowNull: true, defaultValue: null },
        department_id: fk('mst_departments', 'department_id', true),
        teacher_role_id: fk('mst_teacher_roles', 'teacher_role_id', true),
        joining_date: { type: DataTypes.DATEONLY, allowNull: false },
        address: text(500),
        state_id: fk('mst_states', 'state_id'),
        district_id: fk('mst_districts', 'district_id'),
        city_id: fk('mst_citys', 'city_id'),
        pin_code: text(6),
        photo_path: optionalText(500),
        class_teacher_class_id: fk('mst_schl_classes', 'class_id', true),
        class_teacher_section_id: fk('mst_schl_class_sections', 'section_id', true),
        status: { type: DataTypes.ENUM(...MST_STAFF_STATUSES), allowNull: false, defaultValue: 'Active' },
        // mst_users.id of who saved / last changed the record.
        created_by: { type: DataTypes.INTEGER, allowNull: false },
        created_on: { type: DataTypes.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
        updated_by: { type: DataTypes.INTEGER, allowNull: true, defaultValue: null },
        updated_on: { type: DataTypes.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
      },
      {
        sequelize,
        modelName: 'MstStaff',
        tableName: 'mst_staff',
        freezeTableName: true,
        timestamps: true,
        createdAt: 'created_on',
        updatedAt: 'updated_on',
        indexes: [
          // One staff record per person (Aadhaar) and per email within a school.
          { name: 'uq_mst_staff_school_aadhar', unique: true, fields: ['school_id', 'aadhar_no'] },
          { name: 'uq_mst_staff_school_email', unique: true, fields: ['school_id', 'email_id'] },
          { name: 'idx_mst_staff_class_teacher', fields: ['class_teacher_class_id', 'class_teacher_section_id'] },
        ],
      },
    );
    return MstStaff;
  }
}

// ---------------------------------------------------- mst_staff_subject_mappings

/** One row = the staff member teaches `subject_id` in `class_id` (and `section_id`; NULL = every section). */
export interface MstStaffSubjectMappingAttributes {
  mapping_id: number;
  staff_id: number;
  school_id: number;
  class_id: number;
  section_id: number | null;
  subject_id: number;
  created_by: number;
  created_on: Date;
}

export type MstStaffSubjectMappingCreationAttributes = Optional<
  MstStaffSubjectMappingAttributes,
  'mapping_id' | 'section_id' | 'created_on'
>;

export class MstStaffSubjectMapping
  extends Model<MstStaffSubjectMappingAttributes, MstStaffSubjectMappingCreationAttributes>
  implements MstStaffSubjectMappingAttributes
{
  declare mapping_id: number;
  declare staff_id: number;
  declare school_id: number;
  declare class_id: number;
  declare section_id: number | null;
  declare subject_id: number;
  declare created_by: number;
  declare created_on: Date;

  declare class?: MstSchlClass;
  declare section?: MstSchlClassSection | null;
  declare subject?: MstSchoolSubject;

  static initModel(sequelize: Sequelize): typeof MstStaffSubjectMapping {
    MstStaffSubjectMapping.init(
      {
        mapping_id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
        staff_id: { ...fk('mst_staff', 'staff_id'), onDelete: 'CASCADE' },
        school_id: fk('mst_schools', 'school_id'),
        class_id: fk('mst_schl_classes', 'class_id'),
        section_id: fk('mst_schl_class_sections', 'section_id', true),
        subject_id: fk('mst_school_subjects', 'subject_id'),
        created_by: { type: DataTypes.INTEGER, allowNull: false },
        created_on: { type: DataTypes.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
      },
      {
        sequelize,
        modelName: 'MstStaffSubjectMapping',
        tableName: 'mst_staff_subject_mappings',
        freezeTableName: true,
        timestamps: true,
        createdAt: 'created_on',
        updatedAt: false,
        indexes: [
          { name: 'idx_mst_staff_subject_mappings_staff', fields: ['staff_id'] },
          { name: 'idx_mst_staff_subject_mappings_class', fields: ['school_id', 'class_id', 'section_id'] },
        ],
      },
    );
    return MstStaffSubjectMapping;
  }
}
