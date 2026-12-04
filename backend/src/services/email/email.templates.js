/**
 * Email templates. Each returns { subject, text, html }.
 * Always escape user-provided values (like names) before putting them in HTML.
 */
import { escapeHtml } from '#utils/string.js';

const APP_NAME = 'SpringFit CRM';

function layout(title, bodyHtml) {
  return `<!doctype html>
<html>
  <body style="margin:0;padding:24px;background:#f4f5f7;font-family:Arial,Helvetica,sans-serif;color:#1f2937;">
    <table role="presentation" width="100%" style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:8px;padding:32px;">
      <tr><td>
        <h2 style="margin:0 0 16px;">${escapeHtml(title)}</h2>
        ${bodyHtml}
        <p style="margin-top:32px;font-size:12px;color:#6b7280;">${APP_NAME}</p>
      </td></tr>
    </table>
  </body>
</html>`;
}

function button(link, label) {
  return `<p style="margin:24px 0;">
    <a href="${escapeHtml(link)}" style="background:#2563eb;color:#ffffff;padding:12px 20px;border-radius:6px;text-decoration:none;display:inline-block;">${escapeHtml(label)}</a>
  </p>
  <p style="font-size:13px;color:#6b7280;">Or paste this link into your browser:<br>${escapeHtml(link)}</p>`;
}

export function passwordResetTemplate({ name, link, expiresInMinutes }) {
  return {
    subject: `Reset your ${APP_NAME} password`,
    text: `Hi ${name},\n\nWe received a request to reset your password. Open this link to choose a new one:\n${link}\n\nThe link expires in ${expiresInMinutes} minutes. If you didn't request this, you can ignore this email.`,
    html: layout(
      'Reset your password',
      `<p>Hi ${escapeHtml(name)},</p>
       <p>We received a request to reset your password.</p>
       ${button(link, 'Reset password')}
       <p>This link expires in ${expiresInMinutes} minutes. If you didn't request this, you can safely ignore this email.</p>`,
    ),
  };
}

export function passwordChangedTemplate({ name }) {
  return {
    subject: `Your ${APP_NAME} password was changed`,
    text: `Hi ${name},\n\nYour password was just changed and all devices were signed out. If this wasn't you, reset your password immediately and contact your administrator.`,
    html: layout(
      'Your password was changed',
      `<p>Hi ${escapeHtml(name)},</p>
       <p>Your password was just changed and all devices were signed out.</p>
       <p><strong>If this wasn't you</strong>, reset your password immediately and contact your administrator.</p>`,
    ),
  };
}
