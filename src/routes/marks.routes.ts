import { Router } from 'express';
import { marksController } from '../controllers/marks.controller';
import { authenticate, authorize } from '../middlewares/auth.middleware';
import { excelFileUpload } from '../middlewares/upload.middleware';
import { requireJsonBody, validate } from '../middlewares/validate.middleware';
import { ROLE_NAMES } from '../models';
import { asyncHandler } from '../utils';
import { examIdParamSchema } from '../validators/exam.validator';
import {
  correctMarksSchema,
  examResultsQuerySchema,
  marksProgressQuerySchema,
  marksSheetActionSchema,
  marksSheetQuerySchema,
  myResultsQuerySchema,
  reportCardParamSchema,
  reportCardQuerySchema,
  marksAccessQuerySchema,
  examRemarksQuerySchema,
  saveExamRemarksSchema,
  saveMarksSheetSchema,
  saveResultSettingsSchema,
} from '../validators/marks.validator';
import { excelFileSchema } from '../validators/master.validator';
import { schoolHeadersSchema } from '../validators/student.validator';

const router = Router();

// Principal-level actions (lock / publish / correct / reopen / settings): admin, principal (and superAdmin).
const managers = [authenticate, authorize(ROLE_NAMES.ADMIN, ROLE_NAMES.PRINCIPAL)];
// Marks entry: also class teachers (every subject of their class) and subject teachers (their subjects); checked per sheet.
const entry = [authenticate, authorize(ROLE_NAMES.ADMIN, ROLE_NAMES.PRINCIPAL, ROLE_NAMES.CLASS_TEACHER, ROLE_NAMES.TEACHER)];
// Reading results: all staff.
const staff = [authenticate, authorize(ROLE_NAMES.ADMIN, ROLE_NAMES.PRINCIPAL, ROLE_NAMES.CLASS_TEACHER, ROLE_NAMES.TEACHER)];
const headers = schoolHeadersSchema;

// Settings (grade scale, ranks for families)
router.get('/getResultSettings', ...staff, validate({ headers }), asyncHandler(marksController.getResultSettings));
router.put(
  '/saveResultSettings',
  ...managers,
  requireJsonBody,
  validate({ headers, body: saveResultSettingsSchema }),
  asyncHandler(marksController.saveResultSettings),
);

// Marks sheets. Teachers: only their own sheets (class teacher: every subject of their class; subject teacher: their subjects).
router.get('/getMarksAccess', ...entry, validate({ headers, query: marksAccessQuerySchema }), asyncHandler(marksController.getMarksAccess));
router.get('/getMarksSheet', ...entry, validate({ headers, query: marksSheetQuerySchema }), asyncHandler(marksController.getMarksSheet));
router.put(
  '/saveMarksSheet',
  ...entry,
  requireJsonBody,
  validate({ headers, body: saveMarksSheetSchema }),
  asyncHandler(marksController.saveMarksSheet),
);
router.put(
  '/submitMarksSheet',
  ...entry,
  requireJsonBody,
  validate({ headers, body: marksSheetActionSchema }),
  asyncHandler(marksController.submitMarksSheet),
);
router.put(
  '/reopenMarksSheet',
  ...managers,
  requireJsonBody,
  validate({ headers, body: marksSheetActionSchema }),
  asyncHandler(marksController.reopenMarksSheet),
);
router.get('/getMarksProgress', ...staff, validate({ headers, query: marksProgressQuerySchema }), asyncHandler(marksController.getMarksProgress));
router.get('/downloadMarksSheet', ...entry, validate({ headers, query: marksSheetQuerySchema }), asyncHandler(marksController.downloadMarksSheet));
// Auth runs before multer so unauthenticated uploads are rejected before the file is read.
router.post(
  '/uploadMarksSheet',
  ...entry,
  excelFileUpload,
  validate({ headers, query: marksSheetQuerySchema, file: { field: 'file', schema: excelFileSchema } }),
  asyncHandler(marksController.uploadMarksSheet),
);

// Report-card remarks (one per student per exam): the class teacher of the class / section, admin, principal.
router.get('/getExamRemarks', ...entry, validate({ headers, query: examRemarksQuerySchema }), asyncHandler(marksController.getExamRemarks));
router.put('/saveExamRemarks', ...entry, requireJsonBody, validate({ headers, body: saveExamRemarksSchema }), asyncHandler(marksController.saveExamRemarks));

// Results
router.put('/lockExamResults/:exam_id', ...managers, validate({ headers, params: examIdParamSchema }), asyncHandler(marksController.lockExamResults));
router.put('/unlockExamResults/:exam_id', ...managers, validate({ headers, params: examIdParamSchema }), asyncHandler(marksController.unlockExamResults));
router.put('/publishExamResults/:exam_id', ...managers, validate({ headers, params: examIdParamSchema }), asyncHandler(marksController.publishExamResults));
router.put(
  '/correctMarks',
  ...managers,
  requireJsonBody,
  validate({ headers, body: correctMarksSchema }),
  asyncHandler(marksController.correctMarks),
);
router.get('/getExamResults', ...staff, validate({ headers, query: examResultsQuerySchema }), asyncHandler(marksController.getExamResults));
router.get(
  '/getReportCard/:student_id',
  ...staff,
  validate({ headers, params: reportCardParamSchema, query: reportCardQuerySchema }),
  asyncHandler(marksController.getReportCard),
);

// Parents (own children) and students (themselves): published results only. No school headers.
router.get(
  '/getMyResults',
  authenticate,
  authorize(ROLE_NAMES.PARENT, ROLE_NAMES.STUDENT),
  validate({ query: myResultsQuerySchema }),
  asyncHandler(marksController.getMyResults),
);

export default router;
