import { Router } from 'express';
import { classTeacherController as c } from '../controllers/class-teacher.controller';
import { authenticate, authorize } from '../middlewares/auth.middleware';
import { requireJsonBody, validate } from '../middlewares/validate.middleware';
import { ROLE_NAMES } from '../models';
import { asyncHandler as h } from '../utils';
import * as v from '../validators/class-teacher.validator';
import { schoolHeadersSchema as headers } from '../validators/student.validator';

const router = Router();

// Class teachers: admin and principal change them (superAdmin passes authorize); all staff can see them.
const managers = [authenticate, authorize(ROLE_NAMES.ADMIN, ROLE_NAMES.PRINCIPAL)];
const staff = [authenticate, authorize(ROLE_NAMES.ADMIN, ROLE_NAMES.PRINCIPAL, ROLE_NAMES.CLASS_TEACHER, ROLE_NAMES.TEACHER, ROLE_NAMES.ACCOUNTANT)];
const json = requireJsonBody;

router.get('/getClassTeachers', ...staff, validate({ headers, query: v.classTeacherYearQuerySchema }), h(c.getClassTeachers));
router.put('/assignClassTeacher', ...managers, json, validate({ headers, body: v.assignClassTeacherSchema }), h(c.assignClassTeacher));
router.delete('/removeClassTeacher', ...managers, json, validate({ headers, body: v.removeClassTeacherSchema }), h(c.removeClassTeacher));
router.put('/saveTeacherClasses/:staff_id', ...managers, json, validate({ headers, params: v.staffIdParamSchema, body: v.saveTeacherClassesSchema }), h(c.saveTeacherClasses));
router.post('/copyClassTeachers', ...managers, json, validate({ headers, body: v.copyClassTeachersSchema }), h(c.copyClassTeachers));
router.get('/getClassTeacherChanges', ...managers, validate({ headers, query: v.classTeacherChangesQuerySchema }), h(c.getClassTeacherChanges));

export default router;
