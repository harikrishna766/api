import { Request, Response } from 'express';
import path from 'path';
import { config } from '../config/environment';
import { BULK_TEMPLATES } from '../constants/bulk-templates';
import { loginDetailsService } from '../services/login-details.service';
import { studentBulkService } from '../services/student-bulk.service';
import { studentService } from '../services/student.service';
import type { ResendLoginInput } from '../validators/login-details.validator';
import { HTTP_STATUS } from '../constants/http-status';
import { ApiSuccessResponse } from '../types';
import { ApiError } from '../utils';
import {
  SaveStudentInput,
  schoolHeadersSchema,
  studentFileSchemas,
  StudentFiles,
  StudentListQuery,
  StudentIdParam,
  UpdateStudentInput,
} from '../validators/student.validator';

export const studentController = {
  async updateStudentDetails(req: Request, res: Response): Promise<void> {
    if (!req.user) throw ApiError.unauthorized();
    const headers = schoolHeadersSchema.parse(req.headers);
    // Already parsed to a number by the route's `validate({ params })`.
    const { id } = req.params as unknown as StudentIdParam;
    const uploaded = (req.files ?? {}) as Record<string, Express.Multer.File[] | undefined>;
    const files: Partial<StudentFiles> = {
      st_addhar: uploaded.st_addhar?.[0] ? studentFileSchemas.st_addhar.parse(uploaded.st_addhar[0]) : undefined,
      st_photo: uploaded.st_photo?.[0] ? studentFileSchemas.st_photo.parse(uploaded.st_photo[0]) : undefined,
    };

    const data = await studentService.updateStudentDetails(id, req.body as UpdateStudentInput, files, headers, req.user);

    const body: ApiSuccessResponse<typeof data> = {
      success: true,
      message: data.changed_fields.length > 0 ? 'Student updated successfully' : 'Nothing changed',
      data,
    };
    res.status(HTTP_STATUS.OK).json(body);
  },

  /** Excel bulk upload: every row saved like /saveStudentDetails. */
  async bulkUploadStudents(req: Request, res: Response): Promise<void> {
    if (!req.user) throw ApiError.unauthorized();
    if (!req.file) throw ApiError.badRequest('Validation failed', [{ field: 'file', message: 'file is required (.xlsx)' }]);
    const headers = schoolHeadersSchema.parse(req.headers);
    const data = await studentBulkService.bulkUploadStudents(req.file.buffer, headers, req.user);
    const body: ApiSuccessResponse<typeof data> = {
      success: true,
      message: `${data.inserted_count} students uploaded successfully. Login details are being emailed.`,
      data,
    };
    res.status(HTTP_STATUS.CREATED).json(body);
  },

  /** The blank student .xlsx template from templates/. */
  async downloadStudentTemplate(_req: Request, res: Response): Promise<void> {
    const fileName = BULK_TEMPLATES.student.fileName;
    await new Promise<void>((resolve, reject) => {
      res.download(path.join(config.upload.templatesDir, fileName), fileName, (err) => {
        if (!err) resolve();
        else if (res.headersSent) reject(err);
        else reject(ApiError.notFound(`Template ${fileName} not found on the server: run npm run templates`));
      });
    });
  },

  /** New password for a parent / student login, emailed (returned only when the email fails). */
  async resendLoginDetails(req: Request, res: Response): Promise<void> {
    if (!req.user) throw ApiError.unauthorized();
    const headers = schoolHeadersSchema.parse(req.headers);
    const data = await loginDetailsService.resendLoginDetails(req.body as ResendLoginInput, headers, req.user);
    const body: ApiSuccessResponse<typeof data> = {
      success: true,
      message: data.email_sent
        ? `New login details for ${data.user_id} were emailed to ${data.emailid}.`
        : `New password generated for ${data.user_id}, but the email could not be sent. Share the temporary password manually.`,
      data,
    };
    res.status(HTTP_STATUS.OK).json(body);
  },

  /** Parent (own children) or student (self) uploads the Aadhaar copy and / or photo. */
  async uploadStudentDocuments(req: Request, res: Response): Promise<void> {
    if (!req.user) throw ApiError.unauthorized();
    const { id } = req.params as unknown as StudentIdParam;
    const uploaded = (req.files ?? {}) as Record<string, Express.Multer.File[] | undefined>;
    const files: Partial<StudentFiles> = {
      st_addhar: uploaded.st_addhar?.[0] ? studentFileSchemas.st_addhar.parse(uploaded.st_addhar[0]) : undefined,
      st_photo: uploaded.st_photo?.[0] ? studentFileSchemas.st_photo.parse(uploaded.st_photo[0]) : undefined,
    };

    const data = await studentService.uploadStudentDocuments(id, files, req.user);

    const body: ApiSuccessResponse<typeof data> = {
      success: true,
      message: 'Documents uploaded successfully',
      data,
    };
    res.status(HTTP_STATUS.OK).json(body);
  },

  async getStudentDetails(req: Request, res: Response): Promise<void> {
    if (!req.user) throw ApiError.unauthorized();
    const headers = schoolHeadersSchema.parse(req.headers);
    const data = await studentService.getStudentDetails(req.query as unknown as StudentListQuery, headers, req.user);

    const body: ApiSuccessResponse<typeof data> = {
      success: true,
      message: data.pagination.total_records > 0 ? 'Students fetched successfully' : 'No students found',
      data,
    };
    res.status(HTTP_STATUS.OK).json(body);
  },

  async saveStudentDetails(req: Request, res: Response): Promise<void> {
    if (!req.user) throw ApiError.unauthorized();
    // Already validated by the route's `validate` middleware; parse again to get the typed results.
    const headers = schoolHeadersSchema.parse(req.headers);
    const data = await studentService.saveStudentDetails(req.body as SaveStudentInput, headers, req.user);

    const parentPart = data.parent.is_new_parent
      ? `Parent login ${data.parent.user_id} created`
      : `Linked to the existing parent ${data.parent.user_id}`;
    const emailsFailed =
      !data.student_login.email_sent || (data.parent.is_new_parent && !data.parent.email_sent);
    const body: ApiSuccessResponse<typeof data> = {
      success: true,
      message:
        `Student saved. ${parentPart}; student login ${data.student_login.user_id} created. ` +
        (emailsFailed
          ? 'Some login details could not be emailed: share the temporary password(s) manually.'
          : 'Login details were emailed.'),
      data,
    };
    res.status(HTTP_STATUS.CREATED).json(body);
  },
};
