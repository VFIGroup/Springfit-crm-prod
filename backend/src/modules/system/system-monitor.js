/**
 * Watches for things that break in the CRM and emails Super Admins:
 *  - a Facebook page needs reconnecting, or Meta blocks its leads;
 *  - Google Ads can't be read;
 *  - leads from Meta/Google fail to save, or the queue stops moving;
 *  - Meta leads or IVR calls stop arriving in the middle of a working day (usually a broken webhook);
 *  - Bolna's wallet runs low, or AI calls fail or can't be matched (docs/ai-calls.md);
 *  - a backup failed or didn't run, or the weekly restore test failed (docs/backups.md);
 *  - the database connection drops for over a minute;
 *  - the server stopped unexpectedly (reported when it comes back).
 *
 * One email per new problem (several at once go in one email), a reminder every 6 hours while it
 * lasts, and a "fixed" email when it clears. Checks run every 5 minutes.
 */
import mongoose from 'mongoose';
import { config } from '#config/env.js';
import { logger } from '#config/logger.js';
import { LEAD_SOURCES } from '#constants/leads.js';
import { PERMISSIONS } from '#constants/permissions.js';
import { aiCallProblems } from '#modules/ai-call/ai-call.service.js';
import { backupProblems } from '#modules/backup/backup.health.js';
import { GoogleAdsConnection } from '#modules/integration/google/google-ads.connection.model.js';
import { INBOUND_LEAD_STATUSES, InboundLead } from '#modules/integration/inbound-lead.model.js';
import {
  META_PAGE_STATUSES,
  MetaPageConnection,
} from '#modules/integration/meta/meta-page-connection.model.js';
import { IvrCall } from '#modules/ivr/ivr-call.model.js';
import { Lead } from '#modules/lead/lead.model.js';
import { Role } from '#modules/role/role.model.js';
import { User } from '#modules/user/user.model.js';
import { emailService } from '#services/email/email.service.js';
import { frontendLinks } from '#utils/frontend-links.js';
import { ServerState, SystemAlert } from './system-alert.model.js';

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const REMIND_EVERY_MS = 6 * HOUR;
const IST_OFFSET_MS = 5.5 * HOUR;

/** Hour of the day and weekday in India (0 = Sunday). */
function istClock(now) {
  const ist = new Date(now.getTime() + IST_OFFSET_MS);
  return { hour: ist.getUTCHours() + ist.getUTCMinutes() / 60, weekday: ist.getUTCDay() };
}

/** Mid-day on a working day, when leads and calls normally keep coming. */
const isBusyHours = (now) => {
  const { hour, weekday } = istClock(now);
  return weekday !== 0 && hour >= 11 && hour < 20;
};

const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

// ---- Checks: each returns problems { key, title, detail, link? } that are true right now ----

async function metaPageProblems() {
  const pages = await MetaPageConnection.find({ status: { $ne: META_PAGE_STATUSES.ACTIVE } })
    .select('pageId pageName status problem')
    .lean();
  return pages.map((page) => ({
    key: `meta-page:${page.pageId}`,
    title:
      page.status === META_PAGE_STATUSES.NEEDS_RECONNECT
        ? `Facebook page "${page.pageName ?? page.pageId}" needs to be reconnected`
        : `Meta is blocking leads from "${page.pageName ?? page.pageId}"`,
    detail:
      page.status === META_PAGE_STATUSES.NEEDS_RECONNECT
        ? 'New leads from this page wait until someone who manages it signs in with Facebook again (Developer → Integrations).'
        : 'The page owner has to allow this app in Business Settings → Integrations → Leads access.',
    link: frontendLinks.page('/developer/integrations'),
  }));
}

async function googleProblems() {
  if (!config.google?.ads?.configured) return [];
  const connection = await GoogleAdsConnection.findOne({ key: 'default' })
    .select('refreshTokenEnc lastPollAt lastPollError')
    .lean();
  if (!connection?.refreshTokenEnc) return [];
  const problems = [];
  const error = connection.lastPollError;
  // An error newer than the last good read means reading is failing now.
  if (error?.at && (!connection.lastPollAt || error.at >= connection.lastPollAt)) {
    problems.push({
      key: 'google-ads-error',
      title: 'Google Ads leads can’t be read',
      detail: `Google said: ${String(error.message ?? error.code ?? 'unknown error').slice(0, 200)}`,
    });
  }
  const staleAfter = Math.max(3 * (config.google.ads.pollIntervalMs ?? 10 * MINUTE), 30 * MINUTE);
  if (connection.lastPollAt && Date.now() - connection.lastPollAt.getTime() > staleAfter) {
    problems.push({
      key: 'google-ads-stalled',
      title: 'Google Ads leads stopped being checked',
      detail: `The last successful check was ${Math.round((Date.now() - connection.lastPollAt.getTime()) / MINUTE)} minutes ago.`,
    });
  }
  return problems;
}

async function queueProblems(now) {
  const [failed, stuck] = await Promise.all([
    InboundLead.countDocuments({
      status: INBOUND_LEAD_STATUSES.FAILED,
      updatedAt: { $gte: new Date(now.getTime() - 24 * HOUR) },
    }),
    InboundLead.countDocuments({
      status: { $in: [INBOUND_LEAD_STATUSES.PENDING, INBOUND_LEAD_STATUSES.PROCESSING] },
      createdAt: { $lte: new Date(now.getTime() - 30 * MINUTE) },
    }),
  ]);
  const problems = [];
  if (failed > 0) {
    problems.push({
      key: 'inbound-failed',
      title: `${plural(failed, 'lead')} from Meta or Google couldn’t be saved`,
      detail: 'They gave up after several tries in the last 24 hours. The server log has the reason.',
    });
  }
  if (stuck > 0) {
    problems.push({
      key: 'inbound-stuck',
      title: `${plural(stuck, 'lead')} waiting over 30 minutes to be saved`,
      detail: 'Leads from Meta or Google are queued but not turning into CRM leads.',
    });
  }
  return problems;
}

/** A lead source that is normally busy going silent mid-day usually means a broken webhook. */
async function quietProblems(now) {
  if (!isBusyHours(now)) return [];
  const since = (hours) => new Date(now.getTime() - hours * HOUR);
  const [metaRecent, metaYesterday, ivrRecent, ivrYesterday] = await Promise.all([
    Lead.exists({ source: LEAD_SOURCES.META, receivedAt: { $gte: since(4) } }),
    Lead.countDocuments({ source: LEAD_SOURCES.META, receivedAt: { $gte: since(28), $lt: since(4) } }),
    IvrCall.exists({ startedAt: { $gte: since(3) } }),
    IvrCall.countDocuments({ startedAt: { $gte: since(27), $lt: since(3) } }),
  ]);
  const problems = [];
  // Only for sources that were busy the day before, so a quiet source doesn't cry wolf.
  if (!metaRecent && metaYesterday >= 10) {
    problems.push({
      key: 'meta-quiet',
      title: 'No Meta leads for 4 hours',
      detail: `${metaYesterday} came in the day before. Check the Meta webhook and the pages in Developer → Integrations.`,
      link: frontendLinks.page('/developer/integrations'),
    });
  }
  if (!ivrRecent && ivrYesterday >= 10) {
    problems.push({
      key: 'ivr-quiet',
      title: 'No IVR calls for 3 hours',
      detail: `${ivrYesterday} came in the day before. Check MyOperator's webhook to the CRM.`,
      link: frontendLinks.page('/ivr'),
    });
  }
  return problems;
}

async function currentProblems(now) {
  const results = await Promise.allSettled([
    metaPageProblems(),
    googleProblems(),
    queueProblems(now),
    quietProblems(now),
    aiCallProblems(now).then((problems) =>
      problems.map((problem) => ({ ...problem, link: frontendLinks.page('/ai-calls') })),
    ),
    backupProblems(now).then((problems) =>
      problems.map((problem) => ({ ...problem, link: frontendLinks.page('/developer/backups') })),
    ),
  ]);
  const problems = [];
  for (const result of results) {
    if (result.status === 'fulfilled') problems.push(...result.value);
    else logger.error({ err: result.reason }, 'A system check failed');
  }
  return problems;
}

// ---- Who hears about it, and the emails ----

// The last list read, for when the database itself is down.
let knownRecipients = [];

/** Active people whose role manages integrations (Super Admins). */
async function alertRecipients() {
  const roles = await Role.find({ permissions: PERMISSIONS.INTEGRATION_MANAGE }).select('_id').lean();
  knownRecipients = await User.find({ role: { $in: roles.map((role) => role._id) }, isActive: true })
    .select('name email')
    .lean();
  return knownRecipients;
}

async function emailAdmins(notice) {
  const people = await alertRecipients();
  const sent = await Promise.all(
    people.map((person) =>
      emailService.sendNotice(person, notice).catch((error) => {
        logger.error({ err: error }, 'System alert email failed');
        return false;
      }),
    ),
  );
  return sent.some(Boolean);
}

const problemLine = (problem) => `${problem.title}. ${problem.detail}`.trim();

/**
 * Compares what's broken now with what was open before: emails new problems (and reminders for
 * ones still open after 6 hours), and a "fixed" email for ones that cleared.
 */
export async function runSystemChecks(now = new Date(), { problems } = {}) {
  const found = problems ?? (await currentProblems(now));
  const open = await SystemAlert.find({ open: true }).lean();
  const openByKey = new Map(open.map((alert) => [alert.key, alert]));
  const foundKeys = new Set(found.map((problem) => problem.key));

  const fresh = found.filter((problem) => !openByKey.has(problem.key));
  const remind = found.filter((problem) => {
    const alert = openByKey.get(problem.key);
    return alert && (!alert.lastEmailedAt || now - alert.lastEmailedAt >= REMIND_EVERY_MS);
  });
  const fixed = open.filter((alert) => !foundKeys.has(alert.key));

  for (const problem of found) {
    await SystemAlert.updateOne(
      { key: problem.key },
      {
        $set: { title: problem.title, detail: problem.detail, open: true, lastSeenAt: now, resolvedAt: null },
        $setOnInsert: { firstSeenAt: now },
      },
      { upsert: true },
    );
  }
  if (fixed.length > 0) {
    await SystemAlert.updateMany(
      { key: { $in: fixed.map((alert) => alert.key) } },
      { $set: { open: false, resolvedAt: now } },
    );
  }

  const toEmail = [...fresh, ...remind];
  if (toEmail.length > 0) {
    const link =
      toEmail.find((problem) => problem.link)?.link ?? frontendLinks.page('/developer/integrations');
    const heading =
      toEmail.length === 1
        ? `CRM alert: ${toEmail[0].title}`
        : `CRM alert: ${toEmail.length} things need attention`;
    const sent = await emailAdmins({
      heading,
      lines: [
        fresh.length > 0
          ? 'Something in the CRM stopped working and needs a look:'
          : 'These problems are still open:',
      ],
      items: toEmail.map(problemLine),
      buttonLabel: 'Open the CRM',
      link,
      footnote: 'You’ll get a reminder every 6 hours while a problem lasts, and an email when it’s fixed.',
    });
    if (sent) {
      await SystemAlert.updateMany(
        { key: { $in: toEmail.map((problem) => problem.key) } },
        { $set: { lastEmailedAt: now } },
      );
    }
  }
  // Only tell people about fixes for problems they were told about.
  const fixedAnnounced = fixed.filter((alert) => alert.lastEmailedAt);
  if (fixedAnnounced.length > 0) {
    await emailAdmins({
      heading:
        fixedAnnounced.length === 1
          ? `Fixed: ${fixedAnnounced[0].title}`
          : `Fixed: ${fixedAnnounced.length} CRM problems`,
      lines: ['This is working again:'],
      items: fixedAnnounced.map((alert) => alert.title),
    });
  }
  return { open: found.length, emailed: toEmail.length, fixed: fixed.length };
}

// ---- Server start/stop and the database connection ----
// Production only: a local copy shares the same database, and must never mark the live server as
// running or stopped, or run the checks (and email admins) itself.

/** On start: if the last run didn't stop cleanly, the server crashed or was killed; say so. */
export async function markServerStarted(now = new Date()) {
  if (!config.isProduction) return;
  const before = await ServerState.findOneAndUpdate(
    { key: 'server' },
    { $set: { running: true, startedAt: now } },
    { upsert: true },
  ).lean();
  if (before?.running) {
    await emailAdmins({
      heading: 'CRM alert: the server restarted after an unexpected stop',
      lines: [
        `The CRM server stopped without shutting down properly (last started ${before.startedAt?.toISOString() ?? 'unknown'}) and has now started again.`,
        'It’s working now. If this keeps happening, check the server logs (pm2 logs vfi-crm-api).',
      ],
      buttonLabel: 'Open the CRM',
      link: frontendLinks.signIn(),
    }).catch((error) => logger.error({ err: error }, 'Could not send restart alert'));
  }
}

/** On a clean shutdown (deploys, restarts): next start shouldn't report a crash. */
export async function markServerStopped(now = new Date()) {
  if (!config.isProduction) return;
  await ServerState.updateOne({ key: 'server' }, { $set: { running: false, stoppedAt: now } });
}

/** Emails (from memory, the database is down) if the connection stays down for a minute. */
export function watchDatabase() {
  let timer = null;
  let alerted = false;
  mongoose.connection.on('disconnected', () => {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      if (mongoose.connection.readyState === 1) return;
      alerted = true;
      // The database is down, so use the admins from the last check.
      await Promise.all(
        knownRecipients.map((person) =>
          emailService.sendNotice(person, {
            heading: 'CRM alert: the database connection is down',
            lines: [
              'The CRM can’t reach its database (MongoDB Atlas) and has been retrying for over a minute.',
            ],
            footnote: 'You’ll get another email when it’s back.',
          }),
        ),
      ).catch((error) => logger.error({ err: error }, 'Could not send database alert'));
    }, MINUTE);
    timer.unref?.();
  });
  mongoose.connection.on('reconnected', () => {
    clearTimeout(timer);
    if (!alerted) return;
    alerted = false;
    emailAdmins({
      heading: 'Fixed: the CRM database connection is back',
      lines: ['The CRM reconnected to its database.'],
    }).catch((error) => logger.error({ err: error }, 'Could not send database fixed email'));
  });
}

/** Starts the 5-minute checks. */
export function startSystemMonitor() {
  if (!config.isProduction) return;
  watchDatabase();
  alertRecipients().catch(() => {});
  const run = () => runSystemChecks().catch((error) => logger.error({ err: error }, 'System checks failed'));
  const first = setTimeout(run, 2 * MINUTE); // let integrations settle after a start
  first.unref();
  const timer = setInterval(run, 5 * MINUTE);
  timer.unref();
}
