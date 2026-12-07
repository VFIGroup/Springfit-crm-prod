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
import { passwordChangedTemplate, passwordResetTemplate } from './email.templates.js';

const { smtp } = config.email;
const isSmtpConfigured = Boolean(smtp.host);

const transporter = isSmtpConfigured
  ? nodemailer.createTransport({
      host: smtp.host,
      port: smtp.port,
      secure: smtp.secure,
      auth: smtp.user ? { user: smtp.user, pass: smtp.pass } : undefined,
      pool: true, // reuse SMTP connections instead of opening one per email
    })
  : nodemailer.createTransport({ jsonTransport: true });

async function sendMail({ to, subject, text, html }) {
  if (!isSmtpConfigured && config.isProduction) {
    logger.warn({ subject }, 'SMTP not configured: email not sent');
    return;
  }

  await transporter.sendMail({ from: config.email.from, to, subject, text, html });

  if (!isSmtpConfigured) {
    logger.info({ email: { to, subject, text } }, 'SMTP not configured: email logged instead of sent');
  }
}

export const emailService = {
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
};
