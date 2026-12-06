import { z } from 'zod';
import { aadhaar, optionalQueryString } from './student.validator';

/** GET /getParentDetails: one Aadhaar number, matched against both the father's and the mother's. */
export const parentSearchQuerySchema = z.object({
  aadhar_no: z.preprocess(optionalQueryString, aadhaar('aadhar_no')),
});

export type ParentSearchQuery = z.infer<typeof parentSearchQuerySchema>;
