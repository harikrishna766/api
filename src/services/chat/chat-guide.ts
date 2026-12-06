/**
 * App guide for the school assistant: fixed answers to "what is this application" and "how do I ..." questions
 * (how to register a student, what details are needed, how to collect fees, ...). No AI and no data lookups:
 * each topic is a short, hand-written explanation of the real screens, chosen by keywords and shown according to
 * the user's role (a parent asking how to collect fees is told the school office does it).
 */
import { ROLE_NAMES } from '../../models';
import type { RoleName } from '../../models';

export const GUIDE_INTENT = 'guide';

interface GuideButton {
  label: string;
  message?: string;
  link?: string;
  style?: 'primary' | 'danger';
}
export interface GuideReply {
  intent: string;
  text: string;
  lines?: string[];
  table?: { columns: string[]; rows: string[][] };
  buttons?: GuideButton[];
  context: null;
}

const R = ROLE_NAMES;
const MANAGERS: readonly RoleName[] = [R.SUPER_ADMIN, R.ADMIN, R.PRINCIPAL];
const REGISTRARS: readonly RoleName[] = [...MANAGERS, R.CLASS_TEACHER];
const STAFF: readonly RoleName[] = [...MANAGERS, R.CLASS_TEACHER, R.TEACHER];
const CASHIERS: readonly RoleName[] = [...MANAGERS, R.ACCOUNTANT];
const FAMILY: readonly RoleName[] = [R.PARENT, R.STUDENT];
const EVERYONE: readonly RoleName[] = [...STAFF, R.ACCOUNTANT, ...FAMILY];

interface Topic {
  id: string;
  /** The question as shown on a suggestion button. */
  question: string;
  /** Who does this in the app. Others are told who to ask. */
  roles: readonly RoleName[];
  /** The message must match one of these to pick the topic. */
  must: RegExp[];
  /** Each match adds a little (to choose between close topics). */
  boost?: RegExp[];
  /** Who to ask when the user's role can't do it. */
  otherwise?: string;
  answer: (role: RoleName, school: string) => Omit<GuideReply, 'intent' | 'context'>;
}

const STUDENT_DETAILS: string[][] = [
  ['Student', 'Full name, gender, date of birth (2 to 25 years old), blood group, Aadhaar number'],
  ['Class', 'Class and section the student joins, admission date (not in the future)'],
  ['Father', "Name, mobile number, Aadhaar number"],
  ['Mother', "Name, mobile number, Aadhaar number"],
  ['Contact', 'Parent email: the parent and student logins are sent here'],
  ['Address', 'House / street, state, district, city or town, 6-digit PIN code'],
  ['Other', 'Nationality, religion, caste category'],
  ['Later', "Photo and Aadhaar copy: uploaded by the parent from Documents after the first sign-in"],
];

const TOPICS: Topic[] = [
  {
    id: 'about',
    question: 'What is this application?',
    roles: EVERYONE,
    must: [/\b(app|apps|application|software|system|portal|website|site|erp|product)\b/, /\bwhat (is|does) this\b/, /\babout (this|the|your)\b/, /\bhow to use\b/, /\bfeatures?\b/, /\bmodules?\b/],
    answer: (role, school) => {
      const family = FAMILY.includes(role);
      const lines = family
        ? [
            'My fees: what is due, what is overdue, payment history and receipts to download.',
            'My timetable: the class timetable, one day at a time on phones.',
            'My exams: upcoming exams and the paper schedule.',
            'My results: published marks and report cards.',
            "Documents: upload the student's photo and Aadhaar copy.",
            'Change password: from the menu at the top.',
          ]
        : [
            'Students: admissions (one by one or from Excel), family details, student and parent logins.',
            'Staff: teachers and other staff, their classes and subjects, staff logins.',
            'Classes & subjects, Class lists: sections, subjects, roll numbers, section moves and promotion to the next year.',
            'Timetable: bell timings, class timetables, teacher timetables and free teachers for substitution.',
            'Exams, Marks entry, Results: exam schedules, marks sheets, report cards and publishing results.',
            'Fee setup, Fee collection, Fee receipts, Fee reports: fee structure, collecting fees with receipts, dues and defaulters.',
            'Settings and Masters: school years, result settings, departments, teacher roles and subjects.',
          ];
      return {
        text: `This is ${school}'s school management application. It keeps the school's records in one place, and each person sees only what their login allows. ${family ? 'Parents and students can see:' : 'The main parts are:'}`,
        lines: [...lines, 'And this assistant: ask questions in plain words, for example "fee defaulters" or "timetable tomorrow", or ask "how to ..." for help with any screen.'],
        buttons: guideButtons(role, 'about'),
      };
    },
  },
  {
    id: 'register_student',
    question: 'How to register a student?',
    roles: REGISTRARS,
    must: [/\bregist/, /\badmi(t|ssion)/, /\benrol/, /\bnew (student|kid|child|pupil)/, /\badd(ing)? (a |new |one )?(student|child|kid)/, /\bjoin(ing)? (a |new )?(student|child)/],
    boost: [/\bstudent|child|kid|pupil/, /\bdetails?|form|fields?|questions?|information|info|documents?|required|needed|need\b/],
    otherwise: 'Admissions are done by the school office. Please contact the school to register a student.',
    answer: () => ({
      text: 'To register (admit) a student, either answer my questions here in the chat, or use the Students screen:',
      lines: [
        '1. Open Students and press "New admission".',
        '2. Fill in the details below and choose the class and section.',
        '3. Press Save. The app gives a registration number (also the student\'s user ID), creates the student login and, for a new family, a parent login, and emails both to the parent.',
        "4. Brothers and sisters: the family is found by the father's or mother's Aadhaar, so the child is linked to the same parent login. Use \"Find family\" to check first.",
        '5. Many students at once: "Excel upload" with the template ("Download template").',
        'Details needed:',
      ],
      table: { columns: ['Part', 'Details'], rows: STUDENT_DETAILS },
      buttons: [
        { label: 'Register a student here', message: 'register a new student', style: 'primary' },
        { label: 'Open Students', link: '/students' },
        { label: 'How to upload students from Excel?', message: 'how to upload students from excel' },
      ],
    }),
  },
  {
    id: 'bulk_upload',
    question: 'How to upload students from Excel?',
    roles: REGISTRARS,
    must: [/\bexcel|bulk|template|import|spreadsheet|csv|xlsx\b/, /\b(upload|add) (many|all|multiple)/],
    boost: [/\bstudents?\b/],
    otherwise: 'Uploads are done by the school office.',
    answer: (role) => ({
      text: 'To add many students (or staff) at once from Excel:',
      lines: [
        '1. Open Students (or Staff) and press "Download template".',
        '2. Fill one row per person. Write the class and section by name (for example 5 and A). Keep the column headings as they are.',
        '3. Press "Excel upload" and choose the file.',
        '4. Every row is checked first with the same rules as a single admission. If any row has a mistake, nothing is saved and each mistake is listed with its row number. Fix the file and upload it again.',
        '5. Logins are created and emailed for each new student, parent and staff member, just like single admissions.',
      ],
      buttons: [{ label: 'Open Students', link: '/students' }, ...(MANAGERS.includes(role) ? [{ label: 'Open Staff', link: '/staff' }] : [])],
    }),
  },
  {
    id: 'edit_student',
    question: 'How to change a student\'s details?',
    roles: STAFF,
    must: [/\b(edit|update|change|correct|modify|fix|wrong)\b.*\b(student|name|dob|birth|address|phone|mobile|details)/, /\b(find|search) (a |the )?student/, /\bstudent.*\b(edit|update|correct)/, /\b(left|leaving|tc|transfer certificate|inactive)\b/],
    otherwise: 'Student details are changed by the school office. Please contact the school with the correction.',
    answer: () => ({
      text: "To find a student or change their details:",
      lines: [
        "1. Open Students and search by the student's or a parent's name, the registration number or the father's phone, or filter by class and status.",
        '2. Press Edit on the student, correct the details and Save. Only the changed fields are saved.',
        '3. A student who leaves: set the status to Inactive. Their login stops working and their future fee dues are cancelled.',
        '4. A lost password: "Resend login" creates a new temporary password for the student or parent.',
        '5. Class or section changes are done in Class lists, not in the student form.',
      ],
      buttons: [{ label: 'Open Students', link: '/students' }, { label: 'Open Class lists', link: '/class-lists' }],
    }),
  },
  {
    id: 'staff_add',
    question: 'How to add a teacher or staff member?',
    roles: MANAGERS,
    must: [/\b(add|regist|new|create|join|appoint|recruit)\w*\b.*\b(staff|teacher|employee|principal|accountant|faculty)/, /\b(staff|teacher)s? (registration|joining|details)/],
    otherwise: 'Staff are added by the admin or principal.',
    answer: () => ({
      text: 'To add a teacher or other staff member:',
      lines: [
        '1. Open Staff and press "Add staff".',
        '2. Fill in personal details, the role (principal, class teacher, teacher or accountant) and the department.',
        '3. For a class teacher, choose the class they look after. For teachers, use "+ Add class & subject" for each class and subject they teach. The timetable only offers teachers mapped to that class and subject.',
        '4. Save. The app gives an employee number (the staff user ID) and emails the login details.',
        '5. Many staff at once: "Excel upload" with the template.',
      ],
      buttons: [{ label: 'Open Staff', link: '/staff' }],
    }),
  },
  {
    id: 'classes',
    question: 'How to set up classes and subjects?',
    roles: STAFF,
    must: [/\b(add|create|new|set ?up|rename|delete|remove)\b.*\b(class|classes|section|sections|subject|subjects)\b/, /\b(class|section|subject)s? (setup|creation)/, /\bperiods per week\b/],
    otherwise: 'Classes are set up by the school office.',
    answer: () => ({
      text: 'Classes, sections and subjects are set up in "Classes & subjects" (admin and principal can change them):',
      lines: [
        '1. Add the classes (LKG, UKG, 1, 2 ...). The arrows change their order.',
        '2. "Add sections" for classes with more than one section (A, B ...).',
        '3. "Choose subjects" for each class and set the periods per week. The timetable uses these.',
        '4. Subjects, departments and teacher roles themselves are listed in Masters.',
      ],
      buttons: [{ label: 'Open Classes & subjects', link: '/classes' }, { label: 'Open Masters', link: '/masters' }],
    }),
  },
  {
    id: 'class_lists',
    question: 'How to promote students to the next class?',
    roles: STAFF,
    must: [/\bpromot/, /\broll ?(no|nos|number|numbers)\b/, /\bassign\w*\b.*\b(class|section)/, /\b(move|change|shift)\w*\b.*\bsection/, /\bnext (class|year)\b/],
    otherwise: 'Class changes are done by the school office.',
    answer: () => ({
      text: 'Class lists hold which student sits in which class and section each year (admin and principal can change them):',
      lines: [
        '1. "Assign students": place students without a class for the current year.',
        '2. "Move section": move a student from 5-A to 5-B. Every move is kept in "Section moves".',
        '3. "Roll numbers": number a section automatically (by name) or edit them one by one.',
        '4. Year end: first add the new year in Settings → School years, then "Promote". Choose who goes up, who stays back and who left. Promotion places them in the next class for the new year.',
      ],
      buttons: [{ label: 'Open Class lists', link: '/class-lists' }, { label: 'Open Settings', link: '/settings' }],
    }),
  },
  {
    id: 'academic_year',
    question: 'How to start a new academic year?',
    roles: MANAGERS,
    must: [/\b(academic|school|new|next) year\b/, /\byear (setup|change|end)\b/],
    otherwise: 'School years are set by the admin or principal.',
    answer: () => ({
      text: 'School years are kept in Settings → School years:',
      lines: [
        '1. "Add year" with its name (for example 2027-28), start and end dates.',
        '2. "Make current" when the new year begins. Fees, timetables, exams and class lists use the current year.',
        '3. Then promote students in Class lists and set up the fees for the new year in Fee setup ("Copy" helps).',
      ],
      buttons: [{ label: 'Open Settings', link: '/settings' }],
    }),
  },
  {
    id: 'fee_setup',
    question: 'How to set up fees?',
    roles: CASHIERS,
    must: [/\bfees? (setup|set up|structure|heads?|installments?|terms?|plan|amounts?)\b/, /\bset ?up (the )?fees?\b/, /\b(create|add|change|increase) (a |the )?fees?\b/, /\boptional fees?|transport fees?|bus fees?\b/],
    otherwise: 'Fees are set up by the school office.',
    answer: (role) => ({
      text: `Fees are set up in Fee setup, in four steps${role === R.ACCOUNTANT ? ' (accountants can view; admin and principal change them)' : ''}:`,
      lines: [
        '1. Fee heads: the kinds of fee, such as Tuition, Books or Transport (recurring or one-time).',
        '2. Installments: the terms and their due dates, with late fee and grace days if you charge one.',
        '3. Class fees: the amount of each head per installment for each class, then "Save & apply to students". This creates every student\'s dues. "Copy" copies one class to others.',
        '4. Optional fees: heads only some students pay (for example Transport), assigned student by student.',
      ],
      buttons: [{ label: 'Open Fee setup', link: '/fee-setup' }],
    }),
  },
  {
    id: 'fee_collect',
    question: 'How to collect fees?',
    roles: CASHIERS,
    must: [/\bcollect\w*\b/, /\b(take|accept|receive)\w*\b.*\b(fee|fees|payment)/, /\breceipts?\b/, /\bconcession|discount|waive|late fee\b/, /\bpay\w*\b.*\bfees?\b|\bfees?\b.*\bpay\w*\b/],
    answer: () => ({
      text: 'To collect a fee:',
      lines: [
        '1. Open Fee collection and search the student by name or registration number.',
        '2. The screen shows every due, overdue amounts, arrears from earlier years and late fees.',
        '3. Tick the dues being paid ("Chosen dues") or enter an amount. The amount clears the oldest dues first.',
        '4. Choose the mode (cash, UPI, card, cheque, bank transfer) with its reference number, and collect.',
        '5. The receipt opens. Download or print the PDF. All receipts are listed in Fee receipts.',
        '6. Admin and principal can also add a concession, waive a late fee or cancel a receipt (with a reason).',
      ],
      buttons: [{ label: 'Open Fee collection', link: '/fees' }, { label: 'Open Fee receipts', link: '/fee-receipts' }],
    }),
  },
  {
    id: 'fee_reports',
    question: 'How to see fee dues and defaulters?',
    roles: CASHIERS,
    must: [/\bdefaulters?\b/, /\b(dues?|pending|overdue|balance) (report|list)\b/, /\bfees? reports?\b/, /\breminders?\b/],
    answer: () => ({
      text: 'Fee reports has three views:',
      lines: [
        '1. Dues: what each class owes, then each student in it.',
        '2. Defaulters: students with overdue fees, with filters. "Send reminders" emails their parents.',
        '3. Collection: money collected by day, mode, fee head or staff member.',
        'You can also ask me directly, for example "fee defaulters above 10000" or "collection this month".',
      ],
      buttons: [{ label: 'Open Fee reports', link: '/fee-reports' }, { label: 'Fee defaulters list', message: 'fee defaulters list' }],
    }),
  },
  {
    id: 'timetable',
    question: 'How to make the timetable?',
    roles: STAFF,
    must: [/\btime ?tables?\b/, /\bbell|timings?|school days\b/, /\bsubstitut|free teachers?\b/, /\bperiods?\b/],
    answer: (role) => ({
      text: STAFF.includes(role) && !MANAGERS.includes(role) ? 'Your own periods are in Timetable → My timetable. Admin and principal make the class timetables like this:' : 'To make the timetable (admin and principal):',
      lines: [
        '1. Timetable → Timings: "Set up timings" with the periods, breaks and lunch, the school days, and which classes follow which timing.',
        '2. Class timetables: open a class, fill each period with a subject and a teacher, then "Save changes". Clashes and teachers not mapped to the subject are shown in the cell.',
        '3. "Publish" when it is ready. Teachers, parents and students then see it. Changes after publishing ask for a reason and are kept in Changes.',
        '4. "Copy from…" copies another section\'s timetable as a start.',
        '5. Teachers tab: any teacher\'s week, and who is free in a period, for substitutions.',
      ],
      buttons: [{ label: 'Open Timetable', link: '/timetable' }],
    }),
  },
  {
    id: 'exams',
    question: 'How to create an exam?',
    roles: STAFF,
    must: [/\bexams?|examinations?|tests?\b/],
    boost: [/\b(create|add|new|schedule|plan|conduct)\b/],
    answer: () => ({
      text: 'To create an exam (admin and principal):',
      lines: [
        '1. Open Exams, add the exam (for example Quarterly) with its dates and classes, and "Create as draft".',
        '2. Open it and fill in the paper schedule for each class: date, time and maximum marks per subject.',
        '3. "Copy to other classes" saves typing when classes share a schedule.',
        '4. "Publish" to show it to teachers, parents and students.',
        '5. Later changes: "Reschedule" or cancel a paper, or "Cancel exam".',
      ],
      buttons: [{ label: 'Open Exams', link: '/exams' }],
    }),
  },
  {
    id: 'marks',
    question: 'How to enter marks and publish results?',
    roles: [...MANAGERS, R.CLASS_TEACHER],
    must: [/\bmarks?\b/, /\bresults?\b/, /\breport ?cards?\b/, /\bgrades?|ranks?\b/],
    otherwise: 'Marks are entered by class teachers, and results are published by the principal.',
    answer: () => ({
      text: 'Marks and results:',
      lines: [
        '1. Marks entry: the class teacher opens the exam and class and presses "Enter marks". Marks can also be typed in Excel ("Download Excel", then "Upload Excel").',
        '2. "Submit sheet" when a subject is complete. Admin or principal can "Reopen" it for corrections.',
        '3. "Progress & results": see which sheets are still open, then "Lock results" and "Publish results".',
        '4. After publishing, parents and students see marks and report cards in My results. Corrections are made in Results with a reason.',
        'Grade bands and pass marks are in Settings → Results.',
      ],
      buttons: [{ label: 'Open Marks entry', link: '/marks' }, { label: 'Open Results', link: '/results' }],
    }),
  },
  {
    id: 'password',
    question: 'How to change my password?',
    roles: EVERYONE,
    must: [/\bpass ?words?\b/, /\bforgot|forget|reset\b/, /\b(can'?t|cannot|unable to|not able to) (log|sign)/, /\blocked\b/],
    answer: (role) => ({
      text: 'Passwords:',
      lines: [
        'Change it from the menu at the top: "Change password". At the first sign-in the app asks you to change the temporary password.',
        'A strong password needs a capital letter, a small letter, a number and a symbol.',
        FAMILY.includes(role)
          ? 'Forgot it? Ask the school office for a new temporary password. They use "Resend login", and it is emailed to the parent email.'
          : 'Forgot it? The admin or principal can send a new temporary password: Students → "Resend login" for families, or Staff → "Resend login" for staff.',
      ],
      buttons: [{ label: 'Change password', link: '/change-password' }],
    }),
  },
  {
    id: 'login',
    question: 'What is my user ID?',
    roles: EVERYONE,
    must: [/\b(log ?in|sign ?in)\b/, /\buser ?(id|name)\b/, /\bcredentials?\b/],
    answer: () => ({
      text: 'User IDs and signing in:',
      lines: [
        'Students: the registration number, for example NPS001ST0001.',
        'Parents: the parent ID from the admission email, for example NPS001PA0001. One parent login covers all their children.',
        'Staff: the employee number, for example NPS001SF0001.',
        "Each school has its own sign-in link, /login/<school code>, that shows the school's logo and colours.",
        'The first password comes by email and must be changed at the first sign-in.',
      ],
    }),
  },
  {
    id: 'family_fees',
    question: 'How to see and pay fees?',
    roles: FAMILY,
    must: [/\bfees?\b/, /\bpay\w*\b/, /\breceipts?\b/],
    answer: () => ({
      text: 'Fees for your child:',
      lines: [
        'My fees shows what is due, what is overdue, the payment history and the receipts (download them as PDF).',
        'Fees are paid at the school office (cash, UPI, card, cheque or bank transfer). The receipt then appears in My fees.',
        'You can also ask me "how much fee is due" or "payment history".',
      ],
      buttons: [{ label: 'Open My fees', link: '/my-fees' }, { label: 'How much fee is due', message: 'how much fee is due' }],
    }),
  },
  {
    id: 'documents',
    question: 'How to upload the photo and Aadhaar copy?',
    roles: FAMILY,
    must: [/\bdocuments?|photos?|pictures?|aadhaa?r (copy|card)|upload\w*\b/],
    otherwise: "Photos and Aadhaar copies are uploaded by the parent or student from Documents after they sign in.",
    answer: () => ({
      text: "To upload the student's photo and Aadhaar copy:",
      lines: [
        '1. Open Documents and choose the child.',
        '2. Photo: PNG or JPG. Aadhaar copy: PNG, JPG or PDF.',
        '3. Upload. Uploading again replaces the old file.',
      ],
      buttons: [{ label: 'Open Documents', link: '/documents' }],
    }),
  },
  {
    id: 'family_school',
    question: 'How to see timetable, exams and results?',
    roles: FAMILY,
    must: [/\btime ?tables?|exams?|tests?|results?|marks?|report ?cards?\b/],
    answer: () => ({
      text: 'For your child:',
      lines: [
        'My timetable: the class timetable (one day at a time on phones).',
        'My exams: upcoming exams and the paper schedule.',
        'My results: marks and report cards once the school publishes them.',
        'Or ask me: "timetable tomorrow", "next exam", "latest results".',
      ],
      buttons: [{ label: 'Open My timetable', link: '/my-timetable' }, { label: 'Open My exams', link: '/my-exams' }, { label: 'Open My results', link: '/my-results' }],
    }),
  },
  {
    id: 'school_setup',
    question: 'How to change the school logo and colours?',
    roles: MANAGERS,
    must: [/\blogo|colou?rs?|branding|banner|theme\b/, /\b(new|add|register) (a )?school\b/, /\bschool (details|name|address)\b/],
    otherwise: 'School details are changed by the admin.',
    answer: () => ({
      text: 'School details and branding:',
      lines: [
        "Settings → School: the school's name, address, logo and its two colours (background and text). The whole app, the sign-in page and the browser tab follow them.",
        'A new school is registered by the super admin in Schools, which also changes its status.',
      ],
      buttons: [{ label: 'Open Settings', link: '/settings' }],
    }),
  },
];

/** "How to ...", "what details ...", "what is this app": a question about using the app, not about data. */
const HOW_TO = [
  /\bhow (to|do|can|should|will|would|does|could)\b/,
  /\b(steps?|process|procedure|explain|guide|tutorial|walk ?through|instructions?)\b/,
  /\bwhere (can|do|is|are|to|should)\b/,
  /\b(what|which) (all )?(details|information|info|fields|questions|documents|things)\b/,
  /\bwhat (do|does) (i|we|you) need\b/,
  /\b(required|needed|requirements?|mandatory)\b/,
  /\bwhat (is|are) (this|the|your) (app|application|software|system|portal|website|site)\b/,
  /\babout (this|the|your) (app|application|software|system|portal)\b/,
  /^(about|app|application|about app|about application)$/,
  /\bhow to use\b/,
  /\b(user ?id|username|login id|log in id)\b/,
];

const clean = (message: string) => message.toLowerCase().replace(/[^a-z0-9' ]+/g, ' ').replace(/\s+/g, ' ').trim();

const allowed = (t: Topic, role: RoleName) => t.roles.includes(role) || (role === R.SUPER_ADMIN && t.roles.some((r) => MANAGERS.includes(r)));

/** Guide questions for a role: the "about" answer and the help suggestions use them. */
const guideButtons = (role: RoleName, except?: string): GuideButton[] =>
  TOPICS.filter((t) => t.id !== except && allowed(t, role))
    .slice(0, 8)
    .map((t) => ({ label: t.question, message: t.question }));

export const isHowTo = (message: string) => {
  const t = clean(message);
  return HOW_TO.some((r) => r.test(t));
};

/** The topic a how-to question is about, preferring the ones the user's role can do. */
const topicFor = (text: string, role: RoleName): Topic | null => {
  let best: { t: Topic; score: number } | null = null;
  for (const t of TOPICS) {
    const hits = t.must.filter((r) => r.test(text)).length;
    if (!hits) continue;
    const score = hits * 10 + (t.boost ?? []).filter((r) => r.test(text)).length * 3 + (allowed(t, role) ? 4 : 0) - (t.id === 'about' ? 5 : 0);
    if (!best || score > best.score) best = { t, score };
  }
  return best?.t ?? null;
};

/** A guide answer, or null when the message isn't a how-to question about a known topic. */
export const guideReply = (message: string, role: RoleName, schoolName: string | null): GuideReply | null => {
  if (!isHowTo(message)) return null;
  const text = clean(message);
  const topic = topicFor(text, role);
  if (!topic) return null;
  if (!allowed(topic, role)) {
    return {
      intent: GUIDE_INTENT,
      text: topic.otherwise ?? "That's done by the school office with their own login.",
      buttons: guideButtons(role).slice(0, 4),
      context: null,
    };
  }
  return { intent: GUIDE_INTENT, ...topic.answer(role, schoolName ?? 'your school'), context: null };
};

/** One guide question for the role, added to the start suggestions. */
export const guideSuggestion = (role: RoleName): string => (REGISTRARS.includes(role) ? 'How to register a student?' : 'What is this application?');
