import { z } from 'zod';
import { SLOT_TYPES } from '../models';
import { positiveIdString } from './class.validator';
import { clockTime, minutesOf } from './exam.validator';
import { caseInsensitiveEnum, optionalQueryString, positiveId } from './student.validator';

const optionalId = (field: string) =>
  z.preprocess((v) => (v === null || v === '' ? undefined : v), positiveId(field).optional());
const optionalQueryId = (field: string) => z.preprocess(optionalQueryString, positiveIdString(field).optional());
const requiredQueryId = (field: string) => z.preprocess(optionalQueryString, positiveIdString(field));

/** 1 = Monday ... 7 = Sunday. */
const dayOfWeek = (field = 'day_of_week') =>
  z.coerce.number({ error: `${field} must be 1 (Monday) to 7 (Sunday)` }).int().min(1, `${field} must be 1 (Monday) to 7 (Sunday)`).max(7, `${field} must be 1 (Monday) to 7 (Sunday)`);

const label = (field: string, max: number) =>
  z
    .string({ error: `${field} is required` })
    .trim()
    .transform((v) => v.replace(/\s+/g, ' '))
    .pipe(
      z
        .string()
        .min(1, `${field} is required`)
        .max(max, `${field} must be at most ${max} characters`)
        .regex(/^[A-Za-z0-9][A-Za-z0-9 &().,/'+-]*$/, `${field} may contain only letters, digits, spaces and & ( ) . , / ' + -`),
    );

const optionalReason = z.preprocess(
  (v) => (v === '' || v === null ? undefined : v),
  z.string().trim().min(3, 'reason must be at least 3 characters').max(500, 'reason must be at most 500 characters').optional(),
);

// ---------------------------------------------------------- bell schedules

export const MAX_SLOTS = 20;

/**
 * A whole schedule: name and its rows in order. Send `schedule_id` to update one (slots with a `slot_id` are kept and
 * updated, others are added, missing ones removed; a slot used in a timetable can't be removed or made a break).
 */
export const saveBellScheduleSchema = z.object({
  schedule_id: optionalId('schedule_id'),
  academic_year_id: optionalId('academic_year_id'),
  schedule_name: label('schedule_name', 60),
  is_default: z.boolean({ error: 'is_default must be true or false' }).optional(),
  slots: z
    .array(
      z
        .object({
          slot_id: optionalId('slot_id'),
          slot_type: caseInsensitiveEnum('slot_type', SLOT_TYPES),
          label: z.preprocess((v) => (v === '' || v === null ? undefined : v), label('label', 40).optional()),
          start_time: clockTime('start_time'),
          end_time: clockTime('end_time'),
        })
        .superRefine((s, ctx) => {
          const minutes = minutesOf(s.end_time) - minutesOf(s.start_time);
          if (minutes <= 0) ctx.addIssue({ code: 'custom', path: ['end_time'], message: 'end_time must be after start_time' });
          else if (minutes > 240) ctx.addIssue({ code: 'custom', path: ['end_time'], message: 'A slot can be at most 4 hours' });
        }),
      { error: 'slots must be a list' },
    )
    .min(1, 'slots must have at least one period')
    .max(MAX_SLOTS, `slots can have at most ${MAX_SLOTS} rows`)
    .superRefine((slots, ctx) => {
      if (!slots.some((s) => s.slot_type === 'Period')) ctx.addIssue({ code: 'custom', path: [], message: 'A schedule needs at least one Period' });
      for (let i = 1; i < slots.length; i += 1) {
        if (minutesOf(slots[i].start_time) < minutesOf(slots[i - 1].end_time)) {
          ctx.addIssue({ code: 'custom', path: [i, 'start_time'], message: `Starts before row ${i} ends (${slots[i - 1].end_time}): list rows in time order without overlaps` });
        }
      }
      const ids = slots.map((s) => s.slot_id).filter(Boolean);
      if (new Set(ids).size !== ids.length) ctx.addIssue({ code: 'custom', path: [], message: 'The same slot_id is listed twice' });
    }),
});
export type SaveBellScheduleInput = z.infer<typeof saveBellScheduleSchema>;

export const yearQuerySchema = z.object({ academic_year_id: optionalQueryId('academic_year_id') });
export type YearQuery = z.infer<typeof yearQuerySchema>;

/** Every weekday's schedule: schedule_id or null (holiday). Days left out are holidays. */
export const saveSchoolDaysSchema = z.object({
  academic_year_id: optionalId('academic_year_id'),
  days: z
    .array(z.object({ day_of_week: dayOfWeek(), schedule_id: z.preprocess((v) => (v === '' ? null : v), positiveId('schedule_id').nullable()) }), {
      error: 'days must be a list of { day_of_week, schedule_id }',
    })
    .max(7)
    .refine((d) => new Set(d.map((x) => x.day_of_week)).size === d.length, 'A day is listed twice'),
});
export type SaveSchoolDaysInput = z.infer<typeof saveSchoolDaysSchema>;

/**
 * Classes using another schedule on some days. `schedule_id: null` = back to the school's day schedule.
 * `days` default: every working day.
 */
export const saveClassSchedulesSchema = z.object({
  academic_year_id: optionalId('academic_year_id'),
  class_ids: z
    .array(positiveId('class_ids'), { error: 'class_ids must be a list of ids' })
    .min(1, 'class_ids must have at least one class')
    .max(100)
    .refine((ids) => new Set(ids).size === ids.length, 'class_ids has repeated ids'),
  schedule_id: z.preprocess((v) => (v === '' ? null : v), positiveId('schedule_id').nullable()),
  days: z
    .array(dayOfWeek('days'), { error: 'days must be a list of 1-7' })
    .min(1)
    .max(7)
    .refine((d) => new Set(d).size === d.length, 'days has repeated values')
    .optional(),
});
export type SaveClassSchedulesInput = z.infer<typeof saveClassSchedulesSchema>;

export const copyBellSchedulesSchema = z
  .object({ from_academic_year_id: positiveId('from_academic_year_id'), to_academic_year_id: positiveId('to_academic_year_id') })
  .refine((v) => v.from_academic_year_id !== v.to_academic_year_id, { message: 'Pick two different years', path: ['to_academic_year_id'] });
export type CopyBellSchedulesInput = z.infer<typeof copyBellSchedulesSchema>;

// --------------------------------------------------------------- timetable

const sectionRef = {
  class_id: positiveId('class_id'),
  section_id: z.preprocess((v) => (v === '' ? null : v), positiveId('section_id').nullable().optional()),
  academic_year_id: optionalId('academic_year_id'),
};

export const timetableQuerySchema = z.object({
  class_id: requiredQueryId('class_id'),
  section_id: optionalQueryId('section_id'),
  academic_year_id: optionalQueryId('academic_year_id'),
});
export type TimetableQuery = z.infer<typeof timetableQuerySchema>;

export const MAX_ENTRIES = 7 * MAX_SLOTS;

/** The whole grid of a section: every filled cell (cells left out are empty). */
export const saveTimetableSchema = z.object({
  ...sectionRef,
  entries: z
    .array(
      z.object({
        day_of_week: dayOfWeek(),
        slot_id: positiveId('slot_id'),
        subject_id: positiveId('subject_id'),
        staff_id: z.preprocess((v) => (v === '' ? null : v), positiveId('staff_id').nullable().optional()),
        room: z.preprocess((v) => (v === '' || v === null ? undefined : v), z.string().trim().max(50, 'room must be at most 50 characters').optional()),
      }),
      { error: 'entries must be a list' },
    )
    .max(MAX_ENTRIES, `entries can have at most ${MAX_ENTRIES} cells`)
    .superRefine((list, ctx) => {
      const seen = new Map<string, number>();
      list.forEach((e, i) => {
        const key = `${e.day_of_week}:${e.slot_id}`;
        if (seen.has(key)) ctx.addIssue({ code: 'custom', path: [i], message: `Same day and period as entries.${seen.get(key)}` });
        else seen.set(key, i);
      });
    }),
  /** Kept in the change log when the timetable is already published. */
  reason: optionalReason,
});
export type SaveTimetableInput = z.infer<typeof saveTimetableSchema>;

export const timetableRefSchema = z.object(sectionRef);
export type TimetableRef = z.infer<typeof timetableRefSchema>;

export const copyTimetableSchema = z.object({
  from: z.object(sectionRef),
  to: z.object(sectionRef),
  /** Overwrite a target that already has periods. */
  replace: z.boolean({ error: 'replace must be true or false' }).optional().default(false),
});
export type CopyTimetableInput = z.infer<typeof copyTimetableSchema>;

export const teacherTimetableQuerySchema = z.object({
  staff_id: requiredQueryId('staff_id'),
  academic_year_id: optionalQueryId('academic_year_id'),
});
export type TeacherTimetableQuery = z.infer<typeof teacherTimetableQuerySchema>;

export const freeTeachersQuerySchema = z.object({
  day_of_week: z.preprocess(optionalQueryString, dayOfWeek()),
  slot_id: requiredQueryId('slot_id'),
  academic_year_id: optionalQueryId('academic_year_id'),
});
export type FreeTeachersQuery = z.infer<typeof freeTeachersQuerySchema>;

export const myChildTimetableQuerySchema = z.object({ student_id: optionalQueryId('student_id') });
export type MyChildTimetableQuery = z.infer<typeof myChildTimetableQuerySchema>;

/** PDF of a section's timetable (class_id [+ section_id]) or a teacher's (staff_id). */
export const downloadTimetableQuerySchema = z
  .object({
    class_id: optionalQueryId('class_id'),
    section_id: optionalQueryId('section_id'),
    staff_id: optionalQueryId('staff_id'),
    academic_year_id: optionalQueryId('academic_year_id'),
  })
  .refine((v) => !!v.class_id !== !!v.staff_id, { message: 'Send class_id (with section_id) or staff_id', path: ['class_id'] });
export type DownloadTimetableQuery = z.infer<typeof downloadTimetableQuerySchema>;
