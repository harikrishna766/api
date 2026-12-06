import { Request, Response } from 'express';
import { HTTP_STATUS } from '../constants/http-status';
import { examRemarksService } from '../services/exam-remarks.service';
import { marksService } from '../services/marks.service';
import { resultSettingsService } from '../services/result-settings.service';
import { resultsService } from '../services/results.service';
import { ApiSuccessResponse } from '../types';
import { ApiError } from '../utils';
import type { ExamIdParam } from '../validators/exam.validator';
import type {
  ExamRemarksQuery,
  SaveExamRemarksInput,
  CorrectMarksInput,
  ExamResultsQuery,
  MarksProgressQuery,
  MarksSheetActionInput,
  MarksSheetQuery,
  MyResultsQuery,
  ReportCardParam,
  ReportCardQuery,
  SaveMarksSheetInput,
  SaveResultSettingsInput,
} from '../validators/marks.validator';
import { schoolHeadersSchema } from '../validators/student.validator';

const send = <T>(res: Response, status: number, message: string, data: T): void => {
  const body: ApiSuccessResponse<T> = { success: true, message, data };
  res.status(status).json(body);
};
const context = (req: Request) => {
  if (!req.user) throw ApiError.unauthorized();
  return { headers: schoolHeadersSchema.parse(req.headers), user: req.user };
};
const examIdOf = (req: Request) => (req.params as unknown as ExamIdParam).exam_id;
const emailed = (n: number) => (n > 0 ? ` ${n} parent(s) are being emailed.` : '');

export const marksController = {
  // -------------------------------------------------------------- settings

  async getResultSettings(req: Request, res: Response): Promise<void> {
    const { headers, user } = context(req);
    send(res, HTTP_STATUS.OK, 'Result settings fetched successfully', await resultSettingsService.getResultSettings(headers, user));
  },

  async saveResultSettings(req: Request, res: Response): Promise<void> {
    const { headers, user } = context(req);
    send(res, HTTP_STATUS.OK, 'Result settings saved', await resultSettingsService.saveResultSettings(req.body as SaveResultSettingsInput, headers, user));
  },

  // ----------------------------------------------------------- marks entry

  async getExamRemarks(req: Request, res: Response): Promise<void> {
    const { headers, user } = context(req);
    const data = await examRemarksService.getExamRemarks(req.query as unknown as ExamRemarksQuery, headers, user);
    send(res, HTTP_STATUS.OK, `${data.written} of ${data.students.length} remarks written`, data);
  },

  async saveExamRemarks(req: Request, res: Response): Promise<void> {
    const { headers, user } = context(req);
    const d = await examRemarksService.saveExamRemarks(req.body as SaveExamRemarksInput, headers, user);
    send(res, HTTP_STATUS.OK, `Remarks saved for ${d.class}: ${d.written} of ${d.students} written`, d);
  },

  async getMarksAccess(req: Request, res: Response): Promise<void> {
    const { headers, user } = context(req);
    send(res, HTTP_STATUS.OK, 'Marks entry access fetched successfully', await marksService.getMarksAccess(req.query as { academic_year_id?: number }, headers, user));
  },

  async getMarksSheet(req: Request, res: Response): Promise<void> {
    const { headers, user } = context(req);
    const data = await marksService.getMarksSheet(req.query as unknown as MarksSheetQuery, headers, user);
    send(res, HTTP_STATUS.OK, `${data.entered} of ${data.total_students} students entered`, data);
  },

  async saveMarksSheet(req: Request, res: Response): Promise<void> {
    const { headers, user } = context(req);
    const data = await marksService.saveMarksSheet(req.body as SaveMarksSheetInput, headers, user);
    send(res, HTTP_STATUS.OK, `Marks saved: ${data.added} added, ${data.updated} updated. ${data.entered} of ${data.total_students} entered`, data);
  },

  async submitMarksSheet(req: Request, res: Response): Promise<void> {
    const { headers, user } = context(req);
    send(res, HTTP_STATUS.OK, 'Marks sheet submitted', await marksService.submitMarksSheet(req.body as MarksSheetActionInput, headers, user));
  },

  async reopenMarksSheet(req: Request, res: Response): Promise<void> {
    const { headers, user } = context(req);
    send(res, HTTP_STATUS.OK, 'Marks sheet reopened', await marksService.reopenMarksSheet(req.body as MarksSheetActionInput, headers, user));
  },

  async getMarksProgress(req: Request, res: Response): Promise<void> {
    const { headers, user } = context(req);
    const data = await marksService.getMarksProgress(req.query as unknown as MarksProgressQuery, headers, user);
    send(res, HTTP_STATUS.OK, `${data.summary.submitted} of ${data.summary.sheets} marks sheets submitted`, data);
  },

  async downloadMarksSheet(req: Request, res: Response): Promise<void> {
    const { headers, user } = context(req);
    const { fileName, buffer } = await marksService.downloadMarksSheet(req.query as unknown as MarksSheetQuery, headers, user);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    res.status(HTTP_STATUS.OK).send(buffer);
  },

  async uploadMarksSheet(req: Request, res: Response): Promise<void> {
    const { headers, user } = context(req);
    if (!req.file) throw ApiError.badRequest('Validation failed', [{ field: 'file', message: 'file is required (.xlsx)' }]);
    const data = await marksService.uploadMarksSheet(req.query as unknown as MarksSheetQuery, req.file.buffer, headers, user);
    send(res, HTTP_STATUS.OK, `Marks saved from file: ${data.added} added, ${data.updated} updated. ${data.entered} of ${data.total_students} entered`, data);
  },

  // --------------------------------------------------------------- results

  async lockExamResults(req: Request, res: Response): Promise<void> {
    const { headers, user } = context(req);
    send(res, HTTP_STATUS.OK, 'Results locked and calculated', await resultsService.lockExamResults(examIdOf(req), headers, user));
  },

  async unlockExamResults(req: Request, res: Response): Promise<void> {
    const { headers, user } = context(req);
    send(res, HTTP_STATUS.OK, 'Results unlocked: marks can be edited again', await resultsService.unlockExamResults(examIdOf(req), headers, user));
  },

  async publishExamResults(req: Request, res: Response): Promise<void> {
    const { headers, user } = context(req);
    const data = await resultsService.publishExamResults(examIdOf(req), headers, user);
    send(res, HTTP_STATUS.OK, `Results published.${emailed(data.parents_emailed)}`, data);
  },

  async correctMarks(req: Request, res: Response): Promise<void> {
    const { headers, user } = context(req);
    const data = await resultsService.correctMarks(req.body as CorrectMarksInput, headers, user);
    send(res, HTTP_STATUS.OK, data.changed ? `Marks corrected and results recalculated.${emailed(data.parents_emailed)}` : 'Nothing changed', data);
  },

  async getExamResults(req: Request, res: Response): Promise<void> {
    const { headers, user } = context(req);
    send(res, HTTP_STATUS.OK, 'Results fetched successfully', await resultsService.getExamResults(req.query as unknown as ExamResultsQuery, headers, user));
  },

  async getReportCard(req: Request, res: Response): Promise<void> {
    const { headers, user } = context(req);
    const { student_id } = req.params as unknown as ReportCardParam;
    send(res, HTTP_STATUS.OK, 'Report card fetched successfully', await resultsService.getReportCard(student_id, req.query as unknown as ReportCardQuery, headers, user));
  },

  async getMyResults(req: Request, res: Response): Promise<void> {
    if (!req.user) throw ApiError.unauthorized();
    const data = await resultsService.getMyResults(req.query as unknown as MyResultsQuery, req.user);
    send(res, HTTP_STATUS.OK, data.exams.length > 0 ? 'Results fetched successfully' : 'No published results yet', data);
  },
};
