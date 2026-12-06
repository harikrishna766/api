import { Request, Response } from 'express';
import { HTTP_STATUS } from '../constants/http-status';
import { examFamilyService } from '../services/exam-family.service';
import { examService } from '../services/exam.service';
import { ApiSuccessResponse } from '../types';
import { ApiError } from '../utils';
import type {
  CancelInput,
  ClassSubjectsQuery,
  CopyExamScheduleInput,
  CreateExamInput,
  ExamIdParam,
  ExamScheduleQuery,
  ExamsQuery,
  MyExamScheduleQuery,
  MyExamsQuery,
  ReschedulePaperInput,
  SaveClassSubjectsInput,
  SaveExamScheduleInput,
  ScheduleIdParam,
  UpdateExamInput,
} from '../validators/exam.validator';
import { schoolHeadersSchema } from '../validators/student.validator';

const send = <T>(res: Response, status: number, message: string, data: T): void => {
  const body: ApiSuccessResponse<T> = { success: true, message, data };
  res.status(status).json(body);
};

/** Request parts were validated (and coerced) by the route's `validate` middleware. */
const context = (req: Request) => {
  if (!req.user) throw ApiError.unauthorized();
  return { headers: schoolHeadersSchema.parse(req.headers), user: req.user };
};
const examIdOf = (req: Request) => (req.params as unknown as ExamIdParam).exam_id;
const scheduleIdOf = (req: Request) => (req.params as unknown as ScheduleIdParam).schedule_id;
const emailed = (n: number) => (n > 0 ? ` ${n} parent(s) are being emailed.` : '');

export const examController = {
  // --------------------------------------------------------- class subjects

  async saveClassSubjects(req: Request, res: Response): Promise<void> {
    const { headers, user } = context(req);
    const data = await examService.saveClassSubjects(req.body as SaveClassSubjectsInput, headers, user);
    send(res, HTTP_STATUS.OK, `Class ${data.class.class_name} has ${data.subjects.length} subject(s)`, data);
  },

  async getClassSubjects(req: Request, res: Response): Promise<void> {
    const { headers, user } = context(req);
    const data = await examService.getClassSubjects(req.query as unknown as ClassSubjectsQuery, headers, user);
    send(res, HTTP_STATUS.OK, data.subjects.length > 0 ? 'Class subjects fetched successfully' : 'No subjects set for this class', data);
  },

  // ------------------------------------------------------------------ exams

  async createExam(req: Request, res: Response): Promise<void> {
    const { headers, user } = context(req);
    const data = await examService.createExam(req.body as CreateExamInput, headers, user);
    send(res, HTTP_STATUS.CREATED, `Exam ${data.exam_name} created as Draft`, data);
  },

  async getExams(req: Request, res: Response): Promise<void> {
    const { headers, user } = context(req);
    const data = await examService.getExams(req.query as unknown as ExamsQuery, headers, user);
    send(res, HTTP_STATUS.OK, data.exams.length > 0 ? 'Exams fetched successfully' : 'No exams found', data);
  },

  async updateExam(req: Request, res: Response): Promise<void> {
    const { headers, user } = context(req);
    const data = await examService.updateExam(examIdOf(req), req.body as UpdateExamInput, headers, user);
    send(res, HTTP_STATUS.OK, data.changed_fields.length > 0 ? 'Exam updated' : 'Nothing changed', data);
  },

  async publishExam(req: Request, res: Response): Promise<void> {
    const { headers, user } = context(req);
    const data = await examService.publishExam(examIdOf(req), headers, user);
    send(res, HTTP_STATUS.OK, `Exam ${data.exam.exam_name} published.${emailed(data.parents_emailed)}`, data);
  },

  async cancelExam(req: Request, res: Response): Promise<void> {
    const { headers, user } = context(req);
    const data = await examService.cancelExam(examIdOf(req), req.body as CancelInput, headers, user);
    send(res, HTTP_STATUS.OK, `Exam ${data.exam.exam_name} cancelled.${emailed(data.parents_emailed)}`, data);
  },

  // --------------------------------------------------------------- schedule

  async saveExamSchedule(req: Request, res: Response): Promise<void> {
    const { headers, user } = context(req);
    const data = await examService.saveExamSchedule(req.body as SaveExamScheduleInput, headers, user);
    const changed = data.added + data.updated + data.removed;
    send(
      res,
      HTTP_STATUS.OK,
      changed > 0
        ? `Schedule saved: ${data.added} added, ${data.updated} updated, ${data.removed} removed.${emailed(data.parents_emailed)}`
        : 'Nothing changed',
      data,
    );
  },

  async copyExamSchedule(req: Request, res: Response): Promise<void> {
    const { headers, user } = context(req);
    const data = await examService.copyExamSchedule(req.body as CopyExamScheduleInput, headers, user);
    send(res, HTTP_STATUS.OK, `Schedule copied to ${data.classes.length} class(es).${emailed(data.parents_emailed)}`, data);
  },

  async getExamSchedule(req: Request, res: Response): Promise<void> {
    const { headers, user } = context(req);
    const data = await examService.getExamSchedule(req.query as unknown as ExamScheduleQuery, headers, user);
    send(res, HTTP_STATUS.OK, 'Exam schedule fetched successfully', data);
  },

  async rescheduleExamPaper(req: Request, res: Response): Promise<void> {
    const { headers, user } = context(req);
    const data = await examService.rescheduleExamPaper(scheduleIdOf(req), req.body as ReschedulePaperInput, headers, user);
    send(res, HTTP_STATUS.OK, data.changed ? `Paper rescheduled.${emailed(data.parents_emailed)}` : 'Nothing changed', data);
  },

  async cancelExamPaper(req: Request, res: Response): Promise<void> {
    const { headers, user } = context(req);
    const data = await examService.cancelExamPaper(scheduleIdOf(req), req.body as CancelInput, headers, user);
    send(
      res,
      HTTP_STATUS.OK,
      data.deleted ? 'Paper removed from the draft schedule' : `Paper cancelled.${emailed(data.parents_emailed)}`,
      data,
    );
  },

  // ------------------------------------------------------------ family view

  async getMyStudents(req: Request, res: Response): Promise<void> {
    if (!req.user) throw ApiError.unauthorized();
    const data = await examFamilyService.getMyStudents(req.user);
    send(res, HTTP_STATUS.OK, data.length > 0 ? 'Students fetched successfully' : 'No students are linked to this login', data);
  },

  async getMyExams(req: Request, res: Response): Promise<void> {
    if (!req.user) throw ApiError.unauthorized();
    const data = await examFamilyService.getMyExams(req.query as unknown as MyExamsQuery, req.user);
    send(res, HTTP_STATUS.OK, data.exams.length > 0 ? 'Exams fetched successfully' : 'No published exams for this class', data);
  },

  async getMyExamSchedule(req: Request, res: Response): Promise<void> {
    if (!req.user) throw ApiError.unauthorized();
    const data = await examFamilyService.getMyExamSchedule(req.query as unknown as MyExamScheduleQuery, req.user);
    send(res, HTTP_STATUS.OK, 'Exam schedule fetched successfully', data);
  },
};
