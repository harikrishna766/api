import { Router } from 'express';
import { classController } from '../controllers/class.controller';
import { authenticate, authorize } from '../middlewares/auth.middleware';
import { validate } from '../middlewares/validate.middleware';
import { ROLE_NAMES } from '../models';
import { asyncHandler } from '../utils';
import {
  classIdParamSchema,
  createClassesSchema,
  createSectionsSchema,
  getSectionsQuerySchema,
  reorderClassesSchema,
  sectionIdParamSchema,
  updateClassSchema,
  updateSectionSchema,
} from '../validators/class.validator';
import { schoolHeadersSchema } from '../validators/student.validator';

const router = Router();

// admin and principal of the header school; superAdmin is always allowed by `authorize`.
const staff = [authenticate, authorize(ROLE_NAMES.ADMIN, ROLE_NAMES.PRINCIPAL)];
// Reading classes / sections: every staff role (forms such as student admission need the lists).
const readers = [
  authenticate,
  authorize(ROLE_NAMES.ADMIN, ROLE_NAMES.PRINCIPAL, ROLE_NAMES.CLASS_TEACHER, ROLE_NAMES.TEACHER, ROLE_NAMES.ACCOUNTANT),
];
const headers = schoolHeadersSchema;

// Classes
router.post('/createClasses', ...staff, validate({ headers, body: createClassesSchema }), asyncHandler(classController.createClasses));
router.get('/getClasses', ...readers, validate({ headers }), asyncHandler(classController.getClasses));
// Order of the classes (LKG, UKG, 1, ...): promotion moves students to the next one.
router.put(
  '/reorderClasses',
  ...staff,
  validate({ headers, body: reorderClassesSchema }),
  asyncHandler(classController.reorderClasses),
);
router.put(
  '/updateClass/:class_id',
  ...staff,
  validate({ headers, params: classIdParamSchema, body: updateClassSchema }),
  asyncHandler(classController.updateClass),
);
router.delete(
  '/deleteClass/:class_id',
  ...staff,
  validate({ headers, params: classIdParamSchema }),
  asyncHandler(classController.deleteClass),
);

// Sections
router.post(
  '/createSections',
  ...staff,
  validate({ headers, body: createSectionsSchema }),
  asyncHandler(classController.createSections),
);
router.get(
  '/getSections',
  ...readers,
  validate({ headers, query: getSectionsQuerySchema }),
  asyncHandler(classController.getSections),
);
router.put(
  '/updateSection/:section_id',
  ...staff,
  validate({ headers, params: sectionIdParamSchema, body: updateSectionSchema }),
  asyncHandler(classController.updateSection),
);
router.delete(
  '/deleteSection/:section_id',
  ...staff,
  validate({ headers, params: sectionIdParamSchema }),
  asyncHandler(classController.deleteSection),
);

export default router;
