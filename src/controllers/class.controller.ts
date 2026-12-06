import { Request, Response } from 'express';
import { HTTP_STATUS } from '../constants/http-status';
import { classService } from '../services/class.service';
import { ApiSuccessResponse } from '../types';
import { ApiError } from '../utils';
import type {
  ClassIdParam,
  CreateClassesInput,
  CreateSectionsInput,
  GetSectionsQuery,
  ReorderClassesInput,
  SectionIdParam,
  UpdateClassInput,
  UpdateSectionInput,
} from '../validators/class.validator';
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

export const classController = {
  // ---------------------------------------------------------------- classes

  async createClasses(req: Request, res: Response): Promise<void> {
    const { headers, user } = context(req);
    const classes = await classService.createClasses(req.body as CreateClassesInput, headers, user);
    send(res, HTTP_STATUS.CREATED, classes.length === 1 ? 'Class created' : `${classes.length} classes created`, classes);
  },

  async getClasses(req: Request, res: Response): Promise<void> {
    const { headers, user } = context(req);
    const classes = await classService.getClasses(headers, user);
    send(res, HTTP_STATUS.OK, classes.length > 0 ? 'Classes fetched successfully' : 'No classes found', classes);
  },

  async reorderClasses(req: Request, res: Response): Promise<void> {
    const { headers, user } = context(req);
    const classes = await classService.reorderClasses(req.body as ReorderClassesInput, headers, user);
    send(res, HTTP_STATUS.OK, 'Class order saved', classes);
  },

  async updateClass(req: Request, res: Response): Promise<void> {
    const { headers, user } = context(req);
    const { class_id } = req.params as unknown as ClassIdParam;
    const result = await classService.updateClass(class_id, req.body as UpdateClassInput, headers, user);
    send(res, HTTP_STATUS.OK, result.changed ? 'Class updated' : 'Nothing changed', result.class);
  },

  async deleteClass(req: Request, res: Response): Promise<void> {
    const { headers, user } = context(req);
    const { class_id } = req.params as unknown as ClassIdParam;
    const data = await classService.deleteClass(class_id, headers, user);
    send(res, HTTP_STATUS.OK, 'Class deleted (set to InActive)', data);
  },

  // --------------------------------------------------------------- sections

  async createSections(req: Request, res: Response): Promise<void> {
    const { headers, user } = context(req);
    const sections = await classService.createSections(req.body as CreateSectionsInput, headers, user);
    send(
      res,
      HTTP_STATUS.CREATED,
      sections.length === 1 ? 'Section created' : `${sections.length} sections created`,
      sections,
    );
  },

  async getSections(req: Request, res: Response): Promise<void> {
    const { headers, user } = context(req);
    const sections = await classService.getSections(req.query as unknown as GetSectionsQuery, headers, user);
    send(res, HTTP_STATUS.OK, sections.length > 0 ? 'Sections fetched successfully' : 'No sections found', sections);
  },

  async updateSection(req: Request, res: Response): Promise<void> {
    const { headers, user } = context(req);
    const { section_id } = req.params as unknown as SectionIdParam;
    const result = await classService.updateSection(section_id, req.body as UpdateSectionInput, headers, user);
    send(res, HTTP_STATUS.OK, result.changed ? 'Section updated' : 'Nothing changed', result.section);
  },

  async deleteSection(req: Request, res: Response): Promise<void> {
    const { headers, user } = context(req);
    const { section_id } = req.params as unknown as SectionIdParam;
    const data = await classService.deleteSection(section_id, headers, user);
    send(res, HTTP_STATUS.OK, 'Section deleted', data);
  },
};
