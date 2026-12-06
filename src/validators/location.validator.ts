import { z } from 'zod';

/** Query-string id: "2" -> 2. Missing / empty -> "is required"; "abc", "0", "1.5" -> "must be a positive whole number". */
const requiredId = (field: string) =>
  z
    .string({ error: `${field} is required` })
    .trim()
    .min(1, { error: `${field} is required`, abort: true })
    .regex(/^\d+$/, `${field} must be a positive whole number`)
    .transform(Number)
    .pipe(z.number().int().positive(`${field} must be a positive whole number`));

export const districtsQuerySchema = z.object({ state_id: requiredId('state_id') });
export const citiesQuerySchema = z.object({ district_id: requiredId('district_id') });

export type DistrictsQuery = z.infer<typeof districtsQuerySchema>;
export type CitiesQuery = z.infer<typeof citiesQuerySchema>;
