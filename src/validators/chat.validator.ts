import { z } from 'zod';

const id = z.number().int().positive();
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

/** Filters carried between messages (sent back by the client as it received them). */
const slotsSchema = z
  .object({
    class_id: id.nullable().optional(),
    section_id: id.nullable().optional(),
    date_from: isoDate.optional(),
    date_to: isoDate.optional(),
    date_label: z.string().max(40).optional(),
    day: z.number().int().min(1).max(7).optional(),
    day_label: z.string().max(40).optional(),
    amount: z.number().min(0).max(100_000_000).optional(),
    period: z.number().int().min(1).max(30).optional(),
    student_id: id.optional(),
    staff_id: id.optional(),
    exam_id: id.optional(),
    all: z.boolean().optional(),
    week: z.boolean().optional(),
    next: z.boolean().optional(),
    confirm: z.boolean().optional(),
    focus: z.enum(['paid', 'pending']).optional(),
    year_id: id.optional(),
    all_years: z.boolean().optional(),
  })
  .strip();

/** A guided form in progress ("register a student"): the step being asked and the answers so far. */
const formSchema = z.object({
  step: z.string().max(40),
  values: z
    .record(z.string().max(40), z.union([z.string().max(600), z.number()]))
    .refine((r) => Object.keys(r).length <= 40, 'too many values'),
  back: z.boolean().optional(),
});

const contextSchema = z.object({ intent: z.string().trim().min(1).max(40), slots: slotsSchema.default({}), form: formSchema.optional() });

export const chatSchema = z.object({
  message: z.string({ error: 'message is required' }).max(300, 'message must be at most 300 characters').default(''),
  /** The `context` of the previous reply, for follow-ups ("only 5-A"). */
  context: contextSchema.nullable().optional(),
  /** A button's action: runs that intent with those filters. */
  action: contextSchema.nullable().optional(),
});
export type ChatBody = z.infer<typeof chatSchema>;

/** School headers are optional here: without them the user's own school is used. */
export const optionalSchoolHeadersSchema = z.object({
  school_id: z.coerce.number().int().positive().optional(),
  school_code: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{2,20}$/).optional(),
});
