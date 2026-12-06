/**
 * Text handling for the school assistant (no AI service): clean the message, map words to a small vocabulary
 * (synonyms, common misspellings, typos by edit distance) and pull out details: dates, weekdays, amounts,
 * period numbers, class / section and leftover words that may be a person's name.
 */
import { todayInIndia } from '../../validators/student.validator';

// ------------------------------------------------------------- vocabulary

/** canonical word -> the words people type for it. */
const SYNONYMS: Record<string, string[]> = {
  fee: ['fee', 'fees', 'feez', 'tuition', 'tution'],
  due: ['due', 'dues', 'pending', 'balance', 'outstanding', 'unpaid', 'overdue', 'arrears', 'arrear', 'owe', 'owing', 'remaining', 'defaulter', 'defaulters', 'default', 'notpaid'],
  collection: ['collection', 'collections', 'collected', 'collect', 'received', 'income', 'revenue', 'earned', 'came'],
  receipt: ['receipt', 'receipts', 'paid', 'payment', 'payments', 'history', 'transactions'],
  student: ['student', 'students', 'pupil', 'pupils', 'kids', 'strength', 'admissions', 'boys', 'girls'],
  child: ['child', 'children', 'son', 'sons', 'daughter', 'daughters', 'kid', 'ward'],
  teacher: ['teacher', 'teachers', 'staff', 'faculty', 'faculties', 'sir', 'madam', 'mam', 'employee', 'employees'],
  timetable: ['timetable', 'timetables', 'schedule', 'routine', 'periods'],
  period: ['period', 'class', 'classes', 'lesson', 'lessons', 'subject', 'subjects'],
  free: ['free', 'available', 'vacant', 'idle', 'substitute', 'substitution'],
  exam: ['exam', 'exams', 'test', 'tests', 'examination', 'examinations', 'paper', 'papers'],
  result: ['result', 'results', 'marks', 'mark', 'score', 'scores', 'grade', 'grades', 'percentage', 'rank', 'progress', 'reportcard', 'performance'],
  count: ['howmany', 'count', 'number', 'total', 'totally', 'altogether'],
  amount: ['howmuch', 'amount', 'sum', 'money', 'value'],
  summary: ['summary', 'overview', 'report', 'classwise', 'wise', 'breakdown', 'split', 'statistics', 'stats'],
  everyone: ['allclasses', 'everyone', 'everybody', 'whole', 'entire', 'overall'],
  list: ['list', 'show', 'names', 'display', 'give', 'get', 'see', 'view', 'details', 'detail', 'all', 'who', 'which', 'tell', 'find', 'search'],
  next: ['next', 'upcoming', 'coming', 'after'],
  now: ['now', 'current', 'currently', 'ongoing', 'right'],
  remind: ['remind', 'reminder', 'reminders', 'notify', 'alert', 'sms', 'email', 'mail', 'message'],
  classteacher: ['classteacher'],
  status: ['status', 'progress', 'missing', 'incomplete', 'pending', 'done', 'ready', 'draft', 'unpublished', 'clash', 'clashes'],
  unanswered: ['unanswered', 'unknown', 'failed', 'couldnt'],
  hello: ['hi', 'hello', 'hey', 'hii', 'hai', 'namaste', 'morning', 'evening', 'afternoon'],
  thanks: ['thanks', 'thank', 'thankyou', 'thx', 'ok', 'okay', 'great', 'nice', 'good', 'super'],
  help: ['help', 'menu', 'options', 'commands', 'whatcanyoudo'],
  me: ['my', 'me', 'mine', 'i', 'am', 'own', 'im'],
  cancel: ['cancel', 'stop', 'nevermind', 'abort', 'dont'],
  week: ['week', 'weekly'],
  compare: ['compare', 'compared', 'comparison', 'vs', 'versus', 'difference', 'growth', 'grow', 'grew', 'increase', 'increased', 'decrease', 'decreased', 'trend', 'change', 'changed', 'lastyear', 'yearwise'],
  gender: ['gender', 'boys', 'girls', 'male', 'female'],
  timing: [
    'timing', 'timings', 'time', 'times', 'start', 'starts', 'starting', 'begin', 'begins', 'end', 'ends', 'close', 'closes',
    'closing', 'finish', 'finishes', 'dismissal', 'hours', 'bell', 'bells', 'lunch', 'break', 'breaks', 'recess', 'interval', 'reporting',
  ],
  register: ['register', 'registration', 'enroll', 'enrol', 'enrollment', 'enrolment', 'admit', 'admission', 'add', 'onboard', 'newstudent'],
};

/** Phrases joined into one word before splitting, so "how many" and "time table" match as one. */
const PHRASES: [RegExp, string][] = [
  [/\bhow\s+many\b/g, 'howmany'],
  [/\bhow\s+much\b/g, 'howmuch'],
  [/\ball\s+(?:the\s+)?classes\b|\bwhole\s+school\b|\ball\s+sections\b/g, 'allclasses'],
  [/\bclass\s*-?\s*wise\b|\bsection\s*-?\s*wise\b/g, 'classwise'],
  [/\bshow\s+(?:all|more|everything|full)\b|\bfull\s+list\b|\bsee\s+all\b|\bview\s+all\b/g, 'showall'],
  [/\btime\s*-?\s*table\b/g, 'timetable'],
  [/\b(?:whole|full|entire|complete)\s+week\b/g, 'weekly'],
  [/\bwhat\s+(?:can|do)\s+you\s+(?:do|know)\b|\bwhat\s+can\s+i\s+ask\b/g, 'whatcanyoudo'],
  [/\bclass\s+teacher\b/g, 'classteacher'],
  [/\breport\s+card\b/g, 'reportcard'],
  [/\bthank\s+you\b/g, 'thankyou'],
  [/\b(?:not|didn'?t|did not|haven'?t|have not|hasn'?t|has not|yet to)\s+(?:been\s+)?(?:paid|pay|cleared|clear)\b/g, 'notpaid'],
  [/\bcould\s*n'?o?t\s+answer\b|\bnot\s+answered\b/g, 'unanswered'],
  [/\b(?:last|previous|prev|past)\s+(?:academic\s+|school\s+)?year\b/g, ' lastyear '],
  [/\b(?:this|current|present)\s+(?:academic\s+|school\s+)?year\b/g, ' thisyear '],
  [/\byear\s*-?\s*wise\b|\byear\s+on\s+year\b|\bevery\s+year\b/g, ' yearwise '],
  [/\bthis\s+month\b/g, ' thismonth '],
  [/\blast\s+month\b|\bprevious\s+month\b/g, ' lastmonth '],
  [/\bthis\s+week\b/g, ' thisweek '],
  [/\bday\s+after\s+tomorrow\b/g, ' dayaftertomorrow '],
  [/\bright\s+now\b/g, ' now '],
  [/\bnew\s+(?:student|admission|kid|child|pupil)s?\b/g, ' newstudent student '],
];

const WORD_TO_CANON = new Map<string, string>();
for (const [canon, words] of Object.entries(SYNONYMS)) for (const w of words) if (!WORD_TO_CANON.has(w)) WORD_TO_CANON.set(w, canon);

/** Words that are never a name. */
const STOP = new Set([
  'the', 'a', 'an', 'is', 'are', 'was', 'were', 'of', 'in', 'on', 'for', 'to', 'from', 'and', 'or', 'with', 'by', 'at',
  'me', 'please', 'pls', 'plz', 'kindly', 'want', 'need', 'know', 'about', 'there', 'their', 'his', 'her', 'he', 'she',
  'it', 'this', 'that', 'these', 'those', 'has', 'have', 'had', 'does', 'did', 'will', 'would', 'should', 'only', 'just',
  'also', 'any', 'some', 'many', 'much', 'more', 'than', 'above', 'below', 'over', 'under', 'greater', 'less', 'minimum',
  'min', 'max', 'maximum', 'rs', 'rupees', 'inr', 'amount', 'section', 'sec', 'grade', 'std', 'standard', 'today',
  'tomorrow', 'yesterday', 'day', 'days', 'week', 'month', 'year', 'when', 'where', 'how', 'whats', 'what', 'why', 'whom',
  'whose', 'our', 'we', 'us', 'you', 'your', 'yours', 'be', 'been', 'being', 'yes', 'no', 'not', 'up', 'out', 'so',
  'thismonth', 'lastmonth', 'thisweek', 'thisyear', 'years', 'previous', 'earlier', 'past', 'overall', 'allyears', 'dayaftertomorrow', 'as', 'its', 'till', 'until', 'since', 'between', 'per',
  'school', 'again', 'other', 'else', 'first', 'last', 'th', 'st', 'nd', 'rd', 'lakh', 'lakhs', 'k', 'time',
  'top', 'biggest', 'highest', 'largest', 'teach', 'teaches', 'teaching', 'taking', 'take', 'parent', 'parents',
  'phone', 'phones', 'mobile', 'contact', 'contacts', 'name', 'send', 'sent', 'share', 'check', 'tell', 'let', 'go',
  'okay', 'sure', 'got', 'any', 'each', 'every', 'them', 'they', 'then', 'now', 'happening', 'going', 'left', 'here',
  'yet', 'still', 'already', 'lot', 'lots', 'please', 'thank', 'kind', 'class', 'classes', 'sections', 'number',
]);

const VOCAB = [...WORD_TO_CANON.keys()].filter((w) => w.length >= 4);

/** Edit distance (insert / delete / substitute / swap of neighbours). */
export const editDistance = (a: string, b: string): number => {
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j += 1) d[0][j] = j;
  for (let i = 1; i <= a.length; i += 1) {
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[a.length][b.length];
};

/** The vocabulary word a (possibly misspelt) word stands for, or null. */
const canonOf = (word: string): string | null => {
  const exact = WORD_TO_CANON.get(word);
  if (exact) return exact;
  if (word.length < 4 || /\d/.test(word)) return null;
  const allowed = word.length >= 8 ? 2 : 1;
  let best: { w: string; d: number } | null = null;
  for (const v of VOCAB) {
    // slips are rarely in the first letter: "studnets", "feess", "collecton"
    if (v[0] !== word[0] || Math.abs(v.length - word.length) > allowed) continue;
    const dist = editDistance(word, v);
    if (dist <= allowed && (!best || dist < best.d)) best = { w: v, d: dist };
  }
  return best ? (WORD_TO_CANON.get(best.w) ?? null) : null;
};

// ------------------------------------------------------------------ dates

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const DAYS: Record<string, number> = {
  monday: 1, mon: 1, tuesday: 2, tue: 2, tues: 2, wednesday: 3, wed: 3, thursday: 4, thu: 4, thur: 4, thurs: 4,
  friday: 5, fri: 5, saturday: 6, sat: 6, sunday: 7, sun: 7,
};
const DAY_WORDS = Object.keys(DAYS);

const iso = (d: Date) => d.toISOString().slice(0, 10);
const addDays = (isoDate: string, n: number) => {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return iso(d);
};
/** 1 = Monday ... 7 = Sunday. */
export const dowOf = (isoDate: string) => {
  const d = new Date(`${isoDate}T00:00:00Z`).getUTCDay();
  return d === 0 ? 7 : d;
};
const validDate = (y: number, m: number, d: number): string | null => {
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d ? iso(dt) : null;
};
const monthIndex = (w: string) => {
  if (w.length < 3) return -1;
  return MONTHS.findIndex((m) => w.startsWith(m) && (w.length <= 3 || 'january february march april may june july august september october november december'.split(' ').some((full) => full.startsWith(w))));
};

// ------------------------------------------------------------- entities

export interface ClassRef {
  class_id: number;
  class_name: string;
  class_order: number | null;
  sections: { section_id: number; section_name: string }[];
}

export interface Parsed {
  /** Cleaned text. */
  text: string;
  /** All tokens after cleaning. */
  tokens: string[];
  /** canonical vocabulary words found. */
  words: Set<string>;
  /** The same, without words guessed from misspellings. */
  exact: Set<string>;
  /** A date range ("today", "this month", "31 december"), when one was named. */
  dateFrom?: string;
  dateTo?: string;
  /** Wording of the range for replies: "today", "this month", "31 Dec 2026". */
  dateLabel?: string;
  /** A weekday (1-7), from a day name or a single date. */
  day?: number;
  dayLabel?: string;
  amount?: number;
  period?: number;
  classId?: number;
  sectionId?: number | null;
  /** Leftover words that may be a person's name or a registration / employee number. */
  nameWords: string[];
  /** "show all" / "full list". */
  showAll: boolean;
  /** Which school year: every year ("all years", "year wise"), "last", "current", or a year name ("2024-25"). */
  year?: 'all' | 'last' | 'current' | string;
}

const ROMAN = ['', 'i', 'ii', 'iii', 'iv', 'v', 'vi', 'vii', 'viii', 'ix', 'x', 'xi', 'xii'];
const WORD_NUM = ['', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];
const ORDINAL = ['', 'first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth', 'eleventh', 'twelfth'];

/** The ways people write a class: "5", "v", "5th", "five", "class 5" -> "5"; "LKG" -> "lkg". */
const classAliases = (name: string): string[] => {
  const base = name.toLowerCase().replace(/\b(class|grade|std|standard)\b/g, '').replace(/[^a-z0-9]/g, '');
  if (!base) return [];
  const aliases = new Set([base]);
  let n = /^\d+$/.test(base) ? Number(base) : ROMAN.indexOf(base);
  if (n <= 0) n = WORD_NUM.indexOf(base);
  if (n > 0 && n <= 12) {
    aliases.add(String(n));
    aliases.add(ROMAN[n]);
    aliases.add(WORD_NUM[n]);
    aliases.add(ORDINAL[n]);
    aliases.add(`${n}${n === 1 ? 'st' : n === 2 ? 'nd' : n === 3 ? 'rd' : 'th'}`);
  }
  // single letters "i" / "v" / "x" are too easy to hit by accident: only as "class v", handled with the prefix.
  return [...aliases].filter((a) => a.length > 1 || /\d/.test(a));
};
const shortRoman = (name: string): string | null => {
  const base = name.toLowerCase().replace(/\b(class|grade|std|standard)\b/g, '').replace(/[^a-z0-9]/g, '');
  const n = /^\d+$/.test(base) ? Number(base) : ROMAN.indexOf(base);
  return n > 0 && n <= 12 && ROMAN[n].length === 1 ? ROMAN[n] : null;
};

const CLASS_PREFIX = new Set(['class', 'grade', 'std', 'standard', 'in', 'of', 'for', 'only', 'to']);

/**
 * `names`: words of the school's student / staff names. Such a word is never guessed as a misspelt vocabulary word
 * ("reddy" is a surname, not "ready").
 */
export const parse = (message: string, classes: ClassRef[], names?: ReadonlySet<string>): Parsed => {
  let text = message.toLowerCase().replace(/[’`]/g, "'").replace(/₹/g, ' rs ');
  text = text.replace(/(\d),(?=\d{2,3}\b)/g, '$1');
  for (const [re, word] of PHRASES) text = text.replace(re, ` ${word} `);
  text = text.replace(/'s\b/g, '').replace(/'/g, '');
  text = text
    .replace(/[^a-z0-9\-/.\s]/g, ' ')
    .replace(/(?<!\d)\.|\.(?!\d)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const tokens = text ? text.split(' ') : [];
  const used = new Array<boolean>(tokens.length).fill(false);
  const out: Parsed = { text, tokens, words: new Set(), exact: new Set(), nameWords: [], showAll: tokens.includes('showall') };
  tokens.forEach((t, i) => t === 'showall' && (used[i] = true));
  const today = todayInIndia();
  const year = Number(today.slice(0, 4));

  const setDate = (d: string, label: string) => {
    out.dateFrom = d;
    out.dateTo = d;
    out.dateLabel = label;
    out.day = dowOf(d);
    out.dayLabel = label;
  };

  // dates and ranges
  tokens.forEach((t, i) => {
    if (used[i]) return;
    const mark = () => (used[i] = true);
    if (t === 'today' || t === 'tdy' || t === 'todays') return (setDate(today, 'today'), mark());
    if (t === 'tomorrow' || t === 'tmrw' || t === 'tomorow' || t === 'tommorow' || t === 'tommorrow') return (setDate(addDays(today, 1), 'tomorrow'), mark());
    if (t === 'dayaftertomorrow') return (setDate(addDays(today, 2), 'day after tomorrow'), mark());
    if (t === 'yesterday' || t === 'yday' || t === 'yesterdays') return (setDate(addDays(today, -1), 'yesterday'), mark());
    if (t === 'thismonth') return ((out.dateFrom = `${today.slice(0, 8)}01`), (out.dateTo = today), (out.dateLabel = 'this month'), mark());
    if (t === 'lastmonth') {
      const first = new Date(Date.UTC(year, Number(today.slice(5, 7)) - 2, 1));
      const last = new Date(Date.UTC(year, Number(today.slice(5, 7)) - 1, 0));
      return ((out.dateFrom = iso(first)), (out.dateTo = iso(last)), (out.dateLabel = 'last month'), mark());
    }
    if (t === 'thisweek') {
      return ((out.dateFrom = addDays(today, 1 - dowOf(today))), (out.dateTo = today), (out.dateLabel = 'this week'), mark());
    }
    let m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(t);
    if (m) {
      const d = validDate(+m[1], +m[2], +m[3]);
      if (d) return (setDate(d, d), mark());
    }
    m = /^(\d{1,2})[/-](\d{1,2})(?:[/-](\d{2,4}))?$/.exec(t);
    if (m) {
      const y = m[3] ? (m[3].length === 2 ? 2000 + +m[3] : +m[3]) : year;
      const d = validDate(y, +m[2], +m[1]);
      if (d) return (setDate(d, d), mark());
    }
    // "31 december [2026]" / "december 31" / "31st dec"
    const dayNum = /^(\d{1,2})(st|nd|rd|th)?$/.exec(t);
    const next = tokens[i + 1] ?? '';
    if (dayNum && monthIndex(next) >= 0) {
      const y = /^\d{4}$/.test(tokens[i + 2] ?? '') ? +tokens[i + 2] : year;
      const d = validDate(y, monthIndex(next) + 1, +dayNum[1]);
      if (d) {
        used[i + 1] = true;
        if (y !== year || /^\d{4}$/.test(tokens[i + 2] ?? '')) used[i + 2] = true;
        return (setDate(d, d), mark());
      }
    }
    const mi = monthIndex(t);
    if (mi >= 0) {
      const dn = /^(\d{1,2})(st|nd|rd|th)?$/.exec(next);
      if (dn) {
        const d = validDate(year, mi + 1, +dn[1]);
        if (d) return (setDate(d, d), (used[i + 1] = true), mark());
      }
      // a whole month: "in november"
      const y = /^\d{4}$/.test(next) ? +next : Number(today.slice(5, 7)) >= mi + 1 ? year : year - 1;
      const first = validDate(y, mi + 1, 1) as string;
      const last = iso(new Date(Date.UTC(y, mi + 1, 0)));
      out.dateFrom = first;
      out.dateTo = last < today ? last : today;
      out.dateLabel = new Date(`${first}T00:00:00Z`).toLocaleString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });
      if (/^\d{4}$/.test(next)) used[i + 1] = true;
      return mark();
    }
    if (DAYS[t]) {
      out.day = DAYS[t];
      out.dayLabel = DAY_WORDS.find((w) => DAYS[w] === DAYS[t] && w.length > 4) ?? t;
      out.dayLabel = out.dayLabel.charAt(0).toUpperCase() + out.dayLabel.slice(1);
      return mark();
    }
    return undefined;
  });

  // amounts: "above 10000", "more than 5k", "over rs 1 lakh", "> 2000"
  tokens.forEach((t, i) => {
    if (used[i] || !['above', 'over', 'greater', 'more', 'min', 'minimum', 'atleast', 'least', 'exceeding', 'rs', 'rupees', '>'].includes(t)) return;
    for (let j = i + 1; j <= i + 3 && j < tokens.length; j += 1) {
      const m = /^(\d+(?:\.\d+)?)(k|l|lakh|lakhs)?$/.exec(tokens[j]);
      if (!m) continue;
      let v = Number(m[1]);
      const unit = m[2] ?? (['k', 'lakh', 'lakhs', 'l'].includes(tokens[j + 1] ?? '') ? tokens[j + 1] : '');
      if (unit === 'k') v *= 1000;
      if (unit === 'l' || unit === 'lakh' || unit === 'lakhs') v *= 100000;
      if (!m[2] && unit) used[j + 1] = true;
      out.amount = v;
      for (let k = i; k <= j; k += 1) used[k] = true;
      return;
    }
  });

  // period number: "period 3", "3rd period", "p3"
  tokens.forEach((t, i) => {
    if (used[i]) return;
    const p = /^p(\d{1,2})$/.exec(t);
    if (p) return ((out.period = +p[1]), (used[i] = true));
    if ((t === 'period' || canonOf(t) === 'period') && !['class', 'classes', 'subject', 'subjects'].includes(t)) {
      const n = /^(\d{1,2})(st|nd|rd|th)?$/.exec(tokens[i + 1] ?? '');
      const before = /^(\d{1,2})(st|nd|rd|th)?$/.exec(tokens[i - 1] ?? '');
      const ord = ORDINAL.indexOf(tokens[i - 1] ?? '');
      if (n) return ((out.period = +n[1]), (used[i + 1] = true));
      if (before && !used[i - 1]) return ((out.period = +before[1]), (used[i - 1] = true));
      if (ord > 0) return ((out.period = ord), (used[i - 1] = true));
    }
    return undefined;
  });

  // class / section
  const byAlias = new Map<string, ClassRef>();
  for (const c of classes) for (const a of classAliases(c.class_name)) if (!byAlias.has(a)) byAlias.set(a, c);
  const sectionOf = (c: ClassRef, s: string | undefined) => (s ? c.sections.find((x) => x.section_name.toLowerCase() === s) : undefined);
  const pick = (c: ClassRef, sec?: { section_id: number }) => {
    out.classId = c.class_id;
    out.sectionId = sec ? sec.section_id : null;
  };
  for (let i = 0; i < tokens.length && out.classId === undefined; i += 1) {
    if (used[i]) continue;
    const t = tokens[i];
    const prev = tokens[i - 1] ?? '';
    // "5-a", "5a", "lkg-b", "v-a"
    const joined = /^([a-z0-9]+?)-?([a-z]|[a-z][a-z0-9]{0,9})$/.exec(t);
    if (joined) {
      for (const c of classes) {
        const aliases = new Set([...classAliases(c.class_name), ...(shortRoman(c.class_name) ? [shortRoman(c.class_name) as string] : [])]);
        if (t.includes('-')) {
          const [a, s] = t.split('-');
          const sec = sectionOf(c, s);
          if (aliases.has(a) && sec) {
            pick(c, sec);
            used[i] = true;
            if (['class', 'grade', 'std', 'standard'].includes(prev)) used[i - 1] = true;
            break;
          }
        } else if (/^\d/.test(t)) {
          const a = joined[1];
          const sec = sectionOf(c, joined[2]);
          if (aliases.has(a) && sec && /^\d+$/.test(a)) {
            pick(c, sec);
            used[i] = true;
            if (['class', 'grade', 'std', 'standard'].includes(prev)) used[i - 1] = true;
            break;
          }
        }
      }
      if (out.classId !== undefined) break;
    }
    const roman = classes.find((c) => shortRoman(c.class_name) === t);
    const c = byAlias.get(t) ?? (roman && ['class', 'grade', 'std', 'standard'].includes(prev) ? roman : undefined);
    if (!c) continue;
    const plainNumber = /^\d+$/.test(t);
    const nextT = tokens[i + 1] ?? '';
    const afterSection = nextT === 'section' || nextT === 'sec' ? tokens[i + 2] : nextT;
    const sec = sectionOf(c, afterSection);
    const classy = CLASS_PREFIX.has(prev) || ['class', 'th', 'grade', 'std'].includes(nextT) || !!sec || !plainNumber;
    if (!classy) continue;
    used[i] = true;
    if (['class', 'grade', 'std', 'standard'].includes(prev)) used[i - 1] = true;
    if (['class', 'th', 'grade', 'std'].includes(nextT)) used[i + 1] = true;
    if (sec) {
      used[tokens.indexOf(afterSection, i + 1)] = true;
      if (nextT === 'section' || nextT === 'sec') used[i + 1] = true;
    }
    pick(c, sec);
  }

  // school year: "2024-25" / "2025-2026", "last year", "this year", "all years" / "total years" / "year wise"
  tokens.forEach((t, i) => {
    const m = /^(20\d{2})[-/](\d{2}|20\d{2})$/.exec(t);
    if (m && Number(m[2].slice(-2)) === (Number(m[1]) + 1) % 100) {
      out.year = `${m[1]}-${m[2].slice(-2)}`;
      used[i] = true;
    }
  });
  if (!out.year) {
    if (tokens.includes('lastyear')) out.year = 'last';
    else if (tokens.includes('thisyear')) out.year = 'current';
    else if (tokens.some((t) => t === 'years' || t === 'yearwise' || t === 'allyears') || /\b(?:all|every|each)\s+(?:the\s+)?(?:academic\s+|school\s+)?year\b/.test(text)) out.year = 'all';
  }

  for (let i = 0; i < tokens.length; i += 1) {
    const t = tokens[i];
    // a common word ("does", "when") is never guessed as a misspelt vocabulary word ("does" -> dues)
    const canon = used[i] ? null : (WORD_TO_CANON.get(t) ?? (STOP.has(t) || names?.has(t) ? null : canonOf(t)));
    if (canon) out.words.add(canon);
    if (canon && WORD_TO_CANON.get(t) === canon) out.exact.add(canon);
    if (used[i] || canon || STOP.has(t)) continue;
    if (/^[a-z]{3,}$/.test(t) || /^[a-z]+\d+[a-z0-9]*$/.test(t)) out.nameWords.push(t);
  }
  return out;
};

/** "₹4,12,500" */
export const rupees = (v: number) => `₹${v.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
/** "3 Dec 2026" */
export const niceDate = (isoDate: string | null | undefined) =>
  isoDate ? new Date(`${String(isoDate).slice(0, 10)}T00:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) : '';
export const todayIso = todayInIndia;
export const addDaysIso = addDays;
