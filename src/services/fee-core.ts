/**
 * Fee rules shared by setup, collection and student placement:
 *  - money is handled in paise (integers) and stored as DECIMAL(10,2) rupees
 *  - a due's status follows its net / paid amounts
 *  - late fee of a due on a date, from its installment's rule
 *  - concessions, applied to dues that have no payment yet
 *  - creating / updating a student's dues from their class's fee structure (called when a student is placed)
 */
import { Op, Transaction } from 'sequelize';
import {
  MstAcademicYear,
  MstFeeHead,
  MstFeeInstallment,
  TrnFeeConcession,
  TrnFeeStructure,
  TrnFeeStructureItem,
  TrnStudentClass,
  TrnStudentFeeDue,
} from '../models';
import type { DueStatus } from '../models';

// ------------------------------------------------------------------ money

/** "1234.50" / 1234.5 -> 123450 */
export const paise = (v: number | string | null | undefined): number => Math.round(Number(v ?? 0) * 100);
/** 123450 -> 1234.5 */
export const toRupees = (p: number): number => Math.round(p) / 100;

/** Status from net / paid (Cancelled is set separately). */
export const dueStatus = (netP: number, paidP: number): DueStatus => {
  if (netP <= 0) return 'Waived';
  if (paidP >= netP) return 'Paid';
  return paidP > 0 ? 'Partly paid' : 'Due';
};

export const OPEN_STATUSES: DueStatus[] = ['Due', 'Partly paid'];

const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

type LateRule = Pick<MstFeeInstallment, 'due_date' | 'late_fee_type' | 'late_fee_amount' | 'late_fee_cap' | 'grace_days'>;

/** The installment's whole late fee on `onDate` (after grace days), in paise. */
export const ruleLateFeeP = (inst: LateRule, onDate: string): number => {
  if (inst.late_fee_type === 'None') return 0;
  const days = daysBetween(inst.due_date, onDate) - Number(inst.grace_days ?? 0);
  if (days <= 0) return 0;
  const rate = paise(inst.late_fee_amount);
  let total = inst.late_fee_type === 'Flat' ? rate : rate * days;
  if (inst.late_fee_type === 'PerDay' && inst.late_fee_cap !== null && inst.late_fee_cap !== undefined) total = Math.min(total, paise(inst.late_fee_cap));
  return total;
};

/**
 * Late fee owed per installment, charged once per student and installment (not per fee head): the rule's amount minus
 * what was already collected on any due of that installment, put on the installment's first open due.
 * `dues`: all the student's non-cancelled dues (with `installment` loaded). Returns due_id -> paise.
 */
export const lateFeesByDue = (dues: TrnStudentFeeDue[], onDate: string): Map<number, number> => {
  const result = new Map<number, number>();
  const groups = new Map<number, TrnStudentFeeDue[]>();
  for (const d of dues) if (d.status !== 'Cancelled') groups.set(d.installment_id, [...(groups.get(d.installment_id) ?? []), d]);
  for (const group of groups.values()) {
    const open = group.filter((d) => OPEN_STATUSES.includes(d.status)).sort((a, b) => a.fee_head_id - b.fee_head_id || a.due_id - b.due_id);
    const inst = group[0].installment;
    if (!open.length || !inst) continue;
    const owed = ruleLateFeeP(inst, onDate) - group.reduce((s, d) => s + paise(d.late_fee_paid), 0);
    if (owed > 0) result.set(open[0].due_id, owed);
  }
  return result;
};

/** "2026-27" -> "26-27" (for receipt numbers). */
export const shortYear = (yearName: string): string => {
  const m = /^(\d{4})\s*[-/]\s*(\d{2}|\d{4})$/.exec(yearName.trim());
  return m ? `${m[1].slice(2)}-${m[2].slice(-2)}` : yearName.replace(/[^A-Za-z0-9-]/g, '');
};

// ------------------------------------------------------------ concessions

/** A due with no money received yet: its amount / concession / class can still change. */
const untouched = (d: TrnStudentFeeDue) => paise(d.paid_amount) === 0 && paise(d.late_fee_paid) === 0;

/**
 * Re-applies the student's active concessions of the year to every due that has no payment yet.
 * Percent: that % of the due. Amount: that many rupees off each matching due. Never more than the due.
 */
export const applyConcessions = async (studentId: number, academicYearId: number, actorId: number, t: Transaction): Promise<number> => {
  const [dues, concessions] = await Promise.all([
    TrnStudentFeeDue.findAll({ where: { student_id: studentId, academic_year_id: academicYearId, status: { [Op.ne]: 'Cancelled' } }, transaction: t, lock: t.LOCK.UPDATE }),
    TrnFeeConcession.findAll({ where: { student_id: studentId, academic_year_id: academicYearId, status: 'Active' }, transaction: t }),
  ]);
  let changed = 0;
  for (const due of dues) {
    if (!untouched(due)) continue;
    const amountP = paise(due.amount);
    let offP = 0;
    for (const c of concessions) {
      if (c.fee_head_id !== null && c.fee_head_id !== due.fee_head_id) continue;
      offP += c.mode === 'Percent' ? Math.round((amountP * Number(c.value)) / 100) : paise(c.value);
    }
    offP = Math.min(offP, amountP);
    const netP = amountP - offP;
    const status = dueStatus(netP, 0);
    if (paise(due.concession_amount) !== offP || paise(due.net_amount) !== netP || due.status !== status) {
      await due.update({ concession_amount: toRupees(offP), net_amount: toRupees(netP), status, updated_by: actorId }, { transaction: t });
      changed += 1;
    }
  }
  return changed;
};

// ---------------------------------------------------------------- dues sync

export interface SyncResult {
  created: number;
  updated: number;
  cancelled: number;
}

/** Cancels the student's dues of the year that have no payment and fall due after `afterDate` (student left). */
export const cancelFutureDues = async (studentId: number, academicYearId: number, afterDate: string, actorId: number, t: Transaction): Promise<number> => {
  const dues = await TrnStudentFeeDue.findAll({
    where: { student_id: studentId, academic_year_id: academicYearId, status: OPEN_STATUSES, due_date: { [Op.gt]: afterDate } },
    transaction: t,
    lock: t.LOCK.UPDATE,
  });
  let n = 0;
  for (const d of dues) {
    if (!untouched(d)) continue;
    await d.update({ status: 'Cancelled', updated_by: actorId }, { transaction: t });
    n += 1;
  }
  return n;
};

/**
 * Brings a student's dues for a year in line with their class's fee structure:
 *  - creates missing dues (Recurring heads; One-time heads only for a new admission; Optional heads only if already
 *    assigned to the student), or brings back cancelled ones
 *  - updates amount / class / due date of dues that have no payment yet
 *  - cancels dues without payment that the structure no longer has (e.g. after a class correction)
 *  - re-applies concessions
 * Dues that already received money never change. A student who left only has future dues cancelled.
 * Does nothing (and changes nothing) when the class has no structure for the year.
 */
export const syncStudentDues = async (
  schoolId: number,
  studentId: number,
  academicYearId: number,
  actorId: number,
  t: Transaction,
  today: string,
): Promise<SyncResult> => {
  const result: SyncResult = { created: 0, updated: 0, cancelled: 0 };
  const placement = await TrnStudentClass.findOne({ where: { student_id: studentId, academic_year_id: academicYearId }, transaction: t });
  if (!placement) return result;
  if (placement.status === 'Left') {
    result.cancelled = await cancelFutureDues(studentId, academicYearId, today, actorId, t);
    return result;
  }

  const structure = await TrnFeeStructure.findOne({
    where: { academic_year_id: academicYearId, class_id: placement.class_id },
    include: [
      {
        model: TrnFeeStructureItem,
        as: 'items',
        include: [
          { model: MstFeeHead, as: 'head' },
          { model: MstFeeInstallment, as: 'installment' },
        ],
      },
    ],
    transaction: t,
  });
  const existing = await TrnStudentFeeDue.findAll({ where: { student_id: studentId, academic_year_id: academicYearId }, transaction: t, lock: t.LOCK.UPDATE });
  const byKey = new Map(existing.map((d) => [`${d.fee_head_id}:${d.installment_id}`, d]));

  // New admission: no class placement in any earlier year.
  const year = await MstAcademicYear.findByPk(academicYearId, { transaction: t });
  const earlier = year
    ? await TrnStudentClass.count({
        where: { student_id: studentId, academic_year_id: { [Op.ne]: academicYearId } },
        include: [{ model: MstAcademicYear, as: 'academicYear', where: { start_date: { [Op.lt]: year.start_date } }, required: true }],
        transaction: t,
      })
    : 0;
  const isNew = earlier === 0;

  const wanted = new Set<string>();
  for (const item of structure?.items ?? []) {
    const head = item.head;
    const inst = item.installment;
    if (!head || !inst || head.status !== 'Active' || paise(item.amount) <= 0) continue;
    const key = `${item.fee_head_id}:${item.installment_id}`;
    const current = byKey.get(key);
    const applies =
      head.head_type === 'Recurring' ||
      (head.head_type === 'One-time' && isNew) ||
      (head.head_type === 'Optional' && !!current && current.source === 'Optional' && current.status !== 'Cancelled');
    if (!applies) continue;
    wanted.add(key);
    const values = { class_id: placement.class_id, amount: item.amount, due_date: inst.due_date };
    if (!current) {
      await TrnStudentFeeDue.create(
        {
          school_id: schoolId,
          academic_year_id: academicYearId,
          student_id: studentId,
          fee_head_id: item.fee_head_id,
          installment_id: item.installment_id,
          ...values,
          concession_amount: 0,
          net_amount: item.amount,
          status: 'Due',
          source: head.head_type === 'Optional' ? 'Optional' : 'Structure',
          created_by: actorId,
          updated_by: actorId,
        },
        { transaction: t },
      );
      result.created += 1;
    } else if (untouched(current)) {
      const reopen = current.status === 'Cancelled';
      const differs =
        reopen || current.class_id !== values.class_id || paise(current.amount) !== paise(values.amount) || current.due_date !== values.due_date;
      if (differs) {
        await current.update({ ...values, net_amount: values.amount, concession_amount: 0, status: 'Due', updated_by: actorId }, { transaction: t });
        if (reopen) result.created += 1;
        else result.updated += 1;
      }
    }
  }
  // Dues the structure no longer has (class corrected, item removed): cancel if nothing was paid.
  for (const d of existing) {
    if (wanted.has(`${d.fee_head_id}:${d.installment_id}`) || d.status === 'Cancelled' || !untouched(d)) continue;
    if (d.source === 'Optional' && structure?.items?.some((i) => i.fee_head_id === d.fee_head_id && i.installment_id === d.installment_id)) continue;
    await d.update({ status: 'Cancelled', updated_by: actorId }, { transaction: t });
    result.cancelled += 1;
  }
  await applyConcessions(studentId, academicYearId, actorId, t);
  return result;
};
