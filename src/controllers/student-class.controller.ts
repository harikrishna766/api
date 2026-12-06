import { Request, Response } from 'express';
import { HTTP_STATUS } from '../constants/http-status';
import { studentClassService } from '../services/student-class.service';
import { ApiSuccessResponse } from '../types';
import { ApiError } from '../utils';
import type {
  AssignStudentsClassInput,
  ChangeStudentSectionInput,
  ClassStudentsQuery,
  GenerateRollNumbersInput,
  PromoteStudentsInput,
  SectionChangesQuery,
  StudentClassIdParam,
  StudentHistoryQuery,
  UpdateRollNoInput,
} from '../validators/student-class.validator';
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

const studentIdOf = (req: Request) => (req.params as unknown as StudentClassIdParam).student_id;

export const studentClassController = {
  async assignStudentsClass(req: Request, res: Response): Promise<void> {
    const { headers, user } = context(req);
    const data = await studentClassService.assignStudentsClass(req.body as AssignStudentsClassInput, headers, user);
    const changed = data.placed.length + data.section_assigned.length;
    send(
      res,
      HTTP_STATUS.OK,
      changed > 0 ? `${changed} student(s) placed` : 'Nothing changed: the students are already there',
      data,
    );
  },

  async changeStudentSection(req: Request, res: Response): Promise<void> {
    const { headers, user } = context(req);
    const data = await studentClassService.changeStudentSection(studentIdOf(req), req.body as ChangeStudentSectionInput, headers, user);
    send(res, HTTP_STATUS.OK, `Student moved from ${data.from.display} to ${data.to.display}`, data);
  },

  async getClassStudents(req: Request, res: Response): Promise<void> {
    const { headers, user } = context(req);
    const data = await studentClassService.getClassStudents(req.query as unknown as ClassStudentsQuery, headers, user);
    send(res, HTTP_STATUS.OK, data.total_students > 0 ? 'Students fetched successfully' : 'No students found', data);
  },

  async getStudentClassHistory(req: Request, res: Response): Promise<void> {
    const { headers, user } = context(req);
    const data = await studentClassService.getStudentClassHistory(
      studentIdOf(req),
      req.query as unknown as StudentHistoryQuery,
      headers,
      user,
    );
    send(res, HTTP_STATUS.OK, 'Class history fetched successfully', data);
  },

  async getSectionChanges(req: Request, res: Response): Promise<void> {
    const { headers, user } = context(req);
    const data = await studentClassService.getSectionChanges(req.query as unknown as SectionChangesQuery, headers, user);
    send(res, HTTP_STATUS.OK, data.pagination.total_records > 0 ? 'Section changes fetched successfully' : 'No section changes found', data);
  },

  async generateRollNumbers(req: Request, res: Response): Promise<void> {
    const { headers, user } = context(req);
    const data = await studentClassService.generateRollNumbers(req.body as GenerateRollNumbersInput, headers, user);
    send(res, HTTP_STATUS.OK, data.changed_count > 0 ? `${data.changed_count} roll number(s) set` : 'Nothing changed', data);
  },

  async updateRollNo(req: Request, res: Response): Promise<void> {
    const { headers, user } = context(req);
    const data = await studentClassService.updateRollNo(studentIdOf(req), req.body as UpdateRollNoInput, headers, user);
    const message = !data.changed
      ? 'Nothing changed'
      : data.swapped_with
        ? `Roll numbers swapped: now ${data.display}`
        : `Roll number set: ${data.display}`;
    send(res, HTTP_STATUS.OK, message, data);
  },

  async promoteStudents(req: Request, res: Response): Promise<void> {
    const { headers, user } = context(req);
    const data = await studentClassService.promoteStudents(req.body as PromoteStudentsInput, headers, user);
    send(
      res,
      HTTP_STATUS.OK,
      `${data.promoted_count} promoted, ${data.detained_count} detained, ${data.left_count} left`,
      data,
    );
  },
};
