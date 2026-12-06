import { Router } from 'express';
import { studentController } from '../controllers/student.controller';
import { authenticate, authorize } from '../middlewares/auth.middleware';
import { excelFileUpload, studentFilesUpload } from '../middlewares/upload.middleware';
import { requireJsonBody, validate } from '../middlewares/validate.middleware';
import { ROLE_NAMES } from '../models';
import { asyncHandler } from '../utils';
import { resendLoginSchema } from '../validators/login-details.validator';
import { excelFileSchema } from '../validators/master.validator';
import {
  saveStudentSchema,
  schoolHeadersSchema,
  studentFileSchemas,
  studentIdParamSchema,
  studentListQuerySchema,
  updateStudentSchema,
} from '../validators/student.validator';

const router = Router();

router.get(
  '/getStudentDetails',
  authenticate,
  authorize(ROLE_NAMES.ADMIN, ROLE_NAMES.PRINCIPAL, ROLE_NAMES.CLASS_TEACHER, ROLE_NAMES.TEACHER, ROLE_NAMES.ACCOUNTANT),
  validate({ headers: schoolHeadersSchema, query: studentListQuerySchema }),
  asyncHandler(studentController.getStudentDetails),
);

// JSON body only. The Aadhaar copy and photo are uploaded later via /uploadStudentDocuments.
router.post(
  '/saveStudentDetails',
  authenticate,
  authorize(ROLE_NAMES.ADMIN, ROLE_NAMES.PRINCIPAL, ROLE_NAMES.CLASS_TEACHER),
  requireJsonBody,
  validate({ headers: schoolHeadersSchema, body: saveStudentSchema }),
  asyncHandler(studentController.saveStudentDetails),
);

// Excel bulk upload (same rules as /saveStudentDetails) and its blank template.
// Auth runs before multer so unauthenticated uploads are rejected before the file is read.
router.post(
  '/bulkUploadStudents',
  authenticate,
  authorize(ROLE_NAMES.ADMIN, ROLE_NAMES.PRINCIPAL, ROLE_NAMES.CLASS_TEACHER),
  excelFileUpload,
  validate({ headers: schoolHeadersSchema, file: { field: 'file', schema: excelFileSchema } }),
  asyncHandler(studentController.bulkUploadStudents),
);
router.get(
  '/downloadStudentTemplate',
  authenticate,
  authorize(ROLE_NAMES.ADMIN, ROLE_NAMES.PRINCIPAL, ROLE_NAMES.CLASS_TEACHER),
  asyncHandler(studentController.downloadStudentTemplate),
);

// New password for a parent / student login, or a staff login the caller may manage, emailed to the login's email.
router.post(
  '/resendLoginDetails',
  authenticate,
  authorize(ROLE_NAMES.ADMIN, ROLE_NAMES.PRINCIPAL, ROLE_NAMES.CLASS_TEACHER),
  requireJsonBody,
  validate({ headers: schoolHeadersSchema, body: resendLoginSchema }),
  asyncHandler(studentController.resendLoginDetails),
);

// Parent (own children) or student (self). Auth runs before multer so unauthenticated uploads are rejected
// before the files are read.
router.put(
  '/uploadStudentDocuments/:id',
  authenticate,
  authorize(ROLE_NAMES.PARENT, ROLE_NAMES.STUDENT),
  studentFilesUpload,
  validate({
    params: studentIdParamSchema,
    files: {
      st_addhar: studentFileSchemas.st_addhar.optional(),
      st_photo: studentFileSchemas.st_photo.optional(),
    },
  }),
  asyncHandler(studentController.uploadStudentDocuments),
);

// Partial update: only the fields / files sent are changed.
router.put(
  '/updateStudentDetails/:id',
  authenticate,
  authorize(ROLE_NAMES.ADMIN, ROLE_NAMES.PRINCIPAL, ROLE_NAMES.CLASS_TEACHER),
  studentFilesUpload,
  validate({
    headers: schoolHeadersSchema,
    params: studentIdParamSchema,
    body: updateStudentSchema,
    files: {
      st_addhar: studentFileSchemas.st_addhar.optional(),
      st_photo: studentFileSchemas.st_photo.optional(),
    },
  }),
  asyncHandler(studentController.updateStudentDetails),
);

export default router;
