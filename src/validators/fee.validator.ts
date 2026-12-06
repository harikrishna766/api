import { z } from 'zod';
import { CONCESSION_MODES, CONCESSION_TYPES, FEE_HEAD_TYPES, FEE_STATUSES, LATE_FEE_TYPES, PAYMENT_MODES } from '../models';
import { positiveIdString } from './class.validator';
import { caseInsensitiveEnum, isoDate, optionalQueryString, pageNumber, positiveId } from './student.validator';

const optionalId = (field: string) =>
  z.preprocess((v) => (v === null || v === '' ? undefined : v), positiveId(field).optional());
const optionalQueryId = (field: string) => z.preprocess(optionalQueryString, positiveIdString(field).optional());
const requiredQueryId = (field: string) => z.preprocess(optionalQueryString, positiveIdString(field));
const optionalQueryDate = (field: string) => z.preprocess(optionalQueryString, isoDate(field).optional());

/** Rupees with at most 2 decimals, 0 .. 10,00,000. */
export const rupees = (field: string, min = 0) =>
  z.coerce
    .number({ error: `${field} must be a number` })
    .min(min, `${field} must be at least ${min}`)
    .max(1_000_000, `${field} must be at most 10,00,000`)
    .refine((n) => Number.isInteger(Math.round(n * 100 * 1e6) / 1e6), `${field} can have at most 2 decimal places`);

const name = (field: string, max: number) =>
  z
    .string({ error: `${field} is required` })
    .trim()
    .transform((v) => v.replace(/\s+/g, ' '))
    .pipe(
      z
        .string()
        .min(2, `${field} must be at least 2 characters`)
        .max(max, `${field} must be at most ${max} characters`)
        .regex(/^[A-Za-z0-9][A-Za-z0-9 &().,/'-]*$/, `${field} may contain only letters, digits, spaces and & ( ) . , / ' -`),
    );

const reason = (field = 'reason') =>
  z.string({ error: `${field} is required` }).trim().min(5, `${field} must be at least 5 characters`).max(500, `${field} must be at most 500 characters`);

const idList = (field: string, max = 200) =>
  z
    .array(positiveId(field), { error: `${field} must be a list of ids` })
    .min(1, `${field} must have at least one id`)
    .max(max, `${field} can have at most ${max} ids`)
    .refine((ids) => new Set(ids).size === ids.length, `${field} has repeated ids`);

export const idParamSchema = z.object({ id: positiveIdString('id') });
export type IdParam = z.infer<typeof idParamSchema>;

// --------------------------------------------------------------- fee heads

export const saveFeeHeadSchema = z.object({
  head_name: name('head_name', 100),
  head_type: caseInsensitiveEnum('head_type', FEE_HEAD_TYPES),
});
export type SaveFeeHeadInput = z.infer<typeof saveFeeHeadSchema>;

export const updateFeeHeadSchema = z
  .object({
    head_name: name('head_name', 100),
    head_type: caseInsensitiveEnum('head_type', FEE_HEAD_TYPES),
    status: caseInsensitiveEnum('status', FEE_STATUSES),
  })
  .partial()
  .refine((v) => Object.values(v).some((x) => x !== undefined), { message: 'Send head_name, head_type and / or status', path: ['body'] });
export type UpdateFeeHeadInput = z.infer<typeof updateFeeHeadSchema>;

// ------------------------------------------------------------ installments

const lateFeeRule = (v: { late_fee_type?: string; late_fee_amount?: number; late_fee_cap?: number | null }, ctx: z.RefinementCtx) => {
  if (v.late_fee_type && v.late_fee_type !== 'None' && !(Number(v.late_fee_amount) > 0)) {
    ctx.addIssue({ code: 'custom', path: ['late_fee_amount'], message: 'late_fee_amount must be more than 0 when there is a late fee' });
  }
};

const installmentFields = {
  installment_name: name('installment_name', 50),
  due_date: isoDate('due_date'),
  late_fee_type: caseInsensitiveEnum('late_fee_type', LATE_FEE_TYPES),
  late_fee_amount: rupees('late_fee_amount'),
  /** PerDay only: the most it can add up to (null = no cap). */
  late_fee_cap: z.preprocess((v) => (v === '' ? null : v), rupees('late_fee_cap').nullable()),
  grace_days: z.coerce.number({ error: 'grace_days must be a number' }).int('grace_days must be a whole number').min(0).max(90, 'grace_days must be at most 90'),
};

export const saveFeeInstallmentSchema = z
  .object({
    academic_year_id: optionalId('academic_year_id'),
    installment_name: installmentFields.installment_name,
    due_date: installmentFields.due_date,
    late_fee_type: installmentFields.late_fee_type.optional().default('None'),
    late_fee_amount: installmentFields.late_fee_amount.optional().default(0),
    late_fee_cap: installmentFields.late_fee_cap.optional().default(null),
    grace_days: installmentFields.grace_days.optional().default(0),
  })
  .superRefine(lateFeeRule);
export type SaveFeeInstallmentInput = z.infer<typeof saveFeeInstallmentSchema>;

export const updateFeeInstallmentSchema = z
  .object(installmentFields)
  .partial()
  .superRefine(lateFeeRule)
  .refine((v) => Object.values(v).some((x) => x !== undefined), { message: 'Send at least one field', path: ['body'] });
export type UpdateFeeInstallmentInput = z.infer<typeof updateFeeInstallmentSchema>;

export const yearQuerySchema = z.object({ academic_year_id: optionalQueryId('academic_year_id') });
export type YearQuery = z.infer<typeof yearQuerySchema>;

// -------------------------------------------------------------- structures

export const feeStructureQuerySchema = z.object({
  class_id: requiredQueryId('class_id'),
  academic_year_id: optionalQueryId('academic_year_id'),
});
export type FeeStructureQuery = z.infer<typeof feeStructureQuerySchema>;

/** The whole structure of a class for a year: one amount per head and installment (0 / missing = not charged). */
export const saveFeeStructureSchema = z.object({
  class_id: positiveId('class_id'),
  academic_year_id: optionalId('academic_year_id'),
  items: z
    .array(z.object({ fee_head_id: positiveId('fee_head_id'), installment_id: positiveId('installment_id'), amount: rupees('amount') }), {
      error: 'items must be a list',
    })
    .max(300, 'items can have at most 300 entries')
    .superRefine((items, ctx) => {
      const seen = new Set<string>();
      items.forEach((it, i) => {
        const key = `${it.fee_head_id}:${it.installment_id}`;
        if (seen.has(key)) ctx.addIssue({ code: 'custom', path: [i], message: 'The same head and installment is listed twice' });
        seen.add(key);
      });
    }),
});
export type SaveFeeStructureInput = z.infer<typeof saveFeeStructureSchema>;

export const copyFeeStructuresSchema = z
  .object({
    from_academic_year_id: positiveId('from_academic_year_id'),
    to_academic_year_id: positiveId('to_academic_year_id'),
  })
  .refine((v) => v.from_academic_year_id !== v.to_academic_year_id, { message: 'Pick two different years', path: ['to_academic_year_id'] });
export type CopyFeeStructuresInput = z.infer<typeof copyFeeStructuresSchema>;

export const generateFeeDuesSchema = z.object({
  class_id: positiveId('class_id'),
  academic_year_id: optionalId('academic_year_id'),
});
export type GenerateFeeDuesInput = z.infer<typeof generateFeeDuesSchema>;

export const optionalFeeSchema = z.object({
  fee_head_id: positiveId('fee_head_id'),
  student_ids: idList('student_ids'),
  academic_year_id: optionalId('academic_year_id'),
});
export type OptionalFeeInput = z.infer<typeof optionalFeeSchema>;

// ------------------------------------------------------------- concessions

export const saveConcessionSchema = z
  .object({
    student_id: positiveId('student_id'),
    academic_year_id: optionalId('academic_year_id'),
    fee_head_id: optionalId('fee_head_id'),
    concession_type: caseInsensitiveEnum('concession_type', CONCESSION_TYPES),
    mode: caseInsensitiveEnum('mode', CONCESSION_MODES),
    value: rupees('value', 0.01),
    reason: reason(),
  })
  .superRefine((v, ctx) => {
    if (v.mode === 'Percent' && v.value > 100) ctx.addIssue({ code: 'custom', path: ['value'], message: 'A percentage can be at most 100' });
  });
export type SaveConcessionInput = z.infer<typeof saveConcessionSchema>;

export const concessionsQuerySchema = z.object({
  academic_year_id: optionalQueryId('academic_year_id'),
  student_id: optionalQueryId('student_id'),
});
export type ConcessionsQuery = z.infer<typeof concessionsQuerySchema>;

export const reasonSchema = z.object({ reason: reason() });
export type ReasonInput = z.infer<typeof reasonSchema>;

// -------------------------------------------------------------- collection

/**
 * Either `items` (pay these dues, these amounts; each due's late fee is added on top) or `amount` (the money handed
 * over: late fees then dues, oldest first). Overpaying is refused.
 */
export const collectFeeSchema = z
  .object({
    student_id: positiveId('student_id'),
    items: z
      .array(z.object({ due_id: positiveId('due_id'), amount: rupees('amount', 0.01) }), { error: 'items must be a list' })
      .min(1, 'items must have at least one due')
      .max(100)
      .refine((list) => new Set(list.map((i) => i.due_id)).size === list.length, 'The same due is listed twice')
      .optional(),
    amount: rupees('amount', 0.01).optional(),
    payment_mode: caseInsensitiveEnum('payment_mode', PAYMENT_MODES),
    reference_no: z.preprocess((v) => (v === '' || v === null ? undefined : v), z.string().trim().max(100).optional()),
    /** Default today. */
    payment_date: isoDate('payment_date').optional(),
    remarks: z.preprocess((v) => (v === '' || v === null ? undefined : v), z.string().trim().max(300).optional()),
    /** Admin / principal only. */
    waive_late_fee: z.boolean({ error: 'waive_late_fee must be true or false' }).optional().default(false),
    /** Any unique string per payment attempt (e.g. a UUID): a repeated submit returns the first receipt. */
    idempotency_key: z.preprocess((v) => (v === '' ? undefined : v), z.string().trim().min(8).max(64).optional()),
  })
  .superRefine((v, ctx) => {
    if (!v.items === (v.amount === undefined)) ctx.addIssue({ code: 'custom', path: ['items'], message: 'Send either items or amount' });
    if (v.payment_mode !== 'Cash' && !v.reference_no) {
      ctx.addIssue({ code: 'custom', path: ['reference_no'], message: `reference_no is required for ${v.payment_mode} (transaction / cheque no.)` });
    }
  });
export type CollectFeeInput = z.infer<typeof collectFeeSchema>;

export const studentFeesQuerySchema = z.object({ academic_year_id: optionalQueryId('academic_year_id') });
export type StudentFeesQuery = z.infer<typeof studentFeesQuerySchema>;

export const studentIdParamSchema = z.object({ student_id: positiveIdString('student_id') });
export type StudentIdParam = z.infer<typeof studentIdParamSchema>;

// ----------------------------------------------------------------- reports

export const receiptsQuerySchema = z.object({
  from: optionalQueryDate('from'),
  to: optionalQueryDate('to'),
  payment_mode: z.preprocess(optionalQueryString, caseInsensitiveEnum('payment_mode', PAYMENT_MODES).optional()),
  status: z.preprocess(optionalQueryString, z.enum(['Active', 'Cancelled']).optional()),
  student_id: optionalQueryId('student_id'),
  search: z.preprocess(optionalQueryString, z.string().trim().max(60).optional()),
  page: pageNumber('page', 1),
  limit: pageNumber('limit', 20, 100),
});
export type ReceiptsQuery = z.infer<typeof receiptsQuerySchema>;

export const duesReportQuerySchema = z.object({
  academic_year_id: optionalQueryId('academic_year_id'),
  class_id: optionalQueryId('class_id'),
  section_id: optionalQueryId('section_id'),
});
export type DuesReportQuery = z.infer<typeof duesReportQuerySchema>;

export const defaultersQuerySchema = z.object({
  academic_year_id: optionalQueryId('academic_year_id'),
  class_id: optionalQueryId('class_id'),
  /** Overdue on this date (default today). */
  as_of: optionalQueryDate('as_of'),
  min_amount: z.preprocess(optionalQueryString, rupees('min_amount').optional()),
});
export type DefaultersQuery = z.infer<typeof defaultersQuerySchema>;

export const remindersSchema = z.object({ student_ids: idList('student_ids', 500), academic_year_id: optionalId('academic_year_id') });
export type RemindersInput = z.infer<typeof remindersSchema>;

export const collectionReportQuerySchema = z.object({
  from: optionalQueryDate('from'),
  to: optionalQueryDate('to'),
});
export type CollectionReportQuery = z.infer<typeof collectionReportQuerySchema>;

export const myFeesQuerySchema = z.object({ student_id: optionalQueryId('student_id') });
export type MyFeesQuery = z.infer<typeof myFeesQuerySchema>;
