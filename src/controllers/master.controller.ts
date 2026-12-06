import { Request, Response } from 'express';
import path from 'path';
import { config } from '../config/environment';
import { BULK_TEMPLATES } from '../constants/bulk-templates';
import { HTTP_STATUS } from '../constants/http-status';
import { departmentService, MasterService, subjectService, teacherRoleService } from '../services/master.service';
import { ApiSuccessResponse } from '../types';
import { ApiError } from '../utils';
import type { MasterIdParam, MasterInput, MasterListQuery } from '../validators/master.validator';
import { schoolHeadersSchema } from '../validators/student.validator';

/** Handlers for one master table. Body / query / params are already validated by the route. */
const createMasterController = (service: MasterService, entity: string, plural: string, templateFile: string) => ({
  async save(req: Request, res: Response): Promise<void> {
    if (!req.user) throw ApiError.unauthorized();
    const headers = schoolHeadersSchema.parse(req.headers);
    const data = await service.create(req.body as MasterInput, headers, req.user);
    const body: ApiSuccessResponse<typeof data> = { success: true, message: `${entity} saved successfully`, data };
    res.status(HTTP_STATUS.CREATED).json(body);
  },

  async list(req: Request, res: Response): Promise<void> {
    if (!req.user) throw ApiError.unauthorized();
    const headers = schoolHeadersSchema.parse(req.headers);
    const data = await service.list(req.query as unknown as MasterListQuery, headers, req.user);
    const body: ApiSuccessResponse<typeof data> = {
      success: true,
      message: data.pagination.total_records > 0 ? `${plural} fetched successfully` : `No ${plural.toLowerCase()} found`,
      data,
    };
    res.status(HTTP_STATUS.OK).json(body);
  },

  /** Excel bulk create: `file` (.xlsx) is already checked by the route. */
  async bulkUpload(req: Request, res: Response): Promise<void> {
    if (!req.user) throw ApiError.unauthorized();
    if (!req.file) throw ApiError.badRequest('Validation failed', [{ field: 'file', message: 'file is required (.xlsx)' }]);
    const headers = schoolHeadersSchema.parse(req.headers);
    const data = await service.bulkCreate(req.file.buffer, headers, req.user);
    const body: ApiSuccessResponse<typeof data> = {
      success: true,
      message: `${data.inserted_count} ${plural.toLowerCase()} uploaded successfully`,
      data,
    };
    res.status(HTTP_STATUS.CREATED).json(body);
  },

  /** The blank .xlsx template from templates/. */
  async downloadTemplate(_req: Request, res: Response): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      res.download(path.join(config.upload.templatesDir, templateFile), templateFile, (err) => {
        if (!err) resolve();
        else if (res.headersSent) reject(err);
        else reject(ApiError.notFound(`Template ${templateFile} not found on the server: run npm run templates`));
      });
    });
  },

  async update(req: Request, res: Response): Promise<void> {
    if (!req.user) throw ApiError.unauthorized();
    const headers = schoolHeadersSchema.parse(req.headers);
    const { id } = req.params as unknown as MasterIdParam;
    const data = await service.update(id, req.body as MasterInput, headers, req.user);
    const body: ApiSuccessResponse<typeof data> = {
      success: true,
      message: data.changed_fields.length > 0 ? `${entity} updated successfully` : 'Nothing changed',
      data,
    };
    res.status(HTTP_STATUS.OK).json(body);
  },
});

export const departmentController = createMasterController(
  departmentService,
  'Department',
  'Departments',
  BULK_TEMPLATES.department.fileName,
);
export const teacherRoleController = createMasterController(
  teacherRoleService,
  'Teacher role',
  'Teacher roles',
  BULK_TEMPLATES.teacherRole.fileName,
);
export const subjectController = createMasterController(subjectService, 'Subject', 'Subjects', BULK_TEMPLATES.subject.fileName);
