import { Router } from 'express';
import { schoolController } from '../controllers/school.controller';
import { authenticate, authorize } from '../middlewares/auth.middleware';
import { imageUpload } from '../middlewares/upload.middleware';
import { validate } from '../middlewares/validate.middleware';
import { ROLE_NAMES } from '../models';
import { asyncHandler } from '../utils';
import {
  logoFileSchema,
  schoolCodeParamSchema,
  schoolIdParamSchema,
  schoolListQuerySchema,
  schoolRegistrationSchema,
  updateSchoolSchema,
} from '../validators/school.validator';

const router = Router();

// Public (no login): name, logo URL and colours of an active school, for the login page and app header.
router.get('/schoolBranding/:school_code', validate({ params: schoolCodeParamSchema }), asyncHandler(schoolController.getSchoolBranding));

// List all schools: super admin only.
router.get(
  '/getSchools',
  authenticate,
  authorize(ROLE_NAMES.SUPER_ADMIN),
  validate({ query: schoolListQuerySchema }),
  asyncHandler(schoolController.getSchools),
);

// Auth runs before multer so unauthenticated uploads are rejected before the file is read.
router.post(
  '/schoolRegistration',
  authenticate,
  authorize(ROLE_NAMES.SUPER_ADMIN),
  imageUpload.single('logo'),
  validate({ body: schoolRegistrationSchema, file: { field: 'logo', schema: logoFileSchema } }),
  asyncHandler(schoolController.register),
);

// One school's details: superAdmin (any), admin / principal (own school).
router.get(
  '/getSchool/:school_id',
  authenticate,
  authorize(ROLE_NAMES.ADMIN, ROLE_NAMES.PRINCIPAL),
  validate({ params: schoolIdParamSchema }),
  asyncHandler(schoolController.getSchool),
);

// Partial update, multipart (optional new `logo`) or JSON: superAdmin (any school, incl. status), admin (own school).
// Auth runs before multer so unauthenticated uploads are rejected before the file is read.
router.put(
  '/updateSchool/:school_id',
  authenticate,
  authorize(ROLE_NAMES.ADMIN),
  imageUpload.single('logo'),
  validate({ params: schoolIdParamSchema, body: updateSchoolSchema, file: { field: 'logo', schema: logoFileSchema.optional() } }),
  asyncHandler(schoolController.updateSchool),
);

export default router;
