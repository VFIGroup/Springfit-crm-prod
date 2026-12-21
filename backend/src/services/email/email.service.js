/**
 * Sends transactional emails over SMTP (works with Gmail, SendGrid, AWS SES, Mailgun…).
 * If SMTP isn't configured:
 *  - development: emails are logged instead of sent, so you can copy links from the console;
 *  - production: emails are skipped and only the fact is logged. Their content (which can hold
 *    a password-reset link) never goes to the logs.
 */
import nodemailer from 'nodemailer';
import { config } from '#config/env.js';
import { logger } from '#config/logger.js';
import { frontendLinks } from '#utils/frontend-links.js';
import {
  customerServiceTemplate,
  followUpReminderTemplate,
  noticeTemplate,
  passwordChangeCodeTemplate,
  loginCodeTemplate,
  passwordChangedTemplate,
  passwordResetByAdminTemplate,
  passwordResetCodeTemplate,
  passwordResetTemplate,
  testEmailTemplate,
  visitScheduleTemplate,
  welcomeGuideTemplate,
  welcomeTemplate,
} from './email.templates.js';

const { smtp } = config.email;
const isSmtpConfigured = Boolean(smtp.host);

const transporter = isSmtpConfigured
  ? nodemailer.createTransport({
      host: smtp.host,
      port: smtp.port,
      secure: smtp.secure,
      auth: smtp.user ? { user: smtp.user, pass: smtp.pass } : undefined,
      pool: true, // reuse SMTP connections instead of opening one per email
      // Fail fast instead of holding a request for minutes when the mail server is unreachable.
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 20_000,
    })
  : nodemailer.createTransport({ jsonTransport: true });

/** Which service sends, for the admin screen. Never includes credentials. */
function providerName(host) {
  if (!host) return null;
  if (/amazonaws\.com$/i.test(host)) return 'AWS SES';
  if (/gmail|google/i.test(host)) return 'Google';
  return host;
}

/**
 * Placeholder addresses (e.g. superadmin@vfi.local) can't receive mail; sending to them only
 * earns bounces, which hurt the sender's standing with AWS. Automatic emails skip them.
 */
export function canReceiveEmail(email) {
  if (!email) return false;
  const domain = String(email).split('@')[1]?.toLowerCase() ?? '';
  return domain.includes('.') && !/\.(local|test|example|invalid|localhost)$/.test(domain);
}

/** Sends one email. Resolves to true when it went out, false when sending is off. */
async function sendMail({ to, subject, text, html, headers }) {
  if (!isSmtpConfigured && config.isProduction) {
    logger.warn({ subject }, 'SMTP not configured: email not sent');
    return false;
  }

  const info = await transporter.sendMail({ from: config.email.from, to, subject, text, html, headers });

  if (!isSmtpConfigured) {
    logger.info({ email: { to, subject, text } }, 'SMTP not configured: email logged instead of sent');
    return false;
  }
  // The address stays out of the logs; the message id is enough to trace it in SES.
  logger.info({ subject, messageId: info.messageId }, 'Email sent');
  return true;
}

export const emailService = {
  /** Whether emails really go out, and from where (Developer → Integrations → Email). */
  status() {
    return {
      enabled: isSmtpConfigured,
      provider: providerName(smtp.host),
      from: config.email.from,
    };
  },

  sendPasswordReset(user, token) {
    return sendMail({
      to: user.email,
      ...passwordResetTemplate({
        name: user.name,
        link: frontendLinks.resetPassword(token),
        expiresInMinutes: config.auth.passwordResetTtlMs / (60 * 1000),
      }),
    });
  },

  sendPasswordChanged(user) {
    return sendMail({ to: user.email, ...passwordChangedTemplate({ name: user.name }) });
  },

  /** A new account: their sign-in email and a one-time "set your password" link. */
  sendWelcome(user, token, { invitedBy, sections = [] }) {
    return sendMail({
      to: user.email,
      ...welcomeTemplate({
        sections,
        name: user.name,
        email: user.email,
        invitedBy,
        setupLink: frontendLinks.setPassword(token),
        signInLink: frontendLinks.signIn(),
        expiresInMs: config.auth.accountSetupTtlMs,
      }),
    });
  },

  sendPasswordResetByAdmin(user, { adminName }) {
    return sendMail({
      to: user.email,
      ...passwordResetByAdminTemplate({ name: user.name, adminName, signInLink: frontendLinks.signIn() }),
    });
  },

  sendPasswordResetCode(user, code, { expiresInMinutes }) {
    return sendMail({
      to: user.email,
      ...passwordResetCodeTemplate({ name: user.name, code, expiresInMinutes }),
    });
  },

  sendLoginCode(user, code, { expiresInMinutes }) {
    return sendMail({ to: user.email, ...loginCodeTemplate({ name: user.name, code, expiresInMinutes }) });
  },

  sendPasswordChangeCode(user, code, { expiresInMinutes }) {
    return sendMail({
      to: user.email,
      ...passwordChangeCodeTemplate({ name: user.name, code, expiresInMinutes }),
    });
  },

  /**
   * An automatic notice (transfers, alerts). Skips people who can't receive email.
   * Resolves to true if it went out.
   */
  sendNotice(user, notice) {
    if (!canReceiveEmail(user?.email)) return Promise.resolve(false);
    return sendMail({ to: user.email, ...noticeTemplate({ name: user.name, ...notice }) });
  },

  /**
   * An announcement from Developer → Emails, already made for this person
   * (announcementTemplate). Skips people who can't receive email.
   */
  sendAnnouncement(user, message) {
    if (!canReceiveEmail(user?.email)) return Promise.resolve(false);
    return sendMail({ to: user.email, ...message });
  },

  /** The welcome guide (help/welcome.service.js). Skips people who can't receive email. */
  sendWelcomeGuide(user, guide) {
    if (!canReceiveEmail(user?.email)) return Promise.resolve(false);
    return sendMail({
      to: user.email,
      ...welcomeGuideTemplate({ name: user.name, email: user.email, ...guide }),
    });
  },

  /** The morning list of callbacks due (follow-up-reminder.js). Skips people who can't receive email. */
  sendFollowUpReminder(user, reminder) {
    if (!canReceiveEmail(user?.email)) return Promise.resolve(false);
    return sendMail({ to: user.email, ...followUpReminderTemplate({ name: user.name, ...reminder }) });
  },

  /** A field executive's visits, day by day (a new schedule, or the morning list). Skips people who can't receive email. */
  sendVisitSchedule(user, schedule) {
    if (!canReceiveEmail(user?.email)) return Promise.resolve(false);
    return sendMail({ to: user.email, ...visitScheduleTemplate({ name: user.name, ...schedule }) });
  },

  /**
   * An after-sales email to a customer (ticket logged or closed). The caller checks consent and
   * settings (service/customer-emails.js). Carries an unsubscribe link and List-Unsubscribe header.
   */
  sendCustomerEmail(recipient, message) {
    if (!canReceiveEmail(recipient?.email)) return Promise.resolve(false);
    return sendMail({
      to: recipient.email,
      ...customerServiceTemplate({ name: recipient.name, ...message }),
      headers: message.unsubscribeLink ? { 'List-Unsubscribe': `<${message.unsubscribeLink}>` } : undefined,
    });
  },

  sendTest(user) {
    return sendMail({ to: user.email, ...testEmailTemplate({ name: user.name }) });
  },
};
