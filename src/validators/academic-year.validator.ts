import { z } from 'zod';
import { positiveIdString } from './class.validator';
import { isoDate } from './student.validator';

/** "2026-27", "2026-2027", "AY 2026-27". */
const yearName = z
  .string({ error: 'year_name is required' })
  .trim()
  .transform((v) => v.replace(/\s+/g, ' '))
  .pipe(
    z
      .string()
      .min(4, 'year_name must be at least 4 characters')
      .max(20, 'year_name must be at most 20 characters')
      .regex(/^[A-Za-z0-9][A-Za-z0-9 /-]*$/, 'year_name may contain only letters, digits, spaces, / and -'),
  );

const daysBetween = (start: string, end: string) =>
  (Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86_400_000;

/** A school year is 1-13 months long. */
export const MIN_YEAR_DAYS = 28;
export const MAX_YEAR_DAYS = 400;

export const yearDateIssues = (start: string, end: string): Array<{ field: string; message: string }> => {
  const days = daysBetween(start, end);
  if (days <= 0) return [{ field: 'end_date', message: 'end_date must be after start_date' }];
  if (days < MIN_YEAR_DAYS || days > MAX_YEAR_DAYS) {
    return [{ field: 'end_date', message: `A school year must be ${MIN_YEAR_DAYS}-${MAX_YEAR_DAYS} days long` }];
  }
  return [];
};

export const createAcademicYearSchema = z
  .object({
    year_name: yearName,
    start_date: isoDate('start_date'),
    end_date: isoDate('end_date'),
    /** true: becomes the school's current year (the old current year stops being current). */
    is_current: z.boolean({ error: 'is_current must be true or false' }).optional().default(false),
  })
  .superRefine((v, ctx) => {
    for (const issue of yearDateIssues(v.start_date, v.end_date)) {
      ctx.addIssue({ code: 'custom', path: [issue.field], message: issue.message });
    }
  });
export type CreateAcademicYearInput = z.infer<typeof createAcademicYearSchema>;

/** Only the fields sent change; dates are re-checked against the stored ones in the service. */
export const updateAcademicYearSchema = z
  .object({ year_name: yearName, start_date: isoDate('start_date'), end_date: isoDate('end_date') })
  .partial()
  .refine((v) => Object.values(v).some((x) => x !== undefined), {
    message: 'Send year_name, start_date and / or end_date',
    path: ['body'],
  });
export type UpdateAcademicYearInput = z.infer<typeof updateAcademicYearSchema>;

export const academicYearIdParamSchema = z.object({ academic_year_id: positiveIdString('academic_year_id') });
export type AcademicYearIdParam = z.infer<typeof academicYearIdParamSchema>;
