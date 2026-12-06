/**
 * School assistant: a rule-based chatbot (no AI service). A message is cleaned and parsed (chat-nlp), scored against
 * the intents the user's role may use, and the best intent runs a fixed query through the existing services, so
 * every answer follows the same access rules as the APIs. Nothing from the message is ever put into SQL text.
 *
 * Follow-ups: each reply carries a `context` (intent + filters) that the client sends back with the next message,
 * so "only 5-A" or "above 10000" refines the last answer. Buttons either send a message, run an intent with given
 * filters (`action`) or open a screen (`link`).
 */
import { Op, QueryTypes } from 'sequelize';
import {
  sequelize,
  MstAcademicYear,
  MstSchlClass,
  MstSchlClassSection,
  MstSchool,
  MstStaff,
  MstStudent,
  ROLE_NAMES,
  TrnChatUnanswered,
  TrnClassTeacher,
  TrnExam,
  TrnExamClass,
} from '../../models';
import type { RoleName } from '../../models';
import { schoolRepository } from '../../repositories/school.repository';
import { AuthTokenPayload } from '../../types';
import { ApiError } from '../../utils';
import type { SchoolHeaders } from '../../validators/student.validator';
import { academicYearService } from '../academic-year.service';
import { examFamilyService } from '../exam-family.service';
import { examService } from '../exam.service';
import { feeCollectionService } from '../fee-collection.service';
import { feeReportService } from '../fee-report.service';
import { resultsService } from '../results.service';
import { assertSchoolAccess } from '../school-access.service';
import { classDays, ClassDay, loadDayPlan } from '../timetable-core';
import { timetableService } from '../timetable.service';
import { guideReply, guideSuggestion } from './chat-guide';
import { answerRegister, ChatForm, REGISTER_INTENT, startRegister } from './chat-register';
import { ClassRef, dowOf, editDistance, niceDate, parse, Parsed, rupees, todayIso } from './chat-nlp';

// ------------------------------------------------------------------- types

export interface ChatSlots {
  class_id?: number | null;
  section_id?: number | null;
  date_from?: string;
  date_to?: string;
  date_label?: string;
  day?: number;
  day_label?: string;
  amount?: number;
  period?: number;
  student_id?: number;
  staff_id?: number;
  exam_id?: number;
  all?: boolean;
  week?: boolean;
  next?: boolean;
  confirm?: boolean;
  /** Fee status: what was asked about ("how many paid" / "how many pending"). */
  focus?: 'paid' | 'pending';
  /** A year other than the current one ("last year"). */
  year_id?: number;
  /** Student fees: every year, year by year. */
  all_years?: boolean;
}
export interface ChatContext {
  intent: string;
  slots: ChatSlots;
  /** A guided form in progress (register a student). */
  form?: ChatForm;
}
export interface ChatButton {
  label: string;
  /** Sent as the next message. */
  message?: string;
  /** Runs this intent with these filters (no text matching). */
  action?: ChatContext;
  /** Opens a screen. */
  link?: string;
  query?: Record<string, string | number>;
  style?: 'primary' | 'danger';
}
export interface ChatTable {
  columns: string[];
  rows: string[][];
  /** Columns shown right-aligned (amounts, counts). */
  numeric?: number[];
  /** Rows not shown. */
  more?: number;
}
/** A small bar chart the widget draws (horizontal bars, one row per label). */
export interface ChatChart {
  title: string;
  /** How values are written: counts or rupees. */
  unit: 'count' | 'rupees';
  labels: string[];
  /** One series = plain bars; two = grouped bars (or stacked when `stacked`). */
  series: { name: string; values: number[] }[];
  stacked?: boolean;
}
export interface ChatReply {
  intent: string;
  text: string;
  lines?: string[];
  chart?: ChatChart;
  table?: ChatTable;
  buttons?: ChatButton[];
  /** Send back with the next message for follow-ups. */
  context?: ChatContext | null;
}
export interface ChatInput {
  message: string;
  context?: ChatContext | null;
  action?: ChatContext | null;
}

interface Ctx {
  actor: AuthTokenPayload;
  role: RoleName;
  school: MstSchool | null;
  headers: SchoolHeaders | null;
  classes: ClassRef[];
  p: Parsed;
  s: ChatSlots;
}

interface Intent {
  id: string;
  roles: readonly RoleName[];
  /** Each group needs one of its words. */
  need: string[][];
  bonus?: Record<string, number>;
  /** Any of these words lowers the score a lot. */
  avoid?: string[];
  /** Extra score from details found in the message. */
  entity?: (p: Parsed) => number;
  /** Shown as suggestions in help, by role. */
  examples?: string[];
  /** A name in a follow-up means something here (a student, a teacher, a child). */
  names?: boolean;
  run: (c: Ctx) => Promise<ChatReply>;
}

const R = ROLE_NAMES;
const MANAGERS: readonly RoleName[] = [R.SUPER_ADMIN, R.ADMIN, R.PRINCIPAL];
const CASHIERS: readonly RoleName[] = [...MANAGERS, R.ACCOUNTANT];
const STAFF: readonly RoleName[] = [...MANAGERS, R.CLASS_TEACHER, R.TEACHER];
/** Who may register students (as POST /saveStudentDetails). */
const REGISTRARS: readonly RoleName[] = [...MANAGERS, R.CLASS_TEACHER];
const FAMILY: readonly RoleName[] = [R.PARENT, R.STUDENT];
const EVERYONE: readonly RoleName[] = [...STAFF, R.ACCOUNTANT, ...FAMILY];

const PAGE = 10;
const MAX_ROWS = 100;

// ---------------------------------------------------------------- helpers

const reply = (intent: string, text: string, extra: Partial<ChatReply> = {}): ChatReply => ({ intent, text, ...extra });
const table = (columns: string[], all: string[][], showAll: boolean | undefined, numeric?: number[]): ChatTable => {
  const limit = showAll ? MAX_ROWS : PAGE;
  return { columns, rows: all.slice(0, limit), numeric, more: Math.max(0, all.length - limit) || undefined };
};
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/** "K. Suresh Kumar" -> "Suresh" (initials skipped). */
const firstName = (name: string) => name.split(/\s+/).find((w) => w.replace(/\./g, '').length > 1) ?? name;
const DAY = ['', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const nowMinutes = () => {
  const [h, m] = new Date().toLocaleTimeString('en-GB', { timeZone: 'Asia/Kolkata', hour12: false }).split(':');
  return Number(h) * 60 + Number(m);
};
const minutes = (hhmm: string) => {
  const [h, m] = hhmm.split(':');
  return Number(h) * 60 + Number(m);
};

const classLabel = (c: Ctx, classId?: number | null, sectionId?: number | null) => {
  const cls = c.classes.find((x) => x.class_id === classId);
  if (!cls) return '';
  const sec = cls.sections.find((x) => x.section_id === sectionId);
  return `${cls.class_name}${sec ? `-${sec.section_name}` : ''}`;
};
/** The phrase for a day in replies: "today", "tomorrow", "on Monday". */
const dayPhrase = (s: ChatSlots, day: number) => {
  if (s.day_label === 'today' || s.day_label === 'tomorrow' || s.day_label === 'yesterday') return s.day_label;
  if (s.day_label && /^\d{4}-/.test(s.day_label)) return `on ${niceDate(s.day_label)}`;
  return day === dowOf(todayIso()) && !s.day_label ? 'today' : `on ${DAY[day]}`;
};

const needSchool = (c: Ctx): { school: MstSchool; headers: SchoolHeaders } => {
  if (!c.school || !c.headers) throw new ChatStop(reply('no_school', 'Please pick a school first (Schools page), then ask me again.'));
  return { school: c.school, headers: c.headers };
};
const currentYear = async (c: Ctx): Promise<MstAcademicYear> => {
  const { school } = needSchool(c);
  return academicYearService.resolve(school.school_id, undefined).catch(() => {
    throw new ChatStop(reply('no_year', 'This school has no current academic year yet. Set one in Settings.'));
  });
};

/** A reply that ends the turn early (asking a question, a missing setup step). */
class ChatStop extends Error {
  constructor(readonly reply: ChatReply) {
    super(reply.text);
  }
}

/** Ask which class (or section) when the question needs one. */
const askClass = (c: Ctx, intent: string, question: string, withSections = false): never => {
  const buttons: ChatButton[] = [];
  for (const cls of c.classes) {
    if (withSections && cls.sections.length) {
      for (const sec of cls.sections) buttons.push({ label: `${cls.class_name}-${sec.section_name}`, action: { intent, slots: { ...c.s, class_id: cls.class_id, section_id: sec.section_id } } });
    } else buttons.push({ label: cls.class_name, action: { intent, slots: { ...c.s, class_id: cls.class_id, section_id: null } } });
  }
  throw new ChatStop(reply(intent, question, { buttons: buttons.slice(0, 24) }));
};

// ------------------------------------------------------------ people lookup

interface StudentHit {
  id: number;
  first_name: string;
  st_registration_no: string;
  status: string;
  class_label: string | null;
  roll_no: number | null;
  father_name: string | null;
  phone: string | null;
}

/** Students whose name starts with each word (or with that registration number), this year's class included. */
const findStudents = async (c: Ctx, words: string[]): Promise<StudentHit[]> => {
  const { school } = needSchool(c);
  if (words.length === 0) return [];
  const year = await currentYear(c);
  const run = async (list: string[], mode: 'AND' | 'OR') => {
    const replacements: Record<string, unknown> = { schoolId: school.school_id, yearId: year.academic_year_id };
    const conds = list.map((w, i) => {
      replacements[`w${i}`] = `% ${w}%`;
      replacements[`r${i}`] = w;
      return /^\d+$/.test(w) ? `s.id = :r${i}` : `(CONCAT(' ', LOWER(s.first_name)) LIKE :w${i} OR LOWER(s.st_registration_no) = :r${i})`;
    });
    const rows = await sequelize.query<Record<string, unknown>>(
      `SELECT s.id, s.first_name, s.st_registration_no, s.status, c.class_name, sec.section_name, t.roll_no, p.father_name,
              COALESCE(p.father_ph_no, p.mother_ph_no) AS phone
         FROM mst_student s
         JOIN mst_parent p ON p.parent_id = s.parent_id
         LEFT JOIN trn_student_class t ON t.student_id = s.id AND t.academic_year_id = :yearId
         LEFT JOIN mst_schl_classes c ON c.class_id = t.class_id
         LEFT JOIN mst_schl_class_sections sec ON sec.section_id = t.section_id
        WHERE s.school_id = :schoolId AND (${conds.join(` ${mode} `)})
        ORDER BY s.status = 'Active' DESC, s.first_name LIMIT 21`,
      { replacements, type: QueryTypes.SELECT },
    );
    return rows.map((r) => ({
      id: Number(r['id']),
      first_name: String(r['first_name']),
      st_registration_no: String(r['st_registration_no']),
      status: String(r['status']),
      class_label: r['class_name'] ? `${r['class_name']}${r['section_name'] ? `-${r['section_name']}` : ''}` : null,
      roll_no: (r['roll_no'] as number | null) ?? null,
      father_name: (r['father_name'] as string | null) ?? null,
      phone: (r['phone'] as string | null) ?? null,
    }));
  };
  const all = await run(words, 'AND');
  if (all.length) return all;
  if (words.length > 1) {
    const any = await run(words, 'OR');
    if (any.length && any.length <= 10) return any;
  }
  // spelling slips ("ishan" for Ishaan): compare with every name part in the school
  const names = await MstStudent.findAll({ where: { school_id: school.school_id }, attributes: ['id', 'first_name'] });
  const close = (w: string, part: string) => w.length >= 4 && Math.abs(part.length - w.length) <= 2 && editDistance(w, part) <= (w.length >= 7 ? 2 : 1);
  const ids = names.filter((n) => words.every((w) => n.first_name.toLowerCase().split(/\s+/).some((part) => close(w, part)))).map((n) => String(n.id));
  if (ids.length === 0 || ids.length > 20) return [];
  return run(ids, 'OR').then((rows) => rows.filter((r) => ids.includes(String(r.id))));
};

const findStaff = async (c: Ctx, words: string[]) => {
  const { school } = needSchool(c);
  if (words.length === 0) return [];
  const rows = await MstStaff.findAll({ where: { school_id: school.school_id, status: 'Active' }, attributes: ['staff_id', 'first_name', 'last_name', 'employee_no', 'phone_no'] });
  const score = (s: MstStaff) => {
    const parts = `${s.first_name} ${s.last_name ?? ''}`.toLowerCase().split(/\s+/).filter(Boolean);
    let hits = 0;
    for (const w of words) {
      if (w === s.employee_no.toLowerCase()) hits += 3;
      else if (parts.some((p) => p.startsWith(w) || (w.length >= 5 && editDistance(p, w) <= 1))) hits += 1;
    }
    return hits;
  };
  const scored = rows.map((s) => ({ s, n: score(s) })).filter((x) => x.n > 0);
  const best = Math.max(0, ...scored.map((x) => x.n));
  return scored.filter((x) => x.n === best).map((x) => x.s);
};
const staffLabel = (s: Pick<MstStaff, 'first_name' | 'last_name'>) => `${s.first_name}${s.last_name ? ` ${s.last_name}` : ''}`;

/** The one student a staff question is about: from the follow-up, or by name (asks when several match). */
const pickStudent = async (c: Ctx, intent: string): Promise<StudentHit | null> => {
  if (c.s.student_id && c.p.nameWords.length === 0) {
    const s = await MstStudent.findOne({ where: { id: c.s.student_id, school_id: c.school?.school_id ?? -1 } });
    if (s) return { id: s.id, first_name: s.first_name, st_registration_no: s.st_registration_no, status: s.status, class_label: null, roll_no: null, father_name: null, phone: null };
  }
  const hits = await findStudents(c, c.p.nameWords);
  if (hits.length === 1) return hits[0];
  if (hits.length > 1) {
    throw new ChatStop(
      reply(intent, `I found ${hits.length > 20 ? 'more than 20' : hits.length} students named "${c.p.nameWords.join(' ')}". Which one?`, {
        buttons: hits.slice(0, 12).map((h) => ({ label: `${h.first_name}${h.class_label ? ` (${h.class_label})` : ''} · ${h.st_registration_no}`, action: { intent, slots: { ...c.s, student_id: h.id } } })),
      }),
    );
  }
  return null;
};

/** Parent / student: which child (asks when a parent has several). */
const pickChild = async (c: Ctx, intent: string) => {
  const kids = await examFamilyService.getMyStudents(c.actor);
  if (kids.length === 0) throw new ChatStop(reply(intent, 'No students are linked to your login yet. Please contact the school office.'));
  const byName = kids.filter((k) => c.p.nameWords.some((w) => k.first_name.toLowerCase().split(/\s+/).some((part) => part.startsWith(w) || (w.length >= 4 && editDistance(part, w) <= 1))));
  if (byName.length === 1) return byName[0];
  const kept = kids.find((k) => k.id === c.s.student_id);
  if (kept) return kept;
  if (kids.length === 1) return kids[0];
  throw new ChatStop(
    reply(intent, 'Which child?', { buttons: kids.map((k) => ({ label: `${k.first_name}${k.class ? ` (${k.class.class_name})` : ''}`, action: { intent, slots: { ...c.s, student_id: k.id } } })) }),
  );
};

// ------------------------------------------------------------- fee intents

const feeDefaulters = async (c: Ctx): Promise<ChatReply> => {
  const { headers } = needSchool(c);
  const hit = c.p.nameWords.length ? await pickStudent(c, 'student_fee') : null;
  if (hit) return studentFee({ ...c, s: { ...c.s, student_id: hit.id } }, hit);
  const s = c.s;
  const r = await feeReportService.getDefaulters({ class_id: s.class_id ?? undefined, as_of: s.date_to, min_amount: s.amount }, headers, c.actor);
  const label = classLabel(c, s.class_id, s.section_id);
  const list = s.section_id ? r.defaulters.filter((d) => d.class === label) : r.defaulters;
  const total = list.reduce((sum, d) => sum + d.overdue, 0);
  const filters = [label && `class ${label}`, s.amount && `above ${rupees(s.amount)}`].filter(Boolean).join(', ');
  const context: ChatContext = { intent: 'fee_defaulters', slots: s };
  if (list.length === 0) {
    return reply('fee_defaulters', `No students have overdue fees as of ${niceDate(r.as_of)}${filters ? ` (${filters})` : ''}. 🎉`, { context });
  }
  const lines: string[] = [];
  if (!s.class_id) {
    const byClass = new Map<string, number>();
    for (const d of list) byClass.set(d.class ?? 'Not placed', (byClass.get(d.class ?? 'Not placed') ?? 0) + 1);
    lines.push(`By class: ${[...byClass.entries()].map(([k, v]) => `${k}: ${v}`).join(' · ')}`);
  }
  const rows = list.map((d, i) => [String(i + 1), d.first_name as string, d.class ?? '—', rupees(d.overdue), niceDate(d.oldest_due as string), (d.father_name as string) ?? '', (d.father_ph_no as string) ?? (d.mother_ph_no as string) ?? '']);
  const buttons: ChatButton[] = [];
  if (list.length > PAGE && !s.all) buttons.push({ label: `Show all ${list.length}`, action: { intent: 'fee_defaulters', slots: { ...s, all: true } } });
  buttons.push({ label: 'Send reminders', action: { intent: 'fee_reminders', slots: { ...s, all: false, confirm: false } } });
  buttons.push({ label: 'Open fee reports', link: '/fee-reports' });
  return reply('fee_defaulters', `${plural(list.length, 'student has', 'students have')} overdue fees as of ${niceDate(r.as_of)}${filters ? ` (${filters})` : ''}. Total overdue: ${rupees(Math.round(total * 100) / 100)}.`, {
    lines,
    table: table(['#', 'Student', 'Class', 'Overdue', 'Oldest due', 'Parent', 'Phone'], rows, s.all, [3]),
    buttons,
    context,
  });
};

const feeReminders = async (c: Ctx): Promise<ChatReply> => {
  const { headers } = needSchool(c);
  const s = c.s;
  const r = await feeReportService.getDefaulters({ class_id: s.class_id ?? undefined, min_amount: s.amount }, headers, c.actor);
  const label = classLabel(c, s.class_id, s.section_id);
  const list = (s.section_id ? r.defaulters.filter((d) => d.class === label) : r.defaulters).slice(0, 500);
  const withEmail = list.filter((d) => d.emailid).length;
  const scope = [label && `class ${label}`, s.amount && `above ${rupees(s.amount)}`].filter(Boolean).join(', ');
  if (list.length === 0) return reply('fee_reminders', `No students have overdue fees${scope ? ` (${scope})` : ''}, so there is nobody to remind.`);
  if (!s.confirm) {
    return reply('fee_reminders', `Send fee reminder emails to the parents of ${plural(list.length, 'student')} with overdue fees${scope ? ` (${scope})` : ''}? ${withEmail} of them have an email address.`, {
      buttons: [
        { label: 'Yes, send reminders', style: 'primary', action: { intent: 'fee_reminders', slots: { ...s, confirm: true } } },
        { label: 'Cancel', message: 'cancel' },
      ],
    });
  }
  const sent = await feeReportService.sendReminders({ student_ids: list.map((d) => Number(d.student_id)) }, headers, c.actor);
  return reply('fee_reminders', `Done. Reminder emails are being sent to ${plural(sent.emails_queued, 'parent')}.${sent.emails_queued < list.length ? ` ${list.length - sent.emails_queued} have no email address: please call them.` : ''}`);
};

const feeCollection = async (c: Ctx): Promise<ChatReply> => {
  const { headers } = needSchool(c);
  const hit = c.p.nameWords.length ? await pickStudent(c, 'student_fee') : null;
  if (hit) return studentFee({ ...c, s: { ...c.s, student_id: hit.id } }, hit);
  const s = { ...c.s };
  if (!s.date_from) Object.assign(s, { date_from: todayIso(), date_to: todayIso(), date_label: 'today' });
  const r = await feeReportService.getCollectionReport({ from: s.date_from, to: s.date_to }, headers, c.actor);
  const when = s.date_label && !/^\d{4}-/.test(s.date_label) ? s.date_label : s.date_from === s.date_to ? `on ${niceDate(s.date_from)}` : `from ${niceDate(s.date_from)} to ${niceDate(s.date_to)}`;
  const lines: string[] = [];
  if (r.by_mode.length) lines.push(`By mode: ${r.by_mode.map((m) => `${m.mode} ${rupees(m.total)}`).join(' · ')}`);
  if (r.totals.late_fee) lines.push(`Includes late fee ${rupees(r.totals.late_fee)}`);
  if (r.cancelled.receipts) lines.push(`${plural(r.cancelled.receipts, 'receipt')} cancelled (${rupees(r.cancelled.total)}), not counted`);
  const multiDay = r.from !== r.to;
  const t = !r.totals.receipts
    ? undefined
    : multiDay
    ? table(['Date', 'Receipts', 'Amount'], r.by_day.map((d) => [niceDate(d.day as string), String(d.receipts), rupees(d.total)]), s.all, [1, 2])
    : r.by_collector.length
      ? table(['Collected by', 'Receipts', 'Amount'], r.by_collector.map((d) => [String(d.name), String(d.receipts), rupees(d.total)]), s.all, [1, 2])
      : undefined;
  return reply('fee_collection', r.totals.receipts ? `${rupees(r.totals.total)} collected ${when} from ${plural(r.totals.receipts, 'receipt')}.` : `No fees collected ${when}.`, {
    lines,
    chart: multiDay && r.by_day.length > 1 ? { title: `Collected per day, ${when}`, unit: 'rupees', labels: r.by_day.map((d) => niceDate(d.day as string).replace(/ \d{4}$/, '')), series: [{ name: 'Collected', values: r.by_day.map((d) => d.total) }] } : undefined,
    table: t,
    buttons: [
      ...(s.date_label !== 'today' ? [{ label: 'Today', message: 'collection today' }] : []),
      ...(s.date_label !== 'yesterday' ? [{ label: 'Yesterday', message: 'collection yesterday' }] : []),
      ...(s.date_label !== 'this month' ? [{ label: 'This month', message: 'collection this month' }] : []),
      ...(s.date_label !== 'last month' ? [{ label: 'Last month', message: 'collection last month' }] : []),
      { label: 'Open receipts', link: '/fee-receipts' },
    ],
    context: { intent: 'fee_collection', slots: s },
  });
};

const feeSummary = async (c: Ctx): Promise<ChatReply> => {
  const { headers } = needSchool(c);
  const s = c.s;
  const r = await feeReportService.getDuesReport({ class_id: s.class_id ?? undefined, section_id: s.section_id ?? undefined }, headers, c.actor);
  const text = `Fees for ${r.academic_year}${s.class_id ? ` in ${classLabel(c, s.class_id, s.section_id)}` : ''}: ${rupees(r.totals.net)} due in all, ${rupees(r.totals.paid)} paid, ${rupees(r.totals.balance)} still to pay (${rupees(r.totals.overdue)} overdue).`;
  const context: ChatContext = { intent: 'fee_summary', slots: s };
  if ('classes' in r && r.classes) {
    return reply('fee_summary', text, {
      chart: r.classes.length > 1 ? { title: `Paid and still to pay by class, ${r.academic_year}`, unit: 'rupees', stacked: true, labels: r.classes.map((x) => String(x.class_name)), series: [{ name: 'Paid', values: r.classes.map((x) => x.paid) }, { name: 'Still to pay', values: r.classes.map((x) => x.balance) }] } : undefined,
      table: table(['Class', 'Students', 'Paid', 'Balance', 'Overdue'], r.classes.map((x) => [String(x.class_name), String(x.students), rupees(x.paid), rupees(x.balance), rupees(x.overdue)]), true, [1, 2, 3, 4]),
      buttons: [{ label: 'Defaulters list', message: 'fee defaulters list' }, { label: 'Open fee reports', link: '/fee-reports' }],
      context,
    });
  }
  const students = ('students' in r ? r.students : []).filter((x) => x.balance > 0).sort((a, b) => b.balance - a.balance);
  return reply('fee_summary', text, {
    table: table(['Student', 'Section', 'Paid', 'Balance', 'Overdue'], students.map((x) => [String(x.first_name), String(x.section_name ?? '—'), rupees(x.paid), rupees(x.balance), rupees(x.overdue)]), s.all, [2, 3, 4]),
    buttons: [...(students.length > PAGE && !s.all ? [{ label: `Show all ${students.length}`, action: { intent: 'fee_summary', slots: { ...s, all: true } } }] : []), { label: 'Open fee reports', link: '/fee-reports' }],
    context,
  });
};

/**
 * The school year a question is about: from this message ("last year", "2024-25", "all years"), else the follow-up's.
 * A new name without a year word starts again from the current year.
 */
type YearPick = { all: true; current: MstAcademicYear } | { all: false; year: MstAcademicYear; current: MstAcademicYear };
const pickYear = async (c: Ctx, intent: string): Promise<YearPick> => {
  const current = await currentYear(c);
  const asked = c.p.year;
  const fromSlots = !asked && !c.p.nameWords.length;
  if (asked === 'all' || (fromSlots && c.s.all_years)) return { all: true, current };
  if (asked === 'current') return { all: false, year: current, current };
  if (asked === 'last') {
    const prev = await MstAcademicYear.findOne({ where: { school_id: current.school_id, start_date: { [Op.lt]: current.start_date } }, order: [['start_date', 'DESC']] });
    if (!prev) throw new ChatStop(reply(intent, `There is no school year before ${current.year_name}.`));
    return { all: false, year: prev, current };
  }
  if (asked) {
    const years = await MstAcademicYear.findAll({ where: { school_id: current.school_id }, order: [['start_date', 'ASC']] });
    const norm = (n: string) => {
      const m = /^(\d{4})\s*[-/]\s*(\d{2,4})$/.exec(n.trim());
      return m ? `${m[1]}-${m[2].slice(-2)}` : n.trim();
    };
    const hit = years.find((y) => norm(y.year_name) === asked);
    if (!hit) throw new ChatStop(reply(intent, `There is no school year ${asked}. Years: ${years.map((y) => y.year_name).join(', ')}.`));
    return { all: false, year: hit, current };
  }
  if (fromSlots && c.s.year_id && c.s.year_id !== current.academic_year_id) {
    const y = await MstAcademicYear.findOne({ where: { academic_year_id: c.s.year_id, school_id: current.school_id } });
    if (y) return { all: false, year: y, current };
  }
  return { all: false, year: current, current };
};

/** "paid" / "pending" asked about, from this message or the conversation so far. */
const PAID_TOKENS = new Set(['paid', 'pay', 'payed', 'cleared', 'settled', 'completed', 'full', 'fully']);
const feeFocus = (c: Ctx): 'paid' | 'pending' | undefined => {
  if (c.p.words.has('due')) return 'pending';
  if (c.p.tokens.some((t) => PAID_TOKENS.has(t))) return 'paid';
  return c.s.focus;
};

/** fee status: one year ("all years" means the current one here). */
const feeYear = async (c: Ctx): Promise<MstAcademicYear> => {
  const y = await pickYear(c, 'fee_status');
  return y.all ? y.current : y.year;
};

/** How many students paid in full / paid part / paid nothing (or paid in a date range), by class or by student. */
const feeStatus = async (c: Ctx): Promise<ChatReply> => {
  const { school } = needSchool(c);
  const focus = feeFocus(c);
  const year = await feeYear(c);
  const isCurrent = !!year.is_current;
  const s: ChatSlots = { ...c.s, focus, year_id: isCurrent ? undefined : year.academic_year_id };
  const where = s.class_id ? ` in ${classLabel(c, s.class_id, s.section_id)}` : '';
  const context: ChatContext = { intent: 'fee_status', slots: s };
  const yearWord = year.year_name;
  const rep = { schoolId: school.school_id, yearId: year.academic_year_id, today: todayIso(), classId: s.class_id ?? 0, sectionId: s.section_id ?? 0 };
  const label = (r: Record<string, unknown>) => (r['class_name'] ? `${r['class_name']}${r['section_name'] ? `-${r['section_name']}` : ''}` : 'Not placed');

  // ---- "how many students paid today / this month": receipts in the range
  if (s.date_from && focus !== 'pending') {
    const rows = await sequelize.query<Record<string, unknown>>(
      `SELECT r.student_id, s.first_name, c.class_name, sec.section_name, c.class_order, COUNT(*) AS receipts, SUM(r.total_amount) AS amount
         FROM trn_fee_receipts r
         JOIN mst_student s ON s.id = r.student_id
         LEFT JOIN trn_student_class t ON t.student_id = r.student_id AND t.academic_year_id = :yearId
         LEFT JOIN mst_schl_classes c ON c.class_id = t.class_id
         LEFT JOIN mst_schl_class_sections sec ON sec.section_id = t.section_id
        WHERE r.school_id = :schoolId AND r.status = 'Active' AND r.payment_date BETWEEN :from AND :to
          AND (:classId = 0 OR t.class_id = :classId) AND (:sectionId = 0 OR t.section_id = :sectionId)
        GROUP BY r.student_id, s.first_name, c.class_name, sec.section_name, c.class_order
        ORDER BY c.class_order, sec.section_name, s.first_name`,
      { replacements: { ...rep, yearId: (await currentYear(c)).academic_year_id, from: s.date_from, to: s.date_to ?? s.date_from }, type: QueryTypes.SELECT },
    );
    const when = s.date_label && !/^\d{4}-/.test(s.date_label) ? s.date_label : s.date_from === s.date_to ? `on ${niceDate(s.date_from)}` : `from ${niceDate(s.date_from)} to ${niceDate(s.date_to)}`;
    if (!rows.length) return reply('fee_status', `No students paid fees ${when}${where}.`, { context: { ...context, slots: { ...s, focus: 'paid' } } });
    const total = Math.round(rows.reduce((t, r) => t + Number(r['amount']), 0) * 100) / 100;
    const receipts = rows.reduce((t, r) => t + Number(r['receipts']), 0);
    return reply('fee_status', `${plural(rows.length, 'student')} paid fees ${when}${where}: ${rupees(total)} in ${plural(receipts, 'receipt')}.`, {
      table: table(['#', 'Student', 'Class', 'Receipts', 'Paid'], rows.map((r, i) => [String(i + 1), String(r['first_name']), label(r), String(r['receipts']), rupees(Number(r['amount']))]), s.all, [3, 4]),
      buttons: [
        ...(rows.length > PAGE && !s.all ? [{ label: `Show all ${rows.length}`, action: { intent: 'fee_status', slots: { ...s, all: true } } }] : []),
        { label: 'Fee status this year', action: { intent: 'fee_status', slots: { ...s, date_from: undefined, date_to: undefined, date_label: undefined, focus: undefined, all: false } } },
        { label: 'Open receipts', link: '/fee-receipts' },
      ],
      context,
    });
  }

  // ---- fee status of every student with fees this year
  const rows = await sequelize.query<Record<string, unknown>>(
    `SELECT d.student_id, s.first_name, c.class_name, sec.section_name, c.class_order, t.roll_no,
            SUM(d.paid_amount) AS paid,
            SUM(CASE WHEN d.status IN ('Due', 'Partly paid') THEN d.net_amount - d.paid_amount ELSE 0 END) AS balance,
            SUM(CASE WHEN d.status IN ('Due', 'Partly paid') AND d.due_date < :today THEN d.net_amount - d.paid_amount ELSE 0 END) AS overdue
       FROM trn_student_fee_dues d
       JOIN mst_student s ON s.id = d.student_id
       LEFT JOIN trn_student_class t ON t.student_id = d.student_id AND t.academic_year_id = d.academic_year_id
       LEFT JOIN mst_schl_classes c ON c.class_id = t.class_id
       LEFT JOIN mst_schl_class_sections sec ON sec.section_id = t.section_id
      WHERE d.school_id = :schoolId AND d.academic_year_id = :yearId AND d.status <> 'Cancelled'
        AND (:classId = 0 OR t.class_id = :classId) AND (:sectionId = 0 OR t.section_id = :sectionId)
      GROUP BY d.student_id, s.first_name, c.class_name, sec.section_name, c.class_order, t.roll_no
      ORDER BY c.class_order, sec.section_name, t.roll_no IS NULL, t.roll_no, s.first_name`,
    { replacements: rep, type: QueryTypes.SELECT },
  );
  if (!rows.length) {
    return reply('fee_status', `No fees are set for students${where} in ${yearWord} yet.`, { buttons: [{ label: 'Open fee setup', link: '/fee-setup' }], context });
  }
  // Paid in full = nothing left for the year; Up to date = only installments not due yet are left; Overdue = a due date has passed
  const list = rows.map((r) => {
    const paid = Number(r['paid']);
    const balance = Math.round(Number(r['balance']) * 100) / 100;
    const overdue = Math.round(Number(r['overdue']) * 100) / 100;
    const status = balance <= 0 ? 'Paid in full' : overdue <= 0 ? 'Up to date' : 'Overdue';
    return { name: String(r['first_name']), cls: label(r), paid, balance, overdue, status };
  });
  const full = list.filter((x) => x.status === 'Paid in full');
  const upToDate = list.filter((x) => x.status === 'Up to date');
  const overdue = list.filter((x) => x.status === 'Overdue');
  const nothing = overdue.filter((x) => x.paid <= 0);
  const sum = (xs: typeof list, k: 'paid' | 'balance' | 'overdue') => Math.round(xs.reduce((t, x) => t + x[k], 0) * 100) / 100;
  const N = list.length;
  const paidSoFar = full.length + upToDate.length;
  const today = isCurrent ? 'till today' : 'for the year';

  const text =
    focus === 'paid'
      ? isCurrent
        ? `${paidSoFar} of ${plural(N, 'student')}${where} have paid all fees due ${today}${full.length ? ` (${full.length} of them paid the whole year)` : ''}.`
        : `${full.length} of ${plural(N, 'student')}${where} paid their ${yearWord} fees in full.`
      : focus === 'pending'
        ? overdue.length
          ? `${overdue.length} of ${plural(N, 'student')}${where} have pending (overdue) ${yearWord} fees: ${rupees(sum(overdue, 'overdue'))}.`
          : `No student${where} has pending ${yearWord} fees: everything due ${today} is paid. 🎉`
        : `Fee status for ${yearWord}${where}: of ${plural(N, 'student')}, ${full.length} paid in full, ${upToDate.length} paid up to date, ${overdue.length} have overdue fees.`;
  const lines: string[] = [];
  if (focus === 'paid' && overdue.length) lines.push(`${plural(overdue.length, 'student has', 'students have')} overdue fees (${rupees(sum(overdue, 'overdue'))})`);
  if (focus === 'pending' && overdue.length) lines.push(`${nothing.length} of them have paid nothing yet · ${paidSoFar} students have paid everything due`);
  if (focus !== 'pending' && nothing.length) lines.push(`${plural(nothing.length, 'student has', 'students have')} paid nothing yet`);
  if (upToDate.length && focus === 'pending') lines.push(`${plural(upToDate.length, 'student')} paid up to date: only later installments are left (not due yet)`);
  lines.push(`Collected ${rupees(sum(list, 'paid'))} · still to pay ${rupees(sum(list, 'balance'))}${sum(list, 'overdue') ? ` (${rupees(sum(list, 'overdue'))} overdue)` : ''}`);

  const buttons: ChatButton[] = [];
  let t: ChatTable;
  let chart: ChatChart | undefined;
  if (!s.class_id) {
    // by class / section
    const groups = new Map<string, typeof list>();
    for (const x of list) groups.set(x.cls, [...(groups.get(x.cls) ?? []), x]);
    const keys = [...groups.keys()];
    const n = (k: string, st: string) => groups.get(k)!.filter((x) => x.status === st).length;
    t = table(['Class', 'Students', 'Paid in full', 'Up to date', 'Overdue', 'Paid nothing'], keys.map((k) => [k, String(groups.get(k)!.length), String(n(k, 'Paid in full')), String(n(k, 'Up to date')), String(n(k, 'Overdue')), String(groups.get(k)!.filter((x) => x.status === 'Overdue' && x.paid <= 0).length)]), true, [1, 2, 3, 4, 5]);
    if (keys.length > 1) {
      chart = { title: `Students by fee status, ${year.year_name}`, unit: 'count', stacked: true, labels: keys, series: ['Paid in full', 'Up to date', 'Overdue'].map((st) => ({ name: st, values: keys.map((k) => n(k, st)) })) };
    }
    if (overdue.length && isCurrent) buttons.push({ label: 'Overdue list', message: 'fee defaulters list' });
  } else {
    // the students of the class, the ones asked about
    const shown = focus === 'paid' ? [...full, ...upToDate] : focus === 'pending' ? [...overdue].sort((a, b) => b.overdue - a.overdue) : list;
    t =
      focus === 'paid'
        ? table(['#', 'Student', 'Class', 'Status', 'Paid'], shown.map((x, i) => [String(i + 1), x.name, x.cls, x.status, rupees(x.paid)]), s.all, [4])
        : focus === 'pending'
          ? table(['#', 'Student', 'Class', 'Paid', 'Overdue', 'Balance'], shown.map((x, i) => [String(i + 1), x.name, x.cls, rupees(x.paid), rupees(x.overdue), rupees(x.balance)]), s.all, [3, 4, 5])
          : table(['#', 'Student', 'Class', 'Status', 'Paid', 'Overdue', 'Balance'], shown.map((x, i) => [String(i + 1), x.name, x.cls, x.status, rupees(x.paid), x.overdue ? rupees(x.overdue) : '—', rupees(x.balance)]), s.all, [4, 5, 6]);
    if (shown.length > PAGE && !s.all) buttons.push({ label: `Show all ${shown.length}`, action: { intent: 'fee_status', slots: { ...s, all: true } } });
    if (focus !== 'paid' && paidSoFar) buttons.push({ label: 'Who has paid', action: { intent: 'fee_status', slots: { ...s, focus: 'paid', all: false } } });
    if (focus !== 'pending' && overdue.length) buttons.push({ label: 'Who has pending fees', action: { intent: 'fee_status', slots: { ...s, focus: 'pending', all: false } } });
  }
  if (focus === 'pending' && overdue.length && isCurrent) buttons.push({ label: 'Send reminders', action: { intent: 'fee_reminders', slots: { class_id: s.class_id ?? null, section_id: s.section_id ?? null, confirm: false } } });
  buttons.push({ label: 'Open fee reports', link: '/fee-reports' });
  return reply('fee_status', text, { lines, chart, table: t, buttons, context });
};

const studentFee = async (c: Ctx, known?: StudentHit): Promise<ChatReply> => {
  const { school, headers } = needSchool(c);
  const hit = known ?? (await pickStudent(c, 'student_fee'));
  if (!hit) {
    if (c.p.nameWords.length) return reply('student_fee', `I couldn't find a student named "${c.p.nameWords.join(' ')}". Try the first name or the registration number.`);
    return reply('student_fee', 'Which student? Type the name or registration number, for example "fee details of Ravi" or "Ravi fee all years".');
  }
  const pick = await pickYear(c, 'student_fee');
  const yearButtons = (studentId: number, except: 'all' | number) => [
    ...(except !== 'all' ? [{ label: 'All years', action: { intent: 'student_fee', slots: { student_id: studentId, all_years: true } } }] : []),
  ];

  // ---- every year, year by year
  if (pick.all) {
    const rows = await sequelize.query<Record<string, unknown>>(
      `SELECT y.academic_year_id, y.year_name, y.is_current, y.start_date, c.class_name, sec.section_name,
              SUM(CASE WHEN d.status <> 'Cancelled' THEN d.net_amount ELSE 0 END) AS net,
              SUM(CASE WHEN d.status <> 'Cancelled' THEN d.paid_amount ELSE 0 END) AS paid,
              SUM(CASE WHEN d.status IN ('Due', 'Partly paid') THEN d.net_amount - d.paid_amount ELSE 0 END) AS balance,
              SUM(CASE WHEN d.status IN ('Due', 'Partly paid') AND d.due_date < :today THEN d.net_amount - d.paid_amount ELSE 0 END) AS overdue
         FROM trn_student_fee_dues d
         JOIN mst_academic_years y ON y.academic_year_id = d.academic_year_id
         LEFT JOIN trn_student_class t ON t.student_id = d.student_id AND t.academic_year_id = d.academic_year_id
         LEFT JOIN mst_schl_classes c ON c.class_id = t.class_id
         LEFT JOIN mst_schl_class_sections sec ON sec.section_id = t.section_id
        WHERE d.student_id = :studentId AND d.school_id = :schoolId
        GROUP BY y.academic_year_id, y.year_name, y.is_current, y.start_date, c.class_name, sec.section_name
        ORDER BY y.start_date`,
      { replacements: { studentId: hit.id, schoolId: school.school_id, today: todayIso() }, type: QueryTypes.SELECT },
    );
    const receipts = await sequelize.query<{ academic_year_id: number; n: number; total: string; last: string }>(
      `SELECT academic_year_id, COUNT(*) AS n, SUM(total_amount) AS total, MAX(payment_date) AS last
         FROM trn_fee_receipts WHERE student_id = :studentId AND school_id = :schoolId AND status = 'Active' GROUP BY academic_year_id`,
      { replacements: { studentId: hit.id, schoolId: school.school_id }, type: QueryTypes.SELECT },
    );
    const rc = new Map(receipts.map((r) => [r.academic_year_id, r]));
    if (!rows.length) return reply('student_fee', `No fees are recorded for ${hit.first_name} in any year.`, { context: { intent: 'student_fee', slots: { student_id: hit.id, all_years: true } } });
    const r2 = (v: unknown) => Math.round(Number(v) * 100) / 100;
    const tot = (k: string) => r2(rows.reduce((t, r) => t + Number(r[k]), 0));
    const now = rows.find((r) => Number(r['is_current']) === 1);
    const cls = now?.['class_name'] ? ` (${now['class_name']}${now['section_name'] ? `-${now['section_name']}` : ''})` : '';
    const span = rows.length > 1 ? `${rows.length} years, ${rows[0]['year_name']} to ${rows[rows.length - 1]['year_name']}` : `${rows[0]['year_name']}`;
    const balance = tot('balance');
    const overdue = tot('overdue');
    const statusOf = (r: Record<string, unknown>) => (r2(r['balance']) <= 0 ? 'Paid in full' : r2(r['overdue']) > 0 ? `Overdue ${rupees(r2(r['overdue']))}` : 'Up to date');
    return reply(
      'student_fee',
      `${hit.first_name}${cls}, fees over ${span}: ${rupees(tot('net'))} in all, ${rupees(tot('paid'))} paid, ${balance > 0 ? `${rupees(balance)} still to pay${overdue ? ` (${rupees(overdue)} overdue)` : ''}.` : 'nothing left to pay. ✅'}`,
      {
        lines: receipts.length ? [`${plural(receipts.reduce((t, r) => t + Number(r.n), 0), 'payment')} in all · last on ${niceDate(receipts.map((r) => r.last).sort().reverse()[0])}`] : ['No payments yet'],
        table: table(
          ['Year', 'Class', 'Fees', 'Paid', 'Balance', 'Payments', 'Status'],
          rows.map((r) => [String(r['year_name']), r['class_name'] ? `${r['class_name']}${r['section_name'] ? `-${r['section_name']}` : ''}` : '—', rupees(r2(r['net'])), rupees(r2(r['paid'])), rupees(r2(r['balance'])), String(rc.get(Number(r['academic_year_id']))?.n ?? 0), statusOf(r)]),
          true,
          [2, 3, 4, 5],
        ),
        buttons: [
          ...rows.slice(-4).map((r) => ({ label: `${r['year_name']} details`, action: { intent: 'student_fee', slots: { student_id: hit.id, year_id: Number(r['academic_year_id']) } } })),
          ...(balance > 0 ? [{ label: 'Collect fee', link: '/fees', query: { student: hit.id }, style: 'primary' as const }] : []),
        ],
        context: { intent: 'student_fee', slots: { student_id: hit.id, all_years: true } },
      },
    );
  }

  const year = pick.year;
  const isCurrent = year.academic_year_id === pick.current.academic_year_id;
  const st = await feeCollectionService.getStudentFees(hit.id, { academic_year_id: year.academic_year_id }, headers, c.actor);
  const t = st.totals;
  const cls = st.class ? ` (${st.class})` : '';
  const context: ChatContext = { intent: 'student_fee', slots: { student_id: st.student.id, ...(isCurrent ? {} : { year_id: year.academic_year_id }) } };

  // ---- an earlier year: every due of that year, paid or not, and its payments
  if (!isCurrent) {
    const dues = st.dues.filter((d) => d.academic_year_id === year.academic_year_id && d.status !== 'Cancelled');
    const yearBalance = Math.round(dues.reduce((s, d) => s + d.balance, 0) * 100) / 100;
    const paidIn = st.receipts.filter((r) => r.status === 'Active' && r.payment_date >= year.start_date && r.payment_date <= year.end_date);
    if (!dues.length) return reply('student_fee', `No fees are recorded for ${st.student.first_name} in ${year.year_name}.`, { buttons: yearButtons(st.student.id, year.academic_year_id), context });
    return reply(
      'student_fee',
      `${st.student.first_name}${cls}, ${year.year_name}: ${rupees(t.net)} in fees, ${rupees(t.paid)} paid, ${yearBalance > 0 ? `${rupees(yearBalance)} still to pay.` : 'paid in full. ✅'}`,
      {
        lines: paidIn.length ? [`${plural(paidIn.length, 'payment')} in ${year.year_name}: ${paidIn.slice(0, 4).map((r) => `${rupees(r.total_amount)} on ${niceDate(r.payment_date)}`).join(' · ')}${paidIn.length > 4 ? ' …' : ''}`] : [],
        table: table(['Fee', 'Term', 'Due date', 'Amount', 'Paid', 'Balance', ''], dues.map((d) => [String(d.head_name), String(d.installment_name), niceDate(d.due_date), rupees(d.net_amount), rupees(d.paid_amount), rupees(d.balance), d.status === 'Paid' ? 'Paid' : d.overdue ? 'Overdue' : String(d.status)]), true, [3, 4, 5]),
        buttons: [...yearButtons(st.student.id, year.academic_year_id), { label: 'This year', action: { intent: 'student_fee', slots: { student_id: st.student.id, year_id: pick.current.academic_year_id } } }],
        context,
      },
    );
  }

  // ---- this year (plus anything still unpaid from earlier years)
  const open = st.dues.filter((d) => d.balance > 0 && d.status !== 'Cancelled');
  const lines = [
    `Paid ${rupees(t.paid)} of ${rupees(t.net)} this year${t.arrears ? ` · earlier years still due ${rupees(t.arrears)}` : ''}`,
    ...(t.late_fee_now ? [`Late fee now: ${rupees(t.late_fee_now)}`] : []),
    ...(t.next_due ? [`Next due date: ${niceDate(t.next_due)}`] : []),
    ...(st.receipts.length ? [`Last payment: ${rupees(st.receipts[0].total_amount)} on ${niceDate(st.receipts[0].payment_date)} (${st.receipts[0].receipt_no})`] : []),
  ];
  return reply('student_fee', t.balance > 0 ? `${st.student.first_name}${cls} has ${rupees(t.balance)} to pay${t.overdue ? `, ${rupees(t.overdue)} of it overdue` : ''}.` : `${st.student.first_name}${cls} has no fees to pay. ✅`, {
    lines,
    table: open.length ? table(['Fee', 'Term', 'Due date', 'Balance', ''], open.map((d) => [`${String(d.head_name)}${d.academic_year_id !== year.academic_year_id ? ` (${d.year_name})` : ''}`, String(d.installment_name), niceDate(d.due_date), rupees(d.balance), d.overdue ? 'Overdue' : '']), true, [3]) : undefined,
    buttons: [{ label: 'Collect fee', link: '/fees', query: { student: st.student.id }, style: 'primary' }, ...yearButtons(st.student.id, year.academic_year_id)],
    context,
  });
};

// --------------------------------------------------------- student intents

interface CountRow {
  class_id: number;
  class_name: string;
  section_name: string | null;
  gender: string;
  n: number;
}

const studentCount = async (c: Ctx): Promise<ChatReply> => {
  const { school } = needSchool(c);
  const year = await currentYear(c);
  const s = c.s;
  const rows = await sequelize.query<CountRow>(
    `SELECT t.class_id, c.class_name, c.class_order, sec.section_name, s.gender, COUNT(*) AS n
       FROM trn_student_class t
       JOIN mst_student s ON s.id = t.student_id
       JOIN mst_schl_classes c ON c.class_id = t.class_id
       LEFT JOIN mst_schl_class_sections sec ON sec.section_id = t.section_id
      WHERE t.school_id = :schoolId AND t.academic_year_id = :yearId AND t.status = 'Studying'
        AND (:classId = 0 OR t.class_id = :classId) AND (:sectionId = 0 OR t.section_id = :sectionId)
      GROUP BY t.class_id, c.class_name, c.class_order, sec.section_name, s.gender
      ORDER BY c.class_order, t.class_id, sec.section_name`,
    { replacements: { schoolId: school.school_id, yearId: year.academic_year_id, classId: s.class_id ?? 0, sectionId: s.section_id ?? 0 }, type: QueryTypes.SELECT },
  );
  const groups = new Map<string, { label: string; total: number; boys: number; girls: number }>();
  const bySection = !!s.class_id;
  for (const r of rows) {
    const label = bySection ? `${r.class_name}${r.section_name ? `-${r.section_name}` : ''}` : r.class_name;
    const g = groups.get(label) ?? { label, total: 0, boys: 0, girls: 0 };
    const n = Number(r.n);
    g.total += n;
    if (r.gender === 'Male') g.boys += n;
    if (r.gender === 'Female') g.girls += n;
    groups.set(label, g);
  }
  const all = [...groups.values()];
  const total = all.reduce((x, g) => x + g.total, 0);
  const boys = all.reduce((x, g) => x + g.boys, 0);
  const girls = all.reduce((x, g) => x + g.girls, 0);
  const where = s.class_id ? classLabel(c, s.class_id, s.section_id) : 'the school';
  if (total === 0) return reply('student_count', `No students are placed in ${where} for ${year.year_name} yet.`, { context: { intent: 'student_count', slots: s } });
  return reply('student_count', `${where === 'the school' ? 'The school' : where} has ${plural(total, 'student')} in ${year.year_name} (${boys} boys, ${girls} girls).`, {
    chart: all.length > 1 ? { title: `Students by ${bySection ? 'section' : 'class'}, ${year.year_name}`, unit: 'count', labels: all.map((g) => g.label), series: [{ name: year.year_name, values: all.map((g) => g.total) }] } : undefined,
    table: all.length > 1 ? table([bySection ? 'Section' : 'Class', 'Students', 'Boys', 'Girls'], all.map((g) => [g.label, String(g.total), String(g.boys), String(g.girls)]), true, [1, 2, 3]) : undefined,
    buttons: s.class_id ? [{ label: `List students of ${where}`, action: { intent: 'class_list', slots: s } }] : [{ label: 'Open class lists', link: '/class-lists' }],
    context: { intent: 'student_count', slots: s },
  });
};

/** This year's strength against last year's, per class (or per section of one class), with a chart. */
const studentCompare = async (c: Ctx): Promise<ChatReply> => {
  const { school } = needSchool(c);
  const current = await currentYear(c);
  const s = c.s;
  const previous = await MstAcademicYear.findOne({ where: { school_id: school.school_id, start_date: { [Op.lt]: current.start_date } }, order: [['start_date', 'DESC']] });
  const context: ChatContext = { intent: 'student_compare', slots: s };
  if (!previous) {
    return reply('student_compare', `Only one school year (${current.year_name}) is set up, so there is no earlier year to compare with yet.`, { buttons: [{ label: `Students in ${current.year_name}`, message: 'how many students' }], context });
  }
  // a year's strength: everyone placed that year who didn't leave (last year's promoted / detained students count)
  const rows = await sequelize.query<{ academic_year_id: number; label: string; ord: number; gender: string; n: number }>(
    `SELECT t.academic_year_id, ${s.class_id ? "CONCAT(c.class_name, IFNULL(CONCAT('-', sec.section_name), ''))" : 'c.class_name'} AS label,
            c.class_order AS ord, s.gender, COUNT(*) AS n
       FROM trn_student_class t
       JOIN mst_student s ON s.id = t.student_id
       JOIN mst_schl_classes c ON c.class_id = t.class_id
       LEFT JOIN mst_schl_class_sections sec ON sec.section_id = t.section_id
      WHERE t.school_id = :schoolId AND t.academic_year_id IN (:years) AND t.status <> 'Left'
        AND (:classId = 0 OR t.class_id = :classId) AND (:sectionId = 0 OR t.section_id = :sectionId)
      GROUP BY t.academic_year_id, label, c.class_order, s.gender
      ORDER BY c.class_order, label`,
    { replacements: { schoolId: school.school_id, years: [previous.academic_year_id, current.academic_year_id], classId: s.class_id ?? 0, sectionId: s.section_id ?? 0 }, type: QueryTypes.SELECT },
  );
  const labels: string[] = [];
  const count = new Map<string, number>();
  const gender = new Map<string, number>();
  for (const r of rows) {
    if (!labels.includes(r.label)) labels.push(r.label);
    count.set(`${r.academic_year_id}:${r.label}`, (count.get(`${r.academic_year_id}:${r.label}`) ?? 0) + Number(r.n));
    gender.set(`${r.academic_year_id}:${r.gender}`, (gender.get(`${r.academic_year_id}:${r.gender}`) ?? 0) + Number(r.n));
  }
  const of = (yearId: number, label: string) => count.get(`${yearId}:${label}`) ?? 0;
  const before = labels.map((l) => of(previous.academic_year_id, l));
  const now = labels.map((l) => of(current.academic_year_id, l));
  const a = before.reduce((x, y) => x + y, 0);
  const b = now.reduce((x, y) => x + y, 0);
  const where = s.class_id ? classLabel(c, s.class_id, s.section_id) : 'The school';
  if (a + b === 0) return reply('student_compare', `No students are placed in ${s.class_id ? where : 'any class'} in ${previous.year_name} or ${current.year_name}.`, { context });
  const diff = b - a;
  const pct = a ? `, ${diff >= 0 ? '+' : '−'}${Math.abs(Math.round((diff / a) * 1000) / 10)}%` : '';
  const text =
    diff === 0
      ? `${where} has ${plural(b, 'student')} in ${current.year_name}, the same as in ${previous.year_name}.`
      : `${where} has ${plural(b, 'student')} in ${current.year_name}, ${Math.abs(diff)} ${diff > 0 ? 'more' : 'fewer'} than in ${previous.year_name} (${a}${pct}).`;
  const changes = labels.map((l, i) => ({ l, d: now[i] - before[i] }));
  const up = [...changes].sort((x, y) => y.d - x.d)[0];
  const down = [...changes].sort((x, y) => x.d - y.d)[0];
  const g = (y: number, k: string) => gender.get(`${y}:${k}`) ?? 0;
  const lines = [
    `Boys ${g(previous.academic_year_id, 'Male')} → ${g(current.academic_year_id, 'Male')} · Girls ${g(previous.academic_year_id, 'Female')} → ${g(current.academic_year_id, 'Female')}`,
    ...(labels.length > 1 && up.d > 0 ? [`Biggest rise: class ${up.l} (+${up.d})`] : []),
    ...(labels.length > 1 && down.d < 0 ? [`Biggest drop: class ${down.l} (−${Math.abs(down.d)})`] : []),
    `Counts leave out students who left during the year.`,
  ];
  const sign = (d: number) => (d > 0 ? `+${d}` : d < 0 ? `−${Math.abs(d)}` : '0');
  return reply('student_compare', text, {
    lines,
    chart: { title: `Students by ${s.class_id ? 'section' : 'class'}: ${previous.year_name} vs ${current.year_name}`, unit: 'count', labels, series: [{ name: previous.year_name, values: before }, { name: current.year_name, values: now }] },
    table: table(['Class', previous.year_name, current.year_name, 'Change'], [...labels.map((l, i) => [l, String(before[i]), String(now[i]), sign(now[i] - before[i])]), ['Total', String(a), String(b), sign(diff)]], true, [1, 2, 3]),
    buttons: [{ label: `Students in ${current.year_name}`, message: 'class wise strength' }],
    context,
  });
};

const classList = async (c: Ctx): Promise<ChatReply> => {
  const { school } = needSchool(c);
  if (c.p.nameWords.length && !c.s.class_id) return findStudent(c);
  if (!c.s.class_id) askClass(c, 'class_list', 'Which class?', true);
  const year = await currentYear(c);
  const s = c.s;
  const rows = await sequelize.query<Record<string, unknown>>(
    `SELECT t.roll_no, s.first_name, s.st_registration_no, s.gender, sec.section_name
       FROM trn_student_class t
       JOIN mst_student s ON s.id = t.student_id
       LEFT JOIN mst_schl_class_sections sec ON sec.section_id = t.section_id
      WHERE t.school_id = :schoolId AND t.academic_year_id = :yearId AND t.status = 'Studying' AND t.class_id = :classId
        AND (:sectionId = 0 OR t.section_id = :sectionId)
      ORDER BY sec.section_name, t.roll_no IS NULL, t.roll_no, s.first_name`,
    { replacements: { schoolId: school.school_id, yearId: year.academic_year_id, classId: s.class_id, sectionId: s.section_id ?? 0 }, type: QueryTypes.SELECT },
  );
  const label = classLabel(c, s.class_id, s.section_id);
  const multiSection = !s.section_id && new Set(rows.map((r) => r['section_name'])).size > 1;
  const context: ChatContext = { intent: 'class_list', slots: s };
  if (rows.length === 0) return reply('class_list', `No students are placed in ${label} yet.`, { context });
  return reply('class_list', `${label} has ${plural(rows.length, 'student')}.`, {
    table: table(
      ['Roll', 'Name', 'Reg. no', ...(multiSection ? ['Section'] : []), 'Gender'],
      rows.map((r) => [String(r['roll_no'] ?? '—'), String(r['first_name']), String(r['st_registration_no']), ...(multiSection ? [String(r['section_name'] ?? '—')] : []), String(r['gender'])]),
      s.all,
    ),
    buttons: [...(rows.length > PAGE && !s.all ? [{ label: `Show all ${rows.length}`, action: { intent: 'class_list', slots: { ...s, all: true } } }] : []), { label: 'Open class lists', link: '/class-lists' }],
    context,
  });
};

const findStudent = async (c: Ctx): Promise<ChatReply> => {
  const hits = await findStudents(c, c.p.nameWords);
  if (hits.length === 0) return reply('find_student', `I couldn't find anyone named "${c.p.nameWords.join(' ')}".`);
  const contacts = CASHIERS.includes(c.role);
  const buttons: ChatButton[] = [];
  if (hits.length === 1 && contacts) buttons.push({ label: 'Fee details', action: { intent: 'student_fee', slots: { student_id: hits[0].id } } });
  return reply('find_student', hits.length === 1 ? `Found ${hits[0].first_name}.` : `Found ${hits.length > 20 ? 'more than 20' : hits.length} students.`, {
    table: table(
      ['Name', 'Reg. no', 'Class', 'Roll', 'Status', ...(contacts ? ['Parent', 'Phone'] : [])],
      hits.map((h) => [h.first_name, h.st_registration_no, h.class_label ?? '—', String(h.roll_no ?? '—'), h.status, ...(contacts ? [h.father_name ?? '', h.phone ?? ''] : [])]),
      true,
    ),
    buttons,
    context: hits.length === 1 ? { intent: 'find_student', slots: { student_id: hits[0].id } } : null,
  });
};

// ------------------------------------------------------------ staff intents

const staffList = async (c: Ctx): Promise<ChatReply> => {
  const { school } = needSchool(c);
  const rows = await sequelize.query<Record<string, unknown>>(
    `SELECT st.first_name, st.last_name, st.employee_no, st.phone_no, r.role_name, tr.teacher_role_name
       FROM mst_staff st
       JOIN mst_users u ON u.id = st.user_id
       JOIN mst_roles r ON r.role_id = u.role_id
       LEFT JOIN mst_teacher_roles tr ON tr.teacher_role_id = st.teacher_role_id
      WHERE st.school_id = :schoolId AND st.status = 'Active'
      ORDER BY FIELD(r.role_name, 'principal', 'admin', 'classTeacher', 'teacher'), st.first_name`,
    { replacements: { schoolId: school.school_id }, type: QueryTypes.SELECT },
  );
  const roleText: Record<string, string> = { principal: 'Principal', admin: 'Admin', classTeacher: 'Class teacher', teacher: 'Teacher', accountant: 'Accountant' };
  const byRole = new Map<string, number>();
  for (const r of rows) byRole.set(roleText[String(r['role_name'])] ?? String(r['role_name']), (byRole.get(roleText[String(r['role_name'])] ?? String(r['role_name'])) ?? 0) + 1);
  if (rows.length === 0) return reply('staff_list', 'No staff have been added yet.', { buttons: [{ label: 'Open staff', link: '/staff' }] });
  return reply('staff_list', `The school has ${plural(rows.length, 'active staff member')}: ${[...byRole.entries()].map(([k, v]) => `${v} ${k.toLowerCase()}${v === 1 ? '' : 's'}`).join(', ')}.`, {
    table: table(
      ['Name', 'Emp. no', 'Role', 'Designation', 'Phone'],
      rows.map((r) => [`${r['first_name']}${r['last_name'] ? ` ${r['last_name']}` : ''}`, String(r['employee_no']), roleText[String(r['role_name'])] ?? String(r['role_name']), String(r['teacher_role_name'] ?? '—'), String(r['phone_no'] ?? '')]),
      c.s.all,
    ),
    buttons: [...(rows.length > PAGE && !c.s.all ? [{ label: `Show all ${rows.length}`, action: { intent: 'staff_list', slots: { all: true } } }] : []), { label: 'Open staff', link: '/staff' }],
    context: { intent: 'staff_list', slots: c.s },
  });
};

type WeekDay = { day_of_week: number; day_name: string; periods: { label: string; start_time: string; end_time: string; class: string; subject_name: string | null; room: string | null; draft?: boolean }[] };

/** One day (or the week) of a teacher's periods. */
const teacherDayReply = (intent: string, who: string, days: WeekDay[], perWeek: number, c: Ctx, slots: ChatSlots): ChatReply => {
  const s = c.s;
  const context: ChatContext = { intent, slots };
  if (s.week) {
    const rows = days.flatMap((d) => d.periods.map((p) => [d.day_name.slice(0, 3), `${p.start_time}-${p.end_time}`, p.label, p.class, p.subject_name ?? '', p.room ?? '']));
    return reply(intent, `${who} ${plural(perWeek, 'period')} a week.`, { table: table(['Day', 'Time', 'Period', 'Class', 'Subject', 'Room'], rows, true), context });
  }
  const day = s.day ?? dowOf(todayIso());
  const d = days.find((x) => x.day_of_week === day);
  const when = dayPhrase(s, day);
  if (!d) return reply(intent, `There is no school ${when}.`, { context });
  let periods = d.periods;
  if (s.next && day === dowOf(todayIso())) {
    const now = nowMinutes();
    const current = periods.find((p) => minutes(p.start_time) <= now && now < minutes(p.end_time));
    const next = periods.find((p) => minutes(p.start_time) > now);
    const fmt = (p: (typeof periods)[number]) => `${p.label} (${p.start_time}-${p.end_time}): ${p.subject_name ?? ''} in ${p.class}${p.room ? `, ${p.room}` : ''}`;
    const text = [current ? `Now: ${fmt(current)}.` : null, next ? `Next: ${fmt(next)}.` : 'No more periods today.'].filter(Boolean).join(' ');
    return reply(intent, text, { context });
  }
  if (periods.length === 0) return reply(intent, `${who === 'You have' ? 'You have' : who} no periods ${when}.`, { context, buttons: [{ label: 'Whole week', action: { intent, slots: { ...slots, week: true } } }] });
  periods = [...periods];
  return reply(intent, `${who} ${plural(periods.length, 'period')} ${when}.`, {
    table: table(['Time', 'Period', 'Class', 'Subject', 'Room'], periods.map((p) => [`${p.start_time}-${p.end_time}`, p.label, p.class + (p.draft ? ' (draft)' : ''), p.subject_name ?? '', p.room ?? '']), true),
    buttons: [
      ...(when !== 'tomorrow' ? [{ label: 'Tomorrow', action: { intent, slots: { ...slots, day: dowOf(todayIso()) === 7 ? 1 : dowOf(todayIso()) + 1, day_label: 'tomorrow' } } }] : []),
      { label: 'Whole week', action: { intent, slots: { ...slots, week: true } } },
    ],
    context,
  });
};

const myPeriods = async (c: Ctx): Promise<ChatReply> => {
  if (c.p.nameWords.length && !c.p.words.has('me')) {
    const t = await teacherTimetable(c, true);
    if (t) return t;
  }
  if (c.s.class_id) return classTimetable(c);
  const mine = await timetableService.getMyTimetable(c.actor).catch(() => null);
  if (!mine) return reply('my_periods', 'Your login has no staff record, so you have no periods. Ask about a class ("timetable of 5-A") or a teacher ("Anitha\'s periods today").');
  return teacherDayReply('my_periods', 'You have', mine.days as WeekDay[], mine.periods_per_week, c, { ...c.s, week: false });
};

const teacherTimetable = async (c: Ctx, quiet = false): Promise<ChatReply | null> => {
  const { headers } = needSchool(c);
  let staffId = c.p.nameWords.length ? undefined : c.s.staff_id;
  if (!staffId) {
    const hits = await findStaff(c, c.p.nameWords);
    if (hits.length === 0) {
      if (quiet) return null;
      return reply('teacher_timetable', `I couldn't find a teacher named "${c.p.nameWords.join(' ')}".`);
    }
    if (hits.length > 1) {
      return reply('teacher_timetable', 'Which teacher?', { buttons: hits.slice(0, 12).map((h) => ({ label: `${staffLabel(h)} · ${h.employee_no}`, action: { intent: 'teacher_timetable', slots: { ...c.s, staff_id: h.staff_id } } })) });
    }
    staffId = hits[0].staff_id;
  }
  const t = await timetableService.getTeacherTimetable({ staff_id: staffId }, headers, c.actor);
  return teacherDayReply('teacher_timetable', `${t.staff.name} has`, t.days as WeekDay[], t.periods_per_week, c, { ...c.s, staff_id: staffId, week: false });
};

const classTimetable = async (c: Ctx): Promise<ChatReply> => {
  const { headers } = needSchool(c);
  const s = c.s;
  if (!s.class_id) askClass(c, 'class_timetable', 'Timetable of which class?', true);
  const cls = c.classes.find((x) => x.class_id === s.class_id);
  if (cls && cls.sections.length && !s.section_id) {
    throw new ChatStop(reply('class_timetable', `Which section of ${cls.class_name}?`, { buttons: cls.sections.map((sec) => ({ label: `${cls.class_name}-${sec.section_name}`, action: { intent: 'class_timetable', slots: { ...s, section_id: sec.section_id } } })) }));
  }
  const g = await timetableService.getTimetable({ class_id: s.class_id as number, section_id: s.section_id ?? undefined }, headers, c.actor);
  const context: ChatContext = { intent: 'class_timetable', slots: { ...s, week: false } };
  const name = /^\d/.test(g.label) ? `Class ${g.label}` : g.label;
  if (!g.timetable) return reply('class_timetable', `${name} has no timetable yet.`, { buttons: [{ label: 'Open timetable', link: '/timetable' }], context });
  const draft = g.timetable.status === 'Draft' ? ' (draft, not published yet)' : '';
  const cell = (day: number, slotId: number | undefined) => g.entries.find((e) => e.day_of_week === day && e.slot_id === slotId);
  if (s.week) {
    const rows = g.rows.map((r) => [
      r.slot_type === 'Period' ? r.label : r.label ?? r.slot_type,
      ...g.days.map((d) => {
        const slot = r.slots[d.day_of_week];
        if (!slot) return '';
        if (r.slot_type !== 'Period') return '·';
        const e = cell(d.day_of_week, slot.slot_id);
        return e ? (e.subject_code ?? e.subject_name ?? '') : '—';
      }),
    ]);
    return reply('class_timetable', `Weekly timetable of ${name}${draft}.`, { table: table(['', ...g.days.map((d) => d.day_name.slice(0, 3))], rows, true), buttons: [{ label: 'Open timetable', link: '/timetable' }], context });
  }
  const day = s.day ?? dowOf(todayIso());
  const d = g.days.find((x) => x.day_of_week === day);
  const when = dayPhrase(s, day);
  if (!d) return reply('class_timetable', `There is no school for ${name} ${when}.`, { context });
  const rows = d.slots.map((slot) => {
    if (slot.slot_type !== 'Period') return [`${slot.start_time}-${slot.end_time}`, slot.label ?? slot.slot_type, '', ''];
    const e = cell(day, slot.slot_id);
    return [`${slot.start_time}-${slot.end_time}`, slot.label ?? '', e?.subject_name ?? '—', e?.staff_name ?? ''];
  });
  return reply('class_timetable', `${name} ${when}${draft}:`, {
    table: table(['Time', 'Period', 'Subject', 'Teacher'], rows, true),
    buttons: [{ label: 'Whole week', action: { intent: 'class_timetable', slots: { ...s, week: true } } }, { label: 'Open timetable', link: '/timetable' }],
    context,
  });
};

// ------------------------------------------------------------- timings

/** "09:05" -> "9:05 AM". */
const clock = (t: string) => {
  const [h, m] = t.split(':').map(Number);
  return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
};
const dayRange = (days: ClassDay[]) => {
  const short = (d: number) => DAY[d].slice(0, 3);
  const runs: string[] = [];
  for (let i = 0; i < days.length; i += 1) {
    let j = i;
    while (j + 1 < days.length && days[j + 1].day_of_week === days[j].day_of_week + 1) j += 1;
    runs.push(j - i >= 2 ? `${short(days[i].day_of_week)}–${short(days[j].day_of_week)}` : days.slice(i, j + 1).map((d) => short(d.day_of_week)).join(', '));
    i = j;
  }
  return runs.join(', ');
};
const slotName = (s: ClassDay['slots'][number]) => s.label ?? (s.slot_type === 'Period' ? `Period ${s.period_no ?? ''}`.trim() : s.slot_type);

/**
 * "What is the time of class 4", "when does school start", "lunch break time": the class's (or the school's) day,
 * from the bell schedules of the current year. Families get their child's class.
 */
const classTimings = async (c: Ctx): Promise<ChatReply> => {
  needSchool(c);
  let classId = c.s.class_id ?? null;
  let label = 'School hours';
  let kidSlots: ChatSlots = {};
  if (FAMILY.includes(c.role)) {
    const kid = await pickChild(c, 'class_timings');
    if (!kid.class) return reply('class_timings', `${kid.first_name} is not placed in a class this year.`);
    classId = kid.class.class_id;
    label = `${kid.first_name}'s class (${kid.class.class_name})`;
    kidSlots = { student_id: kid.id };
  } else if (classId) {
    const name = c.classes.find((x) => x.class_id === classId)?.class_name ?? '';
    label = /^\d/.test(name) ? `Class ${name}` : name;
  }
  const s: ChatSlots = { ...c.s, ...kidSlots, class_id: FAMILY.includes(c.role) ? undefined : classId, section_id: null };
  const context: ChatContext = { intent: 'class_timings', slots: s };
  const year = await currentYear(c);
  const plan = await loadDayPlan(year.academic_year_id);
  const days = classDays(plan, classId ?? 0);
  if (plan.schedules.size === 0 || days.length === 0) {
    return reply('class_timings', 'School timings are not set up yet for this year.', { buttons: STAFF.includes(c.role) ? [{ label: 'Open timings', link: '/timetable' }] : [], context });
  }

  // the week in one line: "Mon–Fri 9:00 AM – 3:30 PM · Sat 9:00 AM – 12:30 PM"
  const groups = new Map<number, ClassDay[]>();
  for (const d of days) groups.set(d.schedule_id, [...(groups.get(d.schedule_id) ?? []), d]);
  const week = [...groups.values()].map((g) => {
    const sl = g[0].slots;
    return `${dayRange(g)}: ${clock(sl[0].start_time)} – ${clock(sl[sl.length - 1].end_time)}`;
  });

  // one day in detail: the day asked, else today, else the next school day
  const today = dowOf(todayIso());
  let day = c.s.day ?? today;
  let d = days.find((x) => x.day_of_week === day);
  let when = dayPhrase(c.s, day);
  if (!d && !c.s.day) {
    d = days.find((x) => x.day_of_week > today) ?? days[0];
    day = d.day_of_week;
    when = `on ${DAY[day]} (no school today)`;
  }
  if (!d) {
    return reply('class_timings', `There is no school ${when}. ${label} timings: ${week.join(' · ')}.`, { context });
  }
  const breaksOf = (sl: ClassDay['slots']) => sl.filter((x) => x.slot_type === 'Break' || x.slot_type === 'Lunch').map((x) => `${slotName(x)} ${clock(x.start_time)}–${clock(x.end_time)}`).join(', ') || 'none';
  // breaks of every day pattern when they differ (asked on a half day, "lunch" still finds the full days' lunch)
  const breakLine = groups.size > 1
    ? `Breaks: ${[...groups.values()].map((g) => `${dayRange(g)}: ${breaksOf(g[0].slots)}`).join(' · ')}.`
    : breaksOf(d.slots) !== 'none' ? `Breaks: ${breaksOf(d.slots)}.` : '';
  const askedBreaks = /\b(lunch|break|breaks|recess|interval|snack)\b/.test(c.p.text);
  const periods = d.slots.filter((x) => x.slot_type === 'Period').length;
  const text = [
    askedBreaks ? breakLine : '',
    `${label} ${when}: ${clock(d.slots[0].start_time)} to ${clock(d.slots[d.slots.length - 1].end_time)}, ${periods} period${periods === 1 ? '' : 's'}.`,
    askedBreaks ? '' : breakLine,
    groups.size > 1 || days.length > 1 ? `Week: ${week.join(' · ')}.` : '',
    !classId && !FAMILY.includes(c.role) && plan.classDays.size ? 'Some classes have their own timings: ask "timings of class 4".' : '',
  ].filter(Boolean).join('\n');
  const buttons: ChatButton[] = [];
  if (FAMILY.includes(c.role)) buttons.push({ label: 'Timetable', action: { intent: 'my_timetable', slots: { ...kidSlots, day, day_label: c.s.day_label } } });
  else if (classId) buttons.push({ label: `Timetable of ${label}`, action: { intent: 'class_timetable', slots: { class_id: classId, section_id: null, day, day_label: c.s.day_label } } });
  return reply('class_timings', text, {
    table: table(['Time', ''], d.slots.map((x) => [`${clock(x.start_time)} – ${clock(x.end_time)}`, slotName(x)]), true),
    buttons,
    context,
  });
};

const freeTeachers = async (c: Ctx): Promise<ChatReply> => {
  const { headers } = needSchool(c);
  const year = await currentYear(c);
  const s = c.s;
  const day = s.day ?? dowOf(todayIso());
  const plan = await loadDayPlan(year.academic_year_id);
  const scheduleId = plan.schoolDays.get(day);
  const schedule = scheduleId ? plan.schedules.get(scheduleId) : undefined;
  const when = dayPhrase(s, day);
  if (!schedule) return reply('free_teachers', plan.schedules.size ? `There is no school ${when}.` : 'School timings are not set up yet (Timetable → Timings).');
  const periods = schedule.slots.filter((x) => x.slot_type === 'Period');
  let slot = s.period ? periods.find((x) => x.period_no === s.period) : undefined;
  if (!slot && !s.period && (c.p.words.has('now') || s.next) && day === dowOf(todayIso())) {
    const now = nowMinutes();
    slot = periods.find((x) => minutes(x.start_time) <= now && now < minutes(x.end_time)) ?? periods.find((x) => minutes(x.start_time) > now);
  }
  if (!slot) {
    return reply('free_teachers', s.period ? `There is no period ${s.period} ${when}. Which period?` : `Free in which period ${when}?`, {
      buttons: periods.map((x) => ({ label: `${x.label ?? `Period ${x.period_no}`} (${x.start_time})`, action: { intent: 'free_teachers', slots: { ...s, day, period: x.period_no ?? undefined } } })),
    });
  }
  const r = await timetableService.getFreeTeachers({ day_of_week: day, slot_id: slot.slot_id }, headers, c.actor);
  const what = `${slot.label ?? `Period ${slot.period_no}`} (${r.time}) ${when}`;
  return reply('free_teachers', r.free.length ? `${plural(r.free.length, 'teacher is', 'teachers are')} free in ${what}.` : `No teacher is free in ${what}.`, {
    table: r.free.length ? table(['Teacher', 'Emp. no', 'Periods that day'], r.free.map((f) => [String(f.name), String(f.employee_no), String(f.periods_that_day)]), s.all, [2]) : undefined,
    buttons: r.free.length > PAGE && !s.all ? [{ label: `Show all ${r.free.length}`, action: { intent: 'free_teachers', slots: { ...s, day, period: slot.period_no ?? undefined, all: true } } }] : [],
    context: { intent: 'free_teachers', slots: { ...s, day, period: slot.period_no ?? undefined } },
  });
};

const timetableStatus = async (c: Ctx): Promise<ChatReply> => {
  const { headers } = needSchool(c);
  const r = await timetableService.getTimetables({}, headers, c.actor);
  if (!r.schedules_set_up) return reply('timetable_status', 'School timings are not set up yet. Start with Timetable → Timings.', { buttons: [{ label: 'Open timetable', link: '/timetable' }] });
  const published = r.timetables.filter((t) => t.timetable?.status === 'Published');
  const pending = r.timetables.filter((t) => t.timetable?.status !== 'Published');
  const noTeacher = r.timetables.reduce((x, t) => x + t.without_teacher, 0);
  const text = `${published.length} of ${r.timetables.length} class timetables are published for ${r.academic_year.year_name}.${noTeacher ? ` ${plural(noTeacher, 'period has', 'periods have')} no teacher.` : ''}`;
  return reply('timetable_status', text, {
    table: pending.length ? table(['Class', 'Status', 'Filled', 'No teacher'], pending.map((t) => [t.label, t.timetable ? t.timetable.status : 'Not started', `${t.filled}/${t.periods_in_week}`, String(t.without_teacher)]), true, [2, 3]) : undefined,
    buttons: [{ label: 'Open timetable', link: '/timetable' }],
  });
};

// ------------------------------------------------------------- exam intents

const exams = async (c: Ctx): Promise<ChatReply> => {
  const { headers } = needSchool(c);
  const r = await examService.getExams({ class_id: c.s.class_id ?? undefined }, headers, c.actor);
  const list = r.exams.filter((e) => e.status !== 'Cancelled');
  if (list.length === 0) return reply('exams', `No exams are set up for ${r.academic_year.year_name}${c.s.class_id ? ` for ${classLabel(c, c.s.class_id)}` : ''}.`, { buttons: [{ label: 'Open exams', link: '/exams' }] });
  const next = list.filter((e) => e.state === 'Upcoming' || e.state === 'Ongoing').sort((a, b) => a.start_date.localeCompare(b.start_date))[0];
  const text = next ? `${next.state === 'Ongoing' ? 'Going on now' : 'Next exam'}: ${next.exam_name} (${niceDate(next.start_date)} to ${niceDate(next.end_date)}).` : `${plural(list.length, 'exam')} this year, none coming up.`;
  return reply('exams', text, {
    table: table(['Exam', 'Type', 'Dates', 'Status', 'Results'], list.map((e) => [e.exam_name, e.exam_type, `${niceDate(e.start_date)} – ${niceDate(e.end_date)}`, String(e.state), String(e.results_status)]), true),
    buttons: [{ label: 'Open exams', link: '/exams' }],
    context: { intent: 'exams', slots: c.s },
  });
};

// ---------------------------------------------------------- marks (staff)

/** This year's exams whose results are worked out (locked or published), newest first; only those of a class if given. */
const resultExams = async (c: Ctx, classId?: number | null) => {
  const year = await currentYear(c);
  return TrnExam.findAll({
    where: { school_id: year.school_id, academic_year_id: year.academic_year_id, status: 'Published', results_status: ['Locked', 'Published'] },
    include: classId ? [{ model: TrnExamClass, as: 'examClasses', where: { class_id: classId }, attributes: [] }] : [],
    order: [['end_date', 'DESC'], ['exam_id', 'DESC']],
  });
};

/** An exam named in the message ("quarterly marks of aarav"): its words are taken out of the name words. */
const examNamed = async (c: Ctx): Promise<number | undefined> => {
  const year = await currentYear(c);
  const all = await TrnExam.findAll({ where: { school_id: year.school_id, academic_year_id: year.academic_year_id }, attributes: ['exam_id', 'exam_name'], order: [['end_date', 'DESC']] });
  const flat = (t: string) => ` ${t.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()} `;
  const text = flat(c.p.text);
  // the whole name first ("unit test 1" is not "unit test 2"), longest names first
  const whole = [...all].sort((a, b) => b.exam_name.length - a.exam_name.length).find((e) => text.includes(flat(e.exam_name)));
  if (whole) {
    const words = flat(whole.exam_name).trim().split(' ');
    c.p.nameWords = c.p.nameWords.filter((w) => !words.includes(w.toLowerCase()));
    return whole.exam_id;
  }
  if (!c.p.nameWords.length) return undefined;
  for (const e of all) {
    const words = e.exam_name.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2 && !/^\d+$/.test(w));
    const used = c.p.nameWords.filter((w) => words.includes(w.toLowerCase()));
    if (used.length) {
      c.p.nameWords = c.p.nameWords.filter((w) => !used.includes(w));
      return e.exam_id;
    }
  }
  return undefined;
};

/** Buttons to see another exam with the same filters. */
const otherExamButtons = (intent: string, slots: ChatSlots, exams: { exam_id: number; exam_name: string }[], current: number): ChatButton[] =>
  exams.filter((e) => e.exam_id !== current).slice(0, 4).map((e) => ({ label: e.exam_name, action: { intent, slots: { ...slots, exam_id: e.exam_id } } }));

/** Staff: one student's marks (report card of the latest exam, or the exam named). */
const studentResults = async (c: Ctx): Promise<ChatReply> => {
  const { headers } = needSchool(c);
  const examId = (await examNamed(c)) ?? c.s.exam_id;
  if (!c.p.nameWords.length && !c.s.student_id && c.s.class_id) return classResults({ ...c, s: { ...c.s, exam_id: examId } });
  const hit = await pickStudent(c, 'student_results');
  if (!hit) {
    if (c.p.nameWords.length) return reply('student_results', `I couldn't find a student named "${c.p.nameWords.join(' ')}". Try the first name or the registration number.`);
    return reply('student_results', 'Which student? Type the name or registration number, for example "marks of Ravi". For a whole class, ask "results of 5-A".', { context: { intent: 'student_results', slots: {} } });
  }
  const card = await resultsService.getReportCard(hit.id, {}, headers, c.actor);
  const cls = card.class ? ` (${card.class.class_name}${card.class.section_name ? `-${card.class.section_name}` : ''})` : '';
  const name = `${card.student.first_name}${cls}`;
  const slots: ChatSlots = { student_id: hit.id };
  if (!card.exams.length) {
    return reply('student_results', `No results for ${name} yet in ${card.academic_year.year_name}. Marks show here once the exam's results are locked.`, {
      buttons: [{ label: 'Open marks entry', link: '/marks' }],
      context: { intent: 'student_results', slots },
    });
  }
  const byDate = [...card.exams].sort((a, b) => String(b.end_date).localeCompare(String(a.end_date)));
  const exam = byDate.find((e) => e.exam_id === examId) ?? byDate[0];
  // section rank only when the class has sections
  const ranks = [card.class?.section_name && exam.rank_section ? `${exam.rank_section} in section` : '', exam.rank_class ? `${exam.rank_class} in class` : ''].filter(Boolean);
  const rank = ranks.length ? `rank ${ranks.join(', ')}` : '';
  const lines = [
    ...(exam.results_status === 'Locked' ? ['Not yet published to parents.'] : []),
    ...(exam.failed_subjects ? [`Failed: ${exam.failed_subjects}`] : []),
    ...(byDate.length > 1 ? [`All exams: ${[...byDate].reverse().map((e) => `${e.exam_name} ${e.percentage}%`).join(' · ')}`] : []),
  ];
  return reply('student_results', `${name} in ${exam.exam_name}: ${exam.total_obtained}/${exam.total_max} (${exam.percentage}%), grade ${exam.grade ?? '—'}, ${exam.result}${rank ? `, ${rank}` : ''}.`, {
    lines: lines.length ? lines : undefined,
    table: table(
      ['Subject', 'Marks', 'Grade', ''],
      exam.subjects.map((x) => [String(x.subject_name), x.attendance === 'Present' ? `${x.marks_obtained}/${x.max_marks}` : String(x.attendance), String(x.grade ?? '—'), x.passed === false ? 'Fail' : '']),
      true,
    ),
    buttons: [...otherExamButtons('student_results', slots, byDate, exam.exam_id), { label: 'Open results', link: '/results' }],
    context: { intent: 'student_results', slots: { ...slots, exam_id: exam.exam_id } },
  });
};

/** Staff: a class's (or section's) results for the latest exam with results, or the exam named. */
const classResults = async (c: Ctx): Promise<ChatReply> => {
  const { headers } = needSchool(c);
  const examId = (await examNamed(c)) ?? c.s.exam_id;
  if (c.p.nameWords.length) return studentResults({ ...c, s: { ...c.s, exam_id: examId } });
  if (!c.s.class_id) askClass(c, 'class_results', 'Results of which class?', true);
  const label = classLabel(c, c.s.class_id, c.s.section_id);
  const where = /^\d/.test(label) ? `class ${label}` : label;
  const exams = await resultExams(c, c.s.class_id);
  if (!exams.length) {
    return reply('class_results', `No exam results are ready for ${where} yet. Results show here once marks are submitted and the results are locked.`, {
      buttons: [{ label: 'Open marks entry', link: '/marks' }],
      context: { intent: 'class_results', slots: c.s },
    });
  }
  const exam = exams.find((e) => e.exam_id === examId) ?? exams[0];
  const r = await resultsService.getExamResults({ exam_id: exam.exam_id, class_id: c.s.class_id as number, section_id: c.s.section_id ?? undefined }, headers, c.actor);
  const sm = r.summary;
  const slots: ChatSlots = { class_id: c.s.class_id, section_id: c.s.section_id ?? null };
  if (!sm.students) return reply('class_results', `No results for ${where} in ${exam.exam_name}.`, { context: { intent: 'class_results', slots } });
  const rankOf = (s: (typeof r.students)[number]) => (r.section ? s.rank_section : s.rank_class);
  const failed = r.students.filter((s) => s.result === 'Fail');
  const bySection = !r.section && r.students.some((s) => s.section_name);
  const lines = [
    ...(exam.results_status === 'Locked' ? ['Not yet published to parents.'] : []),
    ...(failed.length ? [`Failed: ${failed.slice(0, 10).map((s) => s.first_name).join(', ')}${failed.length > 10 ? ` and ${failed.length - 10} more` : ''}`] : []),
    ...(sm.withheld ? [`Withheld: ${sm.withheld}`] : []),
  ];
  return reply('class_results', `${exam.exam_name} results of ${where}: ${sm.passed} of ${plural(sm.students, 'student')} passed. Average ${sm.average_percentage ?? '—'}%, highest ${sm.highest_percentage ?? '—'}%.`, {
    lines: lines.length ? lines : undefined,
    table: table(
      ['Rank', 'Student', ...(bySection ? ['Section'] : []), 'Total', '%', 'Grade', 'Result'],
      r.students.map((s) => [String(rankOf(s) ?? '—'), String(s.first_name), ...(bySection ? [String(s.section_name ?? '')] : []), `${s.total_obtained}/${s.total_max}`, String(s.percentage), String(s.grade ?? '—'), String(s.result)]),
      c.s.all,
      [3],
    ),
    buttons: [...otherExamButtons('class_results', slots, exams, exam.exam_id), { label: 'Open results', link: '/results' }],
    context: { intent: 'class_results', slots: { ...slots, exam_id: exam.exam_id } },
  });
};

// ------------------------------------------------------------ class teacher

const classTeacher = async (c: Ctx): Promise<ChatReply> => {
  const { school } = needSchool(c);
  let classId = c.s.class_id ?? null;
  let sectionId = c.s.section_id ?? null;
  let who = '';
  if (FAMILY.includes(c.role)) {
    const kid = await pickChild(c, 'class_teacher');
    if (!kid.class) return reply('class_teacher', `${kid.first_name} is not placed in a class this year.`);
    classId = kid.class.class_id;
    sectionId = kid.class.section_id;
    who = `${kid.first_name}'s class (${kid.class.class_name})`;
  } else if (!classId) askClass(c, 'class_teacher', 'Class teacher of which class?', true);
  const raw = classLabel(c, classId, sectionId);
  const label = raw ? (/^\d/.test(raw) ? `class ${raw}` : raw) : who;
  // this year's register: one teacher per section (or per class without sections); a whole class lists each section's
  const year = await currentYear(c);
  const rows = await TrnClassTeacher.findAll({
    where: { school_id: school.school_id, academic_year_id: year.academic_year_id, class_id: classId as number, ...(sectionId ? { section_id: sectionId } : {}) },
    include: [{ model: MstStaff, as: 'staff', attributes: ['first_name', 'last_name', 'status'] }],
  });
  const match = rows.filter((r) => r.staff && r.staff.status === 'Active');
  if (match.length === 0) return reply('class_teacher', `No class teacher is set for ${label} yet.`, { context: { intent: 'class_teacher', slots: c.s } });
  const text = match.length === 1 || sectionId
    ? `The class teacher of ${who || label} is ${staffLabel(match[0].staff as MstStaff)}.`
    : `Class teachers of ${label}: ${match.map((r) => `${classLabel(c, r.class_id, r.section_id)}: ${staffLabel(r.staff as MstStaff)}`).join(' · ')}.`;
  return reply('class_teacher', text, { context: { intent: 'class_teacher', slots: c.s } });
};

// ------------------------------------------------------------ family intents

const myFees = async (c: Ctx): Promise<ChatReply> => {
  const kid = await pickChild(c, 'my_fees');
  const st = await feeCollectionService.getMyFees({ student_id: kid.id }, c.actor);
  const t = st.totals;
  const open = st.dues.filter((d) => d.balance > 0 && d.status !== 'Cancelled');
  const slots = { student_id: kid.id };
  return reply('my_fees', t.balance > 0 ? `${kid.first_name} has ${rupees(t.balance)} of fees to pay${t.overdue ? `, ${rupees(t.overdue)} of it overdue` : ''}.` : `${kid.first_name} has no fees to pay right now. ✅`, {
    lines: [
      `Paid ${rupees(t.paid)} of ${rupees(t.net)} for ${st.academic_year.year_name}`,
      ...(t.late_fee_now ? [`Late fee now: ${rupees(t.late_fee_now)}`] : []),
      ...(t.next_due ? [`Next due date: ${niceDate(t.next_due)}`] : []),
    ],
    table: open.length ? table(['Fee', 'Term', 'Due date', 'Balance', ''], open.map((d) => [String(d.head_name), String(d.installment_name), niceDate(d.due_date), rupees(d.balance), d.overdue ? 'Overdue' : '']), true, [3]) : undefined,
    buttons: [{ label: 'Payment history', action: { intent: 'my_receipts', slots } }, { label: 'Open my fees', link: '/my-fees' }],
    context: { intent: 'my_fees', slots },
  });
};

const myReceipts = async (c: Ctx): Promise<ChatReply> => {
  const kid = await pickChild(c, 'my_receipts');
  const st = await feeCollectionService.getMyFees({ student_id: kid.id }, c.actor);
  const list = st.receipts.filter((r) => r.status === 'Active');
  if (list.length === 0) return reply('my_receipts', `No payments are recorded for ${kid.first_name} yet.`, { context: { intent: 'my_receipts', slots: { student_id: kid.id } } });
  return reply('my_receipts', `${plural(list.length, 'payment')} for ${kid.first_name}. Last: ${rupees(list[0].total_amount)} on ${niceDate(list[0].payment_date)}.`, {
    table: table(['Date', 'Receipt', 'Mode', 'Amount'], list.map((r) => [niceDate(r.payment_date), r.receipt_no, r.payment_mode, rupees(r.total_amount)]), c.s.all, [3]),
    buttons: [{ label: 'Open my fees', link: '/my-fees' }],
    context: { intent: 'my_receipts', slots: { student_id: kid.id } },
  });
};

const myTimetable = async (c: Ctx): Promise<ChatReply> => {
  const kid = await pickChild(c, 'my_timetable');
  const g = await timetableService.getMyChildTimetable({ student_id: kid.id }, c.actor);
  const slots = { ...c.s, student_id: kid.id, week: false };
  if (!g.published) return reply('my_timetable', `${kid.first_name}'s class timetable is not published yet.`, { context: { intent: 'my_timetable', slots } });
  const day = c.s.day ?? dowOf(todayIso());
  const d = g.days.find((x) => x.day_of_week === day);
  const when = dayPhrase(c.s, day);
  if (!d) return reply('my_timetable', `There is no school ${when}.`, { context: { intent: 'my_timetable', slots } });
  const rows = d.slots.map((slot) => {
    if (slot.slot_type !== 'Period') return [`${slot.start_time}-${slot.end_time}`, slot.label ?? slot.slot_type, ''];
    const e = g.entries.find((x) => x.day_of_week === day && x.slot_id === slot.slot_id);
    return [`${slot.start_time}-${slot.end_time}`, e?.subject_name ?? '—', e?.staff_name ?? ''];
  });
  return reply('my_timetable', `${kid.first_name}'s timetable (${g.label}) ${when}:`, {
    table: table(['Time', 'Subject', 'Teacher'], rows, true),
    buttons: [
      ...(when !== 'tomorrow' ? [{ label: 'Tomorrow', action: { intent: 'my_timetable', slots: { ...slots, day: dowOf(todayIso()) === 7 ? 1 : dowOf(todayIso()) + 1, day_label: 'tomorrow' } } }] : []),
      { label: 'Open timetable', link: '/my-timetable' },
    ],
    context: { intent: 'my_timetable', slots },
  });
};

const myExams = async (c: Ctx): Promise<ChatReply> => {
  const kid = await pickChild(c, 'my_exams');
  const r = await examFamilyService.getMyExams({ student_id: kid.id }, c.actor);
  const list = r.exams.filter((e) => e.state !== 'Cancelled');
  const slots = { student_id: kid.id };
  if (list.length === 0) return reply('my_exams', `No exams are published for ${kid.first_name}'s class yet.`, { context: { intent: 'my_exams', slots } });
  const coming = list.filter((e) => e.state === 'Upcoming' || e.state === 'Ongoing');
  const next = coming.find((e) => e.next_paper)?.next_paper;
  const nextExam = coming.find((e) => e.next_paper);
  return reply('my_exams', next && nextExam ? `${kid.first_name}'s next paper: ${next.subject_name} on ${niceDate(next.exam_date)} at ${next.start_time} (${nextExam.exam_name}).` : `${kid.first_name} has no upcoming papers.`, {
    table: table(['Exam', 'Dates', 'Status', 'Results'], list.map((e) => [String(e.exam_name), `${niceDate(e.start_date)} – ${niceDate(e.end_date)}`, String(e.state), e.results_published ? 'Published' : '—']), true),
    buttons: [{ label: 'Open exams', link: '/my-exams' }],
    context: { intent: 'my_exams', slots },
  });
};

const myResults = async (c: Ctx): Promise<ChatReply> => {
  const kid = await pickChild(c, 'my_results');
  const r = await resultsService.getMyResults({ student_id: kid.id }, c.actor);
  const slots = { student_id: kid.id };
  const latest = [...r.exams].sort((a, b) => String(b.end_date).localeCompare(String(a.end_date)))[0];
  if (!latest) return reply('my_results', `No results are published for ${kid.first_name} yet.`, { context: { intent: 'my_results', slots } });
  const rank = 'rank_section' in latest && latest.rank_section ? `, rank ${latest.rank_section} in section` : '';
  return reply('my_results', `${kid.first_name} in ${latest.exam_name}: ${latest.total_obtained}/${latest.total_max} (${latest.percentage}%), grade ${latest.grade ?? '—'}, ${latest.result}${rank}.`, {
    table: table(['Subject', 'Marks', 'Grade', ''], latest.subjects.map((x) => [String(x.subject_name), x.attendance === 'Present' ? `${x.marks_obtained}/${x.max_marks}` : String(x.attendance), String(x.grade ?? '—'), x.passed === false ? 'Fail' : '']), true),
    buttons: [{ label: 'Open results', link: '/my-results' }],
    context: { intent: 'my_results', slots },
  });
};

// ------------------------------------------------------------ small talk

const unanswered = async (c: Ctx): Promise<ChatReply> => {
  const { school } = needSchool(c);
  const rows = await TrnChatUnanswered.findAll({ where: { school_id: school.school_id }, order: [['created_on', 'DESC']], limit: 50 });
  if (rows.length === 0) return reply('unanswered', 'No unanswered questions so far.');
  return reply('unanswered', rows.length === 1 ? "The last question I couldn't answer:" : `The last ${rows.length} questions I couldn't answer:`, {
    table: table(['When', 'Who', 'Question'], rows.map((r) => [niceDate(r.created_on.toISOString()), r.role_name, r.message]), c.s.all),
  });
};

/** Suggestions for the user's role. */
export const suggestionsFor = (role: RoleName): string[] => {
  const lists = INTENTS.filter((i) => i.roles.includes(role) && i.examples?.length).map((i) => i.examples as string[]);
  const out: string[] = [];
  for (let round = 0; out.length < 7 && lists.some((l) => l[round]); round += 1) for (const l of lists) if (l[round] && out.length < 7) out.push(l[round]);
  // and one question about using the app ("How to register a student?")
  return [...out, guideSuggestion(role)];
};
const helpReply = (c: Ctx, intro: string): ChatReply =>
  reply('help', intro, { buttons: suggestionsFor(c.role).map((m) => ({ label: m, message: m })), context: null });

// ----------------------------------------------------------------- intents

const INTENTS: Intent[] = [
  { id: 'fee_reminders', roles: CASHIERS, need: [['remind']], bonus: { fee: 2, due: 2 }, run: feeReminders },
  {
    id: 'fee_defaulters',
    names: true,
    roles: CASHIERS,
    need: [['due']],
    bonus: { fee: 2, student: 1, list: 1, count: 1 },
    avoid: ['remind', 'summary', 'amount', 'collection', 'receipt'],
    examples: ['Fee defaulters list', 'Students with fee due above 10000'],
    run: feeDefaulters,
  },
  {
    id: 'fee_status',
    roles: CASHIERS,
    // "how many students paid fee", "how many students pending fee", "fee paid students in class 5"
    need: [['fee', 'due', 'receipt'], ['student', 'count', 'status']],
    bonus: { count: 3, student: 2, fee: 1 },
    avoid: ['remind', 'collection', 'exam', 'result'],
    entity: (p) => {
      const paid = p.tokens.some((t) => PAID_TOKENS.has(t));
      let n = paid ? 3 : 0;
      if (p.amount !== undefined) n -= 10; // "students with fee due above 10000": the defaulters list
      if (p.nameWords.length) n -= 3;
      if (p.words.has('list') && !p.words.has('count') && !paid) n -= 10; // "list of pending fee students"
      if (p.tokens.some((t) => ['receipt', 'receipts', 'payment', 'payments', 'transactions', 'history'].includes(t))) n -= 20; // "how many receipts today": fee collection
      return n;
    },
    examples: ['How many students paid fee', 'How many students have pending fee', 'Fee paid students in class 5'],
    run: feeStatus,
  },
  { id: 'fee_summary', roles: CASHIERS, need: [['fee', 'due'], ['amount', 'summary']], bonus: { fee: 1, due: 1 }, avoid: ['remind', 'collection'], examples: ['Class wise fee summary'], run: feeSummary },
  {
    id: 'fee_collection',
    names: true,
    roles: CASHIERS,
    need: [['collection', 'receipt']],
    bonus: { fee: 2, amount: 1 },
    avoid: ['due', 'remind'],
    entity: (p) => (p.dateFrom ? 1 : 0),
    examples: ['Fee collected today', 'Collection this month'],
    run: feeCollection,
  },
  { id: 'student_fee', names: true, roles: CASHIERS, need: [['fee', 'due', 'receipt']], entity: (p) => (p.nameWords.length ? 3 : -100), run: (c) => studentFee(c) },
  {
    id: 'student_compare',
    roles: STAFF,
    need: [['student'], ['compare']],
    bonus: { count: 1, summary: 1, gender: 1 },
    avoid: ['fee', 'due', 'exam', 'result', 'timetable'],
    examples: ['Compare student strength with last year'],
    run: studentCompare,
  },
  { id: 'student_count', roles: STAFF, need: [['student'], ['count', 'summary', 'gender']], bonus: { gender: 1 }, avoid: ['fee', 'due', 'exam', 'result', 'compare'], examples: ['How many students', 'Class wise strength'], run: studentCount },
  {
    id: 'class_list',
    roles: STAFF,
    // "students in 5-B", and also "show me list of class 2": a list of a class means its students
    need: [['student', 'list']],
    bonus: { list: 1 },
    avoid: ['fee', 'due', 'count', 'exam', 'result', 'timetable', 'period', 'summary', 'gender', 'teacher', 'classteacher', 'free', 'receipt', 'collection', 'remind', 'status'],
    entity: (p) => (p.classId ? 2 : p.words.has('student') ? 0 : -5) - (p.year && !p.classId ? 10 : 0),
    examples: ['Students list of 5-A'],
    run: classList,
  },
  { id: 'staff_list', roles: MANAGERS, need: [['teacher'], ['count', 'list', 'summary']], avoid: ['timetable', 'free', 'period', 'classteacher', 'student'], examples: ['How many teachers'], run: staffList },
  { id: 'free_teachers', roles: STAFF, need: [['free']], bonus: { teacher: 2, period: 1, now: 1 }, examples: ['Who is free in period 3 today'], run: freeTeachers },
  { id: 'timetable_status', roles: MANAGERS, need: [['timetable', 'period'], ['status']], bonus: { timetable: 1 }, examples: ['Timetable status'], run: timetableStatus },
  {
    id: 'class_timetable',
    roles: STAFF,
    need: [['timetable', 'period']],
    bonus: { week: 1 },
    avoid: ['status', 'free', 'exam'],
    entity: (p) => (p.classId ? 4 : -100),
    examples: ['Timetable of 5-A tomorrow'],
    run: classTimetable,
  },
  {
    id: 'teacher_timetable',
    names: true,
    roles: STAFF,
    need: [['timetable', 'period']],
    bonus: { teacher: 2 },
    avoid: ['status', 'free', 'exam', 'me'],
    entity: (p) => (p.nameWords.length && !p.classId ? 2 : -100),
    run: async (c) => (await teacherTimetable(c)) as ChatReply,
  },
  {
    id: 'my_periods',
    names: true,
    roles: STAFF,
    need: [['timetable', 'period', 'next']],
    bonus: { me: 3, next: 2, now: 2, timetable: 1, period: 1 },
    avoid: ['status', 'free', 'exam', 'student'],
    examples: ['My periods today', 'My next period'],
    run: myPeriods,
  },
  {
    id: 'student_results',
    names: true,
    roles: STAFF,
    need: [['result']],
    bonus: { student: 1 },
    avoid: ['fee', 'due', 'timetable', 'count', 'compare', 'summary', 'everyone'],
    // the marks word must be typed as such: a guessed one ("mars" -> marks) plus any word would look like a name
    entity: (p) => (!p.exact.has('result') || (p.classId && !p.nameWords.length) ? -100 : p.nameWords.length ? 3 : 0),
    examples: ['Marks of Aarav'],
    run: studentResults,
  },
  {
    id: 'class_results',
    roles: STAFF,
    need: [['result']],
    avoid: ['fee', 'due', 'timetable', 'compare'],
    entity: (p) => ((p.classId || p.words.has('summary') || p.words.has('everyone')) && p.exact.has('result') ? 4 : -100),
    examples: ['Results of 5-A'],
    run: classResults,
  },
  {
    id: 'class_timings',
    roles: [...STAFF, ...FAMILY],
    need: [['timing']],
    bonus: { period: 1 },
    avoid: ['exam', 'fee', 'due', 'result', 'free', 'timetable', 'collection', 'receipt'],
    entity: (p) => (p.classId ? 4 : 0),
    examples: ['Timings of class 4', 'When does school start'],
    run: classTimings,
  },
  { id: 'exams', roles: STAFF, need: [['exam']], avoid: ['result'], bonus: { next: 1, list: 1 }, examples: ['Upcoming exams'], run: exams },
  { id: 'class_teacher', names: true, roles: [...STAFF, ...FAMILY], need: [['classteacher']], examples: ['Who is the class teacher'], run: classTeacher },
  { id: 'my_fees', roles: FAMILY, need: [['fee', 'due']], avoid: ['receipt'], bonus: { me: 1, child: 1 }, examples: ['How much fee is due', 'Payment history'], run: myFees },
  { id: 'my_receipts', roles: FAMILY, need: [['receipt']], bonus: { fee: 1 }, run: myReceipts },
  { id: 'my_timetable', roles: FAMILY, need: [['timetable', 'period']], examples: ['Timetable tomorrow'], run: myTimetable },
  { id: 'my_exams', roles: FAMILY, need: [['exam']], avoid: ['result'], examples: ['Next exam'], run: myExams },
  { id: 'my_results', roles: FAMILY, need: [['result']], examples: ['Latest results'], run: myResults },
  {
    id: REGISTER_INTENT,
    roles: REGISTRARS,
    need: [['register'], ['student', 'child']],
    avoid: ['count', 'fee', 'due', 'compare', 'summary', 'exam', 'result', 'timetable'],
    examples: ['Register a new student'],
    run: async (c) => startRegister({ ...c, ...needSchool(c) }),
  },
  { id: 'unanswered', roles: MANAGERS, need: [['unanswered']], run: unanswered },
  { id: 'cancel', roles: EVERYONE, need: [['cancel']], run: async () => reply('cancel', 'Okay, cancelled.', { context: null }) },
  { id: 'thanks', roles: EVERYONE, need: [['thanks']], bonus: { hello: -1 }, run: async () => reply('thanks', "You're welcome! Ask me anything else.") },
  { id: 'hello', roles: EVERYONE, need: [['hello']], run: async (c) => helpReply(c, `Hello ${firstName(c.actor.name)}! Here are some things you can ask me:`) },
  { id: 'help', roles: EVERYONE, need: [['help']], run: async (c) => helpReply(c, 'Here are some things you can ask me:') },
];
const BY_ID = new Map(INTENTS.map((i) => [i.id, i]));
/** Intents that only greet or help: anything else that matches wins over them. */
const SMALL_TALK = new Set(['hello', 'help', 'thanks', 'cancel']);

const scoreOf = (i: Intent, p: Parsed): number | null => {
  if (!i.need.every((group) => group.some((w) => p.words.has(w)))) return null;
  let score = 10 * i.need.length;
  for (const [w, b] of Object.entries(i.bonus ?? {})) if (p.words.has(w)) score += b;
  for (const w of i.avoid ?? []) if (p.words.has(w)) score -= 8;
  score += i.entity?.(p) ?? 0;
  if (SMALL_TALK.has(i.id)) score -= 5;
  return score;
};

/** Details named in this message, as filters. */
const slotsFrom = (p: Parsed): ChatSlots => {
  const s: ChatSlots = {};
  if (p.classId !== undefined) Object.assign(s, { class_id: p.classId, section_id: p.sectionId ?? null });
  if (p.words.has('everyone')) Object.assign(s, { class_id: null, section_id: null });
  if (p.dateFrom) Object.assign(s, { date_from: p.dateFrom, date_to: p.dateTo, date_label: p.dateLabel });
  if (p.day) Object.assign(s, { day: p.day, day_label: p.dayLabel });
  if (p.amount !== undefined) s.amount = p.amount;
  if (p.period !== undefined) s.period = p.period;
  if (p.showAll) s.all = true;
  if (p.words.has('week')) s.week = true;
  if (p.words.has('next') || p.words.has('now')) s.next = true;
  return s;
};
/** Nothing but a name ("diya"). */
const onlyName = (p: Parsed) => p.nameWords.length > 0 && p.classId === undefined && !p.words.has('everyone') && !p.dateFrom && !p.day && p.amount === undefined && p.period === undefined && !p.showAll && !p.words.has('week');
const hasDetails = (p: Parsed) =>
  p.classId !== undefined || p.words.has('everyone') || !!p.year || !!p.dateFrom || !!p.day || p.amount !== undefined || p.period !== undefined || p.showAll || p.words.has('week') || p.nameWords.length > 0;

// ---------------------------------------------------------------- service

const roleNames = new Map<number, RoleName>();
const roleOf = async (roleId: number): Promise<RoleName> => {
  if (!roleNames.size) {
    const rows = await sequelize.query<{ role_id: number; role_name: RoleName }>('SELECT role_id, role_name FROM mst_roles', { type: QueryTypes.SELECT });
    for (const r of rows) roleNames.set(r.role_id, r.role_name);
  }
  const name = roleNames.get(roleId);
  if (!name) throw ApiError.forbidden('Unknown role');
  return name;
};

const classCache = new Map<number, { at: number; list: ClassRef[] }>();
const classesOf = async (schoolId: number): Promise<ClassRef[]> => {
  const hit = classCache.get(schoolId);
  if (hit && Date.now() - hit.at < 60_000) return hit.list;
  const rows = await MstSchlClass.findAll({
    where: { school_id: schoolId, status: 'Active' },
    include: [{ model: MstSchlClassSection, as: 'sections', required: false, where: { status: 'Active' } }],
    order: [['class_order', 'ASC'], ['class_id', 'ASC']],
  });
  const list = rows.map((c) => ({
    class_id: c.class_id,
    class_name: c.class_name,
    class_order: c.class_order,
    sections: ((c as unknown as { sections?: MstSchlClassSection[] }).sections ?? [])
      .map((s) => ({ section_id: s.section_id, section_name: s.section_name }))
      .sort((a, b) => a.section_name.localeCompare(b.section_name)),
  }));
  classCache.set(schoolId, { at: Date.now(), list });
  return list;
};

/** Words of the school's student and staff names (cached a minute): never "corrected" as typos. */
const nameCache = new Map<number, { at: number; words: Set<string> }>();
const nameWordsOf = async (schoolId: number): Promise<Set<string>> => {
  const hit = nameCache.get(schoolId);
  if (hit && Date.now() - hit.at < 60_000) return hit.words;
  const rows = await sequelize.query<{ n: string | null }>(
    `SELECT first_name AS n FROM mst_student WHERE school_id = :schoolId
     UNION SELECT CONCAT_WS(' ', first_name, last_name) FROM mst_staff WHERE school_id = :schoolId`,
    { replacements: { schoolId }, type: QueryTypes.SELECT },
  );
  const words = new Set<string>();
  for (const r of rows) for (const w of String(r.n ?? '').toLowerCase().split(/[^a-z]+/)) if (w.length >= 3) words.add(w);
  nameCache.set(schoolId, { at: Date.now(), words });
  return words;
};

/** The school the chat is about: the header school (super admin, or matching the user's own), else the user's own. */
const schoolFor = async (actor: AuthTokenPayload, headers: SchoolHeaders | null) => {
  if (headers) {
    const school = await assertSchoolAccess(headers, actor, 'You can only ask about your own school');
    return { school, headers };
  }
  if (!actor.school_id) return { school: null, headers: null };
  const school = await schoolRepository.findById(actor.school_id);
  if (!school || school.status !== 'Active') return { school: null, headers: null };
  return { school, headers: { school_id: school.school_id, school_code: school.school_code } };
};

const friendlyError = (e: unknown): string | null => {
  if (!(e instanceof ApiError)) return null;
  const details = e.details as { message?: string }[] | undefined;
  const first = Array.isArray(details) ? details.find((d) => d?.message)?.message : undefined;
  return first ?? e.message;
};

export const chatService = {
  async start(actor: AuthTokenPayload) {
    const role = await roleOf(actor.role_id);
    return { greeting: `Hi ${firstName(actor.name)}! Ask me about ${FAMILY.includes(role) ? 'fees, timetable, exams or results' : CASHIERS.includes(role) && !STAFF.includes(role) ? 'fees and collections' : 'students, fees, timetables, teachers or exams'}.`, suggestions: suggestionsFor(role) };
  },

  async ask(input: ChatInput, headers: SchoolHeaders | null, actor: AuthTokenPayload): Promise<ChatReply> {
    const role = await roleOf(actor.role_id);
    const { school, headers: h } = await schoolFor(actor, headers);
    const classes = school ? await classesOf(school.school_id) : [];
    const p = parse(input.message, classes, school ? await nameWordsOf(school.school_id) : undefined);
    const base = { actor, role, school, headers: h, classes, p };
    const family = FAMILY.includes(role);

    // a registration in progress: the message is the answer to the field being asked
    const form = input.context?.intent === REGISTER_INTENT ? input.context.form : undefined;
    if (form && !input.action && REGISTRARS.includes(role)) {
      if (!school || !h) return reply('no_school', 'Please pick a school first (Schools page), then ask me again.', { context: null });
      try {
        return await answerRegister({ actor, school, headers: h, classes }, form, input.message);
      } catch (e) {
        const text = friendlyError(e);
        if (text) return reply(REGISTER_INTENT, `Something went wrong: ${text}`, { context: input.context });
        throw e;
      }
    }

    // "how to register a student", "what is this application": a fixed explanation of the app, not data
    if (!input.action) {
      const guide = guideReply(input.message, role, school?.school_name ?? null);
      if (guide) return guide;
    }

    let intent: Intent | undefined;
    let slots: ChatSlots = {};
    // understood, but meant for another role ("fee defaulters" from a teacher): exact words only, no typo guesses
    const otherRole = INTENTS.filter((i) => !SMALL_TALK.has(i.id) && !i.roles.includes(role))
      .map((i) => ({ i, score: scoreOf(i, { ...p, words: p.exact }) }))
      .filter((x) => x.score !== null && x.score >= 10 && !(x.i.entity && x.i.entity(p) < -50))
      .sort((x, y) => (y.score as number) - (x.score as number))[0];
    if (input.action && BY_ID.get(input.action.intent)?.roles.includes(role)) {
      intent = BY_ID.get(input.action.intent);
      slots = { ...input.action.slots };
      // the action's own filters only: a button label isn't parsed for names
      p.nameWords = [];
    } else {
      const ranked = INTENTS.filter((i) => i.roles.includes(role))
        .map((i) => ({ i, score: scoreOf(i, p) }))
        .filter((x): x is { i: Intent; score: number } => x.score !== null && x.score > 0)
        .sort((a, b) => b.score - a.score);
      const prev = input.context && BY_ID.get(input.context.intent)?.roles.includes(role) ? input.context : null;
      const fresh = slotsFrom(p);
      const keepChild = family && prev?.slots.student_id ? { student_id: prev.slots.student_id } : {};
      if (ranked.length && !(SMALL_TALK.has(ranked[0].i.id) && prev && hasDetails(p) && ranked[0].i.id !== 'cancel')) {
        // a full question starts fresh (only the chosen child is kept for parents)
        intent = ranked[0].i;
        slots = { ...keepChild, ...fresh };
      } else if (prev && hasDetails(p) && !otherRole && (family || BY_ID.get(prev.intent)?.names || !onlyName(p))) {
        intent = BY_ID.get(prev.intent);
        slots = { ...prev.slots, all: false, week: false, next: false, confirm: false, ...fresh };
        if (p.nameWords.length) delete slots.staff_id;
        if (p.nameWords.length && !family) delete slots.student_id;
      } else if (!family && p.nameWords.length && school) {
        // just a name: a student or a teacher
        const c: Ctx = { ...base, s: fresh };
        try {
          if ((await findStudents(c, p.nameWords)).length) intent = { id: 'find_student', roles: STAFF, need: [], run: findStudent };
          else if ((await findStaff(c, p.nameWords)).length && STAFF.includes(role)) intent = BY_ID.get('teacher_timetable');
        } catch {
          /* fall through to "not understood" */
        }
        slots = fresh;
      }
    }

    const c: Ctx = { ...base, s: slots };
    if (!intent && !input.action) {
      if (otherRole) {
        return reply('not_allowed', `Sorry, that information isn't available for your login. ${FAMILY.includes(role) ? 'Please contact the school office.' : 'Please ask the school admin.'}`, {
          buttons: suggestionsFor(role).slice(0, 4).map((m) => ({ label: m, message: m })),
          context: null,
        });
      }
    }
    if (!intent) {
      const message = input.message.trim().slice(0, 300);
      if (message) {
        await TrnChatUnanswered.create({ school_id: school?.school_id ?? null, user_id: actor.id, role_name: role, message }).catch(() => undefined);
      }
      return helpReply(c, message ? "Sorry, I didn't understand that. Try one of these:" : 'Here are some things you can ask me:');
    }
    try {
      return await intent.run(c);
    } catch (e) {
      if (e instanceof ChatStop) return e.reply;
      const text = friendlyError(e);
      if (text) return reply(intent.id, `I couldn't get that: ${text}`);
      throw e;
    }
  },
};
