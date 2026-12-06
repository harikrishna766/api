import { z } from 'zod';
import { EXAM_STATUSES, EXAM_TYPES } from '../models';
import { positiveIdString } from './class.validator';
import { caseInsensitiveEnum, isoDate, optionalQueryString, positiveId } from './student.validator';

// ------------------------------------------------------------------ helpers

const optionalId = (field: string) =>
  z.preprocess((v) => (v === null || v === '' ? undefined : v), positiveId(field).optional());
const optionalQueryId = (field: string) => z.preprocess(optionalQueryString, positiveIdString(field).optional());

/** Ids with no repeats, reported at their position. */
const idList = (field: string, max: number) =>
  z
    .array(positiveId(field), { error: `${field} must be a list of ids` })
    .min(1, `${field} must have at least one id`)
    .max(max, `${field} can have at most ${max} ids`)
    .superRefine((ids, ctx) => {
      const seen = new Set<number>();
      ids.forEach((id, i) => {
        if (seen.has(id)) ctx.addIssue({ code: 'custom', path: [i], message: `${id} is listed more than once` });
        seen.add(id);
      });
    });

/** "9:30" / "09:30" / "09:30:00" -> "09:30" (24-hour). */
export const clockTime = (field: string) =>
  z
    .string({ error: `${field} is required` })
    .trim()
    .regex(/^([01]?\d|2[0-3]):[0-5]\d(:00)?$/, `${field} must be a 24-hour time HH:MM, e.g. 09:30 or 14:00`)
    .transform((v) => v.slice(0, v.indexOf(':') + 3).padStart(5, '0'));

/** "09:30" -> minutes since midnight. */
export const minutesOf = (hhmm: string): number => {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
};

export const MAX_PAPER_MINUTES = 6 * 60;
export const MIN_PAPER_MINUTES = 15;

const timeRangeIssues = (start: string, end: string): string | null => {
  const minutes = minutesOf(end) - minutesOf(start);
  if (minutes <= 0) return 'end_time must be after start_time';
  if (minutes < MIN_PAPER_MINUTES || minutes > MAX_PAPER_MINUTES) {
    return `A paper must last ${MIN_PAPER_MINUTES} minutes to ${MAX_PAPER_MINUTES / 60} hours`;
  }
  return null;
};

const marks = (field: string) =>
  z.coerce
    .number({ error: `${field} is required` })
    .min(0, `${field} can't be negative`)
    .max(1000, `${field} must be at most 1000`)
    .refine((n) => Number.isInteger(n * 100), `${field} can have at most 2 decimal places`);

const reason = z
  .string({ error: 'reason is required' })
  .trim()
  .min(5, 'reason must be at least 5 characters')
  .max(500, 'reason must be at most 500 characters');

/** "Half Yearly", "Unit Test 1", "Term-1 (2026)". */
const examName = z
  .string({ error: 'exam_name is required' })
  .trim()
  .transform((v) => v.replace(/\s+/g, ' '))
  .pipe(
    z
      .string()
      .min(2, 'exam_name must be at least 2 characters')
      .max(100, 'exam_name must be at most 100 characters')
      .regex(/^[A-Za-z0-9][A-Za-z0-9 .,()/&-]*$/, 'exam_name may contain only letters, digits, spaces and . , ( ) / & -'),
  );

// ------------------------------------------------------------ class subjects

export const MAX_SUBJECTS_PER_CLASS = 30;

export const saveClassSubjectsSchema = z.object({
  class_id: positiveId('class_id'),
  academic_year_id: optionalId('academic_year_id'),
  subjects: z
    .array(
      z.object({
        subject_id: positiveId('subject_id'),
        is_optional: z.boolean({ error: 'is_optional must be true or false' }).optional().default(false),
        /** Timetable: periods a week (0-20). Left out = keep the stored value (0 for a new subject). */
        periods_per_week: z.coerce
          .number({ error: 'periods_per_week must be a number' })
          .int('periods_per_week must be a whole number')
          .min(0)
          .max(20, 'periods_per_week must be at most 20')
          .optional(),
      }),
      { error: 'subjects must be a list of { subject_id, is_optional, periods_per_week }' },
    )
    .min(1, 'subjects must have at least one subject')
    .max(MAX_SUBJECTS_PER_CLASS, `subjects can have at most ${MAX_SUBJECTS_PER_CLASS} subjects`)
    .superRefine((list, ctx) => {
      const seen = new Set<number>();
      list.forEach((s, i) => {
        if (seen.has(s.subject_id)) {
          ctx.addIssue({ code: 'custom', path: [i, 'subject_id'], message: `Subject ${s.subject_id} is listed more than once` });
        }
        seen.add(s.subject_id);
      });
    }),
});
export type SaveClassSubjectsInput = z.infer<typeof saveClassSubjectsSchema>;

export const classSubjectsQuerySchema = z.object({
  class_id: z.preprocess(optionalQueryString, positiveIdString('class_id')),
  academic_year_id: optionalQueryId('academic_year_id'),
});
export type ClassSubjectsQuery = z.infer<typeof classSubjectsQuerySchema>;

// --------------------------------------------------------------------- exams

const examDateIssue = (start: string, end: string) => (end < start ? 'end_date must be on or after start_date' : null);

export const createExamSchema = z
  .object({
    exam_name: examName,
    exam_type: caseInsensitiveEnum('exam_type', EXAM_TYPES),
    start_date: isoDate('start_date'),
    end_date: isoDate('end_date'),
    class_ids: idList('class_ids', 100),
    academic_year_id: optionalId('academic_year_id'),
  })
  .superRefine((v, ctx) => {
    const issue = examDateIssue(v.start_date, v.end_date);
    if (issue) ctx.addIssue({ code: 'custom', path: ['end_date'], message: issue });
  });
export type CreateExamInput = z.infer<typeof createExamSchema>;

/** Only the fields sent change. Dates are checked against the stored ones in the service. */
export const updateExamSchema = z
  .object({
    exam_name: examName,
    exam_type: caseInsensitiveEnum('exam_type', EXAM_TYPES),
    start_date: isoDate('start_date'),
    end_date: isoDate('end_date'),
    class_ids: idList('class_ids', 100),
  })
  .partial()
  .refine((v) => Object.values(v).some((x) => x !== undefined), {
    message: 'Send at least one of exam_name, exam_type, start_date, end_date, class_ids',
    path: ['body'],
  });
export type UpdateExamInput = z.infer<typeof updateExamSchema>;

export const examIdParamSchema = z.object({ exam_id: positiveIdString('exam_id') });
export type ExamIdParam = z.infer<typeof examIdParamSchema>;

export const examsQuerySchema = z.object({
  academic_year_id: optionalQueryId('academic_year_id'),
  class_id: optionalQueryId('class_id'),
  status: z.preprocess(optionalQueryString, caseInsensitiveEnum('status', EXAM_STATUSES).optional()),
});
export type ExamsQuery = z.infer<typeof examsQuerySchema>;

export const cancelSchema = z.object({ reason });
export type CancelInput = z.infer<typeof cancelSchema>;

// ------------------------------------------------------------------ schedule

export const MAX_PAPERS_PER_CLASS = 30;

const paperSchema = z
  .object({
    subject_id: positiveId('subject_id'),
    exam_date: isoDate('exam_date'),
    start_time: clockTime('start_time'),
    end_time: clockTime('end_time'),
    max_marks: marks('max_marks').refine((n) => n > 0, 'max_marks must be more than 0'),
    pass_marks: marks('pass_marks'),
    venue: z.preprocess(
      (v) => (v === null || (typeof v === 'string' && v.trim() === '') ? undefined : v),
      z.string({ error: 'venue must be text' }).trim().max(100, 'venue must be at most 100 characters').optional(),
    ),
  })
  .superRefine((p, ctx) => {
    const issue = timeRangeIssues(p.start_time, p.end_time);
    if (issue) ctx.addIssue({ code: 'custom', path: ['end_time'], message: issue });
    if (p.pass_marks > p.max_marks) {
      ctx.addIssue({ code: 'custom', path: ['pass_marks'], message: 'pass_marks must not be more than max_marks' });
    }
  });
export type PaperInput = z.infer<typeof paperSchema>;

/** The whole timetable of one class for one exam. */
export const saveExamScheduleSchema = z.object({
  exam_id: positiveId('exam_id'),
  class_id: positiveId('class_id'),
  papers: z
    .array(paperSchema, { error: 'papers must be a list' })
    .min(1, 'papers must have at least one paper')
    .max(MAX_PAPERS_PER_CLASS, `papers can have at most ${MAX_PAPERS_PER_CLASS} papers`)
    .superRefine((list, ctx) => {
      const seen = new Map<number, number>();
      list.forEach((p, i) => {
        const first = seen.get(p.subject_id);
        if (first !== undefined) {
          ctx.addIssue({ code: 'custom', path: [i, 'subject_id'], message: `Subject ${p.subject_id} is already in papers.${first}` });
        } else seen.set(p.subject_id, i);
      });
    }),
});
export type SaveExamScheduleInput = z.infer<typeof saveExamScheduleSchema>;

export const copyExamScheduleSchema = z
  .object({
    exam_id: positiveId('exam_id'),
    from_class_id: positiveId('from_class_id'),
    to_class_ids: idList('to_class_ids', 50),
  })
  .superRefine((v, ctx) => {
    const i = v.to_class_ids.indexOf(v.from_class_id);
    if (i >= 0) ctx.addIssue({ code: 'custom', path: ['to_class_ids', i], message: 'Can\'t copy a class onto itself' });
  });
export type CopyExamScheduleInput = z.infer<typeof copyExamScheduleSchema>;

export const examScheduleQuerySchema = z.object({
  exam_id: z.preprocess(optionalQueryString, positiveIdString('exam_id')),
  class_id: optionalQueryId('class_id'),
});
export type ExamScheduleQuery = z.infer<typeof examScheduleQuerySchema>;

export const scheduleIdParamSchema = z.object({ schedule_id: positiveIdString('schedule_id') });
export type ScheduleIdParam = z.infer<typeof scheduleIdParamSchema>;

export const reschedulePaperSchema = z
  .object({
    exam_date: isoDate('exam_date'),
    start_time: clockTime('start_time'),
    end_time: clockTime('end_time'),
    reason,
  })
  .superRefine((v, ctx) => {
    const issue = timeRangeIssues(v.start_time, v.end_time);
    if (issue) ctx.addIssue({ code: 'custom', path: ['end_time'], message: issue });
  });
export type ReschedulePaperInput = z.infer<typeof reschedulePaperSchema>;

// ------------------------------------------------------------ family view

export const myExamsQuerySchema = z.object({ student_id: optionalQueryId('student_id') });
export type MyExamsQuery = z.infer<typeof myExamsQuerySchema>;

export const myExamScheduleQuerySchema = z.object({
  exam_id: z.preprocess(optionalQueryString, positiveIdString('exam_id')),
  student_id: optionalQueryId('student_id'),
});
export type MyExamScheduleQuery = z.infer<typeof myExamScheduleQuerySchema>;
