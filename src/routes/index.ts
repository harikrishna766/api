import { Router } from 'express';
import authRoutes from './auth.routes';
import schoolRoutes from './school.routes';
import locationRoutes from './location.routes';
import studentRoutes from './student.routes';
import parentRoutes from './parent.routes';
import classRoutes from './class.routes';
import masterRoutes from './master.routes';
import academicYearRoutes from './academic-year.routes';
import studentClassRoutes from './student-class.routes';
import examRoutes from './exam.routes';
import marksRoutes from './marks.routes';
import feeRoutes from './fee.routes';
import timetableRoutes from './timetable.routes';
import staffRoutes from './staff.routes';
import chatRoutes from './chat.routes';
import classTeacherRoutes from './class-teacher.routes';

const router = Router();

router.use('/auth', authRoutes);
router.use('/', schoolRoutes);
router.use('/', studentRoutes);
router.use('/', parentRoutes);
router.use('/', locationRoutes);
router.use('/', classRoutes);
router.use('/', masterRoutes);
router.use('/', academicYearRoutes);
router.use('/', studentClassRoutes);
router.use('/', examRoutes);
router.use('/', marksRoutes);
router.use('/', feeRoutes);
router.use('/', timetableRoutes);
router.use('/', staffRoutes);
router.use('/', chatRoutes);
router.use('/', classTeacherRoutes);

export default router;
