/** Fee reports: dues by class / student, defaulters (+ email reminders), and the collection report. */
import { QueryTypes } from 'sequelize';
import { sequelize, MstParent, MstStudent } from '../models';
import { AuthTokenPayload } from '../types';
import { logger } from '../utils';
import type { CollectionReportQuery, DefaultersQuery, DuesReportQuery, RemindersInput } from '../validators/fee.validator';
import type { SchoolHeaders } from '../validators/student.validator';
import { todayInIndia } from '../validators/student.validator';
import { academicYearService } from './academic-year.service';
import { mailService } from './mail.service';
import { assertSchoolAccess as assertSchoolAccessFor } from './school-access.service';

const access = (headers: SchoolHeaders, actor: AuthTokenPayload) => assertSchoolAccessFor(headers, actor, 'You can only see fees of your own school');
const n = (v: unknown) => Math.round(Number(v ?? 0) * 100) / 100;
const rs = (v: number) => `Rs. ${v.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export const feeReportService = {
  /** Per class (or, with class_id, per student): net, paid, balance and overdue for the year. */
  async getDuesReport(query: DuesReportQuery, headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await access(headers, actor);
    const year = await academicYearService.resolve(school.school_id, query.academic_year_id);
    const today = todayInIndia();
    const base = { schoolId: school.school_id, yearId: year.academic_year_id, today, classId: query.class_id ?? 0, sectionId: query.section_id ?? 0 };
    if (!query.class_id) {
      const rows = await sequelize.query<Record<string, unknown>>(
        `SELECT d.class_id, c.class_name, COUNT(DISTINCT d.student_id) AS students,
                SUM(d.net_amount) AS net, SUM(d.paid_amount) AS paid, SUM(d.net_amount - d.paid_amount) AS balance,
                SUM(CASE WHEN d.due_date < :today THEN d.net_amount - d.paid_amount ELSE 0 END) AS overdue
           FROM trn_student_fee_dues d JOIN mst_schl_classes c ON c.class_id = d.class_id
          WHERE d.school_id = :schoolId AND d.academic_year_id = :yearId AND d.status <> 'Cancelled'
          GROUP BY d.class_id, c.class_name, c.class_order ORDER BY c.class_order, d.class_id`,
        { replacements: base, type: QueryTypes.SELECT },
      );
      const classes = rows.map((r) => ({ class_id: r['class_id'], class_name: r['class_name'], students: Number(r['students']), net: n(r['net']), paid: n(r['paid']), balance: n(r['balance']), overdue: n(r['overdue']) }));
      const sum = (k: 'net' | 'paid' | 'balance' | 'overdue') => n(classes.reduce((s, c) => s + c[k], 0));
      return { academic_year: year.year_name, totals: { net: sum('net'), paid: sum('paid'), balance: sum('balance'), overdue: sum('overdue') }, classes };
    }
    const rows = await sequelize.query<Record<string, unknown>>(
      `SELECT s.id AS student_id, s.first_name, s.st_registration_no, sec.section_name, t.roll_no,
              SUM(d.net_amount) AS net, SUM(d.paid_amount) AS paid, SUM(d.net_amount - d.paid_amount) AS balance,
              SUM(CASE WHEN d.due_date < :today THEN d.net_amount - d.paid_amount ELSE 0 END) AS overdue
         FROM trn_student_fee_dues d
         JOIN mst_student s ON s.id = d.student_id
         LEFT JOIN trn_student_class t ON t.student_id = d.student_id AND t.academic_year_id = d.academic_year_id
         LEFT JOIN mst_schl_class_sections sec ON sec.section_id = t.section_id
        WHERE d.school_id = :schoolId AND d.academic_year_id = :yearId AND d.class_id = :classId AND d.status <> 'Cancelled'
          AND (:sectionId = 0 OR t.section_id = :sectionId)
        GROUP BY s.id, s.first_name, s.st_registration_no, sec.section_name, t.roll_no
        ORDER BY sec.section_name, t.roll_no IS NULL, t.roll_no, s.first_name`,
      { replacements: base, type: QueryTypes.SELECT },
    );
    const students = rows.map((r) => ({ student_id: r['student_id'], first_name: r['first_name'], st_registration_no: r['st_registration_no'], section_name: r['section_name'], roll_no: r['roll_no'], net: n(r['net']), paid: n(r['paid']), balance: n(r['balance']), overdue: n(r['overdue']) }));
    const sum = (k: 'net' | 'paid' | 'balance' | 'overdue') => n(students.reduce((s, c) => s + c[k], 0));
    return { academic_year: year.year_name, totals: { net: sum('net'), paid: sum('paid'), balance: sum('balance'), overdue: sum('overdue') }, students };
  },

  /** Students with money overdue on `as_of` (default today), largest first, with parent contacts. */
  async getDefaulters(query: DefaultersQuery, headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await access(headers, actor);
    const year = await academicYearService.resolve(school.school_id, query.academic_year_id);
    const asOf = query.as_of ?? todayInIndia();
    const rows = await sequelize.query<Record<string, unknown>>(
      `SELECT s.id AS student_id, s.first_name, s.st_registration_no, c.class_name, sec.section_name, t.roll_no,
              p.father_name, p.father_ph_no, p.mother_ph_no, p.emailid,
              SUM(d.net_amount - d.paid_amount) AS overdue, MIN(d.due_date) AS oldest_due, COUNT(*) AS dues
         FROM trn_student_fee_dues d
         JOIN mst_student s ON s.id = d.student_id
         JOIN mst_parent p ON p.parent_id = s.parent_id
         LEFT JOIN trn_student_class t ON t.student_id = d.student_id AND t.academic_year_id = :yearId
         LEFT JOIN mst_schl_classes c ON c.class_id = t.class_id
         LEFT JOIN mst_schl_class_sections sec ON sec.section_id = t.section_id
        WHERE d.school_id = :schoolId AND d.status IN ('Due', 'Partly paid') AND d.due_date < :asOf
          AND d.academic_year_id IN (SELECT academic_year_id FROM mst_academic_years WHERE school_id = :schoolId AND start_date <= :yearStart)
          AND (:classId = 0 OR t.class_id = :classId)
        GROUP BY s.id, s.first_name, s.st_registration_no, c.class_name, sec.section_name, t.roll_no, p.father_name, p.father_ph_no, p.mother_ph_no, p.emailid
       HAVING overdue > :minAmount
        ORDER BY overdue DESC`,
      { replacements: { schoolId: school.school_id, yearId: year.academic_year_id, yearStart: year.start_date, asOf, classId: query.class_id ?? 0, minAmount: query.min_amount ?? 0 }, type: QueryTypes.SELECT },
    );
    const list = rows.map((r) => ({
      student_id: r['student_id'],
      first_name: r['first_name'],
      st_registration_no: r['st_registration_no'],
      class: r['class_name'] ? `${r['class_name']}${r['section_name'] ? `-${r['section_name']}` : ''}` : null,
      roll_no: r['roll_no'],
      father_name: r['father_name'],
      father_ph_no: r['father_ph_no'],
      mother_ph_no: r['mother_ph_no'],
      emailid: r['emailid'],
      overdue: n(r['overdue']),
      oldest_due: r['oldest_due'],
      dues: Number(r['dues']),
    }));
    return { academic_year: year.year_name, as_of: asOf, students: list.length, total_overdue: n(list.reduce((s, x) => s + x.overdue, 0)), defaulters: list };
  },

  /** Emails each student's parent the overdue dues (in the background). */
  async sendReminders(input: RemindersInput, headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await access(headers, actor);
    const today = todayInIndia();
    const rows = await sequelize.query<Record<string, unknown>>(
      `SELECT d.student_id, h.head_name, i.installment_name, d.due_date, d.net_amount - d.paid_amount AS balance
         FROM trn_student_fee_dues d
         JOIN mst_fee_heads h ON h.fee_head_id = d.fee_head_id
         JOIN mst_fee_installments i ON i.installment_id = d.installment_id
        WHERE d.school_id = :schoolId AND d.student_id IN (:ids) AND d.status IN ('Due', 'Partly paid') AND d.due_date < :today
        ORDER BY d.due_date`,
      { replacements: { schoolId: school.school_id, ids: input.student_ids, today }, type: QueryTypes.SELECT },
    );
    const byStudent = new Map<number, Record<string, unknown>[]>();
    for (const r of rows) byStudent.set(Number(r['student_id']), [...(byStudent.get(Number(r['student_id'])) ?? []), r]);
    const students = await MstStudent.findAll({ where: { id: [...byStudent.keys()], school_id: school.school_id } });
    const parents = new Map((await MstParent.findAll({ where: { parent_id: [...new Set(students.map((s) => s.parent_id))] } })).map((p) => [p.parent_id, p]));
    const queued = students.filter((s) => parents.get(s.parent_id)?.emailid);
    void (async () => {
      let sent = 0;
      for (const s of queued) {
        const p = parents.get(s.parent_id) as MstParent;
        const dues = byStudent.get(s.id) ?? [];
        const total = n(dues.reduce((sum, d) => sum + Number(d['balance']), 0));
        const ok = await mailService.sendTableNotice({
          to: p.emailid,
          parentName: p.father_name,
          schoolName: school.school_name,
          subject: `Fee reminder for ${s.first_name} - ${school.school_name}`,
          intro: `This is a reminder that ${rs(total)} of fees for ${s.first_name} (${s.st_registration_no}) is overdue. Please pay at the school office at the earliest. Please ignore this if you have paid in the last few days.`,
          sections: [{ title: s.first_name, columns: ['Fee', 'Due date', 'Balance'], rows: dues.map((d) => [`${d['head_name']} · ${d['installment_name']}`, String(d['due_date']), rs(n(d['balance']))]), footer: `Total overdue ${rs(total)}` }],
        });
        if (ok) sent += 1;
      }
      logger.info(`Fee reminders: ${sent} of ${queued.length} sent by "${actor.user_id}"`);
    })().catch((e) => logger.error('Fee reminders failed', (e as Error).message));
    return { requested: input.student_ids.length, with_overdue_dues: byStudent.size, emails_queued: queued.length };
  },

  /** Money received in a date range (default: this month so far): totals, by day, mode, staff member and fee head. */
  async getCollectionReport(query: CollectionReportQuery, headers: SchoolHeaders, actor: AuthTokenPayload) {
    const school = await access(headers, actor);
    const to = query.to ?? todayInIndia();
    const from = query.from ?? `${to.slice(0, 8)}01`;
    const r = { schoolId: school.school_id, from, to };
    const q = (sql: string) => sequelize.query<Record<string, unknown>>(sql, { replacements: r, type: QueryTypes.SELECT });
    const where = `school_id = :schoolId AND payment_date BETWEEN :from AND :to`;
    const [totals, cancelled, byDay, byMode, byUser, byHead] = await Promise.all([
      q(`SELECT COUNT(*) AS receipts, COALESCE(SUM(total_amount), 0) AS total, COALESCE(SUM(late_fee_total), 0) AS late_fee FROM trn_fee_receipts WHERE ${where} AND status = 'Active'`),
      q(`SELECT COUNT(*) AS receipts, COALESCE(SUM(total_amount), 0) AS total FROM trn_fee_receipts WHERE ${where} AND status = 'Cancelled'`),
      q(`SELECT payment_date AS day, COUNT(*) AS receipts, SUM(total_amount) AS total FROM trn_fee_receipts WHERE ${where} AND status = 'Active' GROUP BY payment_date ORDER BY payment_date`),
      q(`SELECT payment_mode AS mode, COUNT(*) AS receipts, SUM(total_amount) AS total FROM trn_fee_receipts WHERE ${where} AND status = 'Active' GROUP BY payment_mode ORDER BY total DESC`),
      q(`SELECT u.name, COUNT(*) AS receipts, SUM(r.total_amount) AS total FROM trn_fee_receipts r JOIN mst_users u ON u.id = r.collected_by
          WHERE r.school_id = :schoolId AND r.payment_date BETWEEN :from AND :to AND r.status = 'Active' GROUP BY u.id, u.name ORDER BY total DESC`),
      q(`SELECT h.head_name, SUM(i.amount) AS total FROM trn_fee_receipt_items i
           JOIN trn_fee_receipts r ON r.receipt_id = i.receipt_id
           JOIN trn_student_fee_dues d ON d.due_id = i.due_id
           JOIN mst_fee_heads h ON h.fee_head_id = d.fee_head_id
          WHERE r.school_id = :schoolId AND r.payment_date BETWEEN :from AND :to AND r.status = 'Active'
          GROUP BY h.fee_head_id, h.head_name ORDER BY total DESC`),
    ]);
    const lateFee = n(totals[0]?.['late_fee']);
    return {
      from,
      to,
      totals: { receipts: Number(totals[0]?.['receipts'] ?? 0), total: n(totals[0]?.['total']), late_fee: lateFee },
      cancelled: { receipts: Number(cancelled[0]?.['receipts'] ?? 0), total: n(cancelled[0]?.['total']) },
      by_day: byDay.map((x) => ({ day: x['day'], receipts: Number(x['receipts']), total: n(x['total']) })),
      by_mode: byMode.map((x) => ({ mode: x['mode'], receipts: Number(x['receipts']), total: n(x['total']) })),
      by_collector: byUser.map((x) => ({ name: x['name'], receipts: Number(x['receipts']), total: n(x['total']) })),
      by_head: [...byHead.map((x) => ({ head_name: x['head_name'], total: n(x['total']) })), ...(lateFee > 0 ? [{ head_name: 'Late fee', total: lateFee }] : [])],
    };
  },
};
