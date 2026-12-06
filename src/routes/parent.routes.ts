import { Router } from 'express';
import { parentController } from '../controllers/parent.controller';
import { authenticate, authorize } from '../middlewares/auth.middleware';
import { validate } from '../middlewares/validate.middleware';
import { ROLE_NAMES } from '../models';
import { asyncHandler } from '../utils';
import { parentSearchQuerySchema } from '../validators/parent.validator';
import { schoolHeadersSchema } from '../validators/student.validator';

const router = Router();

// Search by Aadhaar number: matches the father's or the mother's.
router.get(
  '/getParentDetails',
  authenticate,
  authorize(ROLE_NAMES.ADMIN, ROLE_NAMES.PRINCIPAL, ROLE_NAMES.CLASS_TEACHER),
  validate({ headers: schoolHeadersSchema, query: parentSearchQuerySchema }),
  asyncHandler(parentController.getParentDetails),
);

export default router;
