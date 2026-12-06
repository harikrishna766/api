import { z } from 'zod';
import { BLOOD_GROUPS, GENDERS, MST_STUDENT_STATUSES } from '../models';

// ------------------------------------------------------------------ helpers

export const requiredString = (field: string, min: number, max: number) =>
  z
    .string({ error: `${field} is required` })
    .trim()
    .min(1, `${field} is required`)
    .min(min, `${field} must be at least ${min} characters`)
    .max(max, `${field} must be at most ${max} characters`);

/** Letters, spaces, dots, apostrophes and hyphens (e.g. "K. Ravi Kumar", "D'Souza"). */
export const personName = (field: string, max: number) =>
  requiredString(field, 2, max)
    .transform((v) => v.replace(/\s+/g, ' '))
    .pipe(z.string().regex(/^[A-Za-z][A-Za-z .'-]*$/, `${field} may contain only letters, spaces, . ' and -`));

/** Short descriptive text such as religion / caste ("Hindu", "BC-A", "OC"). */
const label = (field: string) =>
  requiredString(field, 2, 50).pipe(
    z.string().regex(/^[A-Za-z][A-Za-z0-9 ().\/-]*$/, `${field} may contain only letters, digits, spaces and ( ) . / -`),
  );

/** Indian mobile number: 10 digits starting 6-9, optional +91 / 91 / 0 prefix. Stored as 10 digits. */
export const mobile = (field: string) =>
  z
    .string({ error: `${field} is required` })
    .transform((v) => v.replace(/[\s-]/g, ''))
    .pipe(z.string().regex(/^(?:\+91|91|0)?[6-9]\d{9}$/, `${field} must be a valid 10-digit mobile number`))
    .transform((v) => v.slice(-10));

// Verhoeff checksum tables (Aadhaar's last digit is a Verhoeff check digit).
const VERHOEFF_D = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
  [1, 2, 3, 4, 0, 6, 7, 8, 9, 5],
  [2, 3, 4, 0, 1, 7, 8, 9, 5, 6],
  [3, 4, 0, 1, 2, 8, 9, 5, 6, 7],
  [4, 0, 1, 2, 3, 9, 5, 6, 7, 8],
  [5, 9, 8, 7, 6, 0, 4, 3, 2, 1],
  [6, 5, 9, 8, 7, 1, 0, 4, 3, 2],
  [7, 6, 5, 9, 8, 2, 1, 0, 4, 3],
  [8, 7, 6, 5, 9, 3, 2, 1, 0, 4],
  [9, 8, 7, 6, 5, 4, 3, 2, 1, 0],
];
const VERHOEFF_P = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
  [1, 5, 7, 6, 2, 8, 3, 0, 9, 4],
  [5, 8, 0, 3, 7, 9, 6, 1, 4, 2],
  [8, 9, 1, 6, 0, 4, 3, 5, 2, 7],
  [9, 4, 5, 3, 1, 2, 6, 8, 7, 0],
  [4, 2, 8, 6, 5, 7, 3, 9, 0, 1],
  [2, 7, 9, 3, 8, 0, 6, 4, 1, 5],
  [7, 0, 4, 6, 9, 1, 3, 2, 5, 8],
];

export const isValidVerhoeff = (digits: string): boolean => {
  // Zod runs this refine even when the format check before it failed, so non-digits must not reach the tables
  if (!/^\d+$/.test(digits)) return false;
  let c = 0;
  const reversed = digits.split('').reverse();
  for (let i = 0; i < reversed.length; i += 1) {
    c = VERHOEFF_D[c][VERHOEFF_P[i % 8][Number(reversed[i])]];
  }
  return c === 0;
};

/** 12-digit Aadhaar number, first digit 2-9, valid check digit. Spaces / hyphens ignored ("2345 6789 0124"). */
export const aadhaar = (field: string) =>
  z
    .string({ error: `${field} is required` })
    .transform((v) => v.replace(/[\s-]/g, ''))
    .pipe(
      z
        .string()
        .regex(/^[2-9]\d{11}$/, `${field} must be a 12-digit Aadhaar number (cannot start with 0 or 1)`)
        .refine(isValidVerhoeff, `${field} is not a valid Aadhaar number (check digit mismatch)`),
    );

export const positiveId = (field: string) =>
  z.coerce
    .number({ error: `${field} is required` })
    .int(`${field} must be a whole number`)
    .positive(`${field} is required`);

/** Today's date (YYYY-MM-DD) in India, so "today" doesn't flip at 05:30 IST. */
export const todayInIndia = (): string => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });

export const shiftYears = (isoDate: string, years: number): string => {
  const [y, m, d] = isoDate.split('-').map(Number);
  const date = new Date(Date.UTC(y + years, m - 1, d));
  return date.toISOString().slice(0, 10);
};

/** Strict YYYY-MM-DD that is a real calendar date. */
export const isoDate = (field: string) =>
  z
    .string({ error: `${field} is required` })
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/, `${field} must be a date in YYYY-MM-DD format`)
    .refine((v) => {
      const d = new Date(`${v}T00:00:00Z`);
      return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
    }, `${field} is not a valid calendar date`);

export const caseInsensitiveEnum = <T extends readonly [string, ...string[]]>(field: string, values: T) =>
  z
    .string({ error: `${field} is required` })
    .trim()
    .transform((v) => values.find((allowed) => allowed.toLowerCase() === v.toLowerCase()) ?? v)
    .pipe(z.enum(values, { error: `${field} must be one of: ${values.join(', ')}` }));

export const MIN_STUDENT_AGE = 2;
export const MAX_STUDENT_AGE = 25;

// ------------------------------------------------------------------ headers

/** `school_id` and `school_code` request headers (Node lower-cases header names). */
export const schoolHeadersSchema = z.object({
  school_id: z.coerce
    .number({ error: 'school_id header is required' })
    .int('school_id header must be a whole number')
    .positive('school_id header is required'),
  school_code: z
    .string({ error: 'school_code header is required' })
    .trim()
    .toUpperCase()
    .regex(/^[A-Z0-9]{2,20}$/, 'school_code header must be 2-20 letters or digits'),
});

export type SchoolHeaders = z.infer<typeof schoolHeadersSchema>;

// --------------------------------------------------------------------- body

/** Every student form field with its own rules. Shared by save (all required) and update (all optional). */
export const studentFields = {
    first_name: personName('first_name', 100),
    st_dob: isoDate('st_dob'),
    gender: caseInsensitiveEnum('gender', GENDERS),
    blood_group: z
      .string({ error: 'blood_group is required' })
      .transform((v) => v.replace(/\s/g, '').toUpperCase())
      .pipe(z.enum(BLOOD_GROUPS, { error: `blood_group must be one of: ${BLOOD_GROUPS.join(', ')}` })),
    father_name: personName('father_name', 150),
    mother_name: personName('mother_name', 150),
    father_phone_no: mobile('father_phone_no'),
    mother_phone_no: mobile('mother_phone_no'),
    email_id: z
      .string({ error: 'email_id is required' })
      .trim()
      .toLowerCase()
      .pipe(z.email('email_id must be a valid email address').max(255)),
    st_addhar_no: aadhaar('st_addhar_no'),
    father_addhar_no: aadhaar('father_addhar_no'),
    mother_addhar_no: aadhaar('mother_addhar_no'),
    nationality: label('nationality'),
    religion: label('religion'),
    caste: label('caste'),
    address: requiredString('address', 5, 500),
    state_id: positiveId('state_id'),
    district_id: positiveId('district_id'),
    city_id: positiveId('city_id'),
    // Indian PIN code: 6 digits, not starting with 0. Spaces are ignored ("520 010" -> "520010").
    pin_code: z
      .string({ error: 'pin_code is required' })
      .transform((v) => v.replace(/\s/g, ''))
      .pipe(z.string().regex(/^[1-9]\d{5}$/, 'pin_code must be a valid 6-digit PIN code')),
    admission_date: isoDate('admission_date'),
};

/** The values the cross-field rules look at. */
export interface StudentRuleValues {
  st_dob: string;
  admission_date: string;
  st_addhar_no: string;
  father_addhar_no: string;
  mother_addhar_no: string;
}

/**
 * Rules that compare fields with each other or with today's date. Used by the save schema and, on the
 * merged (stored + changed) record, by the update service.
 */
export const studentRuleIssues = (v: StudentRuleValues): Array<{ field: string; message: string }> => {
  const issues: Array<{ field: string; message: string }> = [];
  const today = todayInIndia();
  if (v.st_dob >= today) {
    issues.push({ field: 'st_dob', message: 'st_dob must be in the past' });
  } else if (v.st_dob > shiftYears(today, -MIN_STUDENT_AGE) || v.st_dob < shiftYears(today, -MAX_STUDENT_AGE)) {
    issues.push({ field: 'st_dob', message: `Student must be between ${MIN_STUDENT_AGE} and ${MAX_STUDENT_AGE} years old` });
  }
  if (v.admission_date > today) {
    issues.push({ field: 'admission_date', message: 'admission_date cannot be in the future' });
  }
  if (v.admission_date <= v.st_dob) {
    issues.push({ field: 'admission_date', message: 'admission_date must be after st_dob' });
  }
  const aadhaarFields = ['st_addhar_no', 'father_addhar_no', 'mother_addhar_no'] as const;
  aadhaarFields.forEach((field, i) => {
    const clash = aadhaarFields.slice(0, i).find((other) => v[other] === v[field]);
    if (clash) issues.push({ field, message: `${field} must be different from ${clash}` });
  });
  return issues;
};

/**
 * Save = every student field plus the class the student joins (mst_schl_classes.class_id of the header school) and,
 * when that class has sections, the section. The student is placed there for the school's current year.
 * Changing class / section later: /assignStudentsClass, /changeStudentSection, /promoteStudents.
 */
export const saveStudentSchema = z
  .object({
    ...studentFields,
    class_id: positiveId('class_id'),
    section_id: z.preprocess((v) => (v === null || v === '' ? undefined : v), positiveId('section_id').optional()),
  })
  .superRefine((v, ctx) => {
    for (const issue of studentRuleIssues(v)) {
      ctx.addIssue({ code: 'custom', path: [issue.field], message: issue.message });
    }
  });

export type SaveStudentInput = z.infer<typeof saveStudentSchema>;

/** Multipart text fields arrive as strings; drops "" (or whitespace-only) values so they count as "not sent". */
export const dropEmptyFields = (body: unknown): unknown =>
  body && typeof body === 'object'
    ? Object.fromEntries(
        Object.entries(body as Record<string, unknown>).filter(([, v]) => !(typeof v === 'string' && v.trim() === '')),
      )
    : body;

/**
 * Update: every field optional; only the fields sent are changed. Cross-field rules are checked in the
 * service against the merged record, because a single changed field (e.g. st_dob) must be compared with stored ones.
 */
export const updateStudentSchema = z.preprocess(
  dropEmptyFields,
  z
    .object(studentFields)
    .extend({ status: caseInsensitiveEnum('status', MST_STUDENT_STATUSES) })
    .partial(),
);

export type UpdateStudentInput = z.infer<typeof updateStudentSchema>;

export const studentIdParamSchema = z.object({
  id: z
    .string()
    .regex(/^[1-9]\d{0,9}$/, 'id must be a positive whole number')
    .transform(Number),
});

export type StudentIdParam = z.infer<typeof studentIdParamSchema>;

// -------------------------------------------------------------------- files

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const JPEG_SIGNATURE = Buffer.from([0xff, 0xd8, 0xff]);
const PDF_SIGNATURE = Buffer.from('%PDF-');

type DetectedType = 'png' | 'jpg' | 'pdf';

/** Real file type from the first bytes (the client's mimetype and file name can't be trusted). */
const detectType = (buffer: Buffer): DetectedType | null => {
  if (buffer.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) return 'png';
  if (buffer.subarray(0, JPEG_SIGNATURE.length).equals(JPEG_SIGNATURE)) return 'jpg';
  if (buffer.subarray(0, PDF_SIGNATURE.length).equals(PDF_SIGNATURE)) return 'pdf';
  return null;
};

const CONTENT_TYPES: Record<DetectedType, string> = { png: 'image/png', jpg: 'image/jpeg', pdf: 'application/pdf' };

export const uploadedFile = (field: string, allowed: readonly DetectedType[]) => {
  const names = allowed.map((t) => (t === 'jpg' ? 'JPG/JPEG' : t.toUpperCase())).join(', ');
  return z
    .object(
      {
        originalname: z.string(),
        size: z.number().positive(`${field} file is empty`),
        buffer: z.instanceof(Buffer),
      },
      { error: (issue) => (issue.input === undefined ? `${field} is required (${names})` : `Invalid ${field} file`) },
    )
    .transform((f, ctx) => {
      const extension = detectType(f.buffer);
      if (!extension || !allowed.includes(extension)) {
        ctx.addIssue({ code: 'custom', message: `${field} must be a ${names} file` });
        return z.NEVER;
      }
      return { buffer: f.buffer, size: f.size, extension, contentType: CONTENT_TYPES[extension] };
    });
};

export const studentFileSchemas = {
  st_addhar: uploadedFile('st_addhar', ['png', 'jpg', 'pdf']),
  st_photo: uploadedFile('st_photo', ['png', 'jpg']),
};

export type StudentFile = z.infer<(typeof studentFileSchemas)['st_photo']>;
export interface StudentFiles {
  st_addhar: StudentFile;
  st_photo: StudentFile;
}

// ------------------------------------------------------------- list query

export const STUDENT_LIST_MAX_LIMIT = 100;

/** Optional query value: absent / "" -> undefined; repeated (?a=1&a=2) -> first value. */
export const optionalQueryString = (v: unknown): unknown => {
  const first = Array.isArray(v) ? v[0] : v;
  return typeof first === 'string' && first.trim() === '' ? undefined : first;
};

/** Positive whole number from the query string; `fallback` when not sent. */
export const pageNumber = (field: string, fallback: number, max?: number) =>
  z.preprocess(
    (v) => optionalQueryString(v) ?? String(fallback),
    z
      .string()
      .trim()
      .regex(/^[1-9]\d{0,6}$/, `${field} must be a positive whole number`)
      .transform(Number)
      .refine((n) => max === undefined || n <= max, `${field} must be at most ${max}`),
  );

export const studentListQuerySchema = z.object({
  page: pageNumber('page', 1),
  limit: pageNumber('limit', 20, STUDENT_LIST_MAX_LIMIT),
  /** Matches first_name, father_name, mother_name, st_registration_no or father_phone_no (partial, case-insensitive). */
  search: z.preprocess(
    optionalQueryString,
    z.string().trim().max(100, 'search must be at most 100 characters').optional(),
  ),
  /** Current class / section (the school's current year). */
  class_id: z.preprocess(
    optionalQueryString,
    z.string().trim().regex(/^[1-9]\d{0,9}$/, 'class_id must be a positive whole number').transform(Number).optional(),
  ),
  section_id: z.preprocess(
    optionalQueryString,
    z.string().trim().regex(/^[1-9]\d{0,9}$/, 'section_id must be a positive whole number').transform(Number).optional(),
  ),
  status: z.preprocess(
    optionalQueryString,
    caseInsensitiveEnum('status', MST_STUDENT_STATUSES).optional(),
  ),
});

export type StudentListQuery = z.infer<typeof studentListQuerySchema>;
