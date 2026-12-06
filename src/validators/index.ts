/**
 * Zod request-payload schemas, one file per module, applied with the `validate` middleware:
 *
 *   router.post('/path', validate({ body: someSchema }), controller.handler);
 */
import { z } from 'zod';

export * from './auth.validator';
export * from './school.validator';
export * from './student.validator';
export * from './location.validator';
export * from './class.validator';
export * from './master.validator';

export const idParamSchema = z.object({
  id: z.coerce.number().int().positive(),
});

export const paginationQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export type IdParam = z.infer<typeof idParamSchema>;
export type PaginationQuery = z.infer<typeof paginationQuerySchema>;
export * from './parent.validator';
export * from './login-details.validator';
