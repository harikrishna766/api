import { NextFunction, Request, Response } from 'express';
import { ApiError } from '../utils';

export const notFoundMiddleware = (req: Request, _res: Response, next: NextFunction): void => {
  next(ApiError.notFound(`Route not found: ${req.method} ${req.originalUrl}`));
};
