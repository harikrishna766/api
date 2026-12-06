import { Request, Response } from 'express';
import { HTTP_STATUS } from '../constants/http-status';
import { classTeacherService } from '../services/class-teacher.service';
import { ApiSuccessResponse } from '../types';
import { ApiError } from '../utils';
import { schoolHeadersSchema } from '../validators/student.validator';

const send = <T>(res: Response, message: string, data: T): void => {
  const body: ApiSuccessResponse<T> = { success: true, message, data };
  res.status(HTTP_STATUS.OK).json(body);
};
const ctx = (req: Request) => {
  if (!req.user) throw ApiError.unauthorized();
  return { headers: schoolHeadersSchema.parse(req.headers), user: req.user };
};
const q = <T>(req: Request) => req.query as unknown as T;
const b = <T>(req: Request) => req.body as T;

/** Thin handlers: validation ran in the routes, the service does the work. */
export const classTeacherController = {
  getClassTeachers: async (req: Request, res: Response) => {
    const c = ctx(req);
    send(res, 'Class teachers fetched successfully', await classTeacherService.getClassTeachers(q(req), c.headers, c.user));
  },
  assignClassTeacher: async (req: Request, res: Response) => {
    const c = ctx(req);
    const d = await classTeacherService.assignClassTeacher(b(req), c.headers, c.user);
    send(res, d.action === 'Unchanged' ? `${d.teacher} is already the class teacher of ${d.class}` : `${d.teacher} is now the class teacher of ${d.class}`, d);
  },
  removeClassTeacher: async (req: Request, res: Response) => {
    const c = ctx(req);
    const d = await classTeacherService.removeClassTeacher(b(req), c.headers, c.user);
    send(res, `${d.class} has no class teacher now`, d);
  },
  saveTeacherClasses: async (req: Request, res: Response) => {
    const c = ctx(req);
    const staffId = (req.params as unknown as { staff_id: number }).staff_id;
    const d = await classTeacherService.saveTeacherClasses(staffId, b(req), c.headers, c.user);
    send(res, d.classes.length ? `${d.teacher} is class teacher of ${d.classes.join(', ')}` : `${d.teacher} has no class now`, d);
  },
  copyClassTeachers: async (req: Request, res: Response) => {
    const c = ctx(req);
    const d = await classTeacherService.copyClassTeachers(b(req), c.headers, c.user);
    send(res, d.saved ? `${d.assignments.length} class teacher(s) copied from ${d.from}` : `${d.assignments.length} class teacher(s) can be copied from ${d.from}`, d);
  },
  getClassTeacherChanges: async (req: Request, res: Response) => {
    const c = ctx(req);
    send(res, 'Class teacher changes fetched successfully', await classTeacherService.getClassTeacherChanges(q(req), c.headers, c.user));
  },
};
