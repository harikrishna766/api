import { Request, Response } from 'express';
import { schoolService } from '../services/school.service';
import { HTTP_STATUS } from '../constants/http-status';
import { ApiSuccessResponse } from '../types';
import { ApiError } from '../utils';
import {
  logoFileSchema,
  SchoolCodeParam,
  SchoolIdParam,
  SchoolListQuery,
  SchoolRegistrationInput,
  UpdateSchoolInput,
} from '../validators/school.validator';

export const schoolController = {
  async getSchools(req: Request, res: Response): Promise<void> {
    if (!req.user) throw ApiError.unauthorized();
    const data = await schoolService.getSchools(req.query as unknown as SchoolListQuery);
    const body: ApiSuccessResponse<typeof data> = {
      success: true,
      message: data.pagination.total_records > 0 ? 'Schools fetched successfully' : 'No schools found',
      data,
    };
    res.status(HTTP_STATUS.OK).json(body);
  },

  async getSchool(req: Request, res: Response): Promise<void> {
    if (!req.user) throw ApiError.unauthorized();
    const { school_id } = req.params as unknown as SchoolIdParam;
    const data = await schoolService.getSchool(school_id, req.user);
    const body: ApiSuccessResponse<typeof data> = { success: true, message: 'School fetched successfully', data };
    res.status(HTTP_STATUS.OK).json(body);
  },

  async updateSchool(req: Request, res: Response): Promise<void> {
    if (!req.user) throw ApiError.unauthorized();
    const { school_id } = req.params as unknown as SchoolIdParam;
    // Already validated by the route; parse again for the typed logo (with its detected extension).
    const logo = req.file ? logoFileSchema.parse(req.file) : undefined;
    const data = await schoolService.updateSchool(school_id, req.body as UpdateSchoolInput, logo, req.user);
    const body: ApiSuccessResponse<typeof data> = {
      success: true,
      message: data.changed_fields.length > 0 ? 'School updated successfully' : 'Nothing changed',
      data,
    };
    res.status(HTTP_STATUS.OK).json(body);
  },

  /** Public: name, logo and colours of an active school (login page, app header). */
  async getSchoolBranding(req: Request, res: Response): Promise<void> {
    const { school_code } = req.params as unknown as SchoolCodeParam;
    const data = await schoolService.getSchoolBranding(school_code);
    const body: ApiSuccessResponse<typeof data> = { success: true, message: 'School branding fetched successfully', data };
    res.status(HTTP_STATUS.OK).json(body);
  },

  async register(req: Request, res: Response): Promise<void> {
    if (!req.user) throw ApiError.unauthorized();
    // Already validated by the route's `validate` middleware; parse again to get the typed result.
    const logo = logoFileSchema.parse(req.file);
    const data = await schoolService.registerSchool(req.body as SchoolRegistrationInput, logo, req.user);

    const body: ApiSuccessResponse<typeof data> = {
      success: true,
      message: data.admin.email_sent
        ? 'School registered. Admin login details were emailed.'
        : 'School registered, but the email could not be sent. Share the temporary password manually.',
      data,
    };
    res.status(HTTP_STATUS.CREATED).json(body);
  },
};
