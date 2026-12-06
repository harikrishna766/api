import { Router } from 'express';
import { examController } from '../controllers/exam.controller';
import { authenticate, authorize } from '../middlewares/auth.middleware';
import { requireJsonBody, validate } from '../middlewares/validate.middleware';
import { ROLE_NAMES } from '../models';
import { asyncHandler } from '../utils';
import {
  cancelSchema,
  classSubjectsQuerySchema,
  copyExamScheduleSchema,
  createExamSchema,
  examIdParamSchema,
  examScheduleQuerySchema,
  examsQuerySchema,
  myExamScheduleQuerySchema,
  myExamsQuerySchema,
  reschedulePaperSchema,
  saveClassSubjectsSchema,
  saveExamScheduleSchema,
  scheduleIdParamSchema,
  updateExamSchema,
} from '../validators/exam.validator';
import { schoolHeadersSchema } from '../validators/student.validator';

const router = Router();

// Writes: admin and principal of the header school (and superAdmin). Reads: also class teachers and teachers.
const managers = [authenticate, authorize(ROLE_NAMES.ADMIN, ROLE_NAMES.PRINCIPAL)];
const staff = [authenticate, authorize(ROLE_NAMES.ADMIN, ROLE_NAMES.PRINCIPAL, ROLE_NAMES.CLASS_TEACHER, ROLE_NAMES.TEACHER)];
// Parents (own children) and students (themselves). No school headers: the login's school is used.
const family = [authenticate, authorize(ROLE_NAMES.PARENT, ROLE_NAMES.STUDENT)];
const headers = schoolHeadersSchema;

// Class subjects
router.post(
  '/saveClassSubjects',
  ...managers,
  requireJsonBody,
  validate({ headers, body: saveClassSubjectsSchema }),
  asyncHandler(examController.saveClassSubjects),
);
router.get(
  '/getClassSubjects',
  ...staff,
  validate({ headers, query: classSubjectsQuerySchema }),
  asyncHandler(examController.getClassSubjects),
);

// Exams
router.post('/createExam', ...managers, requireJsonBody, validate({ headers, body: createExamSchema }), asyncHandler(examController.createExam));
router.get('/getExams', ...staff, validate({ headers, query: examsQuerySchema }), asyncHandler(examController.getExams));
router.put(
  '/updateExam/:exam_id',
  ...managers,
  requireJsonBody,
  validate({ headers, params: examIdParamSchema, body: updateExamSchema }),
  asyncHandler(examController.updateExam),
);
router.put(
  '/publishExam/:exam_id',
  ...managers,
  validate({ headers, params: examIdParamSchema }),
  asyncHandler(examController.publishExam),
);
router.put(
  '/cancelExam/:exam_id',
  ...managers,
  requireJsonBody,
  validate({ headers, params: examIdParamSchema, body: cancelSchema }),
  asyncHandler(examController.cancelExam),
);

// Schedule
router.put(
  '/saveExamSchedule',
  ...managers,
  requireJsonBody,
  validate({ headers, body: saveExamScheduleSchema }),
  asyncHandler(examController.saveExamSchedule),
);
router.post(
  '/copyExamSchedule',
  ...managers,
  requireJsonBody,
  validate({ headers, body: copyExamScheduleSchema }),
  asyncHandler(examController.copyExamSchedule),
);
router.get(
  '/getExamSchedule',
  ...staff,
  validate({ headers, query: examScheduleQuerySchema }),
  asyncHandler(examController.getExamSchedule),
);
router.put(
  '/rescheduleExamPaper/:schedule_id',
  ...managers,
  requireJsonBody,
  validate({ headers, params: scheduleIdParamSchema, body: reschedulePaperSchema }),
  asyncHandler(examController.rescheduleExamPaper),
);
router.put(
  '/cancelExamPaper/:schedule_id',
  ...managers,
  requireJsonBody,
  validate({ headers, params: scheduleIdParamSchema, body: cancelSchema }),
  asyncHandler(examController.cancelExamPaper),
);

// Parents and students
router.get('/getMyStudents', ...family, asyncHandler(examController.getMyStudents));
router.get('/getMyExams', ...family, validate({ query: myExamsQuerySchema }), asyncHandler(examController.getMyExams));
router.get(
  '/getMyExamSchedule',
  ...family,
  validate({ query: myExamScheduleQuerySchema }),
  asyncHandler(examController.getMyExamSchedule),
);

export default router;
