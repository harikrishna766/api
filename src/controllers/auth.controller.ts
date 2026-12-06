import { Request, Response } from 'express';
import { authService } from '../services/auth.service';
import { HTTP_STATUS } from '../constants/http-status';
import { ApiSuccessResponse } from '../types';
import { ApiError } from '../utils';
import type { ChangePasswordInput, LoginInput } from '../validators/auth.validator';

export const authController = {
  async login(req: Request, res: Response): Promise<void> {
    const data = await authService.login(req.body as LoginInput, { ip: req.ip });
    const body: ApiSuccessResponse<typeof data> = {
      success: true,
      message: data.ischangepassword ? 'Login successful' : 'Login successful. Please change your password to continue.',
      data,
    };
    res.status(HTTP_STATUS.OK).json(body);
  },

  async logout(req: Request, res: Response): Promise<void> {
    if (!req.user || !req.token) throw ApiError.unauthorized();
    await authService.logout(req.user, req.token);
    const body: ApiSuccessResponse = { success: true, message: 'Logged out successfully' };
    res.status(HTTP_STATUS.OK).json(body);
  },

  async changePassword(req: Request, res: Response): Promise<void> {
    if (!req.user) throw ApiError.unauthorized();
    const data = await authService.changePassword(req.user, req.body as ChangePasswordInput);
    const body: ApiSuccessResponse<typeof data> = { success: true, message: 'Password changed successfully', data };
    res.status(HTTP_STATUS.OK).json(body);
  },
};
