/**
 * Visit emails for field executives (see docs/field-visits.md):
 *  - scheduleEmail(): the day-by-day list sent with a new schedule (a travel plan);
 *  - the morning list: at 8 am IST, everyone with planned visits today gets one email with
 *    their shops in order ("You have 5 visits today").
 *
 * The morning list runs once a day (claimed in the database, so restarts and deploys don't send it
 * twice). If the server is down at 8, it still goes out when it starts, until 11; after that the
 * day is skipped. Shop names and places only: dealer phone numbers and contacts stay in the CRM.
 */
import { config } from '#config/env.js';
import { logger } from '#config/logger.js';
import { VISIT_PURPOSES, VISIT_STATUSES } from '#constants/visits.js';
import { claimDailyJob } from '#modules/system/daily-job.model.js';
import { User } from '#modules/user/user.model.js';
import { emailService } from '#services/email/email.service.js';
import { inBackground } from '#utils/background-work.js';
import { frontendLinks } from '#utils/frontend-links.js';
import { istDay } from './visit.helpers.js';
import { Visit } from './visit.model.js';

const MINUTE = 60 * 1000;
const IST_OFFSET_MS = 330 * MINUTE;
const JOB_KEY = 'visit-morning-email';
const SEND_FROM_HOUR = 8; // IST
const SEND_UNTIL_HOUR = 11; // later than this, the day has started without it
/** A month of a travel plan is ~150 visits; more than this and the rest is "…and N more". */
const MAX_ROWS = 200;

const purposeLabel = Object.fromEntries(VISIT_PURPOSES.map((purpose) => [purpose.key, purpose.label]));
const dayHeading = new Intl.DateTimeFormat('en-GB', {
  weekday: 'long',
  day: 'numeric',
  month: 'long',
  timeZone: 'UTC',
});
const formatDay = (day) => dayHeading.format(new Date(`${day}T00:00:00Z`));
const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

/**
 * One visit as an email row. `dealer` is the dealer (or null for a new store); `store` the
 * store as written in the plan. A ticket visit shows the ticket number and the customer's name
 * and city only (their address and phone stay in the CRM).
 */
export function emailRow({ plannedDate, dealer, store, purpose, order = 0, kind, ticket, customer }) {
  if (kind === 'ticket') {
    return {
      day: plannedDate,
      order,
      name: customer?.name ?? 'Customer',
      place: customer?.city ?? '',
      tag: ticket?.number ? `Ticket ${ticket.number}` : 'Ticket visit',
      purpose: 'Check the issue at the customer’s home',
    };
  }
  const newStore = !dealer;
  return {
    day: plannedDate,
    order,
    name: dealer?.name ?? store?.name ?? 'A shop',
    place: newStore ? (store?.city ?? '') : [dealer.area, dealer.city].filter(Boolean).join(', '),
    tag: newStore ? 'New store' : '',
    // "New shop" says nothing more than the New store tag does.
    purpose: newStore && purpose === 'new_shop' ? '' : (purposeLabel[purpose] ?? ''),
  };
}

/** Rows (from emailRow) -> { days: [{ label, visits }], more }, by day then route order. */
export function scheduleEmail(rows) {
  const sorted = [...rows].sort((a, b) => a.day.localeCompare(b.day) || a.order - b.order);
  const shown = sorted.slice(0, MAX_ROWS);
  const days = [];
  for (const row of shown) {
    if (days.at(-1)?.day !== row.day) days.push({ day: row.day, label: formatDay(row.day), visits: [] });
    days.at(-1).visits.push({ name: row.name, place: row.place, tag: row.tag, purpose: row.purpose });
  }
  return {
    days: days.map(({ label, visits }) => ({ label, visits })),
    more: sorted.length - shown.length,
  };
}

/** Whether it's the morning window (IST) in which the list goes out. */
export function isVisitEmailTime(now = new Date()) {
  const hour = new Date(now.getTime() + IST_OFFSET_MS).getUTCHours();
  return hour >= SEND_FROM_HOUR && hour < SEND_UNTIL_HOUR;
}

/** What one person's morning email says, from their planned visits today. */
export function buildMorningEmail(visits, day) {
  const { days, more } = scheduleEmail(visits.map(emailRow));
  return {
    heading: `You have ${plural(visits.length, 'visit')} today`,
    intro: `Here's your plan for ${formatDay(day)}. Tap Start my day in the CRM when you set out.`,
    days: days.map((entry) => ({ ...entry, label: 'Today' })),
    more,
    buttonLabel: 'Open My day',
    link: frontendLinks.page('/field'),
  };
}

/**
 * Emails each active person their planned visits for today. Once per IST day: later calls on
 * the same day return { skipped: true }.
 */
export async function sendMorningVisitEmails(now = new Date()) {
  const today = istDay(now);
  if (!(await claimDailyJob(JOB_KEY, today, now))) return { skipped: true, people: 0, sent: 0 };

  const visits = await Visit.find({ plannedDate: today, status: VISIT_STATUSES.PLANNED })
    .sort({ order: 1, createdAt: 1 })
    .select('assignedTo dealer store plannedDate purpose order kind ticket customer')
    .populate('dealer', 'name area city')
    .populate('ticket', 'number')
    .populate('customer', 'name city')
    .lean();
  const byPerson = new Map();
  for (const visit of visits) {
    const id = String(visit.assignedTo);
    if (!byPerson.has(id)) byPerson.set(id, []);
    byPerson.get(id).push(visit);
  }
  const people = await User.find({ _id: { $in: [...byPerson.keys()] }, isActive: true })
    .select('name email')
    .lean();

  let sent = 0;
  const failures = [];
  // One at a time: gentle on the email provider's sending rate.
  for (const person of people) {
    try {
      const email = buildMorningEmail(byPerson.get(String(person._id)), today);
      if (await emailService.sendVisitSchedule(person, email)) sent += 1;
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length > 0) {
    logger.warn(
      { failed: failures.length, reason: failures[0]?.message },
      'Some morning visit emails could not be sent',
    );
  }
  logger.info({ people: people.length, sent }, 'Morning visit emails sent');
  return { skipped: false, people: people.length, sent, failed: failures.length };
}

/** Checks every 5 minutes for the morning window. Production only: a local copy shares the database. */
export function startMorningVisitEmails() {
  if (!config.isProduction) return;
  const run = () => {
    if (!isVisitEmailTime()) return;
    inBackground(sendMorningVisitEmails()).catch((error) =>
      logger.error({ err: error }, 'Morning visit emails failed'),
    );
  };
  const first = setTimeout(run, MINUTE);
  first.unref();
  const timer = setInterval(run, 5 * MINUTE);
  timer.unref();
}
