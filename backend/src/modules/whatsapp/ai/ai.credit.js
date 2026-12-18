/**
 * AI credit: the estimated balance per provider, the ledger behind it, and the low-credit emails.
 *
 * AI providers sell prepaid credit and don't let an app read what's left, so the CRM estimates it:
 *
 *   balance = the last "sync" (the figure the provider's console showed at that moment)
 *           + top-ups recorded since
 *           - the cost of every AI run recorded since
 *
 * Developers record each top-up (and now and then re-sync to the console's figure, which removes any
 * drift). Run costs are estimated from the providers' price lists (constants/ai.js).
 *
 * Warnings: when the estimate falls to the "low" amount, to a third of it, and to zero, Developers and
 * Super Admins get one email per level, then a reminder every 24 hours while the AI is on and credit is
 * still short. A provider's own "no credit" error also triggers the "ran out" email, whatever the
 * estimate says. Nothing is sent for a provider with no credit recorded (there is nothing to compare).
 */
import { logger } from '#config/logger.js';
import {
  AI_LIMITS,
  CREDIT_BILLING_LINKS,
  CREDIT_PROVIDER_LABELS,
  CREDIT_PROVIDERS,
  USD_TO_INR,
} from '#constants/ai.js';
import { DEVELOPER_ROLE, SUPER_ADMIN_SLUG } from '#modules/role/role.defaults.js';
import { Role } from '#modules/role/role.model.js';
import { User } from '#modules/user/user.model.js';
import { canReceiveEmail, emailService } from '#services/email/email.service.js';
import { ApiError } from '#utils/api-error.js';
import { frontendLinks } from '#utils/frontend-links.js';
import { WhatsAppAiCredit, WhatsAppAiRun, WhatsAppAiSettings } from './ai.model.js';
import { providerStatus } from './ai.providers.js';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const REMIND_EVERY_MS = DAY;
// When the provider itself says "no credit", don't email about it more often than this.
const EXHAUSTED_REMIND_EVERY_MS = 12 * HOUR;
const CHECK_EVERY_MS = HOUR;

/** Timings (tests lengthen the delay so a check only runs when the test asks for it). */
export const creditTiming = { checkDelayMs: 5000 };

const LEVELS = ['ok', 'low', 'critical', 'empty'];
const rank = (level) => LEVELS.indexOf(level);
const round = (value, digits = 2) => Math.round(value * 10 ** digits) / 10 ** digits;

/** ok → low (at the set amount) → critical (a third of it) → empty (zero or less). */
export const levelFor = (balanceUsd, lowUsd) =>
  balanceUsd <= 0 ? 'empty' : balanceUsd <= lowUsd / 3 ? 'critical' : balanceUsd <= lowUsd ? 'low' : 'ok';

const usd = (value) => `$${round(value).toLocaleString('en-US', { minimumFractionDigits: 2 })}`;
const inr = (value) => `₹${Math.round(value * USD_TO_INR).toLocaleString('en-IN')}`;

// ---- The estimate ----

/**
 * One provider's estimated credit.
 * level is 'unset' when no credit has been recorded yet (nothing to compare the spending with).
 */
export async function creditState(provider, lowBalanceUsd, now = Date.now()) {
  const base = { provider, label: CREDIT_PROVIDER_LABELS[provider], lowBalanceUsd };
  const entries = await WhatsAppAiCredit.find({ provider }).sort({ at: 1, _id: 1 }).lean();
  if (entries.length === 0) return { ...base, configured: false, level: 'unset' };

  const sync = entries.findLast((entry) => entry.type === 'sync') ?? null;
  const since = sync ? sync.at : new Date(0);
  const baseUsd = sync ? sync.amountUsd : 0;
  const addedUsd = entries
    .filter((entry) => entry.type === 'topup' && entry.at > since)
    .reduce((sum, entry) => sum + entry.amountUsd, 0);

  const cost = async (from) => {
    const [row] = await WhatsAppAiRun.aggregate([
      { $match: { provider, createdAt: { $gt: from } } },
      { $group: { _id: null, cost: { $sum: '$costUsd' } } },
    ]);
    return row?.cost ?? 0;
  };
  const [spentUsd, lastWeekUsd] = await Promise.all([cost(since), cost(new Date(now - 7 * DAY))]);

  const balanceUsd = baseUsd + addedUsd - spentUsd;
  // The recent pace: the last week's cost, over the days tracked so far (at most 7).
  const trackedDays = Math.min(7, Math.max(1, (now - new Date(entries[0].at).getTime()) / DAY));
  const burnPerDayUsd = lastWeekUsd / trackedDays;
  return {
    ...base,
    configured: true,
    level: levelFor(balanceUsd, lowBalanceUsd),
    balanceUsd: round(balanceUsd),
    balanceInr: round(balanceUsd * USD_TO_INR),
    // How the estimate is made up, for the page.
    baseUsd: round(baseUsd),
    baseAt: sync ? sync.at : null,
    addedUsd: round(addedUsd),
    spentUsd: round(spentUsd),
    burnPerDayUsd: round(burnPerDayUsd, 4),
    burnPerDayInr: round(burnPerDayUsd * USD_TO_INR),
    daysLeft: burnPerDayUsd > 0 && balanceUsd > 0 ? Math.floor(balanceUsd / burnPerDayUsd) : null,
  };
}

async function loadSettings() {
  return WhatsAppAiSettings.findOneAndUpdate(
    { key: 'main' },
    { $setOnInsert: { key: 'main' } },
    { upsert: true, returnDocument: 'after' },
  ).lean();
}

/** The credit screen: every provider that has a key or a recorded credit, and the latest entries. */
export async function creditOverview() {
  const settings = await loadSettings();
  const lowBalanceUsd = settings.lowBalanceUsd ?? AI_LIMITS.defaultLowBalanceUsd;
  const keys = providerStatus();
  const recorded = new Set((await WhatsAppAiCredit.distinct('provider')).map(String));
  const providers = CREDIT_PROVIDERS.filter((provider) => keys[provider] || recorded.has(provider));

  const [states, history] = await Promise.all([
    Promise.all(
      providers.map(async (provider) => ({
        ...(await creditState(provider, lowBalanceUsd)),
        hasKey: Boolean(keys[provider]),
        billingLink: CREDIT_BILLING_LINKS[provider],
      })),
    ),
    WhatsAppAiCredit.find({ provider: { $in: providers } })
      .sort({ at: -1, _id: -1 })
      .limit(30)
      .populate('by', 'name')
      .lean(),
  ]);
  return {
    lowBalanceUsd,
    usdToInr: USD_TO_INR,
    providers: states,
    history: history.map((entry) => ({
      id: String(entry._id),
      provider: entry.provider,
      type: entry.type,
      amountUsd: entry.amountUsd,
      amountInr: round(entry.amountUsd * USD_TO_INR),
      at: entry.at,
      note: entry.note,
      by: entry.by?.name ?? null,
    })),
  };
}

// ---- The ledger ----

/**
 * Records credit: a top-up (money added) or a sync (what the provider's console shows now, which
 * makes the estimate start from it). Rechecks the balance straight away.
 */
export async function addCredit(actor, { provider, type, amountUsd, at, note }) {
  if (!CREDIT_PROVIDERS.includes(provider)) throw ApiError.badRequest('Unknown provider');
  const when = at ? new Date(at) : new Date();
  if (when.getTime() > Date.now() + HOUR) throw ApiError.badRequest("The date can't be in the future");
  await WhatsAppAiCredit.create({ provider, type, amountUsd, at: when, note: note ?? '', by: actor.id });
  await checkCredit({ providers: [provider] });
  return creditOverview();
}

/** Removes a mistaken entry. */
export async function removeCredit(_actor, id) {
  const entry = await WhatsAppAiCredit.findByIdAndDelete(id);
  if (!entry) throw ApiError.notFound('Credit entry not found');
  await checkCredit({ providers: [entry.provider] });
  return creditOverview();
}

// ---- Warnings ----

/** Developers and Super Admins who can receive email. */
async function creditRecipients() {
  const roles = await Role.find({ slug: { $in: [DEVELOPER_ROLE.slug, SUPER_ADMIN_SLUG] } })
    .select('_id')
    .lean();
  const people = await User.find({ role: { $in: roles.map((role) => role._id) }, isActive: true })
    .select('name email')
    .lean();
  // Placeholder addresses (.test, .local…) bounce, which hurts the sender's standing: leave them out.
  return people.filter((person) => canReceiveEmail(person.email));
}

function creditNotice({ provider, level, state, providerSaidSo }) {
  const label = CREDIT_PROVIDER_LABELS[provider];
  const heading =
    level === 'empty'
      ? `${label} credit has run out`
      : level === 'critical'
        ? `${label} credit is almost gone`
        : `${label} credit is running low`;
  const lines = [
    level === 'empty'
      ? "The WhatsApp AI assistant can't reply to customers until credit is added."
      : 'The WhatsApp AI assistant needs credit to keep replying to customers.',
  ];
  if (providerSaidSo) {
    lines.push(`${label} reported that the account has no credit left.`);
  } else if (state?.configured) {
    lines.push(`Estimated credit left: ${usd(state.balanceUsd)} (about ${inr(state.balanceUsd)}).`);
  }
  if (typeof state?.daysLeft === 'number' && level !== 'empty') {
    lines.push(
      `At the recent pace of about ${inr(state.burnPerDayUsd)} a day, that lasts roughly ${state.daysLeft} more ${state.daysLeft === 1 ? 'day' : 'days'}.`,
    );
  }
  lines.push(
    `Add credit at ${CREDIT_BILLING_LINKS[provider]}, then record it in VFI CRM (Developer → AI assistant → Usage and credit) so the estimate stays right.`,
  );
  return {
    heading,
    lines,
    buttonLabel: 'Open usage and credit',
    link: frontendLinks.page('/whatsapp/ai?tab=usage'),
    footnote:
      "The balance is an estimate from the CRM's own usage tracking: the provider's console shows the exact figure. You get this email because you are a Developer or Super Admin.",
  };
}

async function sendCreditEmails(args) {
  const notice = creditNotice(args);
  const people = await creditRecipients();
  let sent = 0;
  for (const person of people) {
    try {
      if (await emailService.sendNotice(person, notice)) sent += 1;
    } catch (error) {
      logger.error({ err: error }, 'Could not send a low AI credit email');
    }
  }
  logger.info(
    { provider: args.provider, level: args.level, recipients: people.length, sent },
    'Low AI credit emails',
  );
  return sent;
}

/**
 * Remembers that a warning went out, unless another check already recorded one since we looked
 * (so two checks at once never send twice). Returns true if this check owns the send.
 */
async function claimAlert(provider, previous, level, now) {
  const path = `creditAlerts.${provider}`;
  const result = await WhatsAppAiSettings.updateOne(
    { key: 'main', [`${path}.sentAt`]: previous?.sentAt ?? null },
    { $set: { [path]: { level, sentAt: new Date(now) } } },
  );
  return result.modifiedCount === 1;
}

const noteAlertLevel = (provider, level, sentAt) =>
  WhatsAppAiSettings.updateOne(
    { key: 'main' },
    { $set: { [`creditAlerts.${provider}`]: { level, sentAt } } },
  );

const clearAlert = (provider) =>
  WhatsAppAiSettings.updateOne({ key: 'main' }, { $unset: { [`creditAlerts.${provider}`]: '' } });

// Checks run one at a time in this process, so two can never both decide to send.
let queue = Promise.resolve();

/**
 * Looks at each provider's estimated credit and emails Developers and Super Admins when it is low.
 * Safe to call as often as you like: each level is emailed once, then a reminder every 24 hours.
 */
export function checkCredit({ providers = CREDIT_PROVIDERS, now = Date.now() } = {}) {
  const next = queue.then(() => runCheck(providers, now));
  queue = next.catch(() => {}); // a failed check doesn't stop the next one
  return next;
}

async function runCheck(providers, now) {
  const settings = await loadSettings();
  const low = settings.lowBalanceUsd ?? AI_LIMITS.defaultLowBalanceUsd;
  const aiActive = (settings.brands ?? []).some((brand) => brand.mode && brand.mode !== 'off');

  for (const provider of providers) {
    const state = await creditState(provider, low, now);
    if (!state.configured) continue;
    const alerts = settings.creditAlerts ?? {};
    const previous = alerts[provider] ?? null;
    const was = previous?.level ?? 'ok';

    if (state.level === 'ok') {
      if (previous) await clearAlert(provider); // topped up: the next dip starts afresh
      continue;
    }
    const worse = rank(state.level) > rank(was);
    const reminderDue = !previous?.sentAt || now - new Date(previous.sentAt).getTime() >= REMIND_EVERY_MS;
    if (!worse && !(aiActive && reminderDue)) {
      // Better than before (e.g. empty → low after a top-up): remember it, say nothing.
      if (rank(state.level) < rank(was)) await noteAlertLevel(provider, state.level, previous.sentAt);
      continue;
    }
    if (!(await claimAlert(provider, previous, state.level, now))) continue;
    await sendCreditEmails({ provider, level: state.level, state });
  }
}

/**
 * The provider said there is no credit (its own error): email "ran out" at once, at most every
 * 12 hours, even if the estimate disagrees (it's only an estimate).
 */
export async function creditExhausted(provider, now = Date.now()) {
  const settings = await loadSettings();
  const previous = (settings.creditAlerts ?? {})[provider] ?? null;
  if (
    previous?.level === 'empty' &&
    previous.sentAt &&
    now - new Date(previous.sentAt).getTime() < EXHAUSTED_REMIND_EVERY_MS
  ) {
    return;
  }
  if (!(await claimAlert(provider, previous, 'empty', now))) return;
  const state = await creditState(provider, settings.lowBalanceUsd ?? AI_LIMITS.defaultLowBalanceUsd, now);
  await sendCreditEmails({ provider, level: 'empty', state, providerSaidSo: true });
}

let checkTimer = null;
let hourlyTimer = null;

/** After something that spends credit: check soon, once, however many runs happen meanwhile. */
export function scheduleCreditCheck() {
  if (checkTimer) return;
  checkTimer = setTimeout(() => {
    checkTimer = null;
    checkCredit().catch((error) => logger.error({ err: error }, 'AI credit check failed'));
  }, creditTiming.checkDelayMs);
  checkTimer.unref?.();
}

/** Checks every hour too, so the daily reminders go out even when nothing is running. */
export function startCreditChecks() {
  hourlyTimer = setInterval(() => {
    checkCredit().catch((error) => logger.error({ err: error }, 'AI credit check failed'));
  }, CHECK_EVERY_MS);
  hourlyTimer.unref?.();
}

export function stopCreditChecks() {
  clearTimeout(checkTimer);
  checkTimer = null;
  clearInterval(hourlyTimer);
  hourlyTimer = null;
}
