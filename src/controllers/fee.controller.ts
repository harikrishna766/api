import { Request, Response } from 'express';
import { HTTP_STATUS } from '../constants/http-status';
import { feeCollectionService } from '../services/fee-collection.service';
import { feeReportService } from '../services/fee-report.service';
import { feeSetupService } from '../services/fee-setup.service';
import { ApiSuccessResponse } from '../types';
import { ApiError } from '../utils';
import type { IdParam, StudentIdParam } from '../validators/fee.validator';
import { schoolHeadersSchema } from '../validators/student.validator';

const send = <T>(res: Response, status: number, message: string, data: T): void => {
  const body: ApiSuccessResponse<T> = { success: true, message, data };
  res.status(status).json(body);
};
const ctx = (req: Request) => {
  if (!req.user) throw ApiError.unauthorized();
  return { headers: schoolHeadersSchema.parse(req.headers), user: req.user };
};
const idOf = (req: Request) => (req.params as unknown as IdParam).id;
const q = <T>(req: Request) => req.query as unknown as T;
const b = <T>(req: Request) => req.body as T;
const pdf = (res: Response, file: { fileName: string; buffer: Buffer }) => {
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${file.fileName}"`);
  res.status(HTTP_STATUS.OK).send(file.buffer);
};

/** Thin handlers: validation ran in the routes, the services do the work. */
export const feeController = {
  // Setup
  getFeeHeads: async (req: Request, res: Response) => { const c = ctx(req); send(res, HTTP_STATUS.OK, 'Fee heads fetched successfully', await feeSetupService.getFeeHeads(c.headers, c.user)); },
  saveFeeHead: async (req: Request, res: Response) => { const c = ctx(req); send(res, HTTP_STATUS.CREATED, 'Fee head created', await feeSetupService.saveFeeHead(b(req), c.headers, c.user)); },
  updateFeeHead: async (req: Request, res: Response) => { const c = ctx(req); send(res, HTTP_STATUS.OK, 'Fee head updated', await feeSetupService.updateFeeHead(idOf(req), b(req), c.headers, c.user)); },
  getFeeInstallments: async (req: Request, res: Response) => { const c = ctx(req); send(res, HTTP_STATUS.OK, 'Installments fetched successfully', await feeSetupService.getFeeInstallments(q(req), c.headers, c.user)); },
  saveFeeInstallment: async (req: Request, res: Response) => { const c = ctx(req); send(res, HTTP_STATUS.CREATED, 'Installment created', await feeSetupService.saveFeeInstallment(b(req), c.headers, c.user)); },
  updateFeeInstallment: async (req: Request, res: Response) => { const c = ctx(req); send(res, HTTP_STATUS.OK, 'Installment updated', await feeSetupService.updateFeeInstallment(idOf(req), b(req), c.headers, c.user)); },
  deleteFeeInstallment: async (req: Request, res: Response) => { const c = ctx(req); send(res, HTTP_STATUS.OK, 'Installment deleted', await feeSetupService.deleteFeeInstallment(idOf(req), c.headers, c.user)); },
  getFeeStructures: async (req: Request, res: Response) => { const c = ctx(req); send(res, HTTP_STATUS.OK, 'Fee structures fetched successfully', await feeSetupService.getFeeStructures(q(req), c.headers, c.user)); },
  getFeeStructure: async (req: Request, res: Response) => { const c = ctx(req); send(res, HTTP_STATUS.OK, 'Fee structure fetched successfully', await feeSetupService.getFeeStructure(q(req), c.headers, c.user)); },
  saveFeeStructure: async (req: Request, res: Response) => { const c = ctx(req); send(res, HTTP_STATUS.OK, 'Fee structure saved', await feeSetupService.saveFeeStructure(b(req), c.headers, c.user)); },
  copyFeeStructures: async (req: Request, res: Response) => {
    const c = ctx(req);
    const data = await feeSetupService.copyFeeStructures(b(req), c.headers, c.user);
    send(res, HTTP_STATUS.OK, `${data.copied} fee structure(s) copied to ${data.to}`, data);
  },
  generateFeeDues: async (req: Request, res: Response) => {
    const c = ctx(req);
    const data = await feeSetupService.generateFeeDues(b(req), c.headers, c.user);
    send(res, HTTP_STATUS.OK, `Dues updated for ${data.students} student(s): ${data.created} added, ${data.updated} changed, ${data.cancelled} cancelled`, data);
  },
  assignOptionalFee: async (req: Request, res: Response) => { const c = ctx(req); const d = await feeSetupService.assignOptionalFee(b(req), c.headers, c.user); send(res, HTTP_STATUS.OK, `${d.fee_head} added: ${d.dues_added} due(s)`, d); },
  removeOptionalFee: async (req: Request, res: Response) => { const c = ctx(req); const d = await feeSetupService.removeOptionalFee(b(req), c.headers, c.user); send(res, HTTP_STATUS.OK, `${d.cancelled} due(s) cancelled${d.kept_paid ? `, ${d.kept_paid} kept (already paid)` : ''}`, d); },
  getConcessions: async (req: Request, res: Response) => { const c = ctx(req); send(res, HTTP_STATUS.OK, 'Concessions fetched successfully', await feeSetupService.getConcessions(q(req), c.headers, c.user)); },
  saveConcession: async (req: Request, res: Response) => { const c = ctx(req); const d = await feeSetupService.saveConcession(b(req), c.headers, c.user); send(res, HTTP_STATUS.CREATED, `Concession added: ${d.dues_changed} due(s) updated`, d); },
  revokeConcession: async (req: Request, res: Response) => { const c = ctx(req); const d = await feeSetupService.revokeConcession(idOf(req), b(req), c.headers, c.user); send(res, HTTP_STATUS.OK, `Concession revoked: ${d.dues_changed} due(s) updated`, d); },

  // Collection
  getStudentFees: async (req: Request, res: Response) => {
    const c = ctx(req);
    const { student_id } = req.params as unknown as StudentIdParam;
    send(res, HTTP_STATUS.OK, 'Student fees fetched successfully', await feeCollectionService.getStudentFees(student_id, q(req), c.headers, c.user));
  },
  collectFee: async (req: Request, res: Response) => {
    const c = ctx(req);
    const d = await feeCollectionService.collectFee(b(req), c.headers, c.user);
    send(res, d.replay ? HTTP_STATUS.OK : HTTP_STATUS.CREATED, d.replay ? `Already recorded as receipt ${d.receipt.receipt_no}` : `Receipt ${d.receipt.receipt_no} created`, d);
  },
  cancelFeeReceipt: async (req: Request, res: Response) => { const c = ctx(req); const d = await feeCollectionService.cancelReceipt(idOf(req), b(req), c.headers, c.user); send(res, HTTP_STATUS.OK, `Receipt ${d.receipt_no} cancelled`, d); },
  getFeeReceipt: async (req: Request, res: Response) => { const c = ctx(req); send(res, HTTP_STATUS.OK, 'Receipt fetched successfully', await feeCollectionService.getReceipt(idOf(req), c.headers, c.user)); },
  getFeeReceipts: async (req: Request, res: Response) => { const c = ctx(req); send(res, HTTP_STATUS.OK, 'Receipts fetched successfully', await feeCollectionService.getReceipts(q(req), c.headers, c.user)); },
  downloadFeeReceipt: async (req: Request, res: Response) => { const c = ctx(req); pdf(res, await feeCollectionService.receiptPdf(idOf(req), c.user, c.headers)); },

  // Reports
  getFeeDuesReport: async (req: Request, res: Response) => { const c = ctx(req); send(res, HTTP_STATUS.OK, 'Dues report fetched successfully', await feeReportService.getDuesReport(q(req), c.headers, c.user)); },
  getFeeDefaulters: async (req: Request, res: Response) => { const c = ctx(req); send(res, HTTP_STATUS.OK, 'Defaulters fetched successfully', await feeReportService.getDefaulters(q(req), c.headers, c.user)); },
  sendFeeReminders: async (req: Request, res: Response) => { const c = ctx(req); const d = await feeReportService.sendReminders(b(req), c.headers, c.user); send(res, HTTP_STATUS.OK, `${d.emails_queued} reminder email(s) are being sent`, d); },
  getFeeCollectionReport: async (req: Request, res: Response) => { const c = ctx(req); send(res, HTTP_STATUS.OK, 'Collection report fetched successfully', await feeReportService.getCollectionReport(q(req), c.headers, c.user)); },

  // Parents / students
  getMyFees: async (req: Request, res: Response) => {
    if (!req.user) throw ApiError.unauthorized();
    send(res, HTTP_STATUS.OK, 'Fees fetched successfully', await feeCollectionService.getMyFees(q(req), req.user));
  },
  downloadMyFeeReceipt: async (req: Request, res: Response) => {
    if (!req.user) throw ApiError.unauthorized();
    pdf(res, await feeCollectionService.receiptPdf(idOf(req), req.user, null));
  },
};
