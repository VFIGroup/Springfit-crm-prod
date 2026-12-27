/**
 * Morning follow-up reminder: at 9 am IST, everyone holding open leads with a callback due today
 * (or overdue) gets one email listing them: "You have 10 follow-ups today".
 *
 * Runs once a day (claimed in the database, so restarts and deploys don't send it twice). If the
 * server is down at 9, it still goes out when it starts, until noon; after that the day is skipped.
 * Lead names, brands and statuses only: phone numbers stay in the CRM.
 */
import { config } from '#config/env.js';
import { logger } from '#config/logger.js';
import { LEAD_BRANDS, statusInfo } from '#constants/leads.js';
import { startOfDayIST } from '#modules/distribution/office-hours.js';
import { claimDailyJob } from '#modules/system/daily-job.model.js';
import { User } from '#modules/user/user.model.js';
import { emailService } from '#services/email/email.service.js';
import { inBackground } from '#utils/background-work.js';
import { frontendLinks } from '#utils/frontend-links.js';
import { workingLeadsCondition } from './fresh-start.js';
import { Lead } from './lead.model.js';

const MINUTE = 60 * 1000;
const DAY_MS = 24 * 60 * MINUTE;
const IST_OFFSET_MS = 330 * MINUTE;
const JOB_KEY = 'follow-up-reminder';
const SEND_FROM_HOUR = 9; // IST
const SEND_UNTIL_HOUR = 12; // a reminder after noon is no longer a morning reminder
const MAX_TODAY_ROWS = 40;
const MAX_OVERDUE_ROWS = 15;

const timeFmt = new Intl.DateTimeFormat('en-IN', {
  hour: 'numeric',
  minute: '2-digit',
  hour12: true,
  timeZone: 'Asia/Kolkata',
});
const dateFmt = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  timeZone: 'Asia/Kolkata',
});
const brandLabel = Object.fromEntries(LEAD_BRANDS.map((brand) => [brand.key, brand.label]));
const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

/** "2026-12-14" for the IST day `now` falls on. */
const istDay = (now) => new Date(now.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);

/** Whether it's the morning window (IST) in which the reminder goes out. */
export function isReminderTime(now = new Date()) {
  const hour = new Date(now.getTime() + IST_OFFSET_MS).getUTCHours();
  return hour >= SEND_FROM_HOUR && hour < SEND_UNTIL_HOUR;
}

function toRow(lead, overdue) {
  return {
    when: overdue
      ? dateFmt.format(lead.nextFollowUpAt) // under the "Overdue" heading
      : timeFmt.format(lead.nextFollowUpAt).replace(/\s?(am|pm)$/i, (match) => match.toLowerCase()),
    overdue,
    name: lead.name,
    brand: brandLabel[lead.brand] ?? lead.brand,
    status: statusInfo(lead.status)?.label ?? lead.status,
    calls: lead.callAttempts ?? 0,
    link: frontendLinks.lead(lead._id),
  };
}

/** What one person's email says, from their due leads (soonest first). */
export function buildReminder(leads, now = new Date()) {
  const todayStart = startOfDayIST(now);
  const today = leads.filter((lead) => lead.nextFollowUpAt >= todayStart);
  // Most recently missed first: those are the ones still worth calling.
  const overdue = leads.filter((lead) => lead.nextFollowUpAt < todayStart).reverse();

  let heading;
  if (today.length > 0) {
    heading = `You have ${plural(today.length, 'follow-up')} today`;
    if (overdue.length > 0) heading += ` (+${overdue.length} overdue)`;
  } else {
    heading = `You have ${plural(overdue.length, 'overdue follow-up')}`;
  }
  const todayRows = today.slice(0, MAX_TODAY_ROWS).map((lead) => toRow(lead, false));
  const overdueRows = overdue.slice(0, MAX_OVERDUE_ROWS).map((lead) => toRow(lead, true));
  return {
    heading,
    today: todayRows,
    overdue: overdueRows,
    more: today.length + overdue.length - todayRows.length - overdueRows.length,
    link: frontendLinks.page('/leads?view=followups'),
  };
}

/**
 * Emails each active person their callbacks due today and overdue. Once per IST day: later calls
 * on the same day return { skipped: true }.
 */
export async function sendFollowUpReminders(now = new Date()) {
  if (!(await claimDailyJob(JOB_KEY, istDay(now), now))) return { skipped: true, people: 0, sent: 0 };

  const tomorrow = new Date(startOfDayIST(now).getTime() + DAY_MS);
  // Leads from before the fresh start are left out (their owners no longer see them).
  const working = workingLeadsCondition();
  const leads = await Lead.find({
    isOpen: true,
    assignedTo: { $ne: null },
    nextFollowUpAt: { $ne: null, $lt: tomorrow },
    ...(working && { $and: [working] }),
  })
    .sort({ nextFollowUpAt: 1 })
    .select('name brand status nextFollowUpAt callAttempts assignedTo')
    .lean();

  const byPerson = new Map();
  for (const lead of leads) {
    const id = String(lead.assignedTo);
    if (!byPerson.has(id)) byPerson.set(id, []);
    byPerson.get(id).push(lead);
  }
  const people = await User.find({ _id: { $in: [...byPerson.keys()] }, isActive: true })
    .select('name email')
    .lean();

  let sent = 0;
  const failures = [];
  // One at a time: gentle on the email provider's sending rate.
  for (const person of people) {
    try {
      if (
        await emailService.sendFollowUpReminder(person, buildReminder(byPerson.get(String(person._id)), now))
      ) {
        sent += 1;
      }
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length > 0) {
    logger.warn(
      { failed: failures.length, reason: failures[0]?.message },
      'Some follow-up reminder emails could not be sent',
    );
  }
  logger.info({ people: people.length, sent }, 'Follow-up reminders sent');
  return { skipped: false, people: people.length, sent, failed: failures.length };
}

/** Checks every 5 minutes for the morning window. Production only: a local copy shares the database. */
export function startFollowUpReminders() {
  if (!config.isProduction) return;
  const run = () => {
    if (!isReminderTime()) return;
    inBackground(sendFollowUpReminders()).catch((error) =>
      logger.error({ err: error }, 'Follow-up reminders failed'),
    );
  };
  const first = setTimeout(run, MINUTE);
  first.unref();
  const timer = setInterval(run, 5 * MINUTE);
  timer.unref();
}
