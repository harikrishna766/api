import { Request, Response } from 'express';
import path from 'path';
import { config } from '../config/environment';
import { BULK_TEMPLATES } from '../constants/bulk-templates';
import { HTTP_STATUS } from '../constants/http-status';
import { staffBulkService } from '../services/staff-bulk.service';
import { staffService } from '../services/staff.service';
import { ApiSuccessResponse } from '../types';
import { ApiError } from '../utils';
import {
  SaveStaffInput,
  StaffIdParam,
  StaffListQuery,
  StaffPhoto,
  staffPhotoSchema,
  UpdateStaffInput,
} from '../validators/staff.validator';
import { schoolHeadersSchema } from '../validators/student.validator';

/** The optional `photo` upload, already validated by the route. */
const photoOf = (req: Request): StaffPhoto | undefined => (req.file ? staffPhotoSchema.parse(req.file) : undefined);

const send = <T>(res: Response, status: number, message: string, data: T): void => {
  const body: ApiSuccessResponse<T> = { success: true, message, data };
  res.status(status).json(body);
};

export const staffController = {
  async saveStaffDetails(req: Request, res: Response): Promise<void> {
    if (!req.user) throw ApiError.unauthorized();
    const headers = schoolHeadersSchema.parse(req.headers);
    const data = await staffService.saveStaffDetails(req.body as SaveStaffInput, photoOf(req), headers, req.user);
    send(
      res,
      HTTP_STATUS.CREATED,
      `Staff saved. Login ${data.login.user_id} created; ` +
        (data.login.email_sent
          ? 'login details were emailed.'
          : 'login details could not be emailed: share the temporary password manually.'),
      data,
    );
  },

  async getStaffDetails(req: Request, res: Response): Promise<void> {
    if (!req.user) throw ApiError.unauthorized();
    const headers = schoolHeadersSchema.parse(req.headers);
    const data = await staffService.getStaffDetails(req.query as unknown as StaffListQuery, headers, req.user);
    send(res, HTTP_STATUS.OK, data.pagination.total_records > 0 ? 'Staff fetched successfully' : 'No staff found', data);
  },

  async getStaffById(req: Request, res: Response): Promise<void> {
    if (!req.user) throw ApiError.unauthorized();
    const headers = schoolHeadersSchema.parse(req.headers);
    const { id } = req.params as unknown as StaffIdParam;
    const data = await staffService.getStaffById(id, headers, req.user);
    send(res, HTTP_STATUS.OK, 'Staff fetched successfully', data);
  },

  async updateStaffDetails(req: Request, res: Response): Promise<void> {
    if (!req.user) throw ApiError.unauthorized();
    const headers = schoolHeadersSchema.parse(req.headers);
    const { id } = req.params as unknown as StaffIdParam;
    const data = await staffService.updateStaffDetails(id, req.body as UpdateStaffInput, photoOf(req), headers, req.user);
    send(res, HTTP_STATUS.OK, data.changed_fields.length > 0 ? 'Staff updated successfully' : 'Nothing changed', data);
  },

  async bulkUploadStaff(req: Request, res: Response): Promise<void> {
    if (!req.user) throw ApiError.unauthorized();
    if (!req.file) throw ApiError.badRequest('Validation failed', [{ field: 'file', message: 'file is required (.xlsx)' }]);
    const headers = schoolHeadersSchema.parse(req.headers);
    const data = await staffBulkService.bulkUploadStaff(req.file.buffer, headers, req.user);
    send(res, HTTP_STATUS.CREATED, `${data.inserted_count} staff uploaded successfully. Login details are being emailed.`, data);
  },

  /** The blank staff .xlsx template from templates/. */
  async downloadStaffTemplate(_req: Request, res: Response): Promise<void> {
    const fileName = BULK_TEMPLATES.staff.fileName;
    await new Promise<void>((resolve, reject) => {
      res.download(path.join(config.upload.templatesDir, fileName), fileName, (err) => {
        if (!err) resolve();
        else if (res.headersSent) reject(err);
        else reject(ApiError.notFound(`Template ${fileName} not found on the server: run npm run templates`));
      });
    });
  },
};
