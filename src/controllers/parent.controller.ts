import { Request, Response } from 'express';
import { HTTP_STATUS } from '../constants/http-status';
import { parentService } from '../services/parent.service';
import { ApiSuccessResponse } from '../types';
import { ApiError } from '../utils';
import type { ParentSearchQuery } from '../validators/parent.validator';
import { schoolHeadersSchema } from '../validators/student.validator';

export const parentController = {
  async getParentDetails(req: Request, res: Response): Promise<void> {
    if (!req.user) throw ApiError.unauthorized();
    const headers = schoolHeadersSchema.parse(req.headers);
    // Already validated by the route's `validate({ query })`.
    const data = await parentService.getParentDetails(req.query as unknown as ParentSearchQuery, headers, req.user);

    const body: ApiSuccessResponse<typeof data> = {
      success: true,
      message: data.parents.length > 0 ? 'Parent details fetched successfully' : 'No parent found with this Aadhaar number',
      data,
    };
    res.status(HTTP_STATUS.OK).json(body);
  },
};
