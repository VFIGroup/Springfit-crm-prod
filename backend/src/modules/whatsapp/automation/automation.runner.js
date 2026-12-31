/**
 * Moves journeys through their steps (called by automation.engine.js).
 *
 * A journey is claimed with a lease (one server, one worker at a time), then runs until it waits,
 * ends, or has to come back later. Before every message:
 *   - the automation is still on, at the journey's version (an edited automation ends its journeys);
 *   - the server mode, the brand switch and the trigger switch allow it;
 *   - the trigger still applies (not cancelled, follow-up not moved, …) and it isn't too late;
 *   - quiet hours (the message waits) and frequency limits (it is skipped);
 *   - consent and the do-not-contact list, read again now (automation.context.js);
 *   - the template is still approved, of an allowed category, on the brand's own account;
 *   - the brand's independent profile and the sending gate (automation.sender.js).
 * Each message is claimed (unique sendKey) before Meta is called and is never sent twice: a send
 * that got no answer is "unconfirmed" and settled by Meta's status webhook, never retried; only a
 * refusal Meta marks as temporary is tried again, up to maxAttempts.
 */
import { logger } from '#config/logger.js';
import { LEAD_BRAND_KEYS } from '#constants/leads.js';
import { encryptField } from '#utils/field-encryption.js';
import {
  AUTOMATION_STATUSES,
  RUN_STATUSES,
  SEND_STATUSES,
  SKIP_REASONS,
  WhatsAppAutomation,
  WhatsAppAutomationRun,
  WhatsAppAutomationSend,
} from './automation.model.js';
import {
  ENDS_JOURNEY,
  ENDS_ON_NEW_ORDER,
  conditionValues,
  loadSubject,
  orderedAgain,
  recipientOf,
  stillApplies,
} from './automation.context.js';
import { shoppingStops } from './automation.shopping.js';
import { deliverSend, prepareSend } from './automation.sender.js';
import { brandEnabled, DEFAULT_MAX_PER_DAY, serverMode, triggerEnabled } from './automation.settings.js';
import { compile, evaluate, waitMs } from './automation.steps.js';

const LEASE_MS = 60_000;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const MAX_STEPS_PER_PASS = 50;
const JOURNEY_LIMIT = 60;
// A journey held back (automation paused, brand blocked) is looked at again after this.
const HOLD_MS = 5 * 60_000;
// The daily limit is reached: look again after this (a message that gets too late is skipped).
const DAILY_LIMIT_HOLD_MS = 30 * 60_000;
const SENT_LIKE = [
  SEND_STATUSES.SENDING,
  SEND_STATUSES.SENT,
  SEND_STATUSES.DELIVERED,
  SEND_STATUSES.READ,
  SEND_STATUSES.UNCONFIRMED,
];

// ---- Quiet hours (India time) ----

const IST_OFFSET_MS = 330 * 60_000;
const minutesOf = (hhmm) => {
  const [h, m] = String(hhmm ?? '')
    .split(':')
    .map(Number);
  return Number.isFinite(h) && Number.isFinite(m) ? h * 60 + m : null;
};

/** When quiet hours that cover `now` end, or null when `now` isn't in quiet hours. */
export function quietUntil(quietHours, now = new Date()) {
  if (!quietHours?.enabled) return null;
  const start = minutesOf(quietHours.start);
  const end = minutesOf(quietHours.end);
  if (start === null || end === null || start === end) return null;
  const local = new Date(now.getTime() + IST_OFFSET_MS);
  const minute = local.getUTCHours() * 60 + local.getUTCMinutes();
  const inside = start < end ? minute >= start && minute < end : minute >= start || minute < end;
  if (!inside) return null;
  const midnight = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate()) - IST_OFFSET_MS;
  let until = midnight + end * 60_000;
  if (until <= now.getTime()) until += DAY;
  return new Date(until);
}

// ---- Throughput (this server, all automations) ----

const bucket = { tokens: 0, at: 0, perMinute: 60 };
/** Waits (up to `maxWaitMs`) for a send slot; false when none came. */
export async function takeSendSlot(perMinute, maxWaitMs = 2_000) {
  const deadline = Date.now() + maxWaitMs;
  for (;;) {
    const now = Date.now();
    if (bucket.perMinute !== perMinute)
      Object.assign(bucket, { perMinute, tokens: Math.min(bucket.tokens, perMinute) });
    bucket.tokens = Math.min(perMinute, bucket.tokens + ((now - bucket.at) / 60_000) * perMinute);
    bucket.at = now;
    if (bucket.tokens >= 1) {
      bucket.tokens -= 1;
      return true;
    }
    if (now >= deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, Math.min(250, deadline - now)));
  }
}
export function resetSendSlots() {
  Object.assign(bucket, { tokens: 0, at: 0 });
}

// ---- Claiming ----

/** Takes up to `limit` due journeys for this worker. */
export async function claimDue(owner, { limit = 25, now = new Date() } = {}) {
  const claimed = [];
  for (let i = 0; i < limit; i += 1) {
    const run = await WhatsAppAutomationRun.findOneAndUpdate(
      { status: RUN_STATUSES.WAITING, nextAt: { $lte: now } },
      { $set: { status: RUN_STATUSES.RUNNING, lock: { owner, until: new Date(now.getTime() + LEASE_MS) } } },
      { sort: { nextAt: 1, _id: 1 }, returnDocument: 'after', lean: true },
    );
    if (!run) break;
    claimed.push(run);
  }
  return claimed;
}

/**
 * After a crash: journeys whose lease ran out go back to waiting (they re-run safely: every step
 * that sends is claimed), and messages left "sending" become unconfirmed (never sent again).
 */
export async function recoverStale(now = new Date()) {
  const sends = await WhatsAppAutomationSend.updateMany(
    { status: SEND_STATUSES.SENDING, updatedAt: { $lt: new Date(now.getTime() - 2 * LEASE_MS) } },
    {
      $set: {
        status: SEND_STATUSES.UNCONFIRMED,
        error: {
          kind: 'interrupted',
          title: 'The server stopped while sending: it may or may not have been sent',
        },
      },
    },
  );
  const runs = await WhatsAppAutomationRun.updateMany(
    { status: RUN_STATUSES.RUNNING, 'lock.until': { $lt: now } },
    { $set: { status: RUN_STATUSES.WAITING, lock: null, nextAt: now } },
  );
  return { sends: sends.modifiedCount, runs: runs.modifiedCount };
}

// ---- Running ----

const note = (journey, entry) => {
  journey.push({ at: new Date(), ...entry });
  if (journey.length > JOURNEY_LIMIT) journey.splice(0, journey.length - JOURNEY_LIMIT);
};

const statsInc = (automationId, inc) => WhatsAppAutomation.updateOne({ _id: automationId }, { $inc: inc });

/** Pauses the automation (the engine found it can't go on). Its journeys wait. */
async function autoPause(automation, reason) {
  const message = SKIP_REASONS[reason] ?? reason;
  const result = await WhatsAppAutomation.updateOne(
    { _id: automation._id, status: AUTOMATION_STATUSES.ACTIVE },
    {
      $set: {
        status: AUTOMATION_STATUSES.PAUSED,
        pausedAt: new Date(),
        pauseReason: `Paused by the CRM: ${message}`,
      },
      $push: {
        history: {
          $each: [{ at: new Date(), by: null, action: 'auto_paused', note: message }],
          $slice: -100,
        },
      },
    },
  );
  if (result.modifiedCount)
    logger.warn({ automationId: String(automation._id), reason }, 'Automation paused by the engine');
}

/** Opted out or on the do-not-contact list: the rest of the sequence is dropped for this person. */
function endsJourney(run, reason) {
  if (!ENDS_JOURNEY.includes(reason)) return false;
  run.status = RUN_STATUSES.CANCELLED;
  run.endReason = reason;
  return true;
}

async function frequencyBlock({ automation, run, recipient, settings, now }) {
  const base = { brand: automation.brand, phoneHash: recipient.phoneHash, dryRun: run.dryRun };
  const counted = run.dryRun ? [...SENT_LIKE, SEND_STATUSES.DRY_RUN] : SENT_LIKE;
  const cooldownHours = Number(automation.frequency?.cooldownHours ?? 24);
  if (cooldownHours > 0) {
    const recent = await WhatsAppAutomationSend.exists({
      ...base,
      automation: automation._id,
      run: { $ne: run._id },
      status: { $in: counted },
      at: { $gte: new Date(now.getTime() - cooldownHours * HOUR) },
    });
    if (recent) return 'cooldown';
  }
  const [day, week] = await Promise.all([
    WhatsAppAutomationSend.countDocuments({
      ...base,
      status: { $in: counted },
      at: { $gte: new Date(now.getTime() - DAY) },
    }),
    WhatsAppAutomationSend.countDocuments({
      ...base,
      status: { $in: counted },
      at: { $gte: new Date(now.getTime() - 7 * DAY) },
    }),
  ]);
  if (day >= settings.maxPerContactPerDay || week >= settings.maxPerContactPerWeek) return 'frequency';
  return null;
}

/** Real messages of every brand and automation in the last 24 hours, against the daily limit. */
async function dailyLimitReached(settings, now) {
  const sent = await WhatsAppAutomationSend.countDocuments({
    brand: { $in: LEAD_BRAND_KEYS },
    at: { $gte: new Date(now.getTime() - DAY) },
    dryRun: false,
    status: { $in: SENT_LIKE },
  });
  return sent >= (settings.maxPerDay ?? DEFAULT_MAX_PER_DAY);
}

async function recordSkip({ automation, run, step, reason, prepared, subject, now }) {
  const sendKey = `${run._id}:${step.id}`;
  // A message waiting to be tried again that is now skipped (consent withdrawn, too late…).
  const retried = await WhatsAppAutomationSend.updateOne(
    { sendKey, status: SEND_STATUSES.RETRY_WAIT },
    { $set: { status: SEND_STATUSES.SKIPPED, skipReason: reason } },
  );
  if (retried.matchedCount) {
    await statsInc(automation._id, { 'stats.skipped': 1 });
    return;
  }
  await WhatsAppAutomationSend.updateOne(
    { sendKey },
    {
      $setOnInsert: {
        automation: automation._id,
        run: run._id,
        brand: automation.brand,
        trigger: run.trigger,
        stepId: step.id,
        sendKey,
        status: SEND_STATUSES.SKIPPED,
        skipReason: reason,
        template: prepared?.template ?? null,
        lead: subject?.lead?._id ?? prepared?.recipient?.leadId ?? null,
        customer: subject?.customer?._id ?? null,
        order: subject?.order?._id ?? null,
        phoneHash: run.phoneHash,
        dryRun: run.dryRun,
        at: now,
      },
    },
    { upsert: true },
  );
  await statsInc(automation._id, { 'stats.skipped': 1 });
}

/**
 * One send step. Returns 'next' (carry on), 'hold' (come back at run.nextAt), 'end' (journey over,
 * with run.status / endReason set).
 */
async function runSend({ automation, run, step, subject, settings, now, dryRun }) {
  const sendKey = `${run._id}:${step.id}`;
  const existing = await WhatsAppAutomationSend.findOne({ sendKey }).lean();
  if (existing && existing.status !== SEND_STATUSES.RETRY_WAIT) {
    // Done already (this journey re-ran after a crash). Never sent again.
    if (existing.status === SEND_STATUSES.SENDING || existing.status === SEND_STATUSES.UNCONFIRMED) {
      run.status = RUN_STATUSES.FAILED;
      run.endReason = 'unconfirmed';
      return 'end';
    }
    return existing.status === SEND_STATUSES.FAILED ? 'end_failed' : 'next';
  }

  // The moment for this message: too late is skipped (a shipped notice days later helps nobody).
  run.dueAt = run.dueAt ?? now;
  if (now.getTime() - new Date(run.dueAt).getTime() > settings.maxLateHours * HOUR) {
    await recordSkip({ automation, run, step, reason: 'too_late', subject, now });
    note(run.journey, { stepId: step.id, type: 'send', outcome: 'skipped', detail: SKIP_REASONS.too_late });
    run.dueAt = null;
    return 'next';
  }
  const quiet = quietUntil(automation.quietHours, now);
  if (quiet) {
    run.nextAt = quiet;
    note(run.journey, {
      stepId: step.id,
      type: 'quiet_hours',
      outcome: 'waiting',
      detail: `Quiet hours: waits until ${quiet.toISOString()}`,
    });
    return 'hold';
  }

  const recipient = recipientOf(subject);
  if (ENDS_ON_NEW_ORDER.includes(run.trigger) && (await orderedAgain(subject))) {
    run.status = RUN_STATUSES.CANCELLED;
    run.endReason = 'no_longer_applies';
    note(run.journey, { stepId: step.id, type: 'end', outcome: 'cancelled', detail: 'They ordered again.' });
    return 'end';
  }
  const prepared = await prepareSend({ automation, step, subject, recipient });
  if (prepared.stop) {
    await autoPause(automation, prepared.stop);
    run.nextAt = new Date(now.getTime() + HOLD_MS);
    note(run.journey, {
      stepId: step.id,
      type: 'send',
      outcome: 'held',
      detail: prepared.message ?? SKIP_REASONS[prepared.stop],
    });
    return 'hold';
  }
  if (!prepared.skip && recipient) {
    const limited = await frequencyBlock({ automation, run, recipient, settings, now });
    if (limited) prepared.skip = limited;
  }
  if (prepared.skip) {
    await recordSkip({ automation, run, step, reason: prepared.skip, prepared, subject, now });
    note(run.journey, {
      stepId: step.id,
      type: 'send',
      outcome: 'skipped',
      detail: prepared.message ?? SKIP_REASONS[prepared.skip],
    });
    run.dueAt = null;
    return endsJourney(run, prepared.skip) ? 'end' : 'next';
  }

  if (!dryRun && (await dailyLimitReached(settings, now))) {
    run.nextAt = new Date(now.getTime() + DAILY_LIMIT_HOLD_MS);
    if (run.journey.at(-1)?.type !== 'daily_limit') {
      note(run.journey, {
        stepId: step.id,
        type: 'daily_limit',
        outcome: 'waiting',
        detail: 'The daily limit for automated messages is reached (Settings).',
      });
      logger.warn({ automationId: String(automation._id) }, 'Automations: daily message limit reached');
    }
    return 'hold';
  }
  if (!dryRun && !(await takeSendSlot(settings.messagesPerMinute))) {
    run.nextAt = new Date(now.getTime() + 5_000);
    return 'hold';
  }

  // Claim the message before Meta is called (a second worker or a re-run finds it taken).
  let send;
  try {
    send = existing
      ? await WhatsAppAutomationSend.findOneAndUpdate(
          { _id: existing._id, status: SEND_STATUSES.RETRY_WAIT },
          { $set: { status: SEND_STATUSES.SENDING, at: now }, $inc: { attempts: 1 } },
          { returnDocument: 'after', lean: true },
        )
      : (
          await WhatsAppAutomationSend.create({
            automation: automation._id,
            run: run._id,
            brand: automation.brand,
            trigger: run.trigger,
            stepId: step.id,
            sendKey,
            status: SEND_STATUSES.SENDING,
            template: prepared.template,
            lead: recipient.leadId ?? null,
            customer: recipient.customerId ?? null,
            order: subject.order?._id ?? null,
            phoneHash: recipient.phoneHash,
            ...prepared.price,
            dryRun,
            attempts: 1,
            at: now,
          })
        ).toObject();
  } catch (error) {
    if (error?.code !== 11000) throw error;
    send = null;
  }
  if (!send) {
    run.status = RUN_STATUSES.FAILED;
    run.endReason = 'unconfirmed';
    return 'end';
  }

  let result;
  try {
    result = await deliverSend({ automation, run, prepared, sendId: send._id, dryRun });
  } catch (error) {
    // Unexpected (a bug, the database): Meta may have been called, so never again.
    logger.error({ err: error, runId: String(run._id) }, 'Automation send crashed');
    result = {
      outcome: 'unconfirmed',
      error: { kind: 'internal', title: 'The CRM failed while sending: it may or may not have been sent' },
    };
  }

  const set = {
    phoneNumberId: result.phoneNumberId ?? null,
    messagingAccountId: result.messagingAccountId ?? null,
    error: result.error ?? null,
  };
  switch (result.outcome) {
    case 'sent':
    case 'dry_run': {
      const status = result.outcome === 'sent' ? SEND_STATUSES.SENT : SEND_STATUSES.DRY_RUN;
      await WhatsAppAutomationSend.updateOne(
        { _id: send._id },
        {
          $set: {
            ...set,
            status,
            waMessageId: result.waMessageId ?? null,
            sentAt: now,
            ...(status === SEND_STATUSES.DRY_RUN && { previewEnc: encryptField(prepared.text) }),
          },
        },
      );
      await statsInc(automation._id, { 'stats.sent': 1 });
      note(run.journey, {
        stepId: step.id,
        type: 'send',
        outcome: status,
        detail: `${prepared.template.name} (${prepared.template.category.toLowerCase()})`,
      });
      run.dueAt = null;
      run.attempts = 0;
      return 'next';
    }
    case 'skipped':
      await WhatsAppAutomationSend.updateOne(
        { _id: send._id },
        { $set: { ...set, status: SEND_STATUSES.SKIPPED, skipReason: result.skipReason } },
      );
      await statsInc(automation._id, { 'stats.skipped': 1 });
      note(run.journey, {
        stepId: step.id,
        type: 'send',
        outcome: 'skipped',
        detail: SKIP_REASONS[result.skipReason],
      });
      run.dueAt = null;
      return endsJourney(run, result.skipReason) ? 'end' : 'next';
    case 'not_attempted':
      // The sending gate said no before Meta: nothing went. Release the claim and wait.
      await WhatsAppAutomationSend.updateOne(
        { _id: send._id },
        { $set: { ...set, status: SEND_STATUSES.RETRY_WAIT } },
      );
      if (result.stop === 'not_independent' || result.stop === 'template_unavailable')
        await autoPause(automation, result.stop);
      run.nextAt = new Date(now.getTime() + HOLD_MS);
      note(run.journey, {
        stepId: step.id,
        type: 'send',
        outcome: 'held',
        detail: SKIP_REASONS[result.stop] ?? result.stop,
      });
      return 'hold';
    case 'retry': {
      const attempts = send.attempts ?? 1;
      if (attempts < settings.maxAttempts) {
        await WhatsAppAutomationSend.updateOne(
          { _id: send._id },
          { $set: { ...set, status: SEND_STATUSES.RETRY_WAIT } },
        );
        run.nextAt = new Date(now.getTime() + (result.retryAfterMs ?? 60_000) * 2 ** (attempts - 1));
        note(run.journey, {
          stepId: step.id,
          type: 'send',
          outcome: 'retry',
          detail: result.error?.title ?? 'Temporary refusal',
        });
        return 'hold';
      }
      await WhatsAppAutomationSend.updateOne(
        { _id: send._id },
        { $set: { ...set, status: SEND_STATUSES.FAILED, failedAt: now } },
      );
      await statsInc(automation._id, { 'stats.failed': 1 });
      note(run.journey, {
        stepId: step.id,
        type: 'send',
        outcome: 'failed',
        detail: result.error?.title ?? null,
      });
      return 'end_failed';
    }
    case 'unconfirmed':
      await WhatsAppAutomationSend.updateOne(
        { _id: send._id },
        { $set: { ...set, status: SEND_STATUSES.UNCONFIRMED } },
      );
      note(run.journey, {
        stepId: step.id,
        type: 'send',
        outcome: 'unconfirmed',
        detail: SKIP_REASONS.unconfirmed,
      });
      run.status = RUN_STATUSES.FAILED;
      run.endReason = 'unconfirmed';
      return 'end';
    default:
      await WhatsAppAutomationSend.updateOne(
        { _id: send._id },
        { $set: { ...set, status: SEND_STATUSES.FAILED, failedAt: now } },
      );
      await statsInc(automation._id, { 'stats.failed': 1 });
      note(run.journey, {
        stepId: step.id,
        type: 'send',
        outcome: 'failed',
        detail: result.error?.title ?? null,
      });
      if (result.stop) await autoPause(automation, result.stop);
      return 'end_failed';
  }
}

/** Runs one claimed journey as far as it can go now, then saves it. */
export async function executeRun(claimed, { settings, owner, now = new Date() }) {
  const run = { ...claimed, journey: [...(claimed.journey ?? [])] };
  const automation = await WhatsAppAutomation.findById(run.automation).lean();
  const finish = async (status, endReason, detail) => {
    run.status = status;
    run.endReason = endReason;
    note(run.journey, {
      stepId: run.stepId,
      type: 'end',
      outcome: status,
      detail: detail ?? SKIP_REASONS[endReason] ?? endReason,
    });
  };

  let outcome = 'continue';
  if (
    !automation ||
    automation.status === AUTOMATION_STATUSES.ARCHIVED ||
    automation.version !== run.version
  ) {
    await finish(RUN_STATUSES.CANCELLED, 'automation_changed');
    outcome = 'end';
  } else if (automation.status !== AUTOMATION_STATUSES.ACTIVE || serverMode() === 'off') {
    run.nextAt = new Date(now.getTime() + HOLD_MS); // paused: the journey waits
    outcome = 'hold';
  } else if (!brandEnabled(settings, automation.brand)) {
    run.nextAt = new Date(now.getTime() + HOLD_MS);
    outcome = 'hold';
  } else if (!triggerEnabled(settings, run.trigger)) {
    run.nextAt = new Date(now.getTime() + HOLD_MS);
    outcome = 'hold';
  }

  const dryRun = run.dryRun || automation?.mode !== 'live' || serverMode() !== 'live';
  if (outcome === 'continue') {
    const { map } = compile(automation.steps ?? []);
    let subject = await loadSubject(run);
    for (let pass = 0; pass < MAX_STEPS_PER_PASS; pass += 1) {
      const entry = run.stepId ? map.get(run.stepId) : null;
      if (!entry) {
        await finish(RUN_STATUSES.COMPLETED, 'completed', 'Journey finished');
        outcome = 'end';
        break;
      }
      const { step } = entry;
      if (step.type === 'end') {
        await finish(RUN_STATUSES.COMPLETED, 'completed', 'Journey finished');
        outcome = 'end';
        break;
      }
      if (step.type === 'wait') {
        if (run.waitingOn !== step.id) {
          run.waitingOn = step.id;
          run.nextAt = new Date(now.getTime() + waitMs(step.wait));
          note(run.journey, {
            stepId: step.id,
            type: 'wait',
            outcome: 'waiting',
            detail: `${step.wait.amount} ${step.wait.unit}`,
          });
          outcome = 'hold';
          break;
        }
        run.waitingOn = null;
        run.dueAt = run.nextAt ?? now; // the next message's moment is when the wait ended
        run.stepId = entry.next;
        subject = await loadSubject(run); // things may have changed while waiting
        continue;
      }
      if (step.type === 'condition') {
        if (!subject) {
          // Deleted while the journey waited: nothing left to compare, and nobody to message.
          await finish(RUN_STATUSES.CANCELLED, 'no_longer_applies', stillApplies(run, subject));
          outcome = 'end';
          break;
        }
        const values = await conditionValues(subject, run, step.condition.field);
        const yes = evaluate(step.condition, values);
        note(run.journey, { stepId: step.id, type: 'condition', outcome: yes ? 'yes' : 'no' });
        run.stepId = yes ? entry.yes : entry.no;
        continue;
      }
      // send
      const reason = stillApplies(run, subject);
      if (reason) {
        await finish(RUN_STATUSES.CANCELLED, 'no_longer_applies', reason);
        outcome = 'end';
        break;
      }
      const stops = subject.kind === 'shopping' ? await shoppingStops(run, subject) : null;
      if (stops) {
        await finish(RUN_STATUSES.CANCELLED, stops.reason, stops.detail);
        outcome = 'end';
        break;
      }
      const result = await runSend({ automation, run, step, subject, settings, now, dryRun });
      if (result === 'next') {
        run.stepId = entry.next;
        continue;
      }
      if (result === 'end_failed') {
        await finish(RUN_STATUSES.FAILED, 'failed');
        outcome = 'end';
        break;
      }
      if (result === 'end') {
        if (run.status === RUN_STATUSES.RUNNING) await finish(RUN_STATUSES.FAILED, run.endReason ?? 'failed');
        else
          note(run.journey, {
            stepId: run.stepId,
            type: 'end',
            outcome: run.status,
            detail: SKIP_REASONS[run.endReason] ?? run.endReason,
          });
        outcome = 'end';
        break;
      }
      outcome = 'hold';
      break;
    }
    if (outcome === 'continue') {
      run.nextAt = new Date(now.getTime() + 1_000);
      outcome = 'hold';
    }
  }

  const ended = outcome === 'end';
  const update = {
    status: ended ? run.status : RUN_STATUSES.WAITING,
    stepId: run.stepId,
    waitingOn: run.waitingOn ?? null,
    dueAt: run.dueAt ?? null,
    nextAt: ended ? null : run.nextAt,
    attempts: run.attempts ?? 0,
    journey: run.journey,
    lock: null,
    ...(ended && { endedAt: now, endReason: run.endReason }),
  };
  // Only the lease holder saves (a journey taken over after a long pause is left to its new owner).
  const saved = await WhatsAppAutomationRun.updateOne(
    { _id: run._id, status: RUN_STATUSES.RUNNING, 'lock.owner': owner },
    { $set: update },
  );
  if (ended && saved.modifiedCount && automation) {
    const counter = { completed: 'stats.completed', cancelled: 'stats.cancelled', failed: 'stats.failed' }[
      run.status
    ];
    if (counter && run.status !== RUN_STATUSES.FAILED) await statsInc(automation._id, { [counter]: 1 });
  }
  return { status: update.status, endReason: run.endReason ?? null };
}

/** Ends a journey's pending steps (staff, or the automation was changed or archived). */
export async function cancelRuns(filter, reason, now = new Date()) {
  const result = await WhatsAppAutomationRun.updateMany(
    { ...filter, status: { $in: [RUN_STATUSES.WAITING] } },
    {
      $set: { status: RUN_STATUSES.CANCELLED, endReason: reason, endedAt: now, nextAt: null },
      $push: {
        journey: { at: now, type: 'end', outcome: 'cancelled', detail: SKIP_REASONS[reason] ?? reason },
      },
    },
  );
  return result.modifiedCount;
}
