import { z } from 'zod';
import { MST_MASTER_STATUSES } from '../models';
import { caseInsensitiveEnum, dropEmptyFields, optionalQueryString, pageNumber } from './student.validator';

// ------------------------------------------------------------------ fields

/** "Computer  Science" -> "Computer Science". Letters, digits, spaces and & ( ) . , / ' - */
const masterName = (field: string, max = 100) =>
  z
    .string({ error: `${field} is required` })
    .trim()
    .transform((v) => v.replace(/\s+/g, ' '))
    .pipe(
      z
        .string()
        .min(1, `${field} is required`)
        .min(2, `${field} must be at least 2 characters`)
        .max(max, `${field} must be at most ${max} characters`)
        .regex(/^[A-Za-z0-9][A-Za-z0-9 &().,\/'-]*$/, `${field} may contain only letters, digits, spaces and & ( ) . , / ' -`),
    );

/** "mat-101" -> "MAT-101". */
const subjectCode = z
  .string({ error: 'subject_code is required' })
  .trim()
  .toUpperCase()
  .pipe(
    z
      .string()
      .min(1, 'subject_code is required')
      .max(20, 'subject_code must be at most 20 characters')
      .regex(/^[A-Z0-9][A-Z0-9-]*$/, 'subject_code may contain only letters, digits and -'),
  );

const status = caseInsensitiveEnum('status', MST_MASTER_STATUSES);

/**
 * Create: name fields only. New records are always active (status A); `status` is not accepted here
 * (it is stripped if sent) and is changed only through update.
 */
const createSchema = <T extends z.ZodRawShape>(fields: T) => z.object(fields);

/** Update: every field optional, at least one must be sent. "" counts as not sent. */
const updateSchema = <T extends z.ZodRawShape>(fields: T) =>
  z.preprocess(
    dropEmptyFields,
    z
      .object({ ...fields, status })
      .partial()
      .refine((v) => Object.values(v).some((x) => x !== undefined), {
        message: `Send at least one of: ${[...Object.keys(fields), 'status'].join(', ')}`,
        path: ['body'],
      }),
  );

// ------------------------------------------------------------------ schemas

const departmentFields = { department_name: masterName('department_name') };
export const saveDepartmentSchema = createSchema(departmentFields);
export const updateDepartmentSchema = updateSchema(departmentFields);

const teacherRoleFields = { teacher_role_name: masterName('teacher_role_name') };
export const saveTeacherRoleSchema = createSchema(teacherRoleFields);
export const updateTeacherRoleSchema = updateSchema(teacherRoleFields);

const subjectFields = { subject_name: masterName('subject_name'), subject_code: subjectCode };
export const saveSubjectSchema = createSchema(subjectFields);
export const updateSubjectSchema = updateSchema(subjectFields);

export const masterIdParamSchema = z.object({
  id: z
    .string()
    .regex(/^[1-9]\d{0,9}$/, 'id must be a positive whole number')
    .transform(Number),
});

export const MASTER_LIST_MAX_LIMIT = 100;

export const masterListQuerySchema = z.object({
  page: pageNumber('page', 1),
  limit: pageNumber('limit', 20, MASTER_LIST_MAX_LIMIT),
  /** Partial, case-insensitive match on the name (and code, for subjects). */
  search: z.preprocess(optionalQueryString, z.string().trim().max(100, 'search must be at most 100 characters').optional()),
  status: z.preprocess(optionalQueryString, status.optional()),
});

export type MasterIdParam = z.infer<typeof masterIdParamSchema>;
export type MasterListQuery = z.infer<typeof masterListQuerySchema>;
/** Any of the save / update bodies above: column -> value. */
export type MasterInput = Record<string, string | undefined>;

// ------------------------------------------------------------ bulk upload

const ZIP_MAGIC = Buffer.from([0x50, 0x4b, 0x03, 0x04]); // .xlsx is a zip archive

/** The `file` field of a bulk upload: a non-empty .xlsx. */
export const excelFileSchema = z
  .object(
    {
      originalname: z.string(),
      size: z.number().positive('file is empty'),
      buffer: z.instanceof(Buffer),
    },
    { error: (issue) => (issue.input === undefined ? 'file is required (.xlsx)' : 'Invalid file') },
  )
  .refine((f) => /\.xlsx$/i.test(f.originalname) && f.buffer.subarray(0, 4).equals(ZIP_MAGIC), {
    message: 'file must be an Excel .xlsx file (old .xls and .csv are not supported: save as .xlsx)',
  });
