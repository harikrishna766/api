import { Router } from 'express';
import { academicYearController } from '../controllers/academic-year.controller';
import { authenticate, authorize } from '../middlewares/auth.middleware';
import { requireJsonBody, validate } from '../middlewares/validate.middleware';
import { ROLE_NAMES } from '../models';
import { asyncHandler } from '../utils';
import {
  academicYearIdParamSchema,
  createAcademicYearSchema,
  updateAcademicYearSchema,
} from '../validators/academic-year.validator';
import { schoolHeadersSchema } from '../validators/student.validator';

const router = Router();

// admin and principal of the header school manage years; teachers can read them. superAdmin is always allowed.
const managers = [authenticate, authorize(ROLE_NAMES.ADMIN, ROLE_NAMES.PRINCIPAL)];
const readers = [
  authenticate,
  authorize(ROLE_NAMES.ADMIN, ROLE_NAMES.PRINCIPAL, ROLE_NAMES.CLASS_TEACHER, ROLE_NAMES.TEACHER, ROLE_NAMES.ACCOUNTANT),
];
const headers = schoolHeadersSchema;

router.post(
  '/createAcademicYear',
  ...managers,
  requireJsonBody,
  validate({ headers, body: createAcademicYearSchema }),
  asyncHandler(academicYearController.createAcademicYear),
);
router.get('/getAcademicYears', ...readers, validate({ headers }), asyncHandler(academicYearController.getAcademicYears));
router.put(
  '/updateAcademicYear/:academic_year_id',
  ...managers,
  requireJsonBody,
  validate({ headers, params: academicYearIdParamSchema, body: updateAcademicYearSchema }),
  asyncHandler(academicYearController.updateAcademicYear),
);
router.put(
  '/setCurrentAcademicYear/:academic_year_id',
  ...managers,
  validate({ headers, params: academicYearIdParamSchema }),
  asyncHandler(academicYearController.setCurrentAcademicYear),
);

export default router;
