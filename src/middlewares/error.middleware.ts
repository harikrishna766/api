import { NextFunction, Request, Response } from 'express';
import { MulterError } from 'multer';
import { BaseError, UniqueConstraintError, ValidationError as SequelizeValidationError } from 'sequelize';
import { ZodError } from 'zod';
import { config } from '../config/environment';
import { HTTP_STATUS, isClientError, isServerError } from '../constants/http-status';
import { ApiErrorResponse } from '../types';
import { ApiError, logger } from '../utils';
import { formatZodError } from './validate.middleware';

interface NormalizedError {
  statusCode: number;
  message: string;
  errors?: unknown;
}

const normalize = (err: unknown): NormalizedError => {
  if (err instanceof ApiError) {
    return { statusCode: err.statusCode, message: err.message, errors: err.details };
  }
  if (err instanceof MulterError) {
    const messages: Partial<Record<MulterError['code'], string>> = {
      LIMIT_FILE_SIZE: `File is too large (max ${Math.round(config.upload.maxLogoSizeBytes / 1024 / 1024)} MB)`,
      LIMIT_UNEXPECTED_FILE: `Unexpected file field "${err.field ?? ''}"`,
      LIMIT_FILE_COUNT: 'Too many files',
    };
    return {
      statusCode: HTTP_STATUS.BAD_REQUEST,
      message: 'Validation failed',
      errors: [{ field: err.field ?? 'file', message: messages[err.code] ?? err.message }],
    };
  }
  if (err instanceof ZodError) {
    return { statusCode: HTTP_STATUS.BAD_REQUEST, message: 'Validation failed', errors: formatZodError(err) };
  }
  if (err instanceof UniqueConstraintError) {
    return {
      statusCode: HTTP_STATUS.CONFLICT,
      message: 'Duplicate entry',
      errors: err.errors.map((e) => ({ field: e.path, message: e.message })),
    };
  }
  if (err instanceof SequelizeValidationError) {
    return {
      statusCode: HTTP_STATUS.BAD_REQUEST,
      message: 'Validation failed',
      errors: err.errors.map((e) => ({ field: e.path, message: e.message })),
    };
  }
  if (err instanceof BaseError) {
    return { statusCode: HTTP_STATUS.INTERNAL_SERVER_ERROR, message: 'Database error' };
  }
  // Malformed JSON body from express.json()
  if (err instanceof SyntaxError && 'body' in err) {
    return { statusCode: HTTP_STATUS.BAD_REQUEST, message: 'Malformed JSON in request body' };
  }
  const { status, statusCode } = (err ?? {}) as { status?: number; statusCode?: number };
  const httpStatus = statusCode ?? status;
  if (typeof httpStatus === 'number' && isClientError(httpStatus)) {
    return { statusCode: httpStatus, message: (err as Error).message || 'Request error' };
  }
  return { statusCode: HTTP_STATUS.INTERNAL_SERVER_ERROR, message: 'Internal Server Error' };
};

// Express identifies error handlers by their 4-argument signature.
// eslint-disable-next-line @typescript-eslint/no-unused-vars
export const errorMiddleware = (err: unknown, req: Request, res: Response, _next: NextFunction): void => {
  const { statusCode, message, errors } = normalize(err);

  if (isServerError(statusCode)) {
    logger.error(`${req.method} ${req.originalUrl} -> ${statusCode} id=${req.id ?? '-'}`, err);
  }

  const body: ApiErrorResponse = { success: false, message };
  if (errors !== undefined) body.errors = errors;
  if (!config.isProduction && err instanceof Error && isServerError(statusCode)) body.stack = err.stack;

  res.status(statusCode).json(body);
};
