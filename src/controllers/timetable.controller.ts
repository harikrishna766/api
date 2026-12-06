import { Request, Response } from 'express';
import { HTTP_STATUS } from '../constants/http-status';
import { timetableSetupService } from '../services/timetable-setup.service';
import { timetableService } from '../services/timetable.service';
import { ApiSuccessResponse } from '../types';
import { ApiError } from '../utils';
import { schoolHeadersSchema } from '../validators/student.validator';

const send = <T>(res: Response, status: number, message: string, data: T): void => {
  const body: ApiSuccessResponse<T> = { success: true, message, data };
  res.status(status).json(body);
};
const ctx = (req: Request) => {
  if (!req.user) throw ApiError.unauthorized();
  return { headers: schoolHeadersSchema.parse(req.headers), user: req.user };
};
const me = (req: Request) => {
  if (!req.user) throw ApiError.unauthorized();
  return req.user;
};
const q = <T>(req: Request) => req.query as unknown as T;
const b = <T>(req: Request) => req.body as T;
const idOf = (req: Request) => (req.params as unknown as { id: number }).id;
const hidden = (n: number) => (n ? ` (${n} timetable period(s) are no longer on their class's timings)` : '');

/** Thin handlers: validation ran in the routes, the services do the work. */
export const timetableController = {
  // Timings
  getBellSchedules: async (req: Request, res: Response) => { const c = ctx(req); send(res, HTTP_STATUS.OK, 'Schedules fetched successfully', await timetableSetupService.getBellSchedules(q(req), c.headers, c.user)); },
  saveBellSchedule: async (req: Request, res: Response) => {
    const c = ctx(req);
    const d = await timetableSetupService.saveBellSchedule(b(req), c.headers, c.user);
    send(res, HTTP_STATUS.OK, `Schedule ${d.schedule?.schedule_name} saved${hidden(d.hidden_cells)}`, d);
  },
  deleteBellSchedule: async (req: Request, res: Response) => { const c = ctx(req); send(res, HTTP_STATUS.OK, 'Schedule deleted', await timetableSetupService.deleteBellSchedule(idOf(req), c.headers, c.user)); },
  saveSchoolDays: async (req: Request, res: Response) => { const c = ctx(req); const d = await timetableSetupService.saveSchoolDays(b(req), c.headers, c.user); send(res, HTTP_STATUS.OK, `Working days saved${hidden(d.hidden_cells)}`, d); },
  saveClassSchedules: async (req: Request, res: Response) => { const c = ctx(req); const d = await timetableSetupService.saveClassSchedules(b(req), c.headers, c.user); send(res, HTTP_STATUS.OK, `Class timings saved${hidden(d.hidden_cells)}`, d); },
  copyBellSchedules: async (req: Request, res: Response) => { const c = ctx(req); send(res, HTTP_STATUS.CREATED, 'Schedules copied', await timetableSetupService.copyBellSchedules(b(req), c.headers, c.user)); },

  // Timetables
  getTimetables: async (req: Request, res: Response) => { const c = ctx(req); send(res, HTTP_STATUS.OK, 'Timetables fetched successfully', await timetableService.getTimetables(q(req), c.headers, c.user)); },
  getTimetable: async (req: Request, res: Response) => { const c = ctx(req); send(res, HTTP_STATUS.OK, 'Timetable fetched successfully', await timetableService.getTimetable(q(req), c.headers, c.user)); },
  saveTimetable: async (req: Request, res: Response) => { const c = ctx(req); const d = await timetableService.saveTimetable(b(req), c.headers, c.user); send(res, HTTP_STATUS.OK, `Timetable of ${d.label} saved`, d); },
  publishTimetable: async (req: Request, res: Response) => { const c = ctx(req); const d = await timetableService.publishTimetable(b(req), c.headers, c.user); send(res, HTTP_STATUS.OK, `Timetable of ${d.label} published`, d); },
  copyTimetable: async (req: Request, res: Response) => { const c = ctx(req); const d = await timetableService.copyTimetable(b(req), c.headers, c.user); send(res, HTTP_STATUS.OK, `Timetable copied to ${d.to}`, d); },
  getTimetableChanges: async (req: Request, res: Response) => { const c = ctx(req); send(res, HTTP_STATUS.OK, 'Timetable changes fetched successfully', await timetableService.getTimetableChanges(q(req), c.headers, c.user)); },
  getTeacherTimetable: async (req: Request, res: Response) => { const c = ctx(req); send(res, HTTP_STATUS.OK, 'Teacher timetable fetched successfully', await timetableService.getTeacherTimetable(q(req), c.headers, c.user)); },
  getFreeTeachers: async (req: Request, res: Response) => { const c = ctx(req); send(res, HTTP_STATUS.OK, 'Free teachers fetched successfully', await timetableService.getFreeTeachers(q(req), c.headers, c.user)); },
  downloadTimetable: async (req: Request, res: Response) => {
    const c = ctx(req);
    const file = await timetableService.downloadTimetable(q(req), c.headers, c.user);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${file.fileName}"`);
    res.status(HTTP_STATUS.OK).send(file.buffer);
  },

  // Own views
  getMyTimetable: async (req: Request, res: Response) => { send(res, HTTP_STATUS.OK, 'Your timetable fetched successfully', await timetableService.getMyTimetable(me(req))); },
  getMyChildTimetable: async (req: Request, res: Response) => { send(res, HTTP_STATUS.OK, 'Timetable fetched successfully', await timetableService.getMyChildTimetable(q(req), me(req))); },
};
