import { NextFunction, Request, RequestHandler, Response } from 'express';
import { z, ZodError } from 'zod';
import { ApiError } from '../utils';

/** Zod schemas for the parts of a request that should be validated. */
export interface RequestSchemas {
  params?: z.ZodType;
  query?: z.ZodType;
  body?: z.ZodType;
  /** Validated only; `req.headers` is left as it is (re-parse the schema in the controller for typed values). */
  headers?: z.ZodType;
  /** Validates `req.file` (single upload from multer); `field` names it in error messages. */
  file?: { field: string; schema: z.ZodType };
  /** Validates `req.files` from multer `.fields()`: one schema per field, given the field's first file. */
  files?: Record<string, z.ZodType>;
}

export interface FieldError {
  field: string;
  message: string;
}

export const formatZodError = (error: ZodError, prefix?: string): FieldError[] =>
  error.issues.map((issue) => ({
    field: [prefix, ...issue.path.map(String)].filter(Boolean).join('.') || (prefix ?? 'request'),
    message: issue.message,
  }));

/**
 * Validates `req.params`, `req.query`, `req.body` and `req.file` with Zod.
 * Errors from every part are reported together. Parsed (coerced / stripped)
 * values replace the originals so handlers receive clean data.
 *
 * @example
 * router.post('/example', validate({ body: exampleSchema }), controller.create);
 */
export const validate =
  (schemas: RequestSchemas): RequestHandler =>
  async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    const errors: FieldError[] = [];

    const run = async (
      schema: z.ZodType | undefined,
      value: unknown,
      apply: (parsed: unknown) => void,
      prefix?: string,
    ): Promise<void> => {
      if (!schema) return;
      const result = await schema.safeParseAsync(value);
      if (result.success) apply(result.data);
      else errors.push(...formatZodError(result.error, prefix));
    };

    try {
      await run(schemas.headers, req.headers, () => undefined, 'headers');
      await run(schemas.params, req.params, (v) => {
        req.params = v as Request['params'];
      });
      await run(schemas.query, req.query, (v) => {
        Object.defineProperty(req, 'query', { value: v, writable: true, configurable: true });
      });
      await run(schemas.body, req.body ?? {}, (v) => {
        req.body = v;
      });
      await run(schemas.file?.schema, req.file, () => undefined, schemas.file?.field);
      const uploaded = (req.files ?? {}) as Record<string, Express.Multer.File[] | undefined>;
      for (const [field, schema] of Object.entries(schemas.files ?? {})) {
        await run(schema, uploaded[field]?.[0], () => undefined, field);
      }

      if (errors.length > 0) {
        next(ApiError.badRequest('Validation failed', errors));
        return;
      }
      next();
    } catch (error) {
      next(error);
    }
  };

/**
 * Accepts only a JSON body (`Content-Type: application/json`). Anything else (form-data, urlencoded, no body)
 * gets a clear 400 instead of a "field is required" error for every field.
 */
export const requireJsonBody: RequestHandler = (req: Request, _res: Response, next: NextFunction): void => {
  if (req.is('application/json')) {
    next();
    return;
  }
  next(
    ApiError.badRequest('Validation failed', [
      { field: 'body', message: 'Send the body as JSON with the header Content-Type: application/json' },
    ]),
  );
};
