import { z } from 'zod';

/** Multipart text fields arrive as strings; treat "" (or whitespace) as "not sent". */
const emptyToUndefined = (v: unknown): unknown => (typeof v === 'string' && v.trim() === '' ? undefined : v);

const requiredString = (field: string, min: number, max: number) =>
  z
    .string({ error: `${field} is required` })
    .trim()
    .min(min, `${field} must be at least ${min} characters`)
    .max(max, `${field} must be at most ${max} characters`);

/** Multipart sends numbers as text: "12" -> 12. */
const positiveId = (field: string) =>
  z.coerce
    .number({ error: `${field} is required` })
    .int(`${field} must be a whole number`)
    .positive(`${field} is required`);

const hexColor = (field: string) =>
  z
    .string({ error: `${field} is required` })
    .trim()
    .regex(/^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/, `${field} must be a hex color like #FFFFFF or #FFF`);

export const schoolRegistrationSchema = z.object({
  school_name: requiredString('school_name', 2, 200),
  founder_name: requiredString('founder_name', 2, 150),
  school_emailid: z
    .string({ error: 'school_emailid is required' })
    .trim()
    .toLowerCase()
    .pipe(z.email('school_emailid must be a valid email address').max(255)),
  // Indian mobile number: 10 digits starting 6-9, optional +91 / 91 / 0 prefix. Stored as 10 digits.
  founder_phone_no: z
    .string({ error: 'founder_phone_no is required' })
    .transform((v) => v.replace(/[\s-]/g, ''))
    .pipe(
      z
        .string()
        .regex(/^(?:\+91|91|0)?[6-9]\d{9}$/, 'founder_phone_no must be a valid 10-digit mobile number'),
    )
    .transform((v) => v.slice(-10)),
  school_code: z.preprocess(
    emptyToUndefined,
    z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z0-9]{2,20}$/, 'school_code must be 2-20 letters or digits')
      .optional(),
  ),
  school_reg_no: z.preprocess(
    emptyToUndefined,
    z.string().trim().max(100, 'school_reg_no must be at most 100 characters').optional(),
  ),
  banner_text_color: hexColor('banner_text_color'),
  banner_background_color: hexColor('banner_background_color'),
  address: requiredString('address', 5, 500),
  // IDs from GET /states, /districts?state_id= and /cities?district_id=. Checked against each other in the service.
  state_id: positiveId('state_id'),
  district_id: positiveId('district_id'),
  city_id: positiveId('city_id'),
  // Indian PIN code: 6 digits, not starting with 0. Spaces are ignored ("520 010" -> "520010").
  pincode: z
    .string({ error: 'pincode is required' })
    .transform((v) => v.replace(/\s/g, ''))
    .pipe(z.string().regex(/^[1-9]\d{5}$/, 'pincode must be a valid 6-digit PIN code')),
});

export type SchoolRegistrationInput = z.infer<typeof schoolRegistrationSchema>;

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const JPEG_SIGNATURE = Buffer.from([0xff, 0xd8, 0xff]);

/** Detects the real image type from the file's first bytes (the client's mimetype can't be trusted). */
const detectImageType = (buffer: Buffer): 'png' | 'jpg' | null => {
  if (buffer.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) return 'png';
  if (buffer.subarray(0, JPEG_SIGNATURE.length).equals(JPEG_SIGNATURE)) return 'jpg';
  return null;
};

/** Validates `req.file` for the `logo` field. Output adds the detected `extension`. */
export const logoFileSchema = z
  .object(
    {
      originalname: z.string(),
      mimetype: z.enum(['image/png', 'image/jpeg', 'image/jpg'], {
        error: 'logo must be a PNG, JPG or JPEG image',
      }),
      size: z.number().positive('logo file is empty'),
      buffer: z.instanceof(Buffer),
    },
    { error: (issue) => (issue.input === undefined ? 'logo is required (PNG, JPG or JPEG)' : 'Invalid logo file') },
  )
  .refine((f) => /\.(png|jpe?g)$/i.test(f.originalname), {
    message: 'logo must have a .png, .jpg or .jpeg extension',
  })
  .transform((f, ctx) => {
    const extension = detectImageType(f.buffer);
    if (!extension) {
      ctx.addIssue({ code: 'custom', message: 'logo content is not a valid PNG or JPEG image' });
      return z.NEVER;
    }
    return { ...f, mimetype: extension === 'png' ? 'image/png' : 'image/jpeg', extension };
  });

export type LogoFile = z.infer<typeof logoFileSchema>;

// ------------------------------------------------------------- list query

import { MST_SCHOOL_STATUSES } from '../models';
import { caseInsensitiveEnum, dropEmptyFields, optionalQueryString, pageNumber } from './student.validator';

export const SCHOOL_LIST_MAX_LIMIT = 100;

/** Query for GET /getSchools (superAdmin only). All optional. */
export const schoolListQuerySchema = z.object({
  page: pageNumber('page', 1),
  limit: pageNumber('limit', 20, SCHOOL_LIST_MAX_LIMIT),
  /** Partial, case-insensitive match on school_name, school_code, school_emailid or founder_name. */
  search: z.preprocess(optionalQueryString, z.string().trim().max(100, 'search must be at most 100 characters').optional()),
  status: z.preprocess(optionalQueryString, caseInsensitiveEnum('status', MST_SCHOOL_STATUSES).optional()),
});

export type SchoolListQuery = z.infer<typeof schoolListQuerySchema>;

/** `/schoolBranding/:school_code`: 2-20 letters / digits, upper-cased. */
export const schoolCodeParamSchema = z.object({
  school_code: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z0-9]{2,20}$/, 'school_code must be 2-20 letters or digits'),
});
export type SchoolCodeParam = z.infer<typeof schoolCodeParamSchema>;

// ------------------------------------------------------------------ update

/**
 * PUT /updateSchool/:school_id: every registration field optional (only what is sent changes), plus `status`.
 * `school_code` can't change (registration numbers and login IDs are built from it). Empty values count as not sent.
 * Works as multipart (with an optional new `logo`) or JSON.
 */
export const updateSchoolSchema = z.preprocess(
  dropEmptyFields,
  schoolRegistrationSchema
    .omit({ school_code: true })
    .partial()
    .extend({ status: caseInsensitiveEnum('status', MST_SCHOOL_STATUSES).optional() }),
);
export type UpdateSchoolInput = z.infer<typeof updateSchoolSchema>;

export const schoolIdParamSchema = z.object({
  school_id: z
    .string()
    .regex(/^[1-9]\d{0,9}$/, 'school_id must be a positive whole number')
    .transform(Number),
});
export type SchoolIdParam = z.infer<typeof schoolIdParamSchema>;
