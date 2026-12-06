import { Router } from 'express';
import { feeController as c } from '../controllers/fee.controller';
import { authenticate, authorize } from '../middlewares/auth.middleware';
import { requireJsonBody, validate } from '../middlewares/validate.middleware';
import { ROLE_NAMES } from '../models';
import { asyncHandler as h } from '../utils';
import * as v from '../validators/fee.validator';
import { schoolHeadersSchema as headers } from '../validators/student.validator';

const router = Router();

// Setup, concessions, cancelling receipts, waiving late fees: admin and principal (and superAdmin).
const managers = [authenticate, authorize(ROLE_NAMES.ADMIN, ROLE_NAMES.PRINCIPAL)];
// Collecting fees and reports: also the accountant.
const cashiers = [authenticate, authorize(ROLE_NAMES.ADMIN, ROLE_NAMES.PRINCIPAL, ROLE_NAMES.ACCOUNTANT)];
const family = [authenticate, authorize(ROLE_NAMES.PARENT, ROLE_NAMES.STUDENT)];
const json = requireJsonBody;

// Setup
router.get('/getFeeHeads', ...cashiers, validate({ headers }), h(c.getFeeHeads));
router.post('/saveFeeHead', ...managers, json, validate({ headers, body: v.saveFeeHeadSchema }), h(c.saveFeeHead));
router.put('/updateFeeHead/:id', ...managers, json, validate({ headers, params: v.idParamSchema, body: v.updateFeeHeadSchema }), h(c.updateFeeHead));
router.get('/getFeeInstallments', ...cashiers, validate({ headers, query: v.yearQuerySchema }), h(c.getFeeInstallments));
router.post('/saveFeeInstallment', ...managers, json, validate({ headers, body: v.saveFeeInstallmentSchema }), h(c.saveFeeInstallment));
router.put('/updateFeeInstallment/:id', ...managers, json, validate({ headers, params: v.idParamSchema, body: v.updateFeeInstallmentSchema }), h(c.updateFeeInstallment));
router.delete('/deleteFeeInstallment/:id', ...managers, validate({ headers, params: v.idParamSchema }), h(c.deleteFeeInstallment));
router.get('/getFeeStructures', ...cashiers, validate({ headers, query: v.yearQuerySchema }), h(c.getFeeStructures));
router.get('/getFeeStructure', ...cashiers, validate({ headers, query: v.feeStructureQuerySchema }), h(c.getFeeStructure));
router.put('/saveFeeStructure', ...managers, json, validate({ headers, body: v.saveFeeStructureSchema }), h(c.saveFeeStructure));
router.post('/copyFeeStructures', ...managers, json, validate({ headers, body: v.copyFeeStructuresSchema }), h(c.copyFeeStructures));
router.post('/generateFeeDues', ...managers, json, validate({ headers, body: v.generateFeeDuesSchema }), h(c.generateFeeDues));
router.post('/assignOptionalFee', ...managers, json, validate({ headers, body: v.optionalFeeSchema }), h(c.assignOptionalFee));
router.post('/removeOptionalFee', ...managers, json, validate({ headers, body: v.optionalFeeSchema }), h(c.removeOptionalFee));
router.get('/getFeeConcessions', ...cashiers, validate({ headers, query: v.concessionsQuerySchema }), h(c.getConcessions));
router.post('/saveFeeConcession', ...managers, json, validate({ headers, body: v.saveConcessionSchema }), h(c.saveConcession));
router.put('/revokeFeeConcession/:id', ...managers, json, validate({ headers, params: v.idParamSchema, body: v.reasonSchema }), h(c.revokeConcession));

// Collection
router.get('/getStudentFees/:student_id', ...cashiers, validate({ headers, params: v.studentIdParamSchema, query: v.studentFeesQuerySchema }), h(c.getStudentFees));
router.post('/collectFee', ...cashiers, json, validate({ headers, body: v.collectFeeSchema }), h(c.collectFee));
router.put('/cancelFeeReceipt/:id', ...managers, json, validate({ headers, params: v.idParamSchema, body: v.reasonSchema }), h(c.cancelFeeReceipt));
router.get('/getFeeReceipt/:id', ...cashiers, validate({ headers, params: v.idParamSchema }), h(c.getFeeReceipt));
router.get('/getFeeReceipts', ...cashiers, validate({ headers, query: v.receiptsQuerySchema }), h(c.getFeeReceipts));
router.get('/downloadFeeReceipt/:id', ...cashiers, validate({ headers, params: v.idParamSchema }), h(c.downloadFeeReceipt));

// Reports
router.get('/getFeeDuesReport', ...cashiers, validate({ headers, query: v.duesReportQuerySchema }), h(c.getFeeDuesReport));
router.get('/getFeeDefaulters', ...cashiers, validate({ headers, query: v.defaultersQuerySchema }), h(c.getFeeDefaulters));
router.post('/sendFeeReminders', ...cashiers, json, validate({ headers, body: v.remindersSchema }), h(c.sendFeeReminders));
router.get('/getFeeCollectionReport', ...cashiers, validate({ headers, query: v.collectionReportQuerySchema }), h(c.getFeeCollectionReport));

// Parents / students (no school headers)
router.get('/getMyFees', ...family, validate({ query: v.myFeesQuerySchema }), h(c.getMyFees));
router.get('/downloadMyFeeReceipt/:id', ...family, validate({ params: v.idParamSchema }), h(c.downloadMyFeeReceipt));

export default router;
