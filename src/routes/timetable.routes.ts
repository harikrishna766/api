import { Router } from 'express';
import { timetableController as c } from '../controllers/timetable.controller';
import { authenticate, authorize } from '../middlewares/auth.middleware';
import { requireJsonBody, validate } from '../middlewares/validate.middleware';
import { ROLE_NAMES } from '../models';
import { asyncHandler as h } from '../utils';
import { idParamSchema } from '../validators/fee.validator';
import * as v from '../validators/timetable.validator';
import { schoolHeadersSchema as headers } from '../validators/student.validator';

const router = Router();

// Timings and timetables: admin and principal write (superAdmin passes authorize); all staff read.
const managers = [authenticate, authorize(ROLE_NAMES.ADMIN, ROLE_NAMES.PRINCIPAL)];
const staff = [authenticate, authorize(ROLE_NAMES.ADMIN, ROLE_NAMES.PRINCIPAL, ROLE_NAMES.CLASS_TEACHER, ROLE_NAMES.TEACHER)];
const family = [authenticate, authorize(ROLE_NAMES.PARENT, ROLE_NAMES.STUDENT)];
const json = requireJsonBody;

// Timings (bell schedules, working days, class timings)
router.get('/getBellSchedules', ...staff, validate({ headers, query: v.yearQuerySchema }), h(c.getBellSchedules));
router.post('/saveBellSchedule', ...managers, json, validate({ headers, body: v.saveBellScheduleSchema }), h(c.saveBellSchedule));
router.delete('/deleteBellSchedule/:id', ...managers, validate({ headers, params: idParamSchema }), h(c.deleteBellSchedule));
router.put('/saveSchoolDays', ...managers, json, validate({ headers, body: v.saveSchoolDaysSchema }), h(c.saveSchoolDays));
router.put('/saveClassSchedules', ...managers, json, validate({ headers, body: v.saveClassSchedulesSchema }), h(c.saveClassSchedules));
router.post('/copyBellSchedules', ...managers, json, validate({ headers, body: v.copyBellSchedulesSchema }), h(c.copyBellSchedules));

// Class timetables
router.get('/getTimetables', ...staff, validate({ headers, query: v.yearQuerySchema }), h(c.getTimetables));
router.get('/getTimetable', ...staff, validate({ headers, query: v.timetableQuerySchema }), h(c.getTimetable));
router.put('/saveTimetable', ...managers, json, validate({ headers, body: v.saveTimetableSchema }), h(c.saveTimetable));
router.post('/publishTimetable', ...managers, json, validate({ headers, body: v.timetableRefSchema }), h(c.publishTimetable));
router.post('/copyTimetable', ...managers, json, validate({ headers, body: v.copyTimetableSchema }), h(c.copyTimetable));
router.get('/getTimetableChanges', ...staff, validate({ headers, query: v.timetableQuerySchema }), h(c.getTimetableChanges));
router.get('/getTeacherTimetable', ...staff, validate({ headers, query: v.teacherTimetableQuerySchema }), h(c.getTeacherTimetable));
router.get('/getFreeTeachers', ...staff, validate({ headers, query: v.freeTeachersQuerySchema }), h(c.getFreeTeachers));
router.get('/downloadTimetable', ...staff, validate({ headers, query: v.downloadTimetableQuerySchema }), h(c.downloadTimetable));

// Own views (no school headers)
router.get('/getMyTimetable', ...staff, h(c.getMyTimetable));
router.get('/getMyChildTimetable', ...family, validate({ query: v.myChildTimetableQuerySchema }), h(c.getMyChildTimetable));

export default router;
