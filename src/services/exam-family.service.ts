/**
 * Exams as parents and students see them: only published exams, only for the child's class in the school's current
 * year. A parent may ask about each of their children; a student only about themselves.
 */
import { MstParent, MstSchlClass, MstStudent, ROLE_NAMES, TrnExamSchedule } from '../models';
import { examRepository } from '../repositories/exam.repository';
import { studentClassRepository } from '../repositories/student-class.repository';
import { AuthTokenPayload } from '../types';
import { ApiError } from '../utils';
import type { MyExamScheduleQuery, MyExamsQuery } from '../validators/exam.validator';
import { todayInIndia } from '../validators/student.validator';
import { academicYearService } from './academic-year.service';
import { examState, hhmm, toPaperView } from './exam.service';
import { roleService } from './role.service';

/** The child the request is about: the student themselves, or one of the parent's children. */
export const resolveChild = async (actor: AuthTokenPayload, studentId: number | undefined): Promise<MstStudent> => {
  const [parentRoleId, studentRoleId] = await Promise.all([
    roleService.getRoleIdByName(ROLE_NAMES.PARENT),
    roleService.getRoleIdByName(ROLE_NAMES.STUDENT),
  ]);
  if (actor.role_id === studentRoleId) {
    const self = await MstStudent.findOne({ where: { st_registration_no: actor.user_id, school_id: actor.school_id ?? -1 } });
    if (!self || (studentId !== undefined && studentId !== self.id)) throw ApiError.notFound('Student not found');
    return self;
  }
  if (actor.role_id !== parentRoleId) throw ApiError.forbidden('Only parent and student logins can use this');
  const parent = await MstParent.findOne({ where: { user_id: actor.id } });
  const children = parent ? await MstStudent.findAll({ where: { parent_id: parent.parent_id }, order: [['id', 'ASC']] }) : [];
  if (studentId !== undefined) {
    const child = children.find((c) => c.id === studentId);
    if (!child) throw ApiError.notFound(`Student ${studentId} not found`);
    return child;
  }
  if (children.length === 1) return children[0];
  if (children.length === 0) throw ApiError.notFound('No students are linked to this login');
  throw ApiError.badRequest('Validation failed', [
    {
      field: 'student_id',
      message: `student_id is required: your children are ${children.map((c) => `${c.id} (${c.first_name})`).join(', ')}`,
    },
  ]);
};

/** The child's class this year, or null when not placed / left. */
export const childClass = async (child: MstStudent) => {
  const year = await academicYearService.getCurrentCached(child.school_id);
  if (!year) return null;
  const row = await studentClassRepository.findByStudentYear(child.id, year.academic_year_id);
  if (!row || row.status !== 'Studying') return null;
  const cls = await MstSchlClass.findByPk(row.class_id, { attributes: ['class_id', 'class_name'] });
  return cls ? { year, row, cls } : null;
};

const studentView = (child: MstStudent) => ({ id: child.id, st_registration_no: child.st_registration_no, first_name: child.first_name });

/** All children a parent login may see (a student login: just themselves). */
const myChildren = async (actor: AuthTokenPayload): Promise<MstStudent[]> => {
  const [parentRoleId, studentRoleId] = await Promise.all([
    roleService.getRoleIdByName(ROLE_NAMES.PARENT),
    roleService.getRoleIdByName(ROLE_NAMES.STUDENT),
  ]);
  if (actor.role_id === studentRoleId) {
    const self = await MstStudent.findOne({ where: { st_registration_no: actor.user_id, school_id: actor.school_id ?? -1 } });
    return self ? [self] : [];
  }
  if (actor.role_id !== parentRoleId) throw ApiError.forbidden('Only parent and student logins can use this');
  const parent = await MstParent.findOne({ where: { user_id: actor.id } });
  return parent ? MstStudent.findAll({ where: { parent_id: parent.parent_id }, order: [['id', 'ASC']] }) : [];
};

export const examFamilyService = {
  /** The parent's children (or the student themselves) with their class this year, for child switchers. */
  async getMyStudents(actor: AuthTokenPayload) {
    const children = await myChildren(actor);
    return Promise.all(
      children.map(async (child) => {
        const placed = await childClass(child);
        return {
          ...studentView(child),
          status: child.status,
          class: placed
            ? {
                academic_year: placed.year.year_name,
                class_id: placed.cls.class_id,
                class_name: placed.cls.class_name,
                section_id: placed.row.section_id,
                roll_no: placed.row.roll_no,
              }
            : null,
        };
      }),
    );
  },


  /** Published exams of the child's class this year, with their state and next paper. */
  async getMyExams(query: MyExamsQuery, actor: AuthTokenPayload) {
    const child = await resolveChild(actor, query.student_id);
    const placed = await childClass(child);
    if (!placed) return { student: studentView(child), class: null, exams: [] };
    const examClasses = await examRepository.publishedExamsOfClass(child.school_id, placed.year.academic_year_id, placed.cls.class_id);
    const papers = examClasses.length
      ? await TrnExamSchedule.findAll({
          where: { exam_class_id: examClasses.map((e) => e.exam_class_id) },
          include: [{ association: 'subject', attributes: ['subject_id', 'subject_name', 'subject_code'] }],
          order: [
            ['exam_date', 'ASC'],
            ['start_time', 'ASC'],
          ],
        })
      : [];
    const today = todayInIndia();
    return {
      student: studentView(child),
      class: { academic_year: placed.year.year_name, class_id: placed.cls.class_id, class_name: placed.cls.class_name },
      exams: examClasses.map(({ exam, exam_class_id }) => {
        const own = papers.filter((p) => p.exam_class_id === exam_class_id && p.status !== 'Cancelled');
        const next = own.find((p) => p.exam_date >= today);
        return {
          exam_id: exam?.exam_id,
          exam_name: exam?.exam_name,
          exam_type: exam?.exam_type,
          start_date: exam?.start_date,
          end_date: exam?.end_date,
          state: exam ? examState(exam) : null,
          /** true once the school publishes the results (GET /getMyResults). */
          results_published: exam?.results_status === 'Published',
          papers: own.length,
          next_paper: next
            ? { exam_date: next.exam_date, start_time: hhmm(next.start_time), end_time: hhmm(next.end_time), subject_name: next.subject?.subject_name ?? null }
            : null,
        };
      }),
    };
  },

  /** The child's class timetable for one published exam (cancelled and moved papers marked). */
  async getMyExamSchedule(query: MyExamScheduleQuery, actor: AuthTokenPayload) {
    const child = await resolveChild(actor, query.student_id);
    const placed = await childClass(child);
    const examClass = placed
      ? (await examRepository.publishedExamsOfClass(child.school_id, placed.year.academic_year_id, placed.cls.class_id)).find(
          (e) => e.exam_id === query.exam_id,
        )
      : undefined;
    // Draft exams, other classes' exams and other schools' exams all look the same: not found.
    if (!placed || !examClass?.exam) throw ApiError.notFound(`Exam ${query.exam_id} not found for this student`);
    const exam = examClass.exam;
    const today = todayInIndia();
    const papers = await examRepository.papersOfExam(exam.exam_id, placed.cls.class_id);
    return {
      student: studentView(child),
      class: { academic_year: placed.year.year_name, class_id: placed.cls.class_id, class_name: placed.cls.class_name },
      exam: {
        exam_id: exam.exam_id,
        exam_name: exam.exam_name,
        exam_type: exam.exam_type,
        start_date: exam.start_date,
        end_date: exam.end_date,
        state: examState(exam),
      },
      papers: papers.map((p) => ({ ...toPaperView(p), is_today: p.exam_date === today && p.status !== 'Cancelled' })),
    };
  },
};
