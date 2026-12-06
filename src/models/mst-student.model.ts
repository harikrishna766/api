import { DataTypes, Model, Optional, Sequelize } from 'sequelize';
import type { MstCity, MstDistrict, MstState } from './mst-locations.model';
import type { MstParent } from './mst-parent.model';
import type { MstSchlClass, MstSchlClassSection } from './mst-schl-classes.model';

export const MST_STUDENT_STATUSES = ['Active', 'Inactive'] as const;
export type MstStudentStatus = (typeof MST_STUDENT_STATUSES)[number];

export const GENDERS = ['Male', 'Female', 'Other'] as const;
export type Gender = (typeof GENDERS)[number];

export const BLOOD_GROUPS = ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'] as const;
export type BloodGroup = (typeof BLOOD_GROUPS)[number];

/** Shape of a row in `mst_student`. */
export interface MstStudentAttributes {
  id: number;
  school_id: number;
  school_code: string;
  /** "<school_code>ST<4-digit sequence>", e.g. HPS001ST0001. */
  st_registration_no: string;
  first_name: string;
  /** YYYY-MM-DD */
  st_dob: string;
  gender: Gender;
  blood_group: BloodGroup;
  /** mst_parent.parent_id. Siblings share one parent row. */
  parent_id: number;
  st_addhar_no: string;
  nationality: string;
  religion: string;
  caste: string;
  state_id: number;
  district_id: number;
  city_id: number;
  pin_code: string;
  /** YYYY-MM-DD */
  admission_date: string;
  /** mst_schl_classes.class_id the student was admitted into. NULL only for students saved before classes were linked. */
  join_class_id: number | null;
  /**
   * Copy of the student's class / section in the school's current year (trn_student_class), so student lists can
   * filter by class without reading the history table. Kept in step by studentClassService; NULL = not placed.
   */
  current_class_id: number | null;
  current_section_id: number | null;
  /**
   * Storage keys (not public URLs): Aadhaar copy and photo are private files.
   * NULL until the parent / student uploads them (PUT /uploadStudentDocuments/:id).
   */
  st_addhar_path: string | null;
  st_photo_path: string | null;
  status: MstStudentStatus;
  created_by: number;
  created_on: Date;
  updated_by: number | null;
  updated_on: Date;
}

export type MstStudentCreationAttributes = Optional<
  MstStudentAttributes,
  | 'id'
  | 'join_class_id'
  | 'current_class_id'
  | 'current_section_id'
  | 'st_addhar_path'
  | 'st_photo_path'
  | 'status'
  | 'created_on'
  | 'updated_by'
  | 'updated_on'
>;

export class MstStudent
  extends Model<MstStudentAttributes, MstStudentCreationAttributes>
  implements MstStudentAttributes
{
  declare id: number;
  declare school_id: number;
  declare school_code: string;
  declare st_registration_no: string;
  declare first_name: string;
  declare st_dob: string;
  declare gender: Gender;
  declare blood_group: BloodGroup;
  declare parent_id: number;
  declare st_addhar_no: string;
  declare nationality: string;
  declare religion: string;
  declare caste: string;
  declare state_id: number;
  declare district_id: number;
  declare city_id: number;
  declare pin_code: string;
  declare admission_date: string;
  declare join_class_id: number | null;
  declare current_class_id: number | null;
  declare current_section_id: number | null;
  declare st_addhar_path: string | null;
  declare st_photo_path: string | null;
  declare status: MstStudentStatus;
  declare created_by: number;
  declare created_on: Date;
  declare updated_by: number | null;
  declare updated_on: Date;

  /** Present only when the query includes them. */
  declare state?: MstState;
  declare district?: MstDistrict;
  declare city?: MstCity;
  declare parent?: MstParent;
  declare joinClass?: MstSchlClass | null;
  declare currentClass?: MstSchlClass | null;
  declare currentSection?: MstSchlClassSection | null;

  static initModel(sequelize: Sequelize): typeof MstStudent {
    const fk = (model: string, key: string) => ({
      type: DataTypes.INTEGER,
      allowNull: false,
      references: { model, key },
      onUpdate: 'CASCADE',
      onDelete: 'RESTRICT',
    });
    const text = (length: number) => ({ type: DataTypes.STRING(length), allowNull: false });

    MstStudent.init(
      {
        id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
        school_id: fk('mst_schools', 'school_id'),
        school_code: text(20),
        st_registration_no: { ...text(40), unique: 'uq_mst_student_registration_no' },
        first_name: text(100),
        st_dob: { type: DataTypes.DATEONLY, allowNull: false },
        gender: { type: DataTypes.ENUM(...GENDERS), allowNull: false },
        blood_group: { type: DataTypes.ENUM(...BLOOD_GROUPS), allowNull: false },
        parent_id: fk('mst_parent', 'parent_id'),
        st_addhar_no: text(12),
        nationality: text(50),
        religion: text(50),
        caste: text(50),
        state_id: fk('mst_states', 'state_id'),
        district_id: fk('mst_districts', 'district_id'),
        city_id: fk('mst_citys', 'city_id'),
        pin_code: text(6),
        admission_date: { type: DataTypes.DATEONLY, allowNull: false },
        join_class_id: { ...fk('mst_schl_classes', 'class_id'), allowNull: true, defaultValue: null },
        current_class_id: { ...fk('mst_schl_classes', 'class_id'), allowNull: true, defaultValue: null },
        current_section_id: { ...fk('mst_schl_class_sections', 'section_id'), allowNull: true, defaultValue: null },
        st_addhar_path: { type: DataTypes.STRING(500), allowNull: true, defaultValue: null },
        st_photo_path: { type: DataTypes.STRING(500), allowNull: true, defaultValue: null },
        status: { type: DataTypes.ENUM(...MST_STUDENT_STATUSES), allowNull: false, defaultValue: 'Active' },
        // mst_users.id of the staff member who saved the record.
        created_by: { type: DataTypes.INTEGER, allowNull: false },
        created_on: { type: DataTypes.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
        updated_by: { type: DataTypes.INTEGER, allowNull: true, defaultValue: null },
        updated_on: { type: DataTypes.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
      },
      {
        sequelize,
        modelName: 'MstStudent',
        tableName: 'mst_student',
        freezeTableName: true,
        timestamps: true,
        createdAt: 'created_on',
        updatedAt: 'updated_on',
        indexes: [
          // One student per Aadhaar number within a school.
          {
            name: 'uq_mst_student_school_aadhaar',
            unique: true,
            fields: ['school_id', 'school_code', 'st_addhar_no'],
          },
          // Student list filtered by the current class / section.
          { name: 'idx_mst_student_current_class', fields: ['school_id', 'current_class_id', 'current_section_id'] },
        ],
      },
    );
    return MstStudent;
  }
}
