/**
 * Layout of the Excel bulk-upload templates kept in templates/.
 * The upload parser reads files by these column names, and `npm run templates` rebuilds the .xlsx files from here,
 * so change a template here, then regenerate.
 */

export interface TemplateColumn {
  /** Header text in row 1; also the API field name. */
  name: string;
  required: boolean;
  width: number;
  /** Shown on the Instructions sheet. */
  rules: string;
  /** Example value on the Instructions sheet (never on the data sheet, so it can't be uploaded by mistake). */
  example: string;
  /** Excel drop-down values. */
  allowed?: readonly string[];
}

export interface BulkTemplate {
  /** File in templates/. */
  fileName: string;
  /** Data sheet; the parser reads it, or the first sheet when it was renamed. */
  sheetName: string;
  /** "departments": used in messages. */
  label: string;
  columns: readonly TemplateColumn[];
  /** Lines on the Instructions sheet below the column list. Default: the school-master rules. */
  instructions?: readonly string[];
}

const NAME_RULES = "Required. 2-100 characters: letters, digits, spaces and & ( ) . , / ' -";

const AADHAAR_RULES = 'Required. 12 digits, not starting with 0 or 1, valid check digit. Spaces / dashes allowed';
const MOBILE_RULES = 'Required. Indian mobile: 10 digits starting 6-9 (+91 / 0 prefix allowed)';
const PERSON_RULES = (max: number) => `Required. 2-${max} characters: letters, spaces and . ' -`;

export const BULK_TEMPLATES = {
  department: {
    fileName: 'departments_bulk_upload_template.xlsx',
    sheetName: 'Departments',
    label: 'departments',
    columns: [
      { name: 'department_name', required: true, width: 40, rules: NAME_RULES, example: 'Computer Science' },
    ],
  },
  teacherRole: {
    fileName: 'teacher_roles_bulk_upload_template.xlsx',
    sheetName: 'TeacherRoles',
    label: 'teacher roles',
    columns: [
      { name: 'teacher_role_name', required: true, width: 40, rules: NAME_RULES, example: 'Head of Department' },
    ],
  },
  subject: {
    fileName: 'subjects_bulk_upload_template.xlsx',
    sheetName: 'Subjects',
    label: 'subjects',
    columns: [
      { name: 'subject_name', required: true, width: 40, rules: NAME_RULES, example: 'Mathematics' },
      {
        name: 'subject_code',
        required: true,
        width: 18,
        rules: 'Required. 1-20 characters: letters, digits and -. Saved in uppercase',
        example: 'MAT-101',
      },
    ],
  },
  student: {
    fileName: 'students_bulk_upload_template.xlsx',
    sheetName: 'Students',
    label: 'students',
    // The same fields and rules as POST /saveStudentDetails.
    columns: [
      { name: 'first_name', required: true, width: 20, rules: PERSON_RULES(100), example: 'Ravi' },
      { name: 'st_dob', required: true, width: 13, rules: 'Required. Date as YYYY-MM-DD. Student must be 2-25 years old', example: '2015-06-10' },
      { name: 'gender', required: true, width: 10, rules: 'Required. Male, Female or Other', example: 'Male', allowed: ['Male', 'Female', 'Other'] },
      { name: 'blood_group', required: true, width: 12, rules: 'Required. A+, A-, B+, B-, AB+, AB-, O+ or O-', example: 'B+', allowed: ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'] },
      { name: 'father_name', required: true, width: 20, rules: PERSON_RULES(150), example: 'K. Suresh' },
      { name: 'mother_name', required: true, width: 20, rules: PERSON_RULES(150), example: 'Lakshmi' },
      { name: 'father_phone_no', required: true, width: 15, rules: MOBILE_RULES, example: '9876543210' },
      { name: 'mother_phone_no', required: true, width: 15, rules: MOBILE_RULES, example: '9876543211' },
      { name: 'email_id', required: true, width: 26, rules: "Required. Parent's email: login details are sent here", example: 'parent@example.com' },
      { name: 'st_addhar_no', required: true, width: 15, rules: `${AADHAAR_RULES}. Unique per school`, example: '234567890124' },
      { name: 'father_addhar_no', required: true, width: 15, rules: `${AADHAAR_RULES}. With mother_addhar_no it identifies the family`, example: '345678901238' },
      { name: 'mother_addhar_no', required: true, width: 15, rules: AADHAAR_RULES, example: '456789012341' },
      { name: 'nationality', required: true, width: 12, rules: 'Required. 2-50 characters', example: 'Indian' },
      { name: 'religion', required: true, width: 12, rules: 'Required. 2-50 characters', example: 'Hindu' },
      { name: 'caste', required: true, width: 10, rules: 'Required. 2-50 characters: letters, digits, spaces and ( ) . / -', example: 'BC-A' },
      { name: 'address', required: true, width: 30, rules: 'Required. 5-500 characters', example: '12 MG Road, Vijayawada' },
      { name: 'state_id', required: true, width: 9, rules: 'Required. Number from GET /states', example: '2' },
      { name: 'district_id', required: true, width: 11, rules: 'Required. Number from GET /districts?state_id=. Must belong to state_id', example: '19' },
      { name: 'city_id', required: true, width: 9, rules: 'Required. Number from GET /cities?district_id=. Must belong to district_id', example: '147' },
      { name: 'pin_code', required: true, width: 10, rules: 'Required. 6 digits, not starting with 0', example: '520010' },
      { name: 'admission_date', required: true, width: 15, rules: 'Required. Date as YYYY-MM-DD. Not in the future, after st_dob', example: '2026-06-01' },
      { name: 'class_name', required: true, width: 12, rules: 'Required. Name of one of the school\'s classes, as in GET /getClasses', example: '5' },
      { name: 'section_name', required: false, width: 13, rules: 'Required when the class has sections (GET /getSections?class_id=); leave empty otherwise', example: 'A' },
    ],
    instructions: [
      'Fill one student per row on the "Students" sheet, starting at row 2. Keep row 1 (the column names) as it is. Blank rows are skipped.',
      'Every cell is text: type dates as YYYY-MM-DD (e.g. 2015-06-10), not as Excel dates.',
      'Siblings: use the same father_addhar_no (or mother_addhar_no) on each row. They share one parent record and one parent login.',
      'A family already registered in the school (same father or mother Aadhaar) is linked; its stored parent details are kept.',
      'Every student gets a login (user ID = registration number); every new family gets a parent login. Login details are emailed to email_id after the upload.',
      'Students are placed in class_name / section_name for the school\'s current academic year and get the next roll numbers of that section, in file order.',
      'The Aadhaar copy and photo are not part of this file: the parent or student uploads them after logging in.',
      'The whole file is checked first: if any row has an error, nothing is saved and every error is listed with its row number.',
      'Save as .xlsx before uploading.',
    ],
  },
  staff: {
    fileName: 'staff_bulk_upload_template.xlsx',
    sheetName: 'Staff',
    label: 'staff',
    // The fields of POST /saveStaffDetails, except photo and class / subject mappings.
    columns: [
      { name: 'role', required: true, width: 13, rules: 'Required. teacher, classTeacher, admin or principal (a principal can upload only teacher / classTeacher)', example: 'teacher', allowed: ['teacher', 'classTeacher', 'admin', 'principal'] },
      { name: 'first_name', required: true, width: 18, rules: PERSON_RULES(100), example: 'Anitha' },
      { name: 'last_name', required: false, width: 16, rules: "Optional. 1-100 characters: letters, spaces and . ' -", example: 'Reddy' },
      { name: 'gender', required: true, width: 10, rules: 'Required. Male, Female or Other', example: 'Female', allowed: ['Male', 'Female', 'Other'] },
      { name: 'dob', required: true, width: 12, rules: 'Required. Date as YYYY-MM-DD. Must be 18-70 years old', example: '1988-04-12' },
      { name: 'blood_group', required: false, width: 12, rules: 'Optional. A+, A-, B+, B-, AB+, AB-, O+ or O-', example: 'O+', allowed: ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'] },
      { name: 'marital_status', required: true, width: 14, rules: 'Required. Single, Married, Divorced or Widowed', example: 'Married', allowed: ['Single', 'Married', 'Divorced', 'Widowed'] },
      { name: 'phone_no', required: true, width: 14, rules: MOBILE_RULES, example: '9876501234' },
      { name: 'alt_phone_no', required: false, width: 14, rules: 'Optional. Indian mobile, different from phone_no', example: '9876501235' },
      { name: 'email_id', required: true, width: 26, rules: 'Required. Unique per school. Login details are sent here', example: 'anitha@example.com' },
      { name: 'aadhar_no', required: true, width: 15, rules: `${AADHAAR_RULES}. Unique per school`, example: '234567890124' },
      { name: 'pan_no', required: false, width: 12, rules: 'Optional. PAN like ABCDE1234F', example: 'ABCDE1234F' },
      { name: 'qualification', required: true, width: 18, rules: 'Required. 2-150 characters', example: 'M.Sc, B.Ed' },
      { name: 'experience_years', required: false, width: 10, rules: 'Optional. Whole number 0-60 (default 0)', example: '8' },
      { name: 'salary', required: false, width: 11, rules: 'Optional. Monthly salary, up to 2 decimals', example: '45000' },
      { name: 'department_name', required: false, width: 20, rules: 'Optional. Name of an active department of the school', example: 'Science' },
      { name: 'designation', required: false, width: 20, rules: 'Optional. Name of an active teacher role of the school', example: 'Senior Teacher' },
      { name: 'joining_date', required: true, width: 13, rules: 'Required. Date as YYYY-MM-DD. After the 18th birthday, at most 1 year ahead', example: '2024-06-01' },
      { name: 'address', required: true, width: 30, rules: 'Required. 5-500 characters', example: '4-12 Gandhi Nagar, Guntur' },
      { name: 'state_id', required: true, width: 9, rules: 'Required. Number from GET /states', example: '2' },
      { name: 'district_id', required: true, width: 11, rules: 'Required. Number from GET /districts?state_id=. Must belong to state_id', example: '19' },
      { name: 'city_id', required: true, width: 9, rules: 'Required. Number from GET /cities?district_id=. Must belong to district_id', example: '147' },
      { name: 'pin_code', required: true, width: 10, rules: 'Required. 6 digits, not starting with 0', example: '522002' },
    ],
    instructions: [
      'Fill one staff member per row on the "Staff" sheet, starting at row 2. Keep row 1 (the column names) as it is. Blank rows are skipped.',
      'Every cell is text: type dates as YYYY-MM-DD (e.g. 1988-04-12), not as Excel dates.',
      'Every staff member gets a login (user ID = employee number, e.g. HPS001SF0001) with the role in the role column. Login details are emailed to email_id after the upload.',
      'Photo, class teacher class and subject mappings are not part of this file: set them with PUT /updateStaffDetails/:id.',
      'The whole file is checked first: if any row has an error, nothing is saved and every error is listed with its row number.',
      'Save as .xlsx before uploading.',
    ],
  },
} as const satisfies Record<string, BulkTemplate>;
