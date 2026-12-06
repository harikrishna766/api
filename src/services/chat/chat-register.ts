/**
 * "Register a student" in the school assistant: a guided form. The assistant asks for one field at a time,
 * checks each answer with the same rules as POST /saveStudentDetails, shows a summary and saves only after
 * "Save". The save goes through studentService.saveStudentDetails, so the rules, family matching, logins and
 * emails are exactly those of the Students screen.
 *
 * Stateless like the rest of the chat: the answers so far travel in `context.form` and the client sends them back.
 * They are checked again in full (saveStudentSchema) before saving, so a changed context can't skip a rule.
 */
import { z } from 'zod';
import { MstParent, MstSchool, MstStudent } from '../../models';
import { studentRepository } from '../../repositories/student.repository';
import { AuthTokenPayload } from '../../types';
import { ApiError } from '../../utils';
import {
  saveStudentSchema,
  studentFields,
  studentRuleIssues,
  todayInIndia,
  type SchoolHeaders,
} from '../../validators/student.validator';
import { locationService } from '../location.service';
import { studentService } from '../student.service';
import { ClassRef, editDistance, niceDate, parse } from './chat-nlp';

export const REGISTER_INTENT = 'register_student';

/** The answers so far and the field being asked. */
export interface ChatForm {
  step: string;
  values: Record<string, string | number>;
  /** Set while changing one field from the summary: go back to the summary after it. */
  back?: boolean;
}

interface RegButton {
  label: string;
  message?: string;
  link?: string;
  style?: 'primary' | 'danger';
}
export interface RegReply {
  intent: string;
  text: string;
  lines?: string[];
  table?: { columns: string[]; rows: string[][] };
  buttons?: RegButton[];
  context: { intent: string; slots: Record<string, never>; form?: ChatForm } | null;
}
export interface RegCtx {
  actor: AuthTokenPayload;
  school: MstSchool;
  headers: SchoolHeaders;
  classes: ClassRef[];
}

type Values = ChatForm['values'];
/** null = accepted; a string = what was wrong (asked again). */
type Take = (answer: string, v: Values, c: RegCtx) => Promise<string | null> | string | null;

interface Step {
  key: string;
  /** Shown in the summary and in "Change a detail". */
  label: string;
  question: string | ((v: Values, c: RegCtx) => string);
  hint?: string;
  buttons?: (v: Values, c: RegCtx) => Promise<string[]> | string[];
  take: Take;
  show: (v: Values) => string;
  /** Not asked (already known, e.g. from the family found by Aadhaar). Can still be changed from the summary. */
  skip?: (v: Values) => boolean;
}

// ------------------------------------------------------------ answer helpers

/** First problem of a field's own rule ("first_name may contain only letters ..."), with a friendly field name. */
const check = (field: keyof typeof studentFields, value: string, label: string): { ok: true; value: string } | { ok: false; error: string } => {
  const r = (studentFields[field] as z.ZodType).safeParse(value);
  if (r.success) return { ok: true, value: String(r.data) };
  const msg = r.error.issues[0]?.message ?? 'is not valid';
  return { ok: false, error: msg.replace(field, label) };
};
const plain = (field: keyof typeof studentFields, label: string): Take => (answer, v) => {
  const r = check(field, answer, label);
  if (!r.ok) return r.error;
  v[field] = r.value;
  return null;
};

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const pad = (n: number) => String(n).padStart(2, '0');
const realDate = (y: number, m: number, d: number): string | null => {
  const iso = `${y}-${pad(m)}-${pad(d)}`;
  const dt = new Date(`${iso}T00:00:00Z`);
  return !Number.isNaN(dt.getTime()) && dt.toISOString().slice(0, 10) === iso ? iso : null;
};
/** "12-05-2018", "12/5/2018", "2018-05-12", "12 May 2018", "May 12, 2018", "today", "yesterday". Day first (India). */
export const dateAnswer = (text: string): string | null => {
  const t = text.trim().toLowerCase().replace(/,/g, ' ').replace(/(\d)(st|nd|rd|th)\b/g, '$1').replace(/\s+/g, ' ');
  const today = todayInIndia();
  if (t === 'today') return today;
  if (t === 'yesterday') return shiftDays(today, -1);
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(t);
  if (m) return realDate(+m[1], +m[2], +m[3]);
  m = /^(\d{1,2})[-/. ](\d{1,2})[-/. ](\d{4})$/.exec(t);
  if (m) return realDate(+m[3], +m[2], +m[1]);
  m = /^(\d{1,2})[-/ ]([a-z]+)[-/ ](\d{4})$/.exec(t);
  if (m && MONTHS.indexOf(m[2].slice(0, 3)) >= 0) return realDate(+m[3], MONTHS.indexOf(m[2].slice(0, 3)) + 1, +m[1]);
  m = /^([a-z]+) (\d{1,2}) (\d{4})$/.exec(t);
  if (m && MONTHS.indexOf(m[1].slice(0, 3)) >= 0) return realDate(+m[3], MONTHS.indexOf(m[1].slice(0, 3)) + 1, +m[2]);
  return null;
};
const shiftDays = (iso: string, days: number) => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

const masked = (aadhaar: unknown) => (typeof aadhaar === 'string' && aadhaar.length === 12 ? `XXXX XXXX ${aadhaar.slice(8)}` : '');
const str = (v: Values, k: string) => (v[k] === undefined ? '' : String(v[k]));
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/** Closest name in a list: exact, then starts with, then contains, then one or two typos. */
const pickByName = <T>(answer: string, list: T[], name: (x: T) => string): T | null => {
  const a = norm(answer);
  if (!a) return null;
  const exact = list.find((x) => norm(name(x)) === a);
  if (exact) return exact;
  const starts = a.length < 3 ? [] : list.filter((x) => norm(name(x)).startsWith(a));
  if (starts.length === 1) return starts[0];
  const contains = a.length < 4 ? [] : list.filter((x) => norm(name(x)).includes(a));
  if (contains.length === 1) return contains[0];
  const close = list
    .map((x) => ({ x, d: editDistance(norm(name(x)), a) }))
    .filter((r) => a.length >= 4 && norm(name(r.x))[0] === a[0] && r.d <= (a.length >= 8 ? 2 : 1))
    .sort((p, q) => p.d - q.d);
  return close.length && (close.length === 1 || close[0].d < close[1].d) ? close[0].x : null;
};
/** The school's own place first, then the rest by name. */
const ownFirst = <T>(list: T[], isOwn: (x: T) => boolean, name: (x: T) => string, max = 20) =>
  [...list.filter(isOwn), ...list.filter((x) => !isOwn(x))].slice(0, max).map(name);

/** The school's own state, district and city (the usual answer for a student's home). */
const schoolPlace = async (c: RegCtx) => {
  // the school row in the chat context carries only name / code / status
  const s = await MstSchool.findByPk(c.school.school_id, { attributes: ['state_id', 'district_id', 'city_id'] });
  return s ? locationService.assertLocation({ state_id: s.state_id, district_id: s.district_id, city_id: s.city_id }).catch(() => null) : null;
};

// ------------------------------------------------------------- the family

const PARENT_KEYS = ['father_name', 'father_phone_no', 'mother_name', 'mother_phone_no', 'father_addhar_no', 'mother_addhar_no', 'email_id'] as const;
const HOME_KEYS = ['address', 'pin_code', 'state_id', 'state_name', 'district_id', 'district_name', 'city_id', 'city_name', 'nationality', 'religion', 'caste'] as const;

/** A family of this school with this father's or mother's Aadhaar: fill in the parent and home details from it. */
const useFamily = async (c: RegCtx, v: Values, fatherAadhaar: string, motherAadhaar: string): Promise<string | null> => {
  const parents = await MstParent.findAll({ where: { school_id: c.school.school_id, ...(fatherAadhaar ? { father_aadhar_no: fatherAadhaar } : { mother_aadhar_no: motherAadhaar }) }, limit: 2 });
  if (parents.length !== 1) return null;
  const parent = parents[0];
  const sibling = await MstStudent.findOne({ where: { school_id: c.school.school_id, parent_id: parent.parent_id }, order: [['id', 'DESC']] });
  Object.assign(v, {
    father_name: parent.father_name,
    father_phone_no: parent.father_ph_no,
    mother_name: parent.mother_name,
    mother_phone_no: parent.mother_ph_no,
    father_addhar_no: parent.father_aadhar_no,
    mother_addhar_no: parent.mother_aadhar_no,
    email_id: parent.emailid,
    address: parent.address,
    family: parent.parent_id,
  });
  if (sibling) {
    const location = await locationService
      .assertLocation({ state_id: sibling.state_id, district_id: sibling.district_id, city_id: sibling.city_id })
      .catch(() => null);
    Object.assign(v, { pin_code: sibling.pin_code, nationality: sibling.nationality, religion: sibling.religion, caste: sibling.caste });
    if (location) Object.assign(v, location);
  }
  const children = await MstStudent.findAll({ where: { school_id: c.school.school_id, parent_id: parent.parent_id }, attributes: ['first_name'], limit: 5 });
  return `This family is already in the school (${parent.father_name} & ${parent.mother_name}${children.length ? `, parents of ${children.map((s) => s.first_name).join(', ')}` : ''}). I've filled in the parent and address details from their record, and the student will be linked to the same parent login.`;
};
const fromFamily = (v: Values) => v.family !== undefined;

// ------------------------------------------------------------------ steps

const STEPS: Step[] = [
  {
    key: 'first_name',
    label: 'Student name',
    question: "Let's register a new student. What is the student's full name?",
    hint: 'For example: Ravi Kumar',
    take: plain('first_name', 'Name'),
    show: (v) => str(v, 'first_name'),
  },
  {
    key: 'gender',
    label: 'Gender',
    question: (v) => `Is ${str(v, 'first_name')} a boy or a girl?`,
    buttons: () => ['Male', 'Female', 'Other'],
    take: (a, v) => {
      const t = norm(a);
      const g = /^(m|male|boy|son|he)$/.test(t) ? 'Male' : /^(f|female|girl|daughter|she)$/.test(t) ? 'Female' : /^(o|other|others)$/.test(t) ? 'Other' : null;
      if (!g) return 'Please choose Male, Female or Other.';
      v.gender = g;
      return null;
    },
    show: (v) => str(v, 'gender'),
  },
  {
    key: 'st_dob',
    label: 'Date of birth',
    question: (v) => `${str(v, 'first_name')}'s date of birth?`,
    hint: 'Day first, for example 14-06-2019 or 14 June 2019',
    take: (a, v) => {
      const d = dateAnswer(a);
      if (!d) return "I couldn't read that date. Please type it like 14-06-2019.";
      const issue = studentRuleIssues({ st_dob: d, admission_date: todayInIndia(), st_addhar_no: '1', father_addhar_no: '2', mother_addhar_no: '3' }).find((i) => i.field === 'st_dob');
      if (issue) return issue.message.replace('st_dob', 'Date of birth');
      v.st_dob = d;
      return null;
    },
    show: (v) => (v.st_dob ? niceDate(String(v.st_dob)) : ''),
  },
  {
    key: 'blood_group',
    label: 'Blood group',
    question: 'Blood group?',
    buttons: () => ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'],
    take: (a, v) => {
      const m = /^(ab|a|b|o)\s*(\+|-|\+ve|-ve|pos|positive|neg|negative|ve)?$/i.exec(a.trim().replace(/\s+/g, ' '));
      if (!m || !m[2] || m[2].toLowerCase() === 've') return 'Please choose a blood group, for example O+ or B-.';
      const sign = /^(\+|\+ve|pos|positive)$/i.test(m[2]) ? '+' : '-';
      v.blood_group = `${m[1].toUpperCase()}${sign}`;
      return null;
    },
    show: (v) => str(v, 'blood_group'),
  },
  {
    key: 'class',
    label: 'Class',
    question: (v) => `Which class is ${str(v, 'first_name')} joining?`,
    buttons: (_v, c) => c.classes.flatMap((cls) => (cls.sections.length ? cls.sections.map((s) => `${cls.class_name}-${s.section_name}`) : [cls.class_name])).slice(0, 24),
    take: (a, v, c) => {
      // the button text ("5-A", "LKG") first, then the usual class words ("class 5 a", "fifth", "V")
      const t = norm(a);
      const direct = c.classes
        .flatMap((x) => [{ x, s: undefined as number | undefined, name: x.class_name }, ...x.sections.map((s) => ({ x, s: s.section_id, name: `${x.class_name} ${s.section_name}` }))])
        .find((o) => norm(o.name) === t);
      const p = direct ? null : parse(a, c.classes);
      const cls = direct?.x ?? c.classes.find((x) => x.class_id === p?.classId);
      if (!cls) return `I couldn't find that class. The classes are: ${c.classes.map((x) => x.class_name).join(', ')}.`;
      const sectionId = direct ? direct.s : p?.sectionId;
      const section = cls.sections.find((s) => s.section_id === sectionId);
      if (cls.sections.length && !section) return `Which section of ${cls.class_name}? ${cls.sections.map((s) => `${cls.class_name}-${s.section_name}`).join(', ')}.`;
      Object.assign(v, { class_id: cls.class_id, section_id: section?.section_id ?? '', class_label: section ? `${cls.class_name}-${section.section_name}` : cls.class_name });
      return null;
    },
    show: (v) => str(v, 'class_label'),
  },
  {
    key: 'admission_date',
    label: 'Admission date',
    question: 'Date of admission?',
    hint: 'Today, or a date like 10-06-2026',
    buttons: () => ['Today'],
    take: (a, v) => {
      const d = dateAnswer(a);
      if (!d) return "I couldn't read that date. Please type it like 10-06-2026, or say today.";
      if (d > todayInIndia()) return 'The admission date cannot be in the future.';
      if (v.st_dob && d <= String(v.st_dob)) return 'The admission date must be after the date of birth.';
      v.admission_date = d;
      return null;
    },
    show: (v) => (v.admission_date ? niceDate(String(v.admission_date)) : ''),
  },
  {
    key: 'st_addhar_no',
    label: "Student's Aadhaar",
    question: (v) => `${str(v, 'first_name')}'s Aadhaar number (12 digits)?`,
    take: async (a, v, c) => {
      const r = check('st_addhar_no', a, "Student's Aadhaar");
      if (!r.ok) return r.error;
      if (await studentRepository.existsByAadhaar(c.school.school_id, c.school.school_code, r.value)) {
        return 'A student with this Aadhaar number is already registered in this school. Please check the number (or find the student with "find <name>").';
      }
      v.st_addhar_no = r.value;
      return null;
    },
    show: (v) => masked(v.st_addhar_no),
  },
  {
    key: 'father_addhar_no',
    label: "Father's Aadhaar",
    question: "Father's Aadhaar number? If a brother or sister already studies here, I'll fill in the family details from it.",
    take: async (a, v, c) => {
      const r = check('father_addhar_no', a, "Father's Aadhaar");
      if (!r.ok) return r.error;
      if (r.value === v.st_addhar_no) return "The father's Aadhaar must be different from the student's.";
      if (fromFamily(v) && r.value !== v.father_addhar_no) for (const k of [...PARENT_KEYS, ...HOME_KEYS, 'family']) delete v[k];
      v.father_addhar_no = r.value;
      const found = await useFamily(c, v, r.value, '');
      if (found) v.note = found;
      return null;
    },
    show: (v) => masked(v.father_addhar_no),
  },
  { key: 'father_name', label: "Father's name", question: "Father's name?", skip: fromFamily, take: plain('father_name', "Father's name"), show: (v) => str(v, 'father_name') },
  { key: 'father_phone_no', label: "Father's mobile", question: "Father's mobile number?", skip: fromFamily, take: plain('father_phone_no', "Father's mobile"), show: (v) => str(v, 'father_phone_no') },
  { key: 'mother_name', label: "Mother's name", question: "Mother's name?", skip: fromFamily, take: plain('mother_name', "Mother's name"), show: (v) => str(v, 'mother_name') },
  { key: 'mother_phone_no', label: "Mother's mobile", question: "Mother's mobile number?", skip: fromFamily, take: plain('mother_phone_no', "Mother's mobile"), show: (v) => str(v, 'mother_phone_no') },
  {
    key: 'mother_addhar_no',
    label: "Mother's Aadhaar",
    question: "Mother's Aadhaar number?",
    skip: fromFamily,
    take: async (a, v, c) => {
      const r = check('mother_addhar_no', a, "Mother's Aadhaar");
      if (!r.ok) return r.error;
      if (r.value === v.st_addhar_no || r.value === v.father_addhar_no) return "The mother's Aadhaar must be different from the student's and the father's.";
      v.mother_addhar_no = r.value;
      if (!fromFamily(v)) {
        const typed = { ...v };
        const found = await useFamily(c, v, '', r.value);
        if (found) {
          // the family on record wins; tell what was used
          v.note = found;
          if (typed.father_addhar_no !== v.father_addhar_no) v.note += " Their father's Aadhaar on record is used.";
        }
      }
      return null;
    },
    show: (v) => masked(v.mother_addhar_no),
  },
  {
    key: 'email_id',
    label: 'Parent email',
    question: "Parent's email address? The parent and student logins are sent here.",
    skip: fromFamily,
    take: plain('email_id', 'Email'),
    show: (v) => str(v, 'email_id'),
  },
  {
    key: 'address',
    label: 'Address',
    question: 'Home address (house number, street, area)?',
    skip: fromFamily,
    take: plain('address', 'Address'),
    show: (v) => str(v, 'address'),
  },
  {
    key: 'state',
    label: 'State',
    question: 'Which state?',
    skip: (v) => v.state_id !== undefined && fromFamily(v),
    buttons: async (_v, c) => {
      const home = await schoolPlace(c);
      return [
        ...(home ? [`Same as school (${home.city_name})`] : []),
        ...ownFirst(await locationService.getStates(), (s) => s.state_id === home?.state_id, (s) => s.state_name, 8),
      ];
    },
    take: async (a, v, c) => {
      if (/^same( as (the )?school)?\b/i.test(a.trim())) {
        const place = await schoolPlace(c);
        if (!place) return "I couldn't read the school's own address. Please type the state.";
        Object.assign(v, place, { same_place: 1 });
        return null;
      }
      const s = pickByName(a, await locationService.getStates(), (x) => x.state_name);
      if (!s) return "I couldn't find that state. Please type its name, for example Andhra Pradesh.";
      if (s.state_id !== v.state_id) for (const k of ['district_id', 'district_name', 'city_id', 'city_name']) delete v[k];
      Object.assign(v, { state_id: s.state_id, state_name: s.state_name });
      delete v.same_place;
      return null;
    },
    show: (v) => str(v, 'state_name'),
  },
  {
    key: 'district',
    label: 'District',
    question: (v) => `Which district of ${str(v, 'state_name')}?`,
    skip: (v) => v.district_id !== undefined && (fromFamily(v) || !!v.same_place),
    buttons: async (v, c) => {
      const home = await schoolPlace(c);
      return ownFirst(await locationService.getDistricts(Number(v.state_id)), (d) => d.district_id === home?.district_id, (d) => d.district_name);
    },
    take: async (a, v) => {
      if (!v.state_id) return 'Please choose the state first.';
      const d = pickByName(a, await locationService.getDistricts(Number(v.state_id)), (x) => x.district_name);
      if (!d) return `I couldn't find that district in ${str(v, 'state_name')}. Please choose one of the buttons or check the spelling.`;
      if (d.district_id !== v.district_id) for (const k of ['city_id', 'city_name']) delete v[k];
      Object.assign(v, { district_id: d.district_id, district_name: d.district_name });
      return null;
    },
    show: (v) => str(v, 'district_name'),
  },
  {
    key: 'city',
    label: 'City / town',
    question: (v) => `Which city or town in ${str(v, 'district_name')}?`,
    skip: (v) => v.city_id !== undefined && (fromFamily(v) || !!v.same_place),
    buttons: async (v, c) => {
      const home = await schoolPlace(c);
      return ownFirst(await locationService.getCities(Number(v.district_id)), (x) => x.city_id === home?.city_id, (x) => x.city_name);
    },
    take: async (a, v) => {
      if (!v.district_id) return 'Please choose the district first.';
      const x = pickByName(a, await locationService.getCities(Number(v.district_id)), (y) => y.city_name);
      if (!x) return `I couldn't find that city in ${str(v, 'district_name')}. Please choose one of the buttons or check the spelling.`;
      Object.assign(v, { city_id: x.city_id, city_name: x.city_name });
      return null;
    },
    show: (v) => str(v, 'city_name'),
  },
  {
    key: 'pin_code',
    label: 'PIN code',
    question: 'PIN code (6 digits)?',
    skip: (v) => v.pin_code !== undefined && fromFamily(v),
    take: plain('pin_code', 'PIN code'),
    show: (v) => str(v, 'pin_code'),
  },
  {
    key: 'nationality',
    label: 'Nationality',
    question: 'Nationality?',
    skip: (v) => v.nationality !== undefined && fromFamily(v),
    buttons: () => ['Indian'],
    take: plain('nationality', 'Nationality'),
    show: (v) => str(v, 'nationality'),
  },
  {
    key: 'religion',
    label: 'Religion',
    question: 'Religion?',
    skip: (v) => v.religion !== undefined && fromFamily(v),
    buttons: () => ['Hindu', 'Muslim', 'Christian', 'Sikh', 'Buddhist', 'Jain'],
    take: plain('religion', 'Religion'),
    show: (v) => str(v, 'religion'),
  },
  {
    key: 'caste',
    label: 'Caste category',
    question: 'Caste category?',
    skip: (v) => v.caste !== undefined && fromFamily(v),
    buttons: () => ['OC', 'BC-A', 'BC-B', 'BC-C', 'BC-D', 'BC-E', 'SC', 'ST'],
    take: plain('caste', 'Caste'),
    show: (v) => str(v, 'caste'),
  },
];
const BY_KEY = new Map(STEPS.map((s) => [s.key, s]));
/** API field -> the step that asks it (for errors on save). */
const FIELD_STEP: Record<string, string> = { class_id: 'class', section_id: 'class', state_id: 'state', district_id: 'district', city_id: 'city' };

// ------------------------------------------------------------------ replies

const CANCEL = /^(cancel|stop|exit|quit|abort|never ?mind|dont register|do not register)$/;
const BACK = /^(back|go back|previous|undo)$/;
const SAVE = /^(save|yes|confirm|ok|okay|register|submit|done|save student|yes save)$/;
const CHANGE = /^(change|edit|modify|correct|fix)( (a|some|the) (detail|details|field))?$/;

const ctx = (form: ChatForm | null) => (form ? { intent: REGISTER_INTENT, slots: {} as Record<string, never>, form } : null);

const askStep = async (c: RegCtx, form: ChatForm, error?: string, note?: string): Promise<RegReply> => {
  const step = BY_KEY.get(form.step) as Step;
  const q = typeof step.question === 'function' ? step.question(form.values, c) : step.question;
  const options = step.buttons ? await step.buttons(form.values, c) : [];
  const lines = [note, error ? `⚠ ${error}` : undefined, step.hint].filter((x): x is string => !!x);
  const first = STEPS.find((s) => !s.skip?.(form.values))?.key === step.key;
  return {
    intent: REGISTER_INTENT,
    text: q,
    lines: lines.length ? lines : undefined,
    buttons: [
      ...options.map((label) => ({ label, message: label })),
      ...(form.back ? [{ label: 'Back to summary', message: 'back' }] : first ? [] : [{ label: 'Back', message: 'back' }]),
      { label: 'Cancel', message: 'cancel', style: 'danger' as const },
    ],
    context: ctx(form),
  };
};

const summary = (form: ChatForm, text = 'Please check the details. Shall I save this student?', note?: string): RegReply => {
  const v = form.values;
  const rows = STEPS.map((s) => [s.label, s.show(v) || '—']);
  return {
    intent: REGISTER_INTENT,
    text,
    lines: [note, fromFamily(v) ? 'Linked to an existing family: no new parent login will be created.' : 'A parent login and a student login will be created and emailed to the parent.'].filter((x): x is string => !!x),
    table: { columns: ['Detail', 'Value'], rows },
    buttons: [
      { label: 'Save student', message: 'save', style: 'primary' },
      { label: 'Change a detail', message: 'change' },
      { label: 'Cancel', message: 'cancel', style: 'danger' },
    ],
    context: ctx({ step: 'summary', values: v }),
  };
};

/** The next step not answered (or not skipped) after `from`; the summary when all are done. */
const nextStep = (v: Values, from?: string): string => {
  const start = from ? STEPS.findIndex((s) => s.key === from) + 1 : 0;
  for (const s of STEPS.slice(start)) if (!s.skip?.(v)) return s.key;
  return 'summary';
};
const prevStep = (v: Values, from: string): string | null => {
  const i = STEPS.findIndex((s) => s.key === from);
  for (const s of STEPS.slice(0, Math.max(i, 0)).reverse()) if (!s.skip?.(v)) return s.key;
  return null;
};

/** Which step a "change ..." answer means: a label ("Father's name") or the words in it ("father name"). */
const stepNamed = (answer: string): Step | null => {
  const a = norm(answer.replace(/^(change|edit|modify|correct|fix)\s+/i, ''));
  if (!a) return null;
  const exact = STEPS.find((s) => norm(s.label) === a || s.key === a);
  if (exact) return exact;
  const words = a.split(' ').map((w) => w.replace(/s$/, ''));
  const hits = STEPS.filter((s) => words.every((w) => norm(s.label).split(' ').some((lw) => lw.replace(/s$/, '').startsWith(w))));
  return hits.length === 1 ? hits[0] : null;
};

const save = async (c: RegCtx, form: ChatForm): Promise<RegReply> => {
  const v = form.values;
  const input = Object.fromEntries(
    [...Object.keys(studentFields), 'class_id', 'section_id'].filter((k) => v[k] !== undefined).map((k) => [k, v[k]]),
  );
  const parsed = saveStudentSchema.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const field = String(issue?.path[0] ?? '');
    const key = FIELD_STEP[field] ?? field;
    if (BY_KEY.has(key)) return askStep(c, { step: key, values: v, back: true }, issue.message);
    return summary(form, `I couldn't save yet: ${issue?.message ?? 'some details are not valid'}.`);
  }
  try {
    const r = await studentService.saveStudentDetails(parsed.data, c.headers, c.actor);
    const lines = [
      `Registration number: ${r.student.st_registration_no}`,
      `Student login: ${r.student_login.user_id}${r.student_login.email_sent ? ' (emailed to the parent)' : ''}`,
      r.parent.is_new_parent ? `New parent login: ${r.parent.user_id}${r.parent.email_sent ? ' (emailed)' : ''}` : `Linked to the existing parent login ${r.parent.user_id}`,
    ];
    const passwords = [
      'temporary_password' in r.student_login ? `student ${r.student_login.temporary_password}` : null,
      'temporary_password' in r.parent ? `parent ${r.parent.temporary_password}` : null,
    ].filter((x): x is string => !!x);
    if (passwords.length) lines.push(`The email could not be sent. Share these temporary passwords with the family (they must change them at first sign-in): ${passwords.join(', ')}`);
    return {
      intent: REGISTER_INTENT,
      text: `Done! ${str(v, 'first_name')} is registered in ${/^\d/.test(str(v, 'class_label')) ? 'class ' : ''}${str(v, 'class_label')}.`,
      lines,
      buttons: [
        { label: 'Register another student', message: 'register a new student' },
        { label: 'Open Students', link: '/students' },
      ],
      context: null,
    };
  } catch (e) {
    if (!(e instanceof ApiError)) throw e;
    const details = (Array.isArray(e.details) ? e.details : []) as { field?: string; message?: string }[];
    const first = details.find((d) => d?.message);
    const key = first?.field ? FIELD_STEP[first.field] ?? first.field : '';
    if (BY_KEY.has(key)) return askStep(c, { step: key, values: v, back: true }, first?.message ?? e.message);
    return summary(form, `I couldn't save the student: ${first?.message ?? e.message}`);
  }
};

// ------------------------------------------------------------------ entry

/** "Register a student": starts the form. */
export const startRegister = async (c: RegCtx): Promise<RegReply> => {
  if (!c.classes.length) return { intent: REGISTER_INTENT, text: 'This school has no classes yet. Add classes first (Classes page), then register students.', context: null };
  return askStep(c, { step: STEPS[0].key, values: {} }, undefined, 'I\'ll ask one detail at a time. Say "back" to fix the last answer or "cancel" to stop.');
};

/** An answer while the form is open. */
export const answerRegister = async (c: RegCtx, form: ChatForm, message: string): Promise<RegReply> => {
  const answer = message.trim();
  const a = norm(answer);
  const values: Values = { ...form.values };
  delete values.note;

  if (CANCEL.test(a)) return { intent: 'cancel', text: 'Okay, registration cancelled. Nothing was saved.', context: null };

  if (form.step === 'summary' || form.step === 'pick') {
    if (SAVE.test(a)) return save(c, { step: 'summary', values });
    if (BACK.test(a)) return summary({ step: 'summary', values });
    const named = stepNamed(answer);
    if (named) return askStep(c, { step: named.key, values, back: true });
    if (CHANGE.test(a) || form.step === 'pick') {
      return {
        intent: REGISTER_INTENT,
        text: form.step === 'pick' && !CHANGE.test(a) ? "I didn't catch which detail. Which one do you want to change?" : 'Which detail do you want to change?',
        buttons: [...STEPS.map((s) => ({ label: s.label, message: s.label })), { label: 'Back to summary', message: 'back' }],
        context: ctx({ step: 'pick', values }),
      };
    }
    return summary({ step: 'summary', values }, 'Say "save" to register the student, or "change" to fix a detail.');
  }

  const step = BY_KEY.get(form.step);
  if (!step) return startRegister(c);
  if (BACK.test(a)) {
    if (form.back) return summary({ step: 'summary', values });
    const prev = prevStep(values, step.key);
    return prev ? askStep(c, { step: prev, values }) : askStep(c, { step: step.key, values });
  }
  if (!answer) return askStep(c, { step: step.key, values, back: form.back });

  const error = await step.take(answer, values, c);
  if (error) return askStep(c, { step: step.key, values, back: form.back }, error);
  const note = values.note ? String(values.note) : undefined;
  delete values.note;

  // after a change from the summary, go back to it, unless the change needs a follow-up (a new state needs a district)
  const follow = step.key === 'state' && values.district_id === undefined ? 'district' : step.key === 'district' && values.city_id === undefined ? 'city' : null;
  if (form.back && !follow) return summary({ step: 'summary', values }, 'Updated. Shall I save this student?', note);
  const next = follow ?? nextStep(values, step.key);
  if (next === 'summary') return summary({ step: 'summary', values }, undefined, note);
  return askStep(c, { step: next, values, back: form.back && !!follow }, undefined, note);
};
