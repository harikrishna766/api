/**
 * Fee collection: a student's fee statement, taking a payment (receipt), cancelling a receipt, the receipt register
 * and PDF receipts. Parents / students see their own statement and receipts.
 */
import { existsSync } from 'fs';
import path from 'path';
import PDFDocument from 'pdfkit';
import { Op, Transaction, UniqueConstraintError } from 'sequelize';
import { config } from '../config/environment';
import {
  sequelize,
  MstAcademicYear,
  MstFeeHead,
  MstFeeInstallment,
  MstParent,
  MstSchlClass,
  MstSchlClassSection,
  MstSchool,
  MstStudent,
  MstUser,
  ROLE_NAMES,
  TrnFeeConcession,
  TrnFeeReceipt,
  TrnFeeReceiptItem,
  TrnStudentClass,
  TrnStudentFeeDue,
} from '../models';
import { FieldError } from '../middlewares/validate.middleware';
import { schoolRepository } from '../repositories/school.repository';
import { AuthTokenPayload } from '../types';
import { ApiError, logger } from '../utils';
import type { CollectFeeInput, MyFeesQuery, ReasonInput, ReceiptsQuery, StudentFeesQuery } from '../validators/fee.validator';
import type { SchoolHeaders } from '../validators/student.validator';
import { todayInIndia } from '../validators/student.validator';
import { academicYearService } from './academic-year.service';
import { resolveChild } from './exam-family.service';
import { dueStatus, lateFeesByDue, OPEN_STATUSES, paise, shortYear, toRupees } from './fee-core';
import { mailService } from './mail.service';
import { roleService } from './role.service';
import { assertSchoolAccess as assertSchoolAccessFor } from './school-access.service';
import { isFamilyLogin, isOwnStudent } from './student-access.service';

const access = (headers: SchoolHeaders, actor: AuthTokenPayload) => assertSchoolAccessFor(headers, actor, 'You can only manage fees of your own school');
const invalid = (errors: FieldError[]) => ApiError.badRequest('Validation failed', errors);
const num = (v: unknown) => Number(v);

const DUE_INCLUDES = [
  { model: MstFeeHead, as: 'head', attributes: ['fee_head_id', 'head_name', 'head_type'] },
  { model: MstFeeInstallment, as: 'installment' },
];

/** "Class 5-A, roll 12" for a student in a year, or null. */
const classLabel = async (studentId: number, academicYearId: number, t?: Transaction) => {
  const p = await TrnStudentClass.findOne({ where: { student_id: studentId, academic_year_id: academicYearId }, transaction: t });
  if (!p) return null;
  const [cls, sec] = await Promise.all([
    MstSchlClass.findByPk(p.class_id, { attributes: ['class_name'], transaction: t }),
    p.section_id ? MstSchlClassSection.findByPk(p.section_id, { attributes: ['section_name'], transaction: t }) : null,
  ]);
  return `${cls?.class_name ?? ''}${sec ? `-${sec.section_name}` : ''}${p.roll_no ? `, roll ${p.roll_no}` : ''}`;
};

// --------------------------------------------------------------- views

const dueView = (d: TrnStudentFeeDue, yearNames: Map<number, string>, today: string, lateP = 0) => {
  const balanceP = d.status === 'Cancelled' ? 0 : Math.max(0, paise(d.net_amount) - paise(d.paid_amount));
  return {
    due_id: d.due_id,
    academic_year_id: d.academic_year_id,
    year_name: yearNames.get(d.academic_year_id) ?? null,
    fee_head_id: d.fee_head_id,
    head_name: d.head?.head_name ?? null,
    head_type: d.head?.head_type ?? null,
    installment_id: d.installment_id,
    installment_name: d.installment?.installment_name ?? null,
    due_date: d.due_date,
    amount: num(d.amount),
    concession_amount: num(d.concession_amount),
    net_amount: num(d.net_amount),
    paid_amount: num(d.paid_amount),
    balance: toRupees(balanceP),
    late_fee_now: toRupees(lateP),
    late_fee_paid: num(d.late_fee_paid),
    overdue: OPEN_STATUSES.includes(d.status) && d.due_date < today,
    status: d.status,
  };
};

/** Statement for a student: the year's dues plus unpaid dues of earlier years (arrears), totals, receipts. */
const statement = async (student: MstStudent, year: MstAcademicYear, withConcessions: boolean) => {
  const today = todayInIndia();
  const dues = await TrnStudentFeeDue.findAll({
    where: {
      student_id: student.id,
      [Op.or]: [{ academic_year_id: year.academic_year_id }, { academic_year_id: { [Op.ne]: year.academic_year_id }, status: OPEN_STATUSES }],
    },
    include: DUE_INCLUDES,
    order: [['due_date', 'ASC'], ['installment_id', 'ASC'], ['fee_head_id', 'ASC']],
  });
  const yearNames = new Map((await MstAcademicYear.findAll({ where: { academic_year_id: [...new Set([year.academic_year_id, ...dues.map((d) => d.academic_year_id)])] } })).map((y) => [y.academic_year_id, y.year_name]));
  // Late fees need every due of an installment (paid ones too: late fee already collected counts).
  const allForFines = await TrnStudentFeeDue.findAll({ where: { student_id: student.id, installment_id: [...new Set(dues.map((d) => d.installment_id))] }, include: [{ model: MstFeeInstallment, as: 'installment' }] });
  const fines = lateFeesByDue(allForFines, today);
  const views = dues.map((d) => dueView(d, yearNames, today, fines.get(d.due_id) ?? 0));
  const active = views.filter((d) => d.status !== 'Cancelled');
  const sum = (list: typeof views, f: (d: (typeof views)[number]) => number) => toRupees(list.reduce((s, d) => s + paise(f(d)), 0));
  const receipts = await TrnFeeReceipt.findAll({ where: { student_id: student.id }, order: [['payment_date', 'DESC'], ['receipt_id', 'DESC']], limit: 50 });
  const concessions = withConcessions
    ? await TrnFeeConcession.findAll({ where: { student_id: student.id, academic_year_id: year.academic_year_id }, include: [{ model: MstFeeHead, as: 'head', attributes: ['head_name'] }], order: [['created_on', 'DESC']] })
    : [];
  return {
    student: { id: student.id, st_registration_no: student.st_registration_no, first_name: student.first_name, status: student.status },
    academic_year: { academic_year_id: year.academic_year_id, year_name: year.year_name },
    class: await classLabel(student.id, year.academic_year_id),
    totals: {
      total: sum(active.filter((d) => d.academic_year_id === year.academic_year_id), (d) => d.amount),
      concession: sum(active.filter((d) => d.academic_year_id === year.academic_year_id), (d) => d.concession_amount),
      net: sum(active.filter((d) => d.academic_year_id === year.academic_year_id), (d) => d.net_amount),
      paid: sum(active.filter((d) => d.academic_year_id === year.academic_year_id), (d) => d.paid_amount),
      balance: sum(active, (d) => d.balance),
      arrears: sum(active.filter((d) => d.academic_year_id !== year.academic_year_id), (d) => d.balance),
      overdue: sum(active.filter((d) => d.overdue), (d) => d.balance),
      late_fee_now: sum(active, (d) => d.late_fee_now),
      next_due: active.find((d) => d.balance > 0 && !d.overdue)?.due_date ?? null,
    },
    dues: views,
    concessions: concessions.map((c) => ({
      concession_id: c.concession_id,
      head_name: c.head?.head_name ?? 'All fee heads',
      concession_type: c.concession_type,
      mode: c.mode,
      value: num(c.value),
      reason: c.reason,
      status: c.status,
    })),
    receipts: receipts.map((r) => ({
      receipt_id: r.receipt_id,
      receipt_no: r.receipt_no,
      payment_date: r.payment_date,
      payment_mode: r.payment_mode,
      total_amount: num(r.total_amount),
      status: r.status,
    })),
  };
};

/** Full receipt (for the screen, the PDF and the email). */
const receiptView = async (receiptId: number, t?: Transaction) => {
  const r = await TrnFeeReceipt.findByPk(receiptId, {
    include: [{ model: TrnFeeReceiptItem, as: 'items', include: [{ model: TrnStudentFeeDue, as: 'due', include: DUE_INCLUDES }] }],
    transaction: t,
  });
  if (!r) throw ApiError.notFound(`Receipt ${receiptId} not found`);
  const [student, school, collector, canceller, year] = await Promise.all([
    MstStudent.findByPk(r.student_id, { attributes: ['id', 'first_name', 'st_registration_no', 'parent_id'], transaction: t }),
    MstSchool.findByPk(r.school_id, { attributes: ['school_id', 'school_name', 'school_code', 'address', 'logo', 'school_emailid'], transaction: t }),
    MstUser.findByPk(r.collected_by, { attributes: ['name'], transaction: t }),
    r.cancelled_by ? MstUser.findByPk(r.cancelled_by, { attributes: ['name'], transaction: t }) : null,
    MstAcademicYear.findByPk(r.academic_year_id, { transaction: t }),
  ]);
  const yearNames = new Map((await MstAcademicYear.findAll({ where: { academic_year_id: [...new Set((r.items ?? []).map((i) => i.due?.academic_year_id ?? 0))] }, transaction: t })).map((y) => [y.academic_year_id, y.year_name]));
  return {
    receipt_id: r.receipt_id,
    receipt_no: r.receipt_no,
    payment_date: r.payment_date,
    payment_mode: r.payment_mode,
    reference_no: r.reference_no,
    total_amount: num(r.total_amount),
    late_fee_total: num(r.late_fee_total),
    remarks: r.remarks,
    status: r.status,
    cancel_reason: r.cancel_reason,
    cancelled_by: canceller?.name ?? null,
    cancelled_on: r.cancelled_on,
    collected_by: collector?.name ?? null,
    created_on: r.created_on,
    academic_year: year?.year_name ?? null,
    school: { school_name: school?.school_name, school_code: school?.school_code, address: school?.address, logo: school?.logo ?? null },
    student: { id: student?.id, first_name: student?.first_name, st_registration_no: student?.st_registration_no, class: student && year ? await classLabel(student.id, year.academic_year_id, t) : null },
    items: (r.items ?? []).map((i) => ({
      due_id: i.due_id,
      year_name: yearNames.get(i.due?.academic_year_id ?? 0) ?? null,
      head_name: i.due?.head?.head_name ?? null,
      installment_name: i.due?.installment?.installment_name ?? null,
      amount: num(i.amount),
      late_fee: num(i.late_fee),
    })),
  };
};
type ReceiptView = Awaited<ReturnType<typeof receiptView>>;

// ------------------------------------------------------------ PDF receipt

const ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
const words2 = (n: number) => (n < 20 ? ONES[n] : `${TENS[Math.floor(n / 10)]}${n % 10 ? ` ${ONES[n % 10]}` : ''}`);
const words3 = (n: number) => [n >= 100 ? `${ONES[Math.floor(n / 100)]} Hundred` : '', words2(n % 100)].filter(Boolean).join(' ');
/** 12345.5 -> "Twelve Thousand Three Hundred Forty Five Rupees and Fifty Paise" (Indian grouping). */
export const amountInWords = (amount: number): string => {
  const rupees = Math.floor(amount);
  const p = Math.round((amount - rupees) * 100);
  const parts: string[] = [];
  const crore = Math.floor(rupees / 10_000_000);
  const lakh = Math.floor((rupees % 10_000_000) / 100_000);
  const thousand = Math.floor((rupees % 100_000) / 1000);
  const rest = rupees % 1000;
  if (crore) parts.push(`${words3(crore)} Crore`);
  if (lakh) parts.push(`${words2(lakh)} Lakh`);
  if (thousand) parts.push(`${words2(thousand)} Thousand`);
  if (rest) parts.push(words3(rest));
  const r = `${parts.join(' ') || 'Zero'} Rupees`;
  return p ? `${r} and ${words2(p)} Paise` : r;
};

const rs = (n: number) => `Rs. ${n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const receiptPdf = (r: ReceiptView): Promise<Buffer> =>
  new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A5', margin: 36 });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const logoPath = r.school.logo ? path.resolve(config.upload.dir, r.school.logo) : null;
    let x = 36;
    if (logoPath && existsSync(logoPath)) {
      try {
        doc.image(logoPath, 36, 32, { fit: [44, 44] });
        x = 90;
      } catch {
        /* unreadable logo: skip it */
      }
    }
    doc.font('Helvetica-Bold').fontSize(14).text(r.school.school_name ?? '', x, 34, { width: 380 - x });
    doc.font('Helvetica').fontSize(8).fillColor('#555').text(r.school.address ?? '', x, doc.y + 2, { width: 380 - x });
    doc.moveDown(1.2).fillColor('#000');
    doc.font('Helvetica-Bold').fontSize(12).text(r.status === 'Cancelled' ? 'FEE RECEIPT (CANCELLED)' : 'FEE RECEIPT', 36, Math.max(doc.y, 86), { align: 'center', width: 348 });
    doc.moveDown(0.6);

    const line = (label: string, value: string, y: number, col: 0 | 1) => {
      const left = col === 0 ? 36 : 210;
      doc.font('Helvetica').fontSize(8).fillColor('#666').text(label, left, y);
      doc.font('Helvetica-Bold').fontSize(9).fillColor('#000').text(value, left, y + 10, { width: 170 });
    };
    let y = doc.y;
    line('Receipt no.', r.receipt_no, y, 0);
    line('Date', r.payment_date, y, 1);
    y += 28;
    line('Student', `${r.student.first_name} (${r.student.st_registration_no})`, y, 0);
    line('Class', r.student.class ?? '-', y, 1);
    y += 28;
    line('Payment', `${r.payment_mode}${r.reference_no ? ` · ${r.reference_no}` : ''}`, y, 0);
    line('School year', r.academic_year ?? '-', y, 1);
    y += 36;

    // Items table
    doc.moveTo(36, y).lineTo(384, y).strokeColor('#999').stroke();
    doc.font('Helvetica-Bold').fontSize(8).text('Fee', 40, y + 5).text('Late fee', 250, y + 5, { width: 60, align: 'right' }).text('Amount', 314, y + 5, { width: 66, align: 'right' });
    y += 18;
    doc.font('Helvetica').fontSize(9);
    for (const i of r.items) {
      const label = `${i.head_name ?? ''} · ${i.installment_name ?? ''}${i.year_name && i.year_name !== r.academic_year ? ` (${i.year_name})` : ''}`;
      doc.text(label, 40, y, { width: 205 });
      doc.text(i.late_fee ? rs(i.late_fee) : '-', 250, y, { width: 60, align: 'right' });
      doc.text(rs(i.amount), 314, y, { width: 66, align: 'right' });
      y = Math.max(doc.y, y + 12) + 4;
    }
    doc.moveTo(36, y).lineTo(384, y).strokeColor('#999').stroke();
    doc.font('Helvetica-Bold').fontSize(10).text('Total', 40, y + 6).text(rs(r.total_amount), 280, y + 6, { width: 100, align: 'right' });
    y += 24;
    doc.font('Helvetica').fontSize(8).fillColor('#333').text(`In words: ${amountInWords(r.total_amount)} only`, 36, y, { width: 348 });
    if (r.status === 'Cancelled') {
      doc.moveDown(0.6).fillColor('#b00020').text(`Cancelled: ${r.cancel_reason ?? ''}`, { width: 348 });
      doc.save().rotate(-30, { origin: [210, 300] }).fontSize(48).fillColor('#b00020').opacity(0.15).text('CANCELLED', 60, 280).restore();
    }
    doc.fillColor('#666').fontSize(7).text(`Collected by ${r.collected_by ?? '-'} · Computer-generated receipt, no signature required.`, 36, 540, { width: 348, align: 'center' });
    doc.end();
  });

// ---------------------------------------------------------------- emails

const emailReceipt = (receiptId: number) => {
  void (async () => {
    const r = await receiptView(receiptId);
    const student = await MstStudent.findByPk(r.student.id as number, { attributes: ['parent_id'] });
    const parent = student ? await MstParent.findByPk(student.parent_id) : null;
    if (!parent?.emailid) return;
    await mailService.sendTableNotice({
      to: parent.emailid,
      parentName: parent.father_name,
      schoolName: r.school.school_name ?? '',
      subject: `Fee receipt ${r.receipt_no} - ${r.school.school_name}`,
      intro: `We received ${rs(r.total_amount)} for ${r.student.first_name} on ${r.payment_date} (${r.payment_mode}). Receipt no. ${r.receipt_no}.`,
      sections: [
        {
          title: `${r.student.first_name} - ${r.student.class ?? ''}`,
          columns: ['Fee', 'Late fee', 'Amount'],
          rows: r.items.map((i) => [`${i.head_name} · ${i.installment_name}`, i.late_fee ? rs(i.late_fee) : '-', rs(i.amount)]),
          footer: `Total ${rs(r.total_amount)}`,
        },
      ],
    });
  })().catch((e) => logger.error('Fee receipt email failed', (e as Error).message));
};

// --------------------------------------------------------------- service

const canWaive = async (actor: AuthTokenPayload) => {
  if (await roleService.isSuperAdmin(actor.role_id)) return true;
  const [admin, principal] = await Promise.all([roleService.getRoleIdByName(ROLE_NAMES.ADMIN), roleService.getRoleIdByName(ROLE_NAMES.PRINCIPAL)]);
  return actor.role_id === admin || actor.role_id === principal;
};

export const feeCollectionService = {
  /** Staff: a student's dues (the year + earlier arrears), totals, concessions and receipts. */
  async getStudentFees(studentId: number, query: StudentFeesQuery, headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await access(headers, actor);
    const student = await MstStudent.findOne({ where: { id: studentId, school_id: school.school_id } });
    if (!student) throw ApiError.notFound(`Student ${studentId} not found`);
    const year = await academicYearService.resolve(school.school_id, query.academic_year_id);
    return statement(student, year, true);
  },

  /** Parent / student: own statement for the current year. */
  async getMyFees(query: MyFeesQuery, actor: AuthTokenPayload) {
    const child = await resolveChild(actor, query.student_id);
    const year = await academicYearService.resolve(child.school_id, undefined);
    return statement(child, year, false);
  },

  /**
   * Takes a payment. `items`: these dues / amounts, each due's late fee added on top. `amount`: the money handed over,
   * spent on late fees then dues, oldest first. Overpaying is refused. Numbered per school per (current) school year.
   */
  async collectFee(input: CollectFeeInput, headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await access(headers, actor);
    if (input.waive_late_fee && !(await canWaive(actor))) throw ApiError.forbidden('Only the admin or principal can waive a late fee');
    const today = todayInIndia();
    const payDate = input.payment_date ?? today;
    if (payDate > today) throw invalid([{ field: 'payment_date', message: 'payment_date cannot be in the future' }]);

    let outcome: { receiptId: number; replay: boolean };
    try {
      outcome = await sequelize.transaction(async (t) => {
        await schoolRepository.findByIdForUpdate(school.school_id, t);
        if (input.idempotency_key) {
          const seen = await TrnFeeReceipt.findOne({ where: { school_id: school.school_id, idempotency_key: input.idempotency_key }, transaction: t });
          if (seen) {
            if (seen.student_id !== input.student_id) throw ApiError.conflict('This idempotency_key was already used for another payment');
            return { receiptId: seen.receipt_id, replay: true };
          }
        }
        const student = await MstStudent.findOne({ where: { id: input.student_id, school_id: school.school_id }, transaction: t });
        if (!student) throw ApiError.notFound(`Student ${input.student_id} not found`);
        const year = await academicYearService.resolve(school.school_id, undefined, t);

        const open = await TrnStudentFeeDue.findAll({
          where: { student_id: student.id, status: OPEN_STATUSES },
          include: [{ model: MstFeeInstallment, as: 'installment' }],
          order: [['due_date', 'ASC'], ['installment_id', 'ASC'], ['fee_head_id', 'ASC']],
          transaction: t,
          lock: { level: t.LOCK.UPDATE, of: TrnStudentFeeDue },
        });
        const balanceP = (d: TrnStudentFeeDue) => Math.max(0, paise(d.net_amount) - paise(d.paid_amount));
        const sameInstallment = await TrnStudentFeeDue.findAll({
          where: { student_id: student.id, installment_id: [...new Set(open.map((d) => d.installment_id))] },
          include: [{ model: MstFeeInstallment, as: 'installment' }],
          transaction: t,
        });
        const fines = input.waive_late_fee ? new Map<number, number>() : lateFeesByDue(sameInstallment, payDate);
        const fineP = (d: TrnStudentFeeDue) => fines.get(d.due_id) ?? 0;

        const lines: Array<{ due: TrnStudentFeeDue; amountP: number; lateP: number }> = [];
        if (input.items) {
          const byId = new Map(open.map((d) => [d.due_id, d]));
          // The installment's late fee goes with the first selected due of that installment.
          const instFine = new Map<number, number>();
          for (const d of open) if (fineP(d) > 0) instFine.set(d.installment_id, fineP(d));
          const errors: FieldError[] = [];
          input.items.forEach((it, i) => {
            const d = byId.get(it.due_id);
            const want = paise(it.amount);
            if (!d) errors.push({ field: `items.${i}.due_id`, message: `Due ${it.due_id} is not an open due of this student` });
            else if (want > balanceP(d)) errors.push({ field: `items.${i}.amount`, message: `Only ${rs(toRupees(balanceP(d)))} is left on this due` });
            else {
              const lateP = instFine.get(d.installment_id) ?? 0;
              instFine.delete(d.installment_id);
              lines.push({ due: d, amountP: want, lateP });
            }
          });
          if (errors.length) throw invalid(errors);
        } else {
          let left = paise(input.amount);
          const payableP = open.reduce((s, d) => s + balanceP(d) + fineP(d), 0);
          if (left > payableP) throw invalid([{ field: 'amount', message: `The most that can be paid now is ${rs(toRupees(payableP))}` }]);
          for (const d of open) {
            if (left <= 0) break;
            const lateP = Math.min(fineP(d), left);
            left -= lateP;
            const amountP = Math.min(balanceP(d), left);
            left -= amountP;
            if (amountP > 0 || lateP > 0) lines.push({ due: d, amountP, lateP });
          }
        }
        const totalP = lines.reduce((s, l) => s + l.amountP + l.lateP, 0);
        if (totalP <= 0) throw invalid([{ field: 'items', message: 'Nothing to pay' }]);

        const seq = ((await TrnFeeReceipt.max<number, TrnFeeReceipt>('receipt_seq', { where: { school_id: school.school_id, academic_year_id: year.academic_year_id }, transaction: t })) ?? 0) + 1;
        const receipt = await TrnFeeReceipt.create(
          {
            school_id: school.school_id,
            academic_year_id: year.academic_year_id,
            student_id: student.id,
            receipt_no: `${school.school_code}/${shortYear(year.year_name)}/${String(seq).padStart(6, '0')}`,
            receipt_seq: seq,
            payment_date: payDate,
            payment_mode: input.payment_mode,
            reference_no: input.reference_no ?? null,
            total_amount: toRupees(totalP),
            late_fee_total: toRupees(lines.reduce((s, l) => s + l.lateP, 0)),
            remarks: input.remarks ?? null,
            idempotency_key: input.idempotency_key ?? null,
            collected_by: actor.id,
          },
          { transaction: t },
        );
        await TrnFeeReceiptItem.bulkCreate(
          lines.map((l) => ({ receipt_id: receipt.receipt_id, due_id: l.due.due_id, amount: toRupees(l.amountP), late_fee: toRupees(l.lateP) })),
          { transaction: t },
        );
        for (const l of lines) {
          const paidP = paise(l.due.paid_amount) + l.amountP;
          await l.due.update(
            { paid_amount: toRupees(paidP), late_fee_paid: toRupees(paise(l.due.late_fee_paid) + l.lateP), status: dueStatus(paise(l.due.net_amount), paidP), updated_by: actor.id },
            { transaction: t },
          );
        }
        return { receiptId: receipt.receipt_id, replay: false };
      });
    } catch (e) {
      if (e instanceof UniqueConstraintError) throw ApiError.conflict('This payment was already recorded (same idempotency_key or receipt number). Please refresh.');
      throw e;
    }
    if (!outcome.replay) emailReceipt(outcome.receiptId);
    return { replay: outcome.replay, receipt: await receiptView(outcome.receiptId) };
  },

  /** Admin / principal: the receipt stays (marked Cancelled with the reason) and its dues reopen. */
  async cancelReceipt(id: number, input: ReasonInput, headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await access(headers, actor);
    await sequelize.transaction(async (t) => {
      await schoolRepository.findByIdForUpdate(school.school_id, t);
      const r = await TrnFeeReceipt.findOne({ where: { receipt_id: id, school_id: school.school_id }, include: [{ model: TrnFeeReceiptItem, as: 'items' }], transaction: t, lock: { level: t.LOCK.UPDATE, of: TrnFeeReceipt } });
      if (!r) throw ApiError.notFound(`Receipt ${id} not found`);
      if (r.status === 'Cancelled') throw ApiError.conflict('This receipt is already cancelled');
      for (const item of r.items ?? []) {
        const due = await TrnStudentFeeDue.findByPk(item.due_id, { transaction: t, lock: t.LOCK.UPDATE });
        if (!due) continue;
        const paidP = Math.max(0, paise(due.paid_amount) - paise(item.amount));
        await due.update(
          {
            paid_amount: toRupees(paidP),
            late_fee_paid: toRupees(Math.max(0, paise(due.late_fee_paid) - paise(item.late_fee))),
            status: due.status === 'Cancelled' ? 'Cancelled' : dueStatus(paise(due.net_amount), paidP),
            updated_by: actor.id,
          },
          { transaction: t },
        );
      }
      await r.update({ status: 'Cancelled', cancel_reason: input.reason, cancelled_by: actor.id, cancelled_on: new Date() }, { transaction: t });
    });
    return receiptView(id);
  },

  async getReceipt(id: number, headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await access(headers, actor);
    if (!(await TrnFeeReceipt.count({ where: { receipt_id: id, school_id: school.school_id } }))) throw ApiError.notFound(`Receipt ${id} not found`);
    return receiptView(id);
  },

  /** Receipt register with filters and totals of the active receipts that match. */
  async getReceipts(query: ReceiptsQuery, headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await access(headers, actor);
    const where: Record<string | symbol, unknown> = { school_id: school.school_id };
    if (query.from || query.to) where['payment_date'] = { ...(query.from ? { [Op.gte]: query.from } : {}), ...(query.to ? { [Op.lte]: query.to } : {}) };
    if (query.payment_mode) where['payment_mode'] = query.payment_mode;
    if (query.status) where['status'] = query.status;
    if (query.student_id) where['student_id'] = query.student_id;
    if (query.search) where[Op.or] = [{ receipt_no: { [Op.like]: `%${query.search}%` } }, { '$student.first_name$': { [Op.like]: `%${query.search}%` } }, { '$student.st_registration_no$': { [Op.like]: `%${query.search}%` } }];
    const { rows, count } = await TrnFeeReceipt.findAndCountAll({
      where,
      include: [{ model: MstStudent, as: 'student', attributes: ['id', 'first_name', 'st_registration_no'] }],
      order: [['payment_date', 'DESC'], ['receipt_id', 'DESC']],
      limit: query.limit,
      offset: (query.page - 1) * query.limit,
      distinct: true,
    });
    const totals = await TrnFeeReceipt.findOne({
      where: { ...where, status: 'Active' },
      include: [{ model: MstStudent, as: 'student', attributes: [] }],
      attributes: [[sequelize.fn('COALESCE', sequelize.fn('SUM', sequelize.col('total_amount')), 0), 'sum'], [sequelize.fn('COUNT', sequelize.col('receipt_id')), 'n']],
      raw: true,
    }) as unknown as { sum: string; n: number } | null;
    const collectors = new Map((await MstUser.findAll({ where: { id: [...new Set(rows.map((r) => r.collected_by))] }, attributes: ['id', 'name'] })).map((u) => [u.id, u.name]));
    return {
      receipts: rows.map((r) => ({
        receipt_id: r.receipt_id,
        receipt_no: r.receipt_no,
        payment_date: r.payment_date,
        payment_mode: r.payment_mode,
        reference_no: r.reference_no,
        total_amount: num(r.total_amount),
        status: r.status,
        cancel_reason: r.cancel_reason,
        student: r.student ? { id: r.student.id, first_name: r.student.first_name, st_registration_no: r.student.st_registration_no } : null,
        collected_by: collectors.get(r.collected_by) ?? null,
      })),
      summary: { active_receipts: Number(totals?.n ?? 0), active_total: num(totals?.sum ?? 0) },
      pagination: { page: query.page, limit: query.limit, total_records: count, total_pages: Math.ceil(count / query.limit) },
    };
  },

  /** PDF receipt. Staff of the school; a parent / student only for their own receipts. */
  async receiptPdf(id: number, actor: AuthTokenPayload, headers: SchoolHeaders | null) {
    const r = await TrnFeeReceipt.findByPk(id);
    if (!r) throw ApiError.notFound(`Receipt ${id} not found`);
    if (await isFamilyLogin(actor)) {
      const student = await MstStudent.findByPk(r.student_id);
      const parent = student ? await MstParent.findByPk(student.parent_id) : null;
      if (!student || !parent || !(await isOwnStudent(actor, student, parent))) throw ApiError.notFound(`Receipt ${id} not found`);
    } else {
      const school = await access(headers as SchoolHeaders, actor);
      if (r.school_id !== school.school_id) throw ApiError.notFound(`Receipt ${id} not found`);
    }
    const view = await receiptView(id);
    return { fileName: `receipt_${view.receipt_no.replace(/[^A-Za-z0-9-]+/g, '_')}.pdf`, buffer: await receiptPdf(view) };
  },
};
