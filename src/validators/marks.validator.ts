import { z } from 'zod';
import { MARK_ATTENDANCE } from '../models';
import { positiveIdString } from './class.validator';
import { caseInsensitiveEnum, optionalQueryString, positiveId } from './student.validator';

const optionalId = (field: string) =>
  z.preprocess((v) => (v === null || v === '' ? undefined : v), positiveId(field).optional());
const optionalQueryId = (field: string) => z.preprocess(optionalQueryString, positiveIdString(field).optional());
const requiredQueryId = (field: string) => z.preprocess(optionalQueryString, positiveIdString(field));

const twoDecimals = (n: number) => Number.isInteger(Math.round(n * 100 * 1e6) / 1e6);

const reason = z
  .string({ error: 'reason is required' })
  .trim()
  .min(5, 'reason must be at least 5 characters')
  .max(500, 'reason must be at most 500 characters');

// ------------------------------------------------------- result settings

export const MAX_GRADE_BANDS = 15;

const gradeBand = z.object({
  min_percent: z.coerce
    .number({ error: 'min_percent is required' })
    .min(0, 'min_percent must be 0-100')
    .max(100, 'min_percent must be 0-100')
    .refine(twoDecimals, 'min_percent can have at most 2 decimal places'),
  grade: z
    .string({ error: 'grade is required' })
    .trim()
    .min(1, 'grade is required')
    .max(5, 'grade must be at most 5 characters')
    .regex(/^[A-Za-z0-9+-]+$/, 'grade may contain only letters, digits, + and -'),
  grade_point: z.preprocess(
    (v) => (v === '' ? null : v),
    z.coerce.number().min(0, 'grade_point must be 0-10').max(10, 'grade_point must be 0-10').nullable().optional(),
  ),
  remark: z.preprocess(
    (v) => (v === '' ? null : v),
    z.string().trim().max(50, 'remark must be at most 50 characters').nullable().optional(),
  ),
});

/**
 * Grade bands: a percentage gets the band with the highest min_percent at or below it. One band must start at 0,
 * so every percentage has a grade.
 */
export const gradeScaleSchema = z
  .array(gradeBand, { error: 'grade_scale must be a list of bands' })
  .min(2, 'grade_scale needs at least 2 bands')
  .max(MAX_GRADE_BANDS, `grade_scale can have at most ${MAX_GRADE_BANDS} bands`)
  .superRefine((bands, ctx) => {
    const mins = new Map<number, number>();
    const grades = new Map<string, number>();
    bands.forEach((b, i) => {
      if (mins.has(b.min_percent)) ctx.addIssue({ code: 'custom', path: [i, 'min_percent'], message: `min_percent ${b.min_percent} is used twice` });
      mins.set(b.min_percent, i);
      const g = b.grade.toUpperCase();
      if (grades.has(g)) ctx.addIssue({ code: 'custom', path: [i, 'grade'], message: `Grade ${b.grade} is used twice` });
      grades.set(g, i);
    });
    if (!mins.has(0)) ctx.addIssue({ code: 'custom', path: [], message: 'One band must have min_percent 0, so every percentage gets a grade' });
  });
export type GradeBandInput = z.infer<typeof gradeBand>;

export const saveResultSettingsSchema = z
  .object({
    show_rank_to_families: z.boolean({ error: 'show_rank_to_families must be true or false' }).optional(),
    grade_scale: gradeScaleSchema.optional(),
  })
  .refine((v) => v.show_rank_to_families !== undefined || v.grade_scale !== undefined, {
    message: 'Send show_rank_to_families and / or grade_scale',
    path: ['body'],
  });
export type SaveResultSettingsInput = z.infer<typeof saveResultSettingsSchema>;

// ----------------------------------------------------------- marks sheet

/** Which marks sheet: a paper, and the section when the class has sections. */
export const marksSheetQuerySchema = z.object({
  schedule_id: requiredQueryId('schedule_id'),
  section_id: optionalQueryId('section_id'),
});
export type MarksSheetQuery = z.infer<typeof marksSheetQuerySchema>;

export const MAX_MARKS_ROWS = 300;

const marksValue = z.preprocess(
  (v) => (v === '' ? null : v),
  z.coerce
    .number({ error: 'marks_obtained must be a number' })
    .min(0, 'marks_obtained can\'t be negative')
    .refine(twoDecimals, 'marks_obtained can have at most 2 decimal places')
    .nullable()
    .optional(),
);

export const markEntrySchema = z
  .object({
    student_id: positiveId('student_id'),
    attendance: caseInsensitiveEnum('attendance', MARK_ATTENDANCE).optional().default('Present'),
    marks_obtained: marksValue,
    remarks: z.preprocess(
      (v) => (v === null || (typeof v === 'string' && v.trim() === '') ? undefined : v),
      z.string({ error: 'remarks must be text' }).trim().max(200, 'remarks must be at most 200 characters').optional(),
    ),
  })
  .superRefine((m, ctx) => {
    const has = m.marks_obtained !== undefined && m.marks_obtained !== null;
    if (m.attendance === 'Present' && !has) {
      ctx.addIssue({ code: 'custom', path: ['marks_obtained'], message: 'marks_obtained is required for a Present student' });
    }
    if (m.attendance !== 'Present' && has) {
      ctx.addIssue({ code: 'custom', path: ['marks_obtained'], message: `Leave marks_obtained empty when attendance is ${m.attendance}` });
    }
  });
export type MarkEntryInput = z.infer<typeof markEntrySchema>;

const markEntries = z
  .array(markEntrySchema, { error: 'marks must be a list' })
  .min(1, 'marks must have at least one student')
  .max(MAX_MARKS_ROWS, `marks can have at most ${MAX_MARKS_ROWS} students`)
  .superRefine((list, ctx) => {
    const seen = new Map<number, number>();
    list.forEach((m, i) => {
      const first = seen.get(m.student_id);
      if (first !== undefined) ctx.addIssue({ code: 'custom', path: [i, 'student_id'], message: `Student ${m.student_id} is already in marks.${first}` });
      else seen.set(m.student_id, i);
    });
  });

export const saveMarksSheetSchema = z.object({
  schedule_id: positiveId('schedule_id'),
  section_id: optionalId('section_id'),
  marks: markEntries,
});
export type SaveMarksSheetInput = z.infer<typeof saveMarksSheetSchema>;

export const marksSheetActionSchema = z.object({
  schedule_id: positiveId('schedule_id'),
  section_id: optionalId('section_id'),
});
export type MarksSheetActionInput = z.infer<typeof marksSheetActionSchema>;

export const marksProgressQuerySchema = z.object({ exam_id: requiredQueryId('exam_id') });
export type MarksProgressQuery = z.infer<typeof marksProgressQuerySchema>;

// ----------------------------------------------------------- corrections

export const correctMarksSchema = z
  .object({
    schedule_id: positiveId('schedule_id'),
    student_id: positiveId('student_id'),
    attendance: caseInsensitiveEnum('attendance', MARK_ATTENDANCE).optional().default('Present'),
    marks_obtained: marksValue,
    reason,
  })
  .superRefine((m, ctx) => {
    const has = m.marks_obtained !== undefined && m.marks_obtained !== null;
    if (m.attendance === 'Present' && !has) ctx.addIssue({ code: 'custom', path: ['marks_obtained'], message: 'marks_obtained is required for a Present student' });
    if (m.attendance !== 'Present' && has) ctx.addIssue({ code: 'custom', path: ['marks_obtained'], message: `Leave marks_obtained empty when attendance is ${m.attendance}` });
  });
export type CorrectMarksInput = z.infer<typeof correctMarksSchema>;

// --------------------------------------------------------------- results

export const examResultsQuerySchema = z.object({
  exam_id: requiredQueryId('exam_id'),
  class_id: requiredQueryId('class_id'),
  section_id: optionalQueryId('section_id'),
});
export type ExamResultsQuery = z.infer<typeof examResultsQuerySchema>;

export const reportCardParamSchema = z.object({ student_id: positiveIdString('student_id') });
export type ReportCardParam = z.infer<typeof reportCardParamSchema>;

export const reportCardQuerySchema = z.object({ academic_year_id: optionalQueryId('academic_year_id') });
export const marksAccessQuerySchema = z.object({ academic_year_id: optionalQueryId('academic_year_id') });
export type ReportCardQuery = z.infer<typeof reportCardQuerySchema>;

export const myResultsQuerySchema = z.object({
  student_id: optionalQueryId('student_id'),
  academic_year_id: optionalQueryId('academic_year_id'),
});
export type MyResultsQuery = z.infer<typeof myResultsQuerySchema>;

// ------------------------------------------------------- report-card remarks

export const examRemarksQuerySchema = z.object({
  exam_id: requiredQueryId('exam_id'),
  class_id: requiredQueryId('class_id'),
  section_id: optionalQueryId('section_id'),
});
export type ExamRemarksQuery = z.infer<typeof examRemarksQuerySchema>;

export const saveExamRemarksSchema = z.object({
  exam_id: positiveId('exam_id'),
  class_id: positiveId('class_id'),
  section_id: optionalId('section_id'),
  /** Only the students sent change; an empty remark removes it. */
  remarks: z
    .array(
      z.object({
        student_id: positiveId('student_id'),
        remarks: z.preprocess(
          (v) => (v === null || v === undefined ? '' : v),
          z.string({ error: 'remarks must be text' }).trim().max(500, 'remarks must be at most 500 characters'),
        ),
      }),
      { error: 'remarks must be a list of { student_id, remarks }' },
    )
    .min(1, 'remarks must have at least one student')
    .max(300)
    .refine((l) => new Set(l.map((r) => r.student_id)).size === l.length, 'A student is listed twice'),
});
export type SaveExamRemarksInput = z.infer<typeof saveExamRemarksSchema>;
