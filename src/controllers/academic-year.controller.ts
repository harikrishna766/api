import { Request, Response } from 'express';
import { HTTP_STATUS } from '../constants/http-status';
import { academicYearService } from '../services/academic-year.service';
import { ApiSuccessResponse } from '../types';
import { ApiError } from '../utils';
import type {
  AcademicYearIdParam,
  CreateAcademicYearInput,
  UpdateAcademicYearInput,
} from '../validators/academic-year.validator';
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

export const academicYearController = {
  async createAcademicYear(req: Request, res: Response): Promise<void> {
    const { headers, user } = context(req);
    const year = await academicYearService.createAcademicYear(req.body as CreateAcademicYearInput, headers, user);
    send(res, HTTP_STATUS.CREATED, `Academic year ${year.year_name} created${year.is_current ? ' (current year)' : ''}`, year);
  },

  async getAcademicYears(req: Request, res: Response): Promise<void> {
    const { headers, user } = context(req);
    const years = await academicYearService.getAcademicYears(headers, user);
    send(res, HTTP_STATUS.OK, years.length > 0 ? 'Academic years fetched successfully' : 'No academic years found', years);
  },

  async updateAcademicYear(req: Request, res: Response): Promise<void> {
    const { headers, user } = context(req);
    const { academic_year_id } = req.params as unknown as AcademicYearIdParam;
    const data = await academicYearService.updateAcademicYear(academic_year_id, req.body as UpdateAcademicYearInput, headers, user);
    send(res, HTTP_STATUS.OK, data.changed_fields.length > 0 ? 'Academic year updated' : 'Nothing changed', data);
  },

  async setCurrentAcademicYear(req: Request, res: Response): Promise<void> {
    const { headers, user } = context(req);
    const { academic_year_id } = req.params as unknown as AcademicYearIdParam;
    const data = await academicYearService.setCurrentAcademicYear(academic_year_id, headers, user);
    send(
      res,
      HTTP_STATUS.OK,
      data.changed ? `${data.academic_year.year_name} is now the current academic year` : 'Already the current academic year',
      data.academic_year,
    );
  },
};
