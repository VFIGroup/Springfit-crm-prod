/**
 * Email templates. Each returns { subject, text, html }.
 * Always escape user-provided values (like names) before putting them in HTML.
 * Inline styles and tables only: email clients ignore <style> blocks and modern CSS.
 */
import { escapeHtml } from '#utils/string.js';

const APP_NAME = 'VFI CRM';
const ACCENT = '#5856D6';
const INK = '#1D1B2F';
const MUTED = '#6B6A80';

function layout(title, bodyHtml) {
  return `<!doctype html>
<html>
  <body style="margin:0;padding:32px 16px;background:#F6F6FB;font-family:-apple-system,'Segoe UI',Roboto,Arial,Helvetica,sans-serif;color:${INK};">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;margin:0 auto;">
      <tr><td style="padding:0 8px 16px;font-size:15px;font-weight:700;letter-spacing:0.02em;color:${ACCENT};">${APP_NAME}</td></tr>
      <tr><td style="background:#FFFFFF;border:1px solid #EEEEF4;border-radius:16px;padding:32px;">
        <h1 style="margin:0 0 16px;font-size:20px;line-height:1.3;color:${INK};">${escapeHtml(title)}</h1>
        <div style="font-size:15px;line-height:1.6;color:#3F3E55;">${bodyHtml}</div>
      </td></tr>
      <tr><td style="padding:16px 8px 0;font-size:12px;line-height:1.5;color:${MUTED};">
        VFI Group · This is an automatic email from ${APP_NAME}. Please don't reply to it.
      </td></tr>
    </table>
  </body>
</html>`;
}

function button(link, label) {
  return `<p style="margin:24px 0;">
    <a href="${escapeHtml(link)}" style="background:${ACCENT};color:#FFFFFF;padding:12px 22px;border-radius:10px;text-decoration:none;font-weight:600;display:inline-block;">${escapeHtml(label)}</a>
  </p>
  <p style="font-size:13px;color:${MUTED};">Or paste this link into your browser:<br><span style="word-break:break-all;">${escapeHtml(link)}</span></p>`;
}

const hours = (ms) => Math.round(ms / (60 * 60 * 1000));

/** Escapes text, then turns **this** into bold (for the welcome guide's how-to lines). */
const richLine = (text) =>
  escapeHtml(text).replace(/\*\*(.+?)\*\*/g, `<strong style="color:${INK};">$1</strong>`);
const plainLine = (text) => String(text).replace(/\*\*(.+?)\*\*/g, '$1');

/** The guide's sections as compact HTML: a title, short lines and a link each. */
function guideSectionsHtml(sections) {
  return sections
    .map(
      (section) => `<div style="margin:18px 0;padding:14px 16px;border:1px solid #EEEEF4;border-radius:12px;">
        <p style="margin:0 0 6px;font-size:15px;font-weight:700;color:${INK};">${escapeHtml(section.title)}</p>
        ${section.lines.map((line) => `<p style="margin:6px 0;font-size:14px;">${richLine(line)}</p>`).join('')}
        ${
          section.link
            ? `<p style="margin:8px 0 0;font-size:14px;"><a href="${escapeHtml(section.link)}" style="color:${ACCENT};font-weight:600;text-decoration:none;">${escapeHtml(section.linkLabel)} →</a></p>`
            : ''
        }
      </div>`,
    )
    .join('');
}
const guideSectionsText = (sections) =>
  sections
    .map(
      (section) =>
        `${section.title}\n${section.lines.map((line) => `- ${plainLine(line)}`).join('\n')}${section.link ? `\n${section.linkLabel}: ${section.link}` : ''}`,
    )
    .join('\n\n');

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

/** A new account. Never carries the temporary password: the admin shares that themselves. */
export function welcomeTemplate({
  name,
  email,
  invitedBy,
  setupLink,
  signInLink,
  expiresInMs,
  sections = [],
}) {
  const valid = hours(expiresInMs);
  return {
    subject: `Welcome to ${APP_NAME}`,
    text: `Hi ${name},\n\n${invitedBy} has created your ${APP_NAME} account.\n\nYour sign-in email: ${email}\n\nChoose your password with this link (it works once, for ${valid} hours):\n${setupLink}\n\nAfter that, sign in at ${signInLink}\n\nIf your admin gave you a temporary password, you can use that instead; you'll be asked to choose your own.${
      sections.length ? `\n\nWhat you can do in the CRM\n\n${guideSectionsText(sections)}` : ''
    }`,
    html: layout(
      `Welcome to ${APP_NAME}`,
      `<p>Hi ${escapeHtml(name)},</p>
       <p>${escapeHtml(invitedBy)} has created your ${APP_NAME} account.</p>
       <p style="margin:16px 0;padding:12px 16px;background:#F6F6FB;border-radius:10px;">
         Your sign-in email<br><strong style="color:${INK};">${escapeHtml(email)}</strong>
       </p>
       <p>Choose your password to get started:</p>
       ${button(setupLink, 'Set your password')}
       <p>The link works once, for ${valid} hours. After that, sign in at
         <a href="${escapeHtml(signInLink)}" style="color:${ACCENT};">${escapeHtml(signInLink)}</a>.</p>
       <p style="font-size:13px;color:${MUTED};">If your admin gave you a temporary password, you can use that instead; you'll be asked to choose your own.</p>
       ${sections.length ? `<h2 style="margin:28px 0 4px;font-size:17px;color:${INK};">What you can do in the CRM</h2>${guideSectionsHtml(sections)}` : ''}`,
    ),
  };
}

/**
 * The welcome guide, sent to everyone when the CRM starts fresh: what this person can do (only
 * their sections), how to sign in, and how to get help.
 */
export function welcomeGuideTemplate({
  name,
  roleName,
  teamName,
  email,
  signInLink,
  sections,
  helpLink,
  contactName,
}) {
  const who = [roleName, teamName].filter(Boolean).join(', ');
  const helpLines = [
    `**Help** in the left menu: answers to common questions, a help bot, and **Send feedback** for ideas and problems.`,
    'Ask **Orbi** (the ✨ button) "how do I…?" on any page.',
    contactName
      ? `Still stuck? Press **Message the developer** on the Help page to chat with ${contactName} in Messages.`
      : null,
  ].filter(Boolean);
  const help = { title: 'Getting help', lines: helpLines, link: helpLink, linkLabel: 'Open Help' };
  return {
    subject: `Welcome to the new ${APP_NAME}, ${name}`,
    text: `Hi ${name},\n\nWelcome to ${APP_NAME}, where we work our leads, chats and customers.${who ? ` You're signed up as ${who}.` : ''}\n\nSign in at ${signInLink} with ${email}: use your password, or "Sign in with an email code" to get a 6-digit code by email.\n\nHere is what you can do:\n\n${guideSectionsText([...sections, help])}\n\nWelcome aboard!`,
    html: layout(
      `Welcome to the new ${APP_NAME}`,
      `<p>Hi ${escapeHtml(name)},</p>
       <p>Welcome to ${APP_NAME}, where we work our leads, chats and customers.${who ? ` You're signed up as <strong style="color:${INK};">${escapeHtml(who)}</strong>.` : ''}</p>
       <p style="margin:16px 0;padding:12px 16px;background:#F6F6FB;border-radius:10px;">
         Sign in with <strong style="color:${INK};">${escapeHtml(email)}</strong>: your password, or
         “Sign in with an email code” to get a 6-digit code by email.
       </p>
       ${button(signInLink, `Sign in to ${APP_NAME}`)}
       <h2 style="margin:28px 0 4px;font-size:17px;color:${INK};">What you can do</h2>
       ${guideSectionsHtml(sections)}
       <h2 style="margin:28px 0 4px;font-size:17px;color:${INK};">Getting help</h2>
       ${guideSectionsHtml([{ ...help, title: 'Help, Orbi and the developer' }])}
       <p>Welcome aboard!</p>`,
    ),
  };
}

/**
 * The body of an announcement as email: paragraphs split by a blank line, lines starting with
 * "- " become a bullet list, **this** is bold. Everything is escaped first.
 */
function announcementBodyHtml(body) {
  return String(body)
    .trim()
    .split(/\n\s*\n/)
    .map((block) => {
      const lines = block
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean);
      if (lines.length && lines.every((line) => line.startsWith('- '))) {
        return `<ul style="margin:12px 0;padding-left:20px;">${lines
          .map((line) => `<li style="margin:4px 0;">${richLine(line.slice(2))}</li>`)
          .join('')}</ul>`;
      }
      return `<p>${lines.map((line) => richLine(line.replace(/^- /, '• '))).join('<br>')}</p>`;
    })
    .join('');
}

/** An announcement from the Developer to staff (Developer → Emails). */
export function announcementTemplate({ name, subject, body, buttonLabel, link }) {
  return {
    subject,
    text: `Hi ${name},\n\n${plainLine(body)}\n${link ? `\n${buttonLabel}: ${link}\n` : ''}`,
    html: layout(
      subject,
      `<p>Hi ${escapeHtml(name)},</p>
       ${announcementBodyHtml(body)}
       ${link ? button(link, buttonLabel) : ''}`,
    ),
  };
}

/** An admin set a new temporary password for this person (they don't get the password by email). */
export function passwordResetByAdminTemplate({ name, adminName, signInLink }) {
  return {
    subject: `Your ${APP_NAME} password was reset`,
    text: `Hi ${name},\n\n${adminName} reset your ${APP_NAME} password and signed you out on all devices. Ask them for your temporary password, then sign in at ${signInLink} and choose your own.\n\nIf you didn't expect this, contact your administrator.`,
    html: layout(
      'Your password was reset',
      `<p>Hi ${escapeHtml(name)},</p>
       <p>${escapeHtml(adminName)} reset your password and signed you out on all devices.</p>
       <p>Ask them for your temporary password, then sign in and choose your own.</p>
       ${button(signInLink, `Sign in to ${APP_NAME}`)}
       <p style="font-size:13px;color:${MUTED};">If you didn't expect this, contact your administrator.</p>`,
    ),
  };
}

/**
 * A short notice with one button (transfer requests, system alerts). `lines` are plain-text
 * paragraphs; `items` an optional bullet list. Never put phone numbers or customer emails here.
 */
export function noticeTemplate({ name, heading, lines = [], items = [], buttonLabel, link, footnote }) {
  const greeting = name ? `Hi ${name},` : 'Hi,';
  const textItems = items.length ? `\n${items.map((item) => `- ${item}`).join('\n')}\n` : '';
  return {
    subject: heading,
    text: `${greeting}\n\n${lines.join('\n\n')}\n${textItems}${link ? `\n${buttonLabel}: ${link}\n` : ''}${footnote ? `\n${footnote}` : ''}`,
    html: layout(
      heading,
      `<p>${escapeHtml(greeting)}</p>
       ${lines.map((line) => `<p>${escapeHtml(line)}</p>`).join('')}
       ${
         items.length
           ? `<ul style="margin:12px 0;padding-left:20px;">${items
               .map((item) => `<li style="margin:6px 0;">${escapeHtml(item)}</li>`)
               .join('')}</ul>`
           : ''
       }
       ${link ? button(link, buttonLabel) : ''}
       ${footnote ? `<p style="font-size:13px;color:${MUTED};">${escapeHtml(footnote)}</p>` : ''}`,
    ),
  };
}

/** The code that confirms a password change. */
export function passwordChangeCodeTemplate({ name, code, expiresInMinutes }) {
  return {
    subject: `${code} is your ${APP_NAME} code`,
    text: `Hi ${name},\n\nYour code to change your ${APP_NAME} password is: ${code}\n\nIt works for ${expiresInMinutes} minutes. If you aren't changing your password, someone may know your current one: change it and tell your administrator.`,
    html: layout(
      'Confirm your password change',
      `<p>Hi ${escapeHtml(name)},</p>
       <p>Enter this code to change your password:</p>
       <p style="margin:20px 0;font-size:30px;font-weight:700;letter-spacing:8px;color:${INK};">${escapeHtml(code)}</p>
       <p>It works for ${expiresInMinutes} minutes. Never share it with anyone.</p>
       <p style="font-size:13px;color:${MUTED};">If you aren't changing your password, someone may know your current one: change it and tell your administrator.</p>`,
    ),
  };
}

/** The code that lets someone choose a new password ("Forgot password"). */
export function passwordResetCodeTemplate({ name, code, expiresInMinutes }) {
  return {
    subject: `${code} is your ${APP_NAME} password reset code`,
    text: `Hi ${name},\n\nYour code to reset your ${APP_NAME} password is: ${code}\n\nIt works once, for ${expiresInMinutes} minutes. Never share it with anyone: nobody at VFI will ask for it. If you didn't ask to reset your password, you can ignore this email: your password has not changed.`,
    html: layout(
      'Reset your password',
      `<p>Hi ${escapeHtml(name)},</p>
       <p>Enter this code to choose a new password:</p>
       <p style="margin:20px 0;font-size:30px;font-weight:700;letter-spacing:8px;color:${INK};">${escapeHtml(code)}</p>
       <p>It works once, for ${expiresInMinutes} minutes. Never share it with anyone: nobody at VFI will ask for it.</p>
       <p style="font-size:13px;color:${MUTED};">If you didn't ask to reset your password, you can ignore this email: your password has not changed.</p>`,
    ),
  };
}

/** The code that signs someone in without their password. */
export function loginCodeTemplate({ name, code, expiresInMinutes }) {
  return {
    subject: `${code} is your ${APP_NAME} sign-in code`,
    text: `Hi ${name},\n\nYour code to sign in to ${APP_NAME} is: ${code}\n\nIt works once, for ${expiresInMinutes} minutes. Never share it with anyone: nobody at VFI will ask for it. If you didn't try to sign in, you can ignore this email.`,
    html: layout(
      'Your sign-in code',
      `<p>Hi ${escapeHtml(name)},</p>
       <p>Enter this code to sign in:</p>
       <p style="margin:20px 0;font-size:30px;font-weight:700;letter-spacing:8px;color:${INK};">${escapeHtml(code)}</p>
       <p>It works once, for ${expiresInMinutes} minutes. Never share it with anyone: nobody at VFI will ask for it.</p>
       <p style="font-size:13px;color:${MUTED};">If you didn't try to sign in, you can ignore this email.</p>`,
    ),
  };
}

/** Developer → Integrations → Email: checks that sending works end to end. */
export function testEmailTemplate({ name }) {
  return {
    subject: `${APP_NAME} test email`,
    text: `Hi ${name},\n\nThis is a test email from ${APP_NAME}. If you're reading it, email sending works.`,
    html: layout(
      'Email is working',
      `<p>Hi ${escapeHtml(name)},</p>
       <p>This is a test email from ${APP_NAME}. If you're reading it, email sending works.</p>`,
    ),
  };
}

function followUpTable(title, rows) {
  const cell = 'padding:9px 10px;border-bottom:1px solid #EEEEF4;font-size:14px;vertical-align:top;';
  const head = `padding:0 10px 6px;font-size:11px;font-weight:600;letter-spacing:0.04em;text-transform:uppercase;color:${MUTED};text-align:left;`;
  return `<p style="margin:20px 0 8px;font-weight:600;color:${INK};">${escapeHtml(title)}</p>
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse:collapse;">
      <tr><th style="${head}width:84px;">When</th><th style="${head}">Lead</th><th style="${head}">Status</th><th style="${head}text-align:right;">Calls</th></tr>
      ${rows
        .map(
          (row) => `<tr>
        <td style="${cell}white-space:nowrap;color:${row.overdue ? '#B42318' : INK};font-weight:600;">${escapeHtml(row.when)}</td>
        <td style="${cell}"><a href="${escapeHtml(row.link)}" style="color:${ACCENT};font-weight:600;text-decoration:none;">${escapeHtml(row.name)}</a><br><span style="font-size:12px;color:${MUTED};">${escapeHtml(row.brand)}</span></td>
        <td style="${cell}color:#3F3E55;">${escapeHtml(row.status)}</td>
        <td style="${cell}text-align:right;color:#3F3E55;">${escapeHtml(String(row.calls))}</td>
      </tr>`,
        )
        .join('')}
    </table>`;
}

const followUpText = (title, rows) =>
  rows.length
    ? `\n${title}\n${rows.map((row) => `- ${row.when} · ${row.name} (${row.brand}) · ${row.status} · ${row.calls} calls · ${row.link}`).join('\n')}\n`
    : '';

/**
 * The morning reminder of a person's callbacks. Rows: { when, overdue, name, brand, status, calls,
 * link }. Lead names only: phone numbers stay in the CRM.
 */
export function followUpReminderTemplate({ name, heading, today = [], overdue = [], more = 0, link }) {
  const intro = 'Here are the leads to call back. Open one to see the number and log the call.';
  const moreLine = more > 0 ? `…and ${more} more in the CRM.` : '';
  return {
    subject: heading,
    text: `Hi ${name},\n\n${intro}\n${followUpText('Today', today)}${followUpText('Overdue', overdue)}${moreLine ? `\n${moreLine}\n` : ''}\nOpen my follow-ups: ${link}\n`,
    html: layout(
      heading,
      `<p>Hi ${escapeHtml(name)},</p>
       <p>${escapeHtml(intro)}</p>
       ${today.length ? followUpTable('Today', today) : ''}
       ${overdue.length ? followUpTable('Overdue', overdue) : ''}
       ${moreLine ? `<p style="font-size:13px;color:${MUTED};">${escapeHtml(moreLine)}</p>` : ''}
       ${button(link, 'Open my follow-ups')}`,
    ),
  };
}

function visitDayTable(day) {
  const cell = 'padding:9px 10px;border-bottom:1px solid #EEEEF4;font-size:14px;vertical-align:top;';
  const tag = (text) =>
    `<span style="font-size:11px;font-weight:600;color:#175CD3;background:#EFF8FF;border-radius:6px;padding:2px 6px;white-space:nowrap;">${escapeHtml(text)}</span> `;
  return `<p style="margin:20px 0 8px;font-weight:600;color:${INK};">${escapeHtml(day.label)}</p>
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse:collapse;">
      ${day.visits
        .map((visit, index) => {
          // One column for the shop, so names stay on one line on a phone; details go under it.
          const details = [visit.place, visit.purpose].filter(Boolean).join(' · ');
          return `<tr>
        <td style="${cell}width:28px;color:${MUTED};font-weight:600;">${index + 1}</td>
        <td style="${cell}"><span style="font-weight:600;color:${INK};">${escapeHtml(visit.name)}</span>${
          visit.tag || details ? '<br>' : ''
        }${visit.tag ? tag(visit.tag) : ''}${
          details ? `<span style="font-size:12px;color:${MUTED};">${escapeHtml(details)}</span>` : ''
        }</td>
      </tr>`;
        })
        .join('')}
    </table>`;
}

const visitDayText = (day) =>
  `\n${day.label}\n${day.visits
    .map(
      (visit, index) =>
        `${index + 1}. ${visit.name}${visit.tag ? ` [${visit.tag}]` : ''}${visit.place ? ` · ${visit.place}` : ''}${visit.purpose ? ` · ${visit.purpose}` : ''}`,
    )
    .join('\n')}\n`;

/**
 * A field executive's visits, day by day: a schedule a manager just made, or the morning list.
 * Days: [{ label, visits: [{ name, place, tag, purpose }] }]. Shop names and places only:
 * phone numbers and contacts stay in the CRM.
 */
export function visitScheduleTemplate({
  name,
  heading,
  intro,
  days = [],
  more = 0,
  buttonLabel,
  link,
  footnote,
}) {
  const greeting = name ? `Hi ${name},` : 'Hi,';
  const moreLine = more > 0 ? `…and ${more} more in the CRM.` : '';
  return {
    subject: heading,
    text: `${greeting}\n\n${intro ? `${intro}\n` : ''}${days.map(visitDayText).join('')}${moreLine ? `\n${moreLine}\n` : ''}\n${buttonLabel}: ${link}\n${footnote ? `\n${footnote}\n` : ''}`,
    html: layout(
      heading,
      `<p>${escapeHtml(greeting)}</p>
       ${intro ? `<p>${escapeHtml(intro)}</p>` : ''}
       ${days.map(visitDayTable).join('')}
       ${moreLine ? `<p style="font-size:13px;color:${MUTED};">${escapeHtml(moreLine)}</p>` : ''}
       ${button(link, buttonLabel)}
       ${footnote ? `<p style="font-size:13px;color:${MUTED};">${escapeHtml(footnote)}</p>` : ''}`,
    ),
  };
}

/**
 * Emails to customers (after-sales). Their own layout: the brand's name, its care line and an
 * unsubscribe link. No CRM name or links, and nothing staff-only (internal notes never come here).
 */
function customerLayout({ brandName, title, bodyHtml, care, unsubscribeLink }) {
  const careParts = [care?.phone && `Call ${escapeHtml(care.phone)}`, care?.email && escapeHtml(care.email)]
    .filter(Boolean)
    .join(' · ');
  return `<!doctype html>
<html>
  <body style="margin:0;padding:32px 16px;background:#F6F6FB;font-family:-apple-system,'Segoe UI',Roboto,Arial,Helvetica,sans-serif;color:${INK};">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;margin:0 auto;">
      <tr><td style="padding:0 8px 16px;font-size:16px;font-weight:700;color:${ACCENT};">${escapeHtml(brandName)}</td></tr>
      <tr><td style="background:#FFFFFF;border:1px solid #EEEEF4;border-radius:16px;padding:32px;">
        <h1 style="margin:0 0 16px;font-size:20px;line-height:1.3;color:${INK};">${escapeHtml(title)}</h1>
        <div style="font-size:15px;line-height:1.6;color:#3F3E55;">${bodyHtml}</div>
      </td></tr>
      <tr><td style="padding:16px 8px 0;font-size:12px;line-height:1.6;color:${MUTED};">
        ${escapeHtml(brandName)} · VFI Group${careParts ? `<br>Customer care: ${careParts}` : ''}
        ${unsubscribeLink ? `<br><a href="${escapeHtml(unsubscribeLink)}" style="color:${MUTED};">Stop these emails</a>` : ''}
      </td></tr>
    </table>
  </body>
</html>`;
}

const CUSTOMER_EMAILS = {
  ticket_logged: ({ brandName, number, topic, dueDay }) => ({
    subject: `${brandName}: your request ${number} is logged`,
    title: `We've logged your request`,
    lines: [
      `Thank you for contacting ${brandName}. Your request about "${topic}" is logged under the number ${number}.`,
      dueDay
        ? `Our team will work on it and aims to sort it out by ${dueDay}.`
        : 'Our team will get back to you soon.',
      `Please keep the number ${number} handy if you contact us about it.`,
    ],
  }),
  ticket_closed: ({ brandName, number, message, reopenDays }) => ({
    subject: `${brandName}: your request ${number} is closed`,
    title: `Your request ${number} is closed`,
    lines: [
      ...(message ? String(message).split(/\n{2,}/) : [`We have closed your request ${number}.`]),
      `If anything is still not right, contact us within ${reopenDays} days quoting ${number} and we'll look at it again.`,
    ],
  }),
};

/** { subject, text, html } for one customer email. `kind` is a CUSTOMER_EMAIL_KINDS key. */
export function customerServiceTemplate({ name, kind, brandName, care, unsubscribeLink, ...details }) {
  const content = CUSTOMER_EMAILS[kind]({ brandName, ...details });
  const greeting = name ? `Dear ${name},` : 'Hello,';
  const careText = [care?.phone, care?.email].filter(Boolean).join(' · ');
  return {
    subject: content.subject,
    text: `${greeting}\n\n${content.lines.join('\n\n')}\n\n${brandName} · VFI Group${careText ? `\nCustomer care: ${careText}` : ''}${unsubscribeLink ? `\nStop these emails: ${unsubscribeLink}` : ''}`,
    html: customerLayout({
      brandName,
      title: content.title,
      bodyHtml: `<p>${escapeHtml(greeting)}</p>${content.lines.map((line) => `<p>${escapeHtml(line)}</p>`).join('')}`,
      care,
      unsubscribeLink,
    }),
  };
}
