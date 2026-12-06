import { Router } from 'express';
import type { z } from 'zod';
import { departmentController, subjectController, teacherRoleController } from '../controllers/master.controller';
import { authenticate, authorize } from '../middlewares/auth.middleware';
import { excelFileUpload } from '../middlewares/upload.middleware';
import { validate } from '../middlewares/validate.middleware';
import { ROLE_NAMES } from '../models';
import { asyncHandler } from '../utils';
import {
  excelFileSchema,
  masterIdParamSchema,
  masterListQuerySchema,
  saveDepartmentSchema,
  saveSubjectSchema,
  saveTeacherRoleSchema,
  updateDepartmentSchema,
  updateSubjectSchema,
  updateTeacherRoleSchema,
} from '../validators/master.validator';
import { schoolHeadersSchema } from '../validators/student.validator';

const router = Router();

// Only school management may read or change master data (superAdmin is always allowed).
const staffOnly = [
  authenticate,
  authorize(ROLE_NAMES.ADMIN, ROLE_NAMES.PRINCIPAL, ROLE_NAMES.CLASS_TEACHER),
];

type Controller = typeof departmentController;

/**
 * POST /save<Name>, GET /get<Names>, PUT /update<Name>/:id,
 * POST /bulkUpload<Names> (Excel), GET /download<Name>Template
 */
const mount = (
  name: string,
  plural: string,
  controller: Controller,
  schemas: { save: z.ZodType; update: z.ZodType },
) => {
  router.post(
    `/save${name}`,
    ...staffOnly,
    validate({ headers: schoolHeadersSchema, body: schemas.save }),
    asyncHandler(controller.save),
  );
  router.get(
    `/get${plural}`,
    ...staffOnly,
    validate({ headers: schoolHeadersSchema, query: masterListQuerySchema }),
    asyncHandler(controller.list),
  );
  // Auth runs before multer so unauthenticated uploads are rejected before the file is read.
  router.post(
    `/bulkUpload${plural}`,
    ...staffOnly,
    excelFileUpload,
    validate({ headers: schoolHeadersSchema, file: { field: 'file', schema: excelFileSchema } }),
    asyncHandler(controller.bulkUpload),
  );
  router.get(`/download${name}Template`, ...staffOnly, asyncHandler(controller.downloadTemplate));
  router.put(
    `/update${name}/:id`,
    ...staffOnly,
    validate({ headers: schoolHeadersSchema, params: masterIdParamSchema, body: schemas.update }),
    asyncHandler(controller.update),
  );
};

mount('Department', 'Departments', departmentController, { save: saveDepartmentSchema, update: updateDepartmentSchema });
mount('TeacherRole', 'TeacherRoles', teacherRoleController, { save: saveTeacherRoleSchema, update: updateTeacherRoleSchema });
mount('Subject', 'Subjects', subjectController, { save: saveSubjectSchema, update: updateSubjectSchema });

export default router;
