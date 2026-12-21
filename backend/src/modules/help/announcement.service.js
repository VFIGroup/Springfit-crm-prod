/**
 * Developer → Emails → Announcements: an email to everyone (or chosen roles) about an important
 * update or a rollout. Preview it, send yourself a test, then send. Sending runs in the background,
 * about 5 a second, one announcement at a time; the history shows how many got each one.
 * It can also go on the Help page's What's new.
 */
import { config } from '#config/env.js';
import { logger } from '#config/logger.js';
import { Role } from '#modules/role/role.model.js';
import { User } from '#modules/user/user.model.js';
import { canReceiveEmail, emailService } from '#services/email/email.service.js';
import { announcementTemplate } from '#services/email/email.templates.js';
import { ApiError } from '#utils/api-error.js';
import { frontendLinks } from '#utils/frontend-links.js';
import { Announcement } from './announcement.model.js';
import { createWhatsNew } from './help-editor.service.js';

export const announcementTiming = { gapMs: 200 };

/** The button's link: a CRM page ("/leads") or a full https:// address. */
export function buttonLink(url) {
  const value = (url ?? '').trim();
  if (!value) return null;
  if (value.startsWith('/') && !value.startsWith('//')) return frontendLinks.page(value);
  if (/^https:\/\/[^\s]+$/i.test(value)) return value;
  throw ApiError.badRequest('The button link must be a CRM page like /leads or start with https://', {
    code: 'BAD_LINK',
  });
}

function emailFor(input, name) {
  const link = buttonLink(input.buttonUrl);
  return announcementTemplate({
    name,
    subject: input.subject,
    body: input.body,
    buttonLabel: link ? input.buttonLabel || 'Open the CRM' : null,
    link,
  });
}

const recipients = async (roleIds = []) =>
  (
    await User.find({ isActive: true, ...(roleIds.length ? { role: { $in: roleIds } } : {}) })
      .select('name email role')
      .lean()
  ).filter((user) => canReceiveEmail(user.email));

async function checkRoles(roleIds = []) {
  if (!roleIds.length) return;
  const found = await Role.countDocuments({ _id: { $in: roleIds } });
  if (found !== new Set(roleIds.map(String)).size)
    throw ApiError.badRequest('A chosen role no longer exists');
}

const emailOn = () => emailService.status().enabled || !config.isProduction;
const requireEmail = () => {
  if (!emailOn()) throw ApiError.badRequest('Email isn’t set up yet', { code: 'EMAIL_OFF' });
};

/** The email as people will get it, and how many will get it. */
export async function previewAnnouncement(input) {
  await checkRoles(input.roleIds);
  const email = emailFor(input, 'Priya');
  return { subject: email.subject, html: email.html, recipients: (await recipients(input.roleIds)).length };
}

/** Sends the announcement to the person writing it. */
export async function sendTestAnnouncement(actor, input) {
  const me = await User.findById(actor.id).select('name email').lean();
  if (!me || !canReceiveEmail(me.email)) {
    throw ApiError.badRequest('Your account has no email address that can receive mail.', {
      code: 'NO_EMAIL',
    });
  }
  requireEmail();
  const sent = await emailService.sendAnnouncement(me, emailFor(input, me.name));
  if (sent === false) {
    throw new ApiError(502, 'Couldn’t send the email. Try again in a minute.', { code: 'EMAIL_FAILED' });
  }
  return { to: me.email };
}

let running = null; // id of the announcement being sent by this server

const view = (item) => ({
  id: String(item._id),
  subject: item.subject,
  body: item.body,
  buttonLabel: item.buttonLabel,
  buttonUrl: item.buttonUrl,
  roles: (item.roles ?? []).map((role) => ({ id: String(role._id ?? role), name: role.name ?? '' })),
  // A send cut short by a restart shows as stopped.
  status: item.status === 'sending' && String(item._id) !== running ? 'stopped' : item.status,
  total: item.total,
  sent: item.sent,
  failed: item.failed,
  onWhatsNew: Boolean(item.whatsNew),
  sentBy: item.sentBy?.name ?? null,
  createdAt: item.createdAt,
  finishedAt: item.finishedAt,
});

/** History (newest first), the roles to choose from, and whether email works. */
export async function listAnnouncements() {
  const [items, roles] = await Promise.all([
    Announcement.find()
      .sort({ createdAt: -1 })
      .limit(50)
      .populate('roles', 'name')
      .populate('sentBy', 'name')
      .lean(),
    Role.find().select('name').sort({ name: 1 }).lean(),
  ]);
  return {
    items: items.map(view),
    roles: roles.map((role) => ({ id: String(role._id), name: role.name })),
    emailOn: emailOn(),
    sending: Boolean(running),
  };
}

/** Starts sending in the background and returns at once with how many will get it. */
export async function startAnnouncement(actor, input) {
  if (running) {
    throw ApiError.conflict('Another announcement is still being sent. Wait for it to finish.', {
      code: 'ANNOUNCEMENT_RUNNING',
    });
  }
  requireEmail();
  await checkRoles(input.roleIds);
  if (input.whatsNew && input.roleIds?.length) {
    throw ApiError.badRequest('What’s new is seen by everyone, so add it only when sending to everyone.', {
      code: 'WHATS_NEW_EVERYONE',
    });
  }
  buttonLink(input.buttonUrl); // check it before anything is saved
  const targets = await recipients(input.roleIds);
  if (targets.length === 0) throw ApiError.badRequest('Nobody in those roles has an email address');

  const note = input.whatsNew
    ? await createWhatsNew(actor, {
        title: input.subject.slice(0, 120),
        body: input.body.slice(0, 4000),
        permissions: [],
      })
    : null;
  const announcement = await Announcement.create({
    subject: input.subject,
    body: input.body,
    buttonLabel: input.buttonLabel ?? '',
    buttonUrl: input.buttonUrl ?? '',
    roles: input.roleIds ?? [],
    total: targets.length,
    whatsNew: note?.id ?? null,
    sentBy: actor.id,
  });
  const id = String(announcement._id);
  running = id;
  (async () => {
    let sent = 0;
    let failed = 0;
    for (const user of targets) {
      try {
        if ((await emailService.sendAnnouncement(user, emailFor(input, user.name))) === false) failed += 1;
        else sent += 1;
      } catch (error) {
        failed += 1;
        logger.warn({ err: error, userId: String(user._id) }, 'announcement email failed');
      }
      if ((sent + failed) % 10 === 0) await Announcement.updateOne({ _id: id }, { $set: { sent, failed } });
      await new Promise((resolve) => setTimeout(resolve, announcementTiming.gapMs));
    }
    await Announcement.updateOne(
      { _id: id },
      { $set: { sent, failed, status: 'sent', finishedAt: new Date() } },
    );
    logger.info({ sent, failed, announcement: id }, 'announcement emails finished');
  })()
    .catch((error) => logger.error({ err: error, announcement: id }, 'announcement sending stopped'))
    .finally(() => {
      if (running === id) running = null;
    });
  return { announcement: view({ ...announcement.toObject(), sentBy: { name: actor.name } }) };
}

/** For tests: waits until the background send is finished. */
export async function announcementFinished() {
  while (running) await new Promise((resolve) => setTimeout(resolve, 10));
}
