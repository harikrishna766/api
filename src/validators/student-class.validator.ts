import { z } from 'zod';
import { SECTION_CHANGE_REASONS, STUDENT_CLASS_STATUSES } from '../models';
import { positiveIdString } from './class.validator';
import {
  caseInsensitiveEnum,
  isoDate,
  optionalQueryString,
  pageNumber,
  positiveId,
  STUDENT_LIST_MAX_LIMIT,
} from './student.validator';

/** Body id that may be left out (null / "" count as not sent). */
const optionalId = (field: string) =>
  z.preprocess((v) => (v === null || v === '' ? undefined : v), positiveId(field).optional());

/** Query id that may be left out. */
const optionalQueryId = (field: string) => z.preprocess(optionalQueryString, positiveIdString(field).optional());

export const MAX_STUDENTS_PER_REQUEST = 200;

/** List of student ids, no repeats. */
const studentIdList = (field: string, min = 1) =>
  z
    .array(positiveId(field), { error: `${field} must be a list of student ids` })
    .min(min, `${field} must have at least ${min} student id`)
    .max(MAX_STUDENTS_PER_REQUEST, `${field} can have at most ${MAX_STUDENTS_PER_REQUEST} student ids`)
    .superRefine((ids, ctx) => {
      const seen = new Set<number>();
      ids.forEach((id, i) => {
        if (seen.has(id)) ctx.addIssue({ code: 'custom', path: [i], message: `Student ${id} is listed more than once` });
        seen.add(id);
      });
    });

const remarks = z
  .string({ error: 'remarks must be text' })
  .trim()
  .min(5, 'remarks must be at least 5 characters')
  .max(500, 'remarks must be at most 500 characters');

// ---------------------------------------------------------------- placement

/**
 * Places students in a class (and section) for a year. `academic_year_id` defaults to the current year.
 * Students with no class that year are placed; students already in this class without a section get the section;
 * with `correct_existing`, students in another class / section are moved here.
 */
export const assignStudentsClassSchema = z.object({
  class_id: positiveId('class_id'),
  section_id: optionalId('section_id'),
  academic_year_id: optionalId('academic_year_id'),
  student_ids: studentIdList('student_ids'),
  /**
   * true: students already in another class / section that year are moved here as a data correction (wrong class
   * entered at admission). Not logged as a section move; use /changeStudentSection for real mid-year moves.
   */
  correct_existing: z.boolean({ error: 'correct_existing must be true or false' }).optional().default(false),
});
export type AssignStudentsClassInput = z.infer<typeof assignStudentsClassSchema>;

export const studentIdParamSchema = z.object({ student_id: positiveIdString('student_id') });
export type StudentClassIdParam = z.infer<typeof studentIdParamSchema>;

/** Moves a student to another section of the same class in the current year. */
export const changeStudentSectionSchema = z
  .object({
    to_section_id: positiveId('to_section_id'),
    reason_code: caseInsensitiveEnum('reason_code', SECTION_CHANGE_REASONS),
    remarks: z.preprocess((v) => (v === null || (typeof v === 'string' && v.trim() === '') ? undefined : v), remarks.optional()),
    /** Defaults to today. */
    effective_date: isoDate('effective_date').optional(),
  })
  .superRefine((v, ctx) => {
    if (v.reason_code === 'OTHER' && !v.remarks) {
      ctx.addIssue({ code: 'custom', path: ['remarks'], message: 'remarks is required when reason_code is OTHER' });
    }
  });
export type ChangeStudentSectionInput = z.infer<typeof changeStudentSectionSchema>;

export const studentHistoryQuerySchema = z.object({ academic_year_id: optionalQueryId('academic_year_id') });
export type StudentHistoryQuery = z.infer<typeof studentHistoryQuerySchema>;

export const sectionChangesQuerySchema = z.object({
  academic_year_id: optionalQueryId('academic_year_id'),
  class_id: optionalQueryId('class_id'),
  reason_code: z.preprocess(optionalQueryString, caseInsensitiveEnum('reason_code', SECTION_CHANGE_REASONS).optional()),
  page: pageNumber('page', 1),
  limit: pageNumber('limit', 20, STUDENT_LIST_MAX_LIMIT),
});
export type SectionChangesQuery = z.infer<typeof sectionChangesQuerySchema>;

export const classStudentsQuerySchema = z.object({
  class_id: z.preprocess(optionalQueryString, positiveIdString('class_id')),
  section_id: optionalQueryId('section_id'),
  academic_year_id: optionalQueryId('academic_year_id'),
  status: z.preprocess(optionalQueryString, caseInsensitiveEnum('status', STUDENT_CLASS_STATUSES).optional()),
});
export type ClassStudentsQuery = z.infer<typeof classStudentsQuerySchema>;

// ------------------------------------------------------------- roll numbers

export const ROLL_ORDERS = ['alphabetical', 'admission_date', 'gender_then_alphabetical'] as const;
export const ROLL_MODES = ['fill_missing', 'renumber_all'] as const;
export const MAX_ROLL_NO = 999;

export const generateRollNumbersSchema = z
  .object({
    class_id: positiveId('class_id'),
    section_id: optionalId('section_id'),
    academic_year_id: optionalId('academic_year_id'),
    order: caseInsensitiveEnum('order', ROLL_ORDERS).optional().default('alphabetical'),
    mode: caseInsensitiveEnum('mode', ROLL_MODES).optional().default('fill_missing'),
    confirm: z.boolean({ error: 'confirm must be true or false' }).optional(),
  })
  .superRefine((v, ctx) => {
    if (v.mode === 'renumber_all' && v.confirm !== true) {
      ctx.addIssue({
        code: 'custom',
        path: ['confirm'],
        message: 'renumber_all changes every roll number of the section: send "confirm": true',
      });
    }
  });
export type GenerateRollNumbersInput = z.infer<typeof generateRollNumbersSchema>;

export const updateRollNoSchema = z.object({
  roll_no: z.coerce
    .number({ error: 'roll_no is required' })
    .int('roll_no must be a whole number')
    .min(1, 'roll_no must be at least 1')
    .max(MAX_ROLL_NO, `roll_no must be at most ${MAX_ROLL_NO}`),
  /** When another student has this number: true swaps the two numbers, false (default) rejects. */
  swap: z.boolean({ error: 'swap must be true or false' }).optional().default(false),
  academic_year_id: optionalId('academic_year_id'),
});
export type UpdateRollNoInput = z.infer<typeof updateRollNoSchema>;

// ---------------------------------------------------------------- promotion

/**
 * End of year, one class (or one section) at a time. Every Studying student of the class in `from_academic_year_id`
 * (default: the current year) is promoted to `to_class_id` (default: the next class by class_order), except those
 * listed as detained (same class again) or left (leaves the school).
 */
export const promoteStudentsSchema = z
  .object({
    from_academic_year_id: optionalId('from_academic_year_id'),
    to_academic_year_id: positiveId('to_academic_year_id'),
    class_id: positiveId('class_id'),
    section_id: optionalId('section_id'),
    to_class_id: optionalId('to_class_id'),
    /** Section for promoted students. Default: the section with the same name in the new class (5-A -> 6-A). */
    to_section_id: optionalId('to_section_id'),
    detained_student_ids: studentIdList('detained_student_ids', 0).optional().default([]),
    left_student_ids: studentIdList('left_student_ids', 0).optional().default([]),
  })
  .superRefine((v, ctx) => {
    const detained = new Set(v.detained_student_ids);
    v.left_student_ids.forEach((id, i) => {
      if (detained.has(id)) {
        ctx.addIssue({
          code: 'custom',
          path: ['left_student_ids', i],
          message: `Student ${id} is also in detained_student_ids`,
        });
      }
    });
    if (v.from_academic_year_id !== undefined && v.from_academic_year_id === v.to_academic_year_id) {
      ctx.addIssue({
        code: 'custom',
        path: ['to_academic_year_id'],
        message: 'to_academic_year_id must be a different year from from_academic_year_id',
      });
    }
  });
export type PromoteStudentsInput = z.infer<typeof promoteStudentsSchema>;
