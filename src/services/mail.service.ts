import nodemailer, { Transporter } from 'nodemailer';
import { config } from '../config/environment';
import { escapeHtml, logger } from '../utils';

/**
 * `interactive`: emails a user is waiting for (single save, resend). `background`: bulk emails after an Excel upload.
 * Separate connection pools, so hundreds of queued bulk emails never delay an interactive one.
 */
export type MailChannel = 'interactive' | 'background';

const transporters: Partial<Record<MailChannel, Transporter>> = {};

const getTransporter = (channel: MailChannel = 'interactive'): Transporter => {
  transporters[channel] ??= nodemailer.createTransport({
    // Keep SMTP connections open and reuse them: TLS + login happen once, not for every email.
    pool: true,
    maxConnections: channel === 'background' ? 2 : 3,
    host: config.mail.host,
    port: config.mail.port,
    secure: config.mail.secure,
    auth: { user: config.mail.user, pass: config.mail.password },
    // Fail fast so an SMTP problem doesn't hold the HTTP request for minutes (defaults are 2 min).
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000,
  });
  return transporters[channel] as Transporter;
};

export interface AdminCredentialsMail {
  to: string;
  recipientName: string;
  schoolName: string;
  schoolCode: string;
  userId: string;
  password: string;
}

export interface ParentCredentialsMail {
  to: string;
  parentName: string;
  studentName: string;
  schoolName: string;
  userId: string;
  password: string;
}

/** Student login details, sent to the parent's email (students have no email of their own). */
export interface StudentCredentialsMail {
  to: string;
  parentName: string;
  studentName: string;
  schoolName: string;
  userId: string;
  password: string;
}

/** Login created for a staff member (teacher, class teacher, admin, principal). */
export interface StaffCredentialsMail {
  to: string;
  staffName: string;
  /** e.g. "teacher", "principal" */
  roleName: string;
  schoolName: string;
  userId: string;
  password: string;
}

/** New password for an existing login (POST /resendLoginDetails). */
export interface ResetLoginMail {
  to: string;
  recipientName: string;
  /** e.g. "parent" or "student" */
  loginKind: string;
  schoolName: string;
  userId: string;
  password: string;
}

/** One table of papers, e.g. one child's class timetable. */
export interface ExamNoticeSection {
  /** e.g. "Ravi - Class 5" */
  title: string;
  /** Date, time, subject, note (venue / "moved from ..."). */
  rows: Array<{ date: string; time: string; subject: string; note: string }>;
}

/** Exam published / paper changed / exam cancelled: sent to parents in the background. */
export interface ExamNoticeMail {
  to: string;
  parentName: string;
  schoolName: string;
  subject: string;
  /** First paragraph, plain text. */
  intro: string;
  sections: ExamNoticeSection[];
}

/** A titled table, e.g. one child's results. */
export interface TableSection {
  title: string;
  columns: string[];
  rows: string[][];
  /** A line under the table, e.g. "Total 412 / 500 (82.4%), Grade A2, Pass". */
  footer?: string;
}

export interface TableNoticeMail {
  to: string;
  parentName: string;
  schoolName: string;
  subject: string;
  intro: string;
  sections: TableSection[];
}

export const mailService = {
  /** A notice with one table per section (e.g. results per child). Returns true when accepted. Never throws. */
  async sendTableNotice(mail: TableNoticeMail, channel: MailChannel = 'background'): Promise<boolean> {
    const table = (section: TableSection) => `
      <p><strong>${escapeHtml(section.title)}</strong></p>
      <table cellpadding="6" style="border-collapse:collapse;border:1px solid #ddd">
        <tr>${section.columns.map((c) => `<th align="left">${escapeHtml(c)}</th>`).join('')}</tr>
        ${section.rows.map((r) => `<tr>${r.map((v) => `<td>${escapeHtml(v)}</td>`).join('')}</tr>`).join('')}
      </table>
      ${section.footer ? `<p>${escapeHtml(section.footer)}</p>` : ''}`;
    const html = `
      <p>Dear ${escapeHtml(mail.parentName)},</p>
      <p>${escapeHtml(mail.intro)}</p>
      ${mail.sections.map(table).join('')}
      <p>You can also see this after logging in.</p>
      <p>Regards,<br/>${escapeHtml(mail.schoolName)}</p>`;
    const text =
      `Dear ${mail.parentName},\n\n${mail.intro}\n\n` +
      mail.sections
        .map((s) => `${s.title}\n${s.rows.map((r) => `  ${r.join('  |  ')}`).join('\n')}${s.footer ? `\n  ${s.footer}` : ''}`)
        .join('\n\n') +
      '\n\nYou can also see this after logging in.\n';
    try {
      await getTransporter(channel).sendMail({ from: config.mail.from, to: mail.to, subject: mail.subject, text, html });
      return true;
    } catch (error) {
      logger.error(`Failed to send notice to ${mail.to}`, (error as Error).message);
      return false;
    }
  },

  /** Staff login created on /saveStaffDetails or /bulkUploadStaff. Returns true when accepted. Never throws. */
  async sendStaffCredentials(mail: StaffCredentialsMail, channel: MailChannel = 'interactive'): Promise<boolean> {
    const html = `
      <p>Dear ${escapeHtml(mail.staffName)},</p>
      <p>You have been added as <strong>${escapeHtml(mail.roleName)}</strong> at
      <strong>${escapeHtml(mail.schoolName)}</strong>. Your login details are:</p>
      <table cellpadding="6" style="border-collapse:collapse;border:1px solid #ddd">
        <tr><td><strong>User ID</strong></td><td>${escapeHtml(mail.userId)}</td></tr>
        <tr><td><strong>Password</strong></td><td>${escapeHtml(mail.password)}</td></tr>
      </table>
      <p>The password must be changed at first login.</p>
      <p>Regards,<br/>${escapeHtml(mail.schoolName)}</p>`;
    const text =
      `Dear ${mail.staffName},\n\n` +
      `You have been added as ${mail.roleName} at ${mail.schoolName}. Your login details are:\n\n` +
      `User ID: ${mail.userId}\nPassword: ${mail.password}\n\n` +
      'The password must be changed at first login.\n';
    try {
      await getTransporter(channel).sendMail({
        from: config.mail.from,
        to: mail.to,
        subject: `Your staff login details - ${mail.schoolName}`,
        text,
        html,
      });
      logger.info(`Staff credentials email sent for ${mail.userId}`);
      return true;
    } catch (error) {
      logger.error(`Failed to send staff credentials email for ${mail.userId}`, (error as Error).message);
      return false;
    }
  },


  /** Exam notice to a parent. Returns true when the SMTP server accepted it. Never throws. */
  async sendExamNotice(mail: ExamNoticeMail, channel: MailChannel = 'background'): Promise<boolean> {
    const table = (section: ExamNoticeSection) => `
      <p><strong>${escapeHtml(section.title)}</strong></p>
      <table cellpadding="6" style="border-collapse:collapse;border:1px solid #ddd">
        <tr><th align="left">Date</th><th align="left">Time</th><th align="left">Subject</th><th align="left"></th></tr>
        ${section.rows
          .map(
            (r) =>
              `<tr><td>${escapeHtml(r.date)}</td><td>${escapeHtml(r.time)}</td><td>${escapeHtml(r.subject)}</td><td>${escapeHtml(r.note)}</td></tr>`,
          )
          .join('')}
      </table>`;
    const html = `
      <p>Dear ${escapeHtml(mail.parentName)},</p>
      <p>${escapeHtml(mail.intro)}</p>
      ${mail.sections.map(table).join('')}
      <p>You can also see the schedule after logging in.</p>
      <p>Regards,<br/>${escapeHtml(mail.schoolName)}</p>`;
    const text =
      `Dear ${mail.parentName},\n\n${mail.intro}\n\n` +
      mail.sections
        .map((s) => `${s.title}\n${s.rows.map((r) => `  ${r.date}  ${r.time}  ${r.subject}${r.note ? `  (${r.note})` : ''}`).join('\n')}`)
        .join('\n\n') +
      '\n\nYou can also see the schedule after logging in.\n';
    try {
      await getTransporter(channel).sendMail({ from: config.mail.from, to: mail.to, subject: mail.subject, text, html });
      return true;
    } catch (error) {
      logger.error(`Failed to send exam notice to ${mail.to}`, (error as Error).message);
      return false;
    }
  },


  /** A new password was generated for an existing login. Returns true when the SMTP server accepted it. Never throws. */
  async sendResetLogin(mail: ResetLoginMail): Promise<boolean> {
    const html = `
      <p>Dear ${escapeHtml(mail.recipientName)},</p>
      <p>New ${escapeHtml(mail.loginKind)} login details for <strong>${escapeHtml(mail.schoolName)}</strong>:</p>
      <table cellpadding="6" style="border-collapse:collapse;border:1px solid #ddd">
        <tr><td><strong>User ID</strong></td><td>${escapeHtml(mail.userId)}</td></tr>
        <tr><td><strong>Password</strong></td><td>${escapeHtml(mail.password)}</td></tr>
      </table>
      <p>Any earlier password no longer works. The password must be changed at first login.</p>
      <p>Regards,<br/>${escapeHtml(mail.schoolName)}</p>`;
    const text =
      `Dear ${mail.recipientName},\n\n` +
      `New ${mail.loginKind} login details for ${mail.schoolName}:\n\n` +
      `User ID: ${mail.userId}\nPassword: ${mail.password}\n\n` +
      'Any earlier password no longer works. The password must be changed at first login.\n';
    try {
      await getTransporter().sendMail({
        from: config.mail.from,
        to: mail.to,
        subject: `Your login details - ${mail.schoolName}`,
        text,
        html,
      });
      logger.info(`Reset login email sent for ${mail.userId}`);
      return true;
    } catch (error) {
      logger.error(`Failed to send reset login email for ${mail.userId}`, (error as Error).message);
      return false;
    }
  },

  /** Student login created on student registration. Returns true when the SMTP server accepted it. Never throws. */
  async sendStudentCredentials(mail: StudentCredentialsMail, channel: MailChannel = 'interactive'): Promise<boolean> {
    const html = `
      <p>Dear ${escapeHtml(mail.parentName)},</p>
      <p><strong>${escapeHtml(mail.studentName)}</strong> has been registered at
      <strong>${escapeHtml(mail.schoolName)}</strong>. The student's login details are:</p>
      <table cellpadding="6" style="border-collapse:collapse;border:1px solid #ddd">
        <tr><td><strong>User ID</strong></td><td>${escapeHtml(mail.userId)}</td></tr>
        <tr><td><strong>Password</strong></td><td>${escapeHtml(mail.password)}</td></tr>
      </table>
      <p>The password must be changed at first login.</p>
      <p>Regards,<br/>${escapeHtml(mail.schoolName)}</p>`;
    const text =
      `Dear ${mail.parentName},\n\n` +
      `${mail.studentName} has been registered at ${mail.schoolName}. The student's login details are:\n\n` +
      `User ID: ${mail.userId}\nPassword: ${mail.password}\n\n` +
      'The password must be changed at first login.\n';

    try {
      await getTransporter(channel).sendMail({
        from: config.mail.from,
        to: mail.to,
        subject: `Student login details for ${mail.studentName} - ${mail.schoolName}`,
        text,
        html,
      });
      logger.info(`Student credentials email sent for ${mail.userId}`);
      return true;
    } catch (error) {
      logger.error(`Failed to send student credentials email for ${mail.userId}`, (error as Error).message);
      return false;
    }
  },

  /** Parent login created on student registration. Returns true when the SMTP server accepted it. Never throws. */
  async sendParentCredentials(mail: ParentCredentialsMail, channel: MailChannel = 'interactive'): Promise<boolean> {
    const html = `
      <p>Dear ${escapeHtml(mail.parentName)},</p>
      <p><strong>${escapeHtml(mail.studentName)}</strong> has been registered at
      <strong>${escapeHtml(mail.schoolName)}</strong>. Your parent login details are:</p>
      <table cellpadding="6" style="border-collapse:collapse;border:1px solid #ddd">
        <tr><td><strong>User ID</strong></td><td>${escapeHtml(mail.userId)}</td></tr>
        <tr><td><strong>Password</strong></td><td>${escapeHtml(mail.password)}</td></tr>
      </table>
      <p>You will be asked to change this password when you first log in.</p>
      <p>Regards,<br/>${escapeHtml(mail.schoolName)}</p>`;
    const text =
      `Dear ${mail.parentName},\n\n` +
      `${mail.studentName} has been registered at ${mail.schoolName}. Your parent login details are:\n\n` +
      `User ID: ${mail.userId}\nPassword: ${mail.password}\n\n` +
      'You will be asked to change this password when you first log in.\n';

    try {
      await getTransporter(channel).sendMail({
        from: config.mail.from,
        to: mail.to,
        subject: `Parent login details for ${mail.studentName} - ${mail.schoolName}`,
        text,
        html,
      });
      logger.info(`Parent credentials email sent for ${mail.userId}`);
      return true;
    } catch (error) {
      logger.error(`Failed to send parent credentials email for ${mail.userId}`, (error as Error).message);
      return false;
    }
  },

  /** Returns true when the SMTP server accepted the message. Never throws. */
  async sendAdminCredentials(mail: AdminCredentialsMail): Promise<boolean> {
    const name = escapeHtml(mail.recipientName);
    const school = escapeHtml(mail.schoolName);
    const html = `
      <p>Dear ${name},</p>
      <p>Your school <strong>${school}</strong> (code <strong>${escapeHtml(mail.schoolCode)}</strong>)
      has been registered. Your admin login details are:</p>
      <table cellpadding="6" style="border-collapse:collapse;border:1px solid #ddd">
        <tr><td><strong>User ID</strong></td><td>${escapeHtml(mail.userId)}</td></tr>
        <tr><td><strong>Password</strong></td><td>${escapeHtml(mail.password)}</td></tr>
      </table>
      <p>Please keep these details safe and change your password after first login.</p>
      <p>Regards,<br/>School Management Team</p>`;
    const text =
      `Dear ${mail.recipientName},\n\n` +
      `Your school ${mail.schoolName} (code ${mail.schoolCode}) has been registered.\n\n` +
      `User ID: ${mail.userId}\nPassword: ${mail.password}\n\n` +
      'Please keep these details safe and change your password after first login.\n';

    try {
      await getTransporter().sendMail({
        from: config.mail.from,
        to: mail.to,
        subject: `Admin login details for ${mail.schoolName}`,
        text,
        html,
      });
      logger.info(`Admin credentials email sent for ${mail.userId}`);
      return true;
    } catch (error) {
      logger.error(`Failed to send admin credentials email for ${mail.userId}`, (error as Error).message);
      return false;
    }
  },
};
