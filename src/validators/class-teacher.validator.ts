import { z } from 'zod';
import { positiveIdString } from './class.validator';
import { optionalQueryString, positiveId } from './student.validator';

const optionalId = (field: string) => z.preprocess((v) => (v === null || v === '' ? undefined : v), positiveId(field).optional());
const optionalQueryId = (field: string) => z.preprocess(optionalQueryString, positiveIdString(field).optional());
const reason = z.string().trim().max(200, 'reason must be at most 200 characters').optional();

/** A class, with its section when it has sections. */
export const classRefSchema = z.object({ class_id: positiveId('class_id'), section_id: optionalId('section_id') });
export type ClassRefInput = z.infer<typeof classRefSchema>;

export const classTeacherYearQuerySchema = z.object({ academic_year_id: optionalQueryId('academic_year_id') });
export type ClassTeacherYearQuery = z.infer<typeof classTeacherYearQuerySchema>;

export const assignClassTeacherSchema = classRefSchema.extend({
  academic_year_id: optionalId('academic_year_id'),
  staff_id: positiveId('staff_id'),
  /** Take the class from the teacher who has it now. */
  replace: z.boolean().optional(),
  reason,
});
export type AssignClassTeacherInput = z.infer<typeof assignClassTeacherSchema>;

export const removeClassTeacherSchema = classRefSchema.extend({ academic_year_id: optionalId('academic_year_id'), reason });
export type RemoveClassTeacherInput = z.infer<typeof removeClassTeacherSchema>;

export const saveTeacherClassesSchema = z.object({
  academic_year_id: optionalId('academic_year_id'),
  /** The teacher's whole list ([] removes every class). */
  classes: z.array(classRefSchema, { error: 'classes must be a list like [{ "class_id": 3, "section_id": 7 }]' }).max(50),
  replace: z.boolean().optional(),
  reason,
});
export type SaveTeacherClassesInput = z.infer<typeof saveTeacherClassesSchema>;

export const staffIdParamSchema = z.object({ staff_id: positiveIdString('staff_id') });

export const copyClassTeachersSchema = z.object({
  academic_year_id: optionalId('academic_year_id'),
  from_academic_year_id: optionalId('from_academic_year_id'),
  /** same: class 2 keeps its teacher; promoted: the teacher moves up with the class (2 -> 3). */
  mode: z.enum(['same', 'promoted'], { error: 'mode must be "same" or "promoted"' }).default('same'),
  /** true: only show what would be copied. */
  dry_run: z.boolean().default(false),
});
export type CopyClassTeachersInput = z.infer<typeof copyClassTeachersSchema>;

export const classTeacherChangesQuerySchema = z.object({
  academic_year_id: optionalQueryId('academic_year_id'),
  class_id: optionalQueryId('class_id'),
  staff_id: optionalQueryId('staff_id'),
});
export type ClassTeacherChangesQuery = z.infer<typeof classTeacherChangesQuerySchema>;
