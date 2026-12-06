import { z } from 'zod';

/** POST /resendLoginDetails */
export const resendLoginSchema = z.object({
  user_id: z
    .string({ error: 'user_id is required' })
    .trim()
    .min(1, 'user_id is required')
    .max(100, 'user_id must be at most 100 characters'),
});

export type ResendLoginInput = z.infer<typeof resendLoginSchema>;
