import { Router } from 'express';
import { staffController } from '../controllers/staff.controller';
import { authenticate, authorize } from '../middlewares/auth.middleware';
import { excelFileUpload, staffPhotoUpload } from '../middlewares/upload.middleware';
import { validate } from '../middlewares/validate.middleware';
import { ROLE_NAMES } from '../models';
import { asyncHandler } from '../utils';
import { excelFileSchema } from '../validators/master.validator';
import {
  saveStaffSchema,
  staffIdParamSchema,
  staffListQuerySchema,
  staffPhotoSchema,
  updateStaffSchema,
} from '../validators/staff.validator';
import { schoolHeadersSchema } from '../validators/student.validator';

const router = Router();

// superAdmin passes `authorize` automatically. A principal can only manage teachers and class teachers
// (checked in the service).
const staffManagers = [authenticate, authorize(ROLE_NAMES.ADMIN, ROLE_NAMES.PRINCIPAL)];

// JSON, or multipart/form-data with an optional `photo` (PNG / JPG). Auth runs before multer, so unauthenticated
// uploads are rejected before the file is read.
router.post(
  '/saveStaffDetails',
  ...staffManagers,
  staffPhotoUpload,
  validate({ headers: schoolHeadersSchema, body: saveStaffSchema, file: { field: 'photo', schema: staffPhotoSchema.optional() } }),
  asyncHandler(staffController.saveStaffDetails),
);

router.get(
  '/getStaffDetails',
  ...staffManagers,
  validate({ headers: schoolHeadersSchema, query: staffListQuerySchema }),
  asyncHandler(staffController.getStaffDetails),
);

router.get(
  '/getStaffDetails/:id',
  ...staffManagers,
  validate({ headers: schoolHeadersSchema, params: staffIdParamSchema }),
  asyncHandler(staffController.getStaffById),
);

// Partial update: only the fields / photo sent are changed.
router.put(
  '/updateStaffDetails/:id',
  ...staffManagers,
  staffPhotoUpload,
  validate({
    headers: schoolHeadersSchema,
    params: staffIdParamSchema,
    body: updateStaffSchema,
    file: { field: 'photo', schema: staffPhotoSchema.optional() },
  }),
  asyncHandler(staffController.updateStaffDetails),
);

// Excel bulk upload (staff details only) and its blank template.
router.post(
  '/bulkUploadStaff',
  ...staffManagers,
  excelFileUpload,
  validate({ headers: schoolHeadersSchema, file: { field: 'file', schema: excelFileSchema } }),
  asyncHandler(staffController.bulkUploadStaff),
);
router.get('/downloadStaffTemplate', ...staffManagers, asyncHandler(staffController.downloadStaffTemplate));

export default router;
