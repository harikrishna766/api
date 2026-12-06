import { z } from 'zod';

export const MAX_NAMES_PER_REQUEST = 50;

/** Collapses inner spaces; letters, digits, spaces and . - ( ) only, e.g. "LKG", "10", "Class 5", "A". */
const nameSchema = (field: string, max: number) =>
  z
    .string({ error: `${field} is required` })
    .trim()
    .transform((v) => v.replace(/\s+/g, ' '))
    .pipe(
      z
        .string()
        .min(1, `${field} is required`)
        .max(max, `${field} must be at most ${max} characters`)
        .regex(/^[A-Za-z0-9][A-Za-z0-9 .()-]*$/, `${field} may contain only letters, digits, spaces and . ( ) -`),
    );

/** Path / query id: "5" -> 5. */
export const positiveIdString = (field: string) =>
  z
    .string({ error: `${field} is required` })
    .trim()
    .regex(/^[1-9]\d{0,9}$/, `${field} must be a positive whole number`)
    .transform(Number);

/** Removes case-insensitive repeats and reports each one at its position in the list. */
const checkNames = (
  one: string,
  many: string,
  v: Record<string, unknown>,
  ctx: z.RefinementCtx,
): void => {
  if (v[one] === undefined && v[many] === undefined) {
    ctx.addIssue({ code: 'custom', path: [one], message: `Send ${one} or ${many}` });
  }
  if (v[one] !== undefined && v[many] !== undefined) {
    ctx.addIssue({ code: 'custom', path: [one], message: `Send either ${one} or ${many}, not both` });
  }
  const seen = new Set<string>();
  ((v[many] as string[] | undefined) ?? []).forEach((name, i) => {
    const key = name.toLowerCase();
    if (seen.has(key)) ctx.addIssue({ code: 'custom', path: [many, i], message: `"${name}" is listed more than once` });
    seen.add(key);
  });
};

const nameList = (many: string, max: number) =>
  z
    .array(nameSchema(many, max), { error: `${many} must be a list of names` })
    .min(1, `${many} must have at least one name`)
    .max(MAX_NAMES_PER_REQUEST, `${many} can have at most ${MAX_NAMES_PER_REQUEST} names`);

// ------------------------------------------------------------------ classes

/** `{ "class_name": "5" }` or `{ "class_names": ["LKG", "UKG", "1"] }`. Output: `{ names: [...] }`. */
export const createClassesSchema = z
  .object({ class_name: nameSchema('class_name', 50).optional(), class_names: nameList('class_names', 50).optional() })
  .superRefine((v, ctx) => checkNames('class_name', 'class_names', v, ctx))
  .transform((v) => ({ names: v.class_names ?? [v.class_name as string] }));
export type CreateClassesInput = z.infer<typeof createClassesSchema>;

export const updateClassSchema = z.object({ class_name: nameSchema('class_name', 50) });
export type UpdateClassInput = z.infer<typeof updateClassSchema>;

/** Every Active class of the school, in the new order (first = lowest, e.g. LKG). Promotion follows this order. */
export const reorderClassesSchema = z.object({
  class_ids: z
    .array(
      z.coerce.number({ error: 'class_ids must be class ids' }).int('class_ids must be class ids').positive('class_ids must be class ids'),
      { error: 'class_ids must be a list of class ids' },
    )
    .min(1, 'class_ids must have at least one class id')
    .max(100, 'class_ids can have at most 100 class ids')
    .superRefine((ids, ctx) => {
      const seen = new Set<number>();
      ids.forEach((id, i) => {
        if (seen.has(id)) ctx.addIssue({ code: 'custom', path: [i], message: `Class ${id} is listed more than once` });
        seen.add(id);
      });
    }),
});
export type ReorderClassesInput = z.infer<typeof reorderClassesSchema>;

export const classIdParamSchema = z.object({ class_id: positiveIdString('class_id') });
export type ClassIdParam = z.infer<typeof classIdParamSchema>;

// ----------------------------------------------------------------- sections

export const MAX_SECTION_STRENGTH = 500;

/** Most students a section takes; null = no limit. */
const maxStrength = z
  .number({ error: 'max_strength must be a whole number or null' })
  .int('max_strength must be a whole number')
  .min(1, 'max_strength must be at least 1')
  .max(MAX_SECTION_STRENGTH, `max_strength must be at most ${MAX_SECTION_STRENGTH}`)
  .nullable();

/**
 * `{ "class_id": 3, "section_name": "A" }` or `{ "class_id": 3, "section_names": ["A", "B"] }`.
 * Optional `max_strength` applies to every section created.
 */
export const createSectionsSchema = z
  .object({
    class_id: z.coerce
      .number({ error: 'class_id is required' })
      .int('class_id must be a positive whole number')
      .positive('class_id must be a positive whole number'),
    section_name: nameSchema('section_name', 20).optional(),
    section_names: nameList('section_names', 20).optional(),
    max_strength: maxStrength.optional(),
  })
  .superRefine((v, ctx) => checkNames('section_name', 'section_names', v, ctx))
  .transform((v) => ({
    class_id: v.class_id,
    names: v.section_names ?? [v.section_name as string],
    max_strength: v.max_strength ?? null,
  }));
export type CreateSectionsInput = z.infer<typeof createSectionsSchema>;

/** Name and / or max_strength (null removes the limit). */
export const updateSectionSchema = z
  .object({ section_name: nameSchema('section_name', 20).optional(), max_strength: maxStrength.optional() })
  .refine((v) => v.section_name !== undefined || v.max_strength !== undefined, {
    message: 'Send section_name and / or max_strength',
    path: ['body'],
  });
export type UpdateSectionInput = z.infer<typeof updateSectionSchema>;

export const sectionIdParamSchema = z.object({ section_id: positiveIdString('section_id') });
export type SectionIdParam = z.infer<typeof sectionIdParamSchema>;

/** `class_id` is optional: without it, every active section of the school is listed. */
export const getSectionsQuerySchema = z.object({
  class_id: z.preprocess(
    (v) => {
      const first = Array.isArray(v) ? v[0] : v;
      return typeof first === 'string' && first.trim() === '' ? undefined : first;
    },
    positiveIdString('class_id').optional(),
  ),
});
export type GetSectionsQuery = z.infer<typeof getSectionsQuerySchema>;
