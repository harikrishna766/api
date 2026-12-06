import { Request, Response } from 'express';
import { locationService } from '../services/location.service';
import { HTTP_STATUS } from '../constants/http-status';
import { ApiSuccessResponse } from '../types';
import type { CitiesQuery, DistrictsQuery } from '../validators/location.validator';

// Location lists rarely change, so let browsers / proxies reuse them for an hour.
const CACHE_HEADER = 'public, max-age=3600';

const send = <T>(res: Response, message: string, data: T): void => {
  const body: ApiSuccessResponse<T> = { success: true, message, data };
  res.setHeader('Cache-Control', CACHE_HEADER);
  res.status(HTTP_STATUS.OK).json(body);
};

export const locationController = {
  async getStates(_req: Request, res: Response): Promise<void> {
    send(res, 'States fetched successfully', await locationService.getStates());
  },

  async getDistricts(req: Request, res: Response): Promise<void> {
    const { state_id } = req.query as unknown as DistrictsQuery;
    send(res, 'Districts fetched successfully', await locationService.getDistricts(state_id));
  },

  async getCities(req: Request, res: Response): Promise<void> {
    const { district_id } = req.query as unknown as CitiesQuery;
    send(res, 'Cities fetched successfully', await locationService.getCities(district_id));
  },
};
