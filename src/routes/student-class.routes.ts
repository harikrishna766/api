import { Router } from 'express';
import { studentClassController } from '../controllers/student-class.controller';
import { authenticate, authorize } from '../middlewares/auth.middleware';
import { requireJsonBody, validate } from '../middlewares/validate.middleware';
import { ROLE_NAMES } from '../models';
import { asyncHandler } from '../utils';
import {
  assignStudentsClassSchema,
  changeStudentSectionSchema,
  classStudentsQuerySchema,
  generateRollNumbersSchema,
  promoteStudentsSchema,
  sectionChangesQuerySchema,
  studentHistoryQuerySchema,
  studentIdParamSchema,
  updateRollNoSchema,
} from '../validators/student-class.validator';
import { schoolHeadersSchema } from '../validators/student.validator';

const router = Router();

// Placing / moving students, roll numbers and promotion: admin and principal of the header school (and superAdmin).
const managers = [authenticate, authorize(ROLE_NAMES.ADMIN, ROLE_NAMES.PRINCIPAL)];
const staff = [authenticate, authorize(ROLE_NAMES.ADMIN, ROLE_NAMES.PRINCIPAL, ROLE_NAMES.CLASS_TEACHER, ROLE_NAMES.TEACHER)];
const headers = schoolHeadersSchema;

router.post(
  '/assignStudentsClass',
  ...managers,
  requireJsonBody,
  validate({ headers, body: assignStudentsClassSchema }),
  asyncHandler(studentClassController.assignStudentsClass),
);
router.put(
  '/changeStudentSection/:student_id',
  ...managers,
  requireJsonBody,
  validate({ headers, params: studentIdParamSchema, body: changeStudentSectionSchema }),
  asyncHandler(studentClassController.changeStudentSection),
);
router.get(
  '/getClassStudents',
  ...staff,
  validate({ headers, query: classStudentsQuerySchema }),
  asyncHandler(studentClassController.getClassStudents),
);
// Staff; a parent for their own children; a student for themselves.
router.get(
  '/getStudentClassHistory/:student_id',
  authenticate,
  authorize(
    ROLE_NAMES.ADMIN,
    ROLE_NAMES.PRINCIPAL,
    ROLE_NAMES.CLASS_TEACHER,
    ROLE_NAMES.TEACHER,
    ROLE_NAMES.PARENT,
    ROLE_NAMES.STUDENT,
  ),
  validate({ headers, params: studentIdParamSchema, query: studentHistoryQuerySchema }),
  asyncHandler(studentClassController.getStudentClassHistory),
);
router.get(
  '/getSectionChanges',
  ...managers,
  validate({ headers, query: sectionChangesQuerySchema }),
  asyncHandler(studentClassController.getSectionChanges),
);
router.post(
  '/generateRollNumbers',
  ...managers,
  requireJsonBody,
  validate({ headers, body: generateRollNumbersSchema }),
  asyncHandler(studentClassController.generateRollNumbers),
);
router.put(
  '/updateRollNo/:student_id',
  ...managers,
  requireJsonBody,
  validate({ headers, params: studentIdParamSchema, body: updateRollNoSchema }),
  asyncHandler(studentClassController.updateRollNo),
);
router.post(
  '/promoteStudents',
  ...managers,
  requireJsonBody,
  validate({ headers, body: promoteStudentsSchema }),
  asyncHandler(studentClassController.promoteStudents),
);

export default router;
