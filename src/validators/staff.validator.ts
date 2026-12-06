import { z } from 'zod';
import { BLOOD_GROUPS, GENDERS, MARITAL_STATUSES, MST_STAFF_STATUSES, ROLE_NAMES } from '../models';
import {
  aadhaar,
  caseInsensitiveEnum,
  dropEmptyFields,
  isoDate,
  mobile,
  optionalQueryString,
  pageNumber,
  personName,
  positiveId,
  requiredString,
  shiftYears,
  todayInIndia,
  uploadedFile,
} from './student.validator';

/** Login roles a staff record can have. The chosen role becomes the login's mst_users.role_id. */
export const STAFF_ROLES = [ROLE_NAMES.TEACHER, ROLE_NAMES.CLASS_TEACHER, ROLE_NAMES.ADMIN, ROLE_NAMES.PRINCIPAL] as const;
export type StaffRole = (typeof STAFF_ROLES)[number];

/** Roles that teach: only these may have subject mappings. */
export const TEACHING_ROLES: readonly StaffRole[] = [ROLE_NAMES.TEACHER, ROLE_NAMES.CLASS_TEACHER];

export const MIN_STAFF_AGE = 18;
export const MAX_STAFF_AGE = 70;
/** A joining date may be planned ahead, but not by more than this. */
const MAX_JOINING_YEARS_AHEAD = 1;
export const MAX_SUBJECT_MAPPINGS = 100;

// ------------------------------------------------------------------ helpers

/** Multipart sends nested values as JSON text: parse it, leave anything else for the schema to reject. */
const jsonText = (v: unknown): unknown => {
  if (typeof v !== 'string') return v;
  try {
    return JSON.parse(v);
  } catch {
    return v;
  }
};

/** "K", "Kumar", "D'Souza": 1-100 characters, letters, spaces, . ' - */
const lastName = requiredString('last_name', 1, 100)
  .transform((v) => v.replace(/\s+/g, ' '))
  .pipe(z.string().regex(/^[A-Za-z][A-Za-z .'-]*$/, "last_name may contain only letters, spaces, . ' and -"));

/** PAN: 5 letters, 4 digits, 1 letter (e.g. ABCDE1234F). Saved in uppercase. */
const pan = z
  .string({ error: 'pan_no must be text' })
  .transform((v) => v.replace(/\s/g, '').toUpperCase())
  .pipe(z.string().regex(/^[A-Z]{5}\d{4}[A-Z]$/, 'pan_no must be a valid PAN (e.g. ABCDE1234F)'));

const experienceYears = z.coerce
  .number({ error: 'experience_years must be a number' })
  .int('experience_years must be a whole number')
  .min(0, 'experience_years cannot be negative')
  .max(60, 'experience_years must be at most 60');

/** Monthly salary: 0 - 9,99,99,999.99, at most 2 decimals. */
const salary = z.coerce
  .number({ error: 'salary must be a number' })
  .min(0, 'salary cannot be negative')
  .max(99_999_999.99, 'salary is too large')
  .refine((n) => Math.abs(n * 100 - Math.round(n * 100)) < 1e-6, 'salary may have at most 2 decimals');

const bloodGroup = z
  .string({ error: 'blood_group must be text' })
  .transform((v) => v.replace(/\s/g, '').toUpperCase())
  .pipe(z.enum(BLOOD_GROUPS, { error: `blood_group must be one of: ${BLOOD_GROUPS.join(', ')}` }));

const optionalId = (field: string) =>
  z.coerce
    .number({ error: `${field} must be a number` })
    .int(`${field} must be a whole number`)
    .positive(`${field} must be a positive number`);

const classTeacherOf = z.preprocess(
  jsonText,
  z.object(
    {
      class_id: positiveId('class_teacher_of.class_id'),
      section_id: optionalId('class_teacher_of.section_id').optional(),
    },
    { error: 'class_teacher_of must be an object like { "class_id": 3, "section_id": 7 }' },
  ),
);

const subjectMapping = z.object({
  class_id: positiveId('class_id'),
  section_id: optionalId('section_id').optional(),
  subject_id: positiveId('subject_id'),
});

const subjectMappings = z.preprocess(
  jsonText,
  z
    .array(subjectMapping, { error: 'subject_mappings must be a list like [{ "class_id": 3, "section_id": 7, "subject_id": 2 }]' })
    .max(MAX_SUBJECT_MAPPINGS, `subject_mappings may have at most ${MAX_SUBJECT_MAPPINGS} entries`),
);

export type ClassTeacherOf = z.infer<typeof classTeacherOf>;

/** The classes a teacher is class teacher of in the current year (any number; [] = none). */
const classTeacherClasses = z.preprocess(
  jsonText,
  z
    .array(
      z.object({ class_id: positiveId('class_id'), section_id: optionalId('section_id').optional() }),
      { error: 'class_teacher_classes must be a list like [{ "class_id": 3, "section_id": 7 }]' },
    )
    .max(50, 'class_teacher_classes can have at most 50 classes'),
);
export type ClassTeacherClasses = z.infer<typeof classTeacherClasses>;
export type SubjectMappingInput = z.infer<typeof subjectMapping>;

// --------------------------------------------------------------------- body

/** Fields every staff record must have. */
const requiredFields = {
  role: caseInsensitiveEnum('role', STAFF_ROLES),
  first_name: personName('first_name', 100),
  gender: caseInsensitiveEnum('gender', GENDERS),
  dob: isoDate('dob'),
  marital_status: caseInsensitiveEnum('marital_status', MARITAL_STATUSES),
  phone_no: mobile('phone_no'),
  email_id: z
    .string({ error: 'email_id is required' })
    .trim()
    .toLowerCase()
    .pipe(z.email('email_id must be a valid email address').max(255)),
  aadhar_no: aadhaar('aadhar_no'),
  qualification: requiredString('qualification', 2, 150),
  joining_date: isoDate('joining_date'),
  address: requiredString('address', 5, 500),
  state_id: positiveId('state_id'),
  district_id: positiveId('district_id'),
  city_id: positiveId('city_id'),
  pin_code: z
    .string({ error: 'pin_code is required' })
    .transform((v) => v.replace(/\s/g, ''))
    .pipe(z.string().regex(/^[1-9]\d{5}$/, 'pin_code must be a valid 6-digit PIN code')),
};

/** Fields that may be left out (and, on update, cleared with null). */
const optionalFields = {
  last_name: lastName,
  blood_group: bloodGroup,
  alt_phone_no: mobile('alt_phone_no'),
  pan_no: pan,
  experience_years: experienceYears,
  salary,
  department_id: optionalId('department_id'),
  teacher_role_id: optionalId('teacher_role_id'),
};

/** The values the cross-field rules look at. */
export interface StaffRuleValues {
  role: StaffRole;
  dob: string;
  joining_date: string;
  phone_no: string;
  alt_phone_no?: string | null;
  class_teacher_of?: ClassTeacherOf | null;
  class_teacher_classes?: ClassTeacherClasses | null;
  subject_mappings?: SubjectMappingInput[] | null;
}

/** Same class + section + subject twice. */
const mappingKey = (m: SubjectMappingInput) => `${m.class_id}:${m.section_id ?? ''}:${m.subject_id}`;

/**
 * Rules that compare fields with each other, with today's date or with the role. Used by the save schema and,
 * on the merged (stored + changed) record, by the update service.
 */
export const staffRuleIssues = (v: StaffRuleValues): Array<{ field: string; message: string }> => {
  const issues: Array<{ field: string; message: string }> = [];
  const today = todayInIndia();
  if (v.dob >= today) {
    issues.push({ field: 'dob', message: 'dob must be in the past' });
  } else if (v.dob > shiftYears(today, -MIN_STAFF_AGE) || v.dob < shiftYears(today, -MAX_STAFF_AGE)) {
    issues.push({ field: 'dob', message: `Staff member must be between ${MIN_STAFF_AGE} and ${MAX_STAFF_AGE} years old` });
  }
  if (v.joining_date < shiftYears(v.dob, MIN_STAFF_AGE)) {
    issues.push({ field: 'joining_date', message: `joining_date must be on or after the ${MIN_STAFF_AGE}th birthday` });
  }
  if (v.joining_date > shiftYears(today, MAX_JOINING_YEARS_AHEAD)) {
    issues.push({ field: 'joining_date', message: `joining_date can be at most ${MAX_JOINING_YEARS_AHEAD} year ahead` });
  }
  if (v.alt_phone_no && v.alt_phone_no === v.phone_no) {
    issues.push({ field: 'alt_phone_no', message: 'alt_phone_no must be different from phone_no' });
  }

  // Any teacher can be given classes (the role then becomes class teacher); other roles can't.
  if (v.class_teacher_of && !TEACHING_ROLES.includes(v.role)) {
    issues.push({ field: 'class_teacher_of', message: `class_teacher_of is only for teachers and class teachers, not the ${v.role} role` });
  }
  if (v.class_teacher_classes?.length && !TEACHING_ROLES.includes(v.role)) {
    issues.push({ field: 'class_teacher_classes', message: `class_teacher_classes is only for teachers and class teachers, not the ${v.role} role` });
  }
  if (v.class_teacher_of && v.class_teacher_classes) {
    issues.push({ field: 'class_teacher_of', message: 'Send class_teacher_classes (the list) or class_teacher_of (one class), not both' });
  }
  const mappings = v.subject_mappings ?? [];
  if (mappings.length > 0 && !TEACHING_ROLES.includes(v.role)) {
    issues.push({ field: 'subject_mappings', message: `subject_mappings are not applicable to the ${v.role} role` });
  }
  const seen = new Map<string, number>();
  mappings.forEach((m, i) => {
    const first = seen.get(mappingKey(m));
    if (first === undefined) seen.set(mappingKey(m), i);
    else issues.push({ field: `subject_mappings.${i}`, message: `Same class, section and subject as subject_mappings.${first}` });
  });
  return issues;
};

const addRuleIssues = (v: StaffRuleValues, ctx: z.RefinementCtx) => {
  for (const issue of staffRuleIssues(v)) {
    ctx.addIssue({ code: 'custom', path: issue.field.split('.'), message: issue.message });
  }
};

/**
 * Save: JSON, or multipart/form-data when a photo is sent (then class_teacher_of / subject_mappings are
 * sent as JSON text).
 */
export const saveStaffSchema = z.preprocess(
  dropEmptyFields,
  z
    .object(requiredFields)
    .extend(z.object(optionalFields).partial().shape)
    .extend({ class_teacher_of: classTeacherOf.optional(), class_teacher_classes: classTeacherClasses.optional(), subject_mappings: subjectMappings.optional() })
    .superRefine(addRuleIssues),
);

export type SaveStaffInput = z.infer<typeof saveStaffSchema>;

/** Sent as null (JSON) or "null" (multipart): clear the value. */
const clearable = <T extends z.ZodType>(schema: T) =>
  z.preprocess((v) => (v === 'null' ? null : v), schema.nullable()).optional();

/**
 * Update: every field optional; only the fields sent change. Optional fields, class_teacher_of and
 * subject_mappings can be cleared with null. subject_mappings, when sent, replaces the whole list ([] clears it).
 * Cross-field rules are checked in the service on the merged record.
 */
export const updateStaffSchema = z.preprocess(
  dropEmptyFields,
  z
    .object(requiredFields)
    .partial()
    .extend({
      last_name: clearable(optionalFields.last_name),
      blood_group: clearable(optionalFields.blood_group),
      alt_phone_no: clearable(optionalFields.alt_phone_no),
      pan_no: clearable(optionalFields.pan_no),
      experience_years: optionalFields.experience_years.optional(),
      salary: clearable(optionalFields.salary),
      department_id: clearable(optionalFields.department_id),
      teacher_role_id: clearable(optionalFields.teacher_role_id),
      class_teacher_of: clearable(classTeacherOf),
      class_teacher_classes: clearable(classTeacherClasses),
      subject_mappings: clearable(subjectMappings),
      status: caseInsensitiveEnum('status', MST_STAFF_STATUSES).optional(),
    }),
);

export type UpdateStaffInput = z.infer<typeof updateStaffSchema>;

export const staffIdParamSchema = z.object({
  id: z
    .string()
    .regex(/^[1-9]\d{0,9}$/, 'id must be a positive whole number')
    .transform(Number),
});

export type StaffIdParam = z.infer<typeof staffIdParamSchema>;

// -------------------------------------------------------------------- files

export const staffPhotoSchema = uploadedFile('photo', ['png', 'jpg']);
export type StaffPhoto = z.infer<typeof staffPhotoSchema>;

// -------------------------------------------------------------- bulk upload

/**
 * One Excel row: the save fields without class / subject mappings (set those later with /updateStaffDetails).
 * Department and designation are given by name and resolved against the school's masters.
 */
export const bulkStaffRowSchema = z
  .object({
    ...requiredFields,
    last_name: lastName.optional(),
    blood_group: bloodGroup.optional(),
    alt_phone_no: mobile('alt_phone_no').optional(),
    pan_no: pan.optional(),
    experience_years: experienceYears.optional(),
    salary: salary.optional(),
    department_name: requiredString('department_name', 1, 100).optional(),
    designation: requiredString('designation', 1, 100).optional(),
  })
  .superRefine(addRuleIssues);

export type BulkStaffRow = z.infer<typeof bulkStaffRowSchema>;

// ------------------------------------------------------------- list query

export const STAFF_LIST_MAX_LIMIT = 100;

const optionalQueryId = (field: string) =>
  z.preprocess(
    optionalQueryString,
    z
      .string()
      .trim()
      .regex(/^[1-9]\d{0,9}$/, `${field} must be a positive whole number`)
      .transform(Number)
      .optional(),
  );

export const staffListQuerySchema = z.object({
  page: pageNumber('page', 1),
  limit: pageNumber('limit', 20, STAFF_LIST_MAX_LIMIT),
  /** Matches first_name, last_name, employee_no, phone_no or email_id (partial, case-insensitive). */
  search: z.preprocess(optionalQueryString, z.string().trim().max(100, 'search must be at most 100 characters').optional()),
  role: z.preprocess(optionalQueryString, caseInsensitiveEnum('role', STAFF_ROLES).optional()),
  department_id: optionalQueryId('department_id'),
  /** Staff who are class teacher of, or teach a subject in, this class. */
  class_id: optionalQueryId('class_id'),
  status: z.preprocess(optionalQueryString, caseInsensitiveEnum('status', MST_STAFF_STATUSES).optional()),
});

export type StaffListQuery = z.infer<typeof staffListQuerySchema>;
