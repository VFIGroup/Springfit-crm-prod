/**
 * The welcome guide email: made for each person from what their role can do (welcome-content.js),
 * sent to everyone when the CRM starts fresh (or from Developer → Emails → Welcome email). Sending runs in
 * the background, about 5 a second, and marks each person so nobody gets it twice.
 */
import { config } from '#config/env.js';
import { logger } from '#config/logger.js';
import { permissionsFor } from '#modules/ivr/ivr-desk.js';
import { getCachedRole } from '#modules/role/role.cache.js';
import { Role } from '#modules/role/role.model.js';
import { User } from '#modules/user/user.model.js';
import { orbiSettings } from '#modules/whatsapp/ai/ai.service.js';
import { canReceiveEmail, emailService } from '#services/email/email.service.js';
import { welcomeGuideTemplate } from '#services/email/email.templates.js';
import { ApiError } from '#utils/api-error.js';
import { frontendLinks } from '#utils/frontend-links.js';
import { helpContact } from './help.service.js';
import { WELCOME_SECTIONS } from './welcome-content.js';

export const welcomeTiming = { gapMs: 200 };

/** This person's guide: their sections, the sign-in link and the help contact. */
async function guideFor(user, role, { orbi, contact }) {
  const permissions = await permissionsFor(user, role.permissions);
  const has = (list) => list.length === 0 || list.some((permission) => permissions.has(permission));
  const orbiOn = orbi.enabled && !orbi.offRoles.includes(String(role.id));
  const sections = WELCOME_SECTIONS.filter(
    (section) => has(section.permissions) && (!section.orbi || orbiOn),
  ).map((section) => ({
    title: section.title,
    lines: section.lines,
    link: frontendLinks.page(section.path),
    linkLabel: section.linkLabel,
  }));
  return {
    roleName: role.name,
    teamName: user.team?.name ?? null,
    signInLink: frontendLinks.signIn(),
    sections,
    helpLink: frontendLinks.page('/help'),
    contactName: contact?.name ?? null,
  };
}

const context = async () => ({ orbi: await orbiSettings(), contact: await helpContact() });

/** The guide sections for a new account's email (user.service.js). Never throws. */
export async function sectionsForNewUser(user) {
  try {
    const role = await getCachedRole(user.role?._id ?? user.role);
    if (!role) return [];
    return (await guideFor(user, role, await context())).sections;
  } catch (error) {
    logger.warn({ err: error }, 'welcome guide sections failed');
    return [];
  }
}

/** The email as a person with this role would get it (for the preview). */
export async function previewWelcome(actor, roleId) {
  const role = await getCachedRole(roleId ?? actor.roleId);
  if (!role) throw ApiError.notFound('Role not found');
  const guide = await guideFor({ _id: null, team: null }, role, await context());
  const email = welcomeGuideTemplate({ name: 'Priya', email: 'priya@example.com', ...guide });
  return {
    subject: email.subject,
    html: email.html,
    sections: guide.sections.map((section) => section.title),
  };
}

const people = (filter = {}) =>
  User.find({ isActive: true, ...filter })
    .select('name email role team welcomeGuideSentAt')
    .populate('team', 'name')
    .lean();

async function sendOne(user, ctx) {
  const role = await getCachedRole(user.role);
  if (!role) return false;
  const sent = await emailService.sendWelcomeGuide(user, await guideFor(user, role, ctx));
  return sent !== false;
}

/** Sends the guide to the person asking (a test). */
export async function sendTestWelcome(actor) {
  const [me] = await people({ _id: actor.id });
  if (!me || !canReceiveEmail(me.email)) {
    throw ApiError.badRequest('Your account has no email address that can receive mail.', {
      code: 'NO_EMAIL',
    });
  }
  if (!emailService.status().enabled && config.isProduction) {
    throw ApiError.badRequest('Email isn’t set up yet', { code: 'EMAIL_OFF' });
  }
  if (!(await sendOne(me, await context()))) {
    throw new ApiError(502, 'Couldn’t send the email. Try again in a minute.', { code: 'EMAIL_FAILED' });
  }
  return { to: me.email };
}

// ---- Sending to everyone ------------------------------------------------------------------------

let job = null; // { startedAt, startedBy, total, sent, failed, done, finishedAt }

export async function welcomeStatus() {
  const everyone = await people();
  const reachable = everyone.filter((user) => canReceiveEmail(user.email));
  const roles = await Role.find().select('name').sort({ name: 1 }).lean();
  return {
    active: everyone.length,
    noEmail: everyone.length - reachable.length,
    sent: reachable.filter((user) => user.welcomeGuideSentAt).length,
    waiting: reachable.filter((user) => !user.welcomeGuideSentAt).length,
    emailOn: emailService.status().enabled || !config.isProduction,
    job,
    roles: roles.map((role) => ({ id: String(role._id), name: role.name })),
  };
}

/**
 * Starts sending in the background. `again` also re-sends to people who already had it.
 * Returns at once with how many will get it.
 */
export async function startWelcomeSend(actor, { again = false } = {}) {
  if (job && !job.done)
    throw ApiError.conflict('The welcome email is already being sent.', { code: 'WELCOME_RUNNING' });
  if (!emailService.status().enabled && config.isProduction) {
    throw ApiError.badRequest('Email isn’t set up yet', { code: 'EMAIL_OFF' });
  }
  const targets = (await people(again ? {} : { welcomeGuideSentAt: null })).filter((user) =>
    canReceiveEmail(user.email),
  );
  job = {
    startedAt: new Date(),
    startedBy: actor.name,
    total: targets.length,
    sent: 0,
    failed: 0,
    done: targets.length === 0,
    finishedAt: targets.length === 0 ? new Date() : null,
  };
  const current = job;
  if (targets.length > 0) {
    (async () => {
      const ctx = await context();
      for (const user of targets) {
        try {
          if (await sendOne(user, ctx)) {
            current.sent += 1;
            await User.updateOne({ _id: user._id }, { $set: { welcomeGuideSentAt: new Date() } });
          } else current.failed += 1;
        } catch (error) {
          current.failed += 1;
          logger.warn({ err: error, userId: String(user._id) }, 'welcome guide email failed');
        }
        await new Promise((resolve) => setTimeout(resolve, welcomeTiming.gapMs));
      }
      current.done = true;
      current.finishedAt = new Date();
      logger.info({ sent: current.sent, failed: current.failed }, 'welcome guide emails finished');
    })().catch((error) => {
      current.done = true;
      current.finishedAt = new Date();
      logger.error({ err: error }, 'welcome guide sending stopped');
    });
  }
  return { total: targets.length };
}

/** For tests: waits until the background send is finished. */
export async function welcomeSendFinished() {
  while (job && !job.done) await new Promise((resolve) => setTimeout(resolve, 10));
  return job;
}
