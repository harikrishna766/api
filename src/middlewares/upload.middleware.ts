import { NextFunction, Request, RequestHandler, Response } from 'express';
import multer, { MulterError } from 'multer';
import { config } from '../config/environment';
import { ApiError } from '../utils';

/**
 * Keeps uploads in memory so the storage service decides where they go
 * (local disk today, S3 later). File type is checked by the route's Zod schema.
 */
export const imageUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: config.upload.maxLogoSizeBytes, files: 1, fields: 30 },
});

const studentMulter = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: config.upload.maxStudentFileSizeBytes, files: 2, fields: 40 },
}).fields([
  { name: 'st_addhar', maxCount: 1 },
  { name: 'st_photo', maxCount: 1 },
]);

/** Multipart parser for student registration: `st_addhar` (Aadhaar copy) and `st_photo`. */
export const studentFilesUpload: RequestHandler = (req: Request, res: Response, next: NextFunction) => {
  studentMulter(req, res, (err: unknown) => {
    if (!(err instanceof MulterError)) {
      next(err);
      return;
    }
    const maxMb = Math.round(config.upload.maxStudentFileSizeBytes / 1024 / 1024);
    const message =
      err.code === 'LIMIT_FILE_SIZE'
        ? `File is too large (max ${maxMb} MB)`
        : err.code === 'LIMIT_UNEXPECTED_FILE'
          ? `Unexpected file field "${err.field ?? ''}". Allowed: st_addhar, st_photo (one each)`
          : err.message;
    next(ApiError.badRequest('Validation failed', [{ field: err.field ?? 'file', message }]));
  });
};

const staffPhotoMulter = multer({
  storage: multer.memoryStorage(),
  // Text fields too: save / update accept multipart/form-data so the photo can be sent with the details.
  limits: { fileSize: config.upload.maxStaffPhotoSizeBytes, files: 1, fields: 50 },
}).single('photo');

/** Multipart parser for staff save / update: optional `photo`. Leaves JSON requests untouched. */
export const staffPhotoUpload: RequestHandler = (req: Request, res: Response, next: NextFunction) => {
  staffPhotoMulter(req, res, (err: unknown) => {
    if (!(err instanceof MulterError)) {
      next(err);
      return;
    }
    const maxMb = Math.round(config.upload.maxStaffPhotoSizeBytes / 1024 / 1024);
    const message =
      err.code === 'LIMIT_FILE_SIZE'
        ? `photo is too large (max ${maxMb} MB)`
        : err.code === 'LIMIT_UNEXPECTED_FILE'
          ? `Unexpected file field "${err.field ?? ''}". Send the photo in the "photo" field`
          : err.message;
    next(ApiError.badRequest('Validation failed', [{ field: err.field ?? 'photo', message }]));
  });
};

const excelMulter = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: config.upload.maxBulkFileSizeBytes, files: 1, fields: 5 },
}).single('file');

/** Multipart parser for the Excel bulk uploads: one `.xlsx` in the `file` field. */
export const excelFileUpload: RequestHandler = (req: Request, res: Response, next: NextFunction) => {
  excelMulter(req, res, (err: unknown) => {
    if (!(err instanceof MulterError)) {
      next(err);
      return;
    }
    const maxMb = Math.round(config.upload.maxBulkFileSizeBytes / 1024 / 1024);
    const message =
      err.code === 'LIMIT_FILE_SIZE'
        ? `File is too large (max ${maxMb} MB)`
        : err.code === 'LIMIT_UNEXPECTED_FILE'
          ? `Unexpected file field "${err.field ?? ''}". Send one .xlsx file in the "file" field`
          : err.message;
    next(ApiError.badRequest('Validation failed', [{ field: err.field ?? 'file', message }]));
  });
};
