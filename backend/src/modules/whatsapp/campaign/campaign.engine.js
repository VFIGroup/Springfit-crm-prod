/**
 * The campaign engine: sends running campaigns in the background, a batch at a time. See
 * docs/whatsapp-campaigns.md → "How sending works".
 *
 * Safe to restart and to run on several processes:
 *   - Everything lives in MongoDB. A campaign is worked by one worker at a time (a lease on the
 *     campaign, renewed while it works; a dead worker's lease simply runs out).
 *   - Recipients are claimed per batch (pending -> sending, with the batch's attempt id). Results
 *     are written only while the claim is still ours.
 *   - A worker that takes over a campaign turns every recipient still "sending" into "unknown":
 *     the previous worker stopped mid-send, so the message may have gone. Unknown is never sent
 *     again automatically; a status webhook with its callback id reconciles it.
 *   - The unique (campaign, phone) index means nobody is in a send list twice.
 *
 * Before every batch: the campaign is still running, the server mode allows it, the brand's
 * profile is unchanged, the number may send, the template is still approved, and the budget has
 * room. Before every recipient: the Audience module says they're still eligible (consent,
 * opt-out, block) and the budget still has room.
 */
import { randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import { logger } from '#config/logger.js';
import {
  CAMPAIGN_STATUSES as S,
  RECIPIENT_STATUSES as R,
  WhatsAppCampaign,
  WhatsAppCampaignRecipient,
} from './campaign.model.js';
import { sendToRecipient } from './campaign.sender.js';
import { onCampaignLaunched, sendGate } from './campaign.service.js';
import { loadSettings } from './campaign.settings.js';
import { audienceProvider } from './providers/audience.js';

const WORKER_ID = `${hostname()}:${process.pid}:${randomUUID().slice(0, 8)}`;
const LEASE_MS = 60_000;
const TICK_MS = 2_000;
// How long one worker keeps one campaign before letting others have a turn.
const SLICE_MS = 20_000;
const MAX_CAMPAIGNS_PER_TICK = 5;
const SLOW_DOWN_MS = 5_000;

// ---- Rate limiting (per number, in this process) ----

const nextSlot = new Map(); // phoneNumberId -> earliest time of the next send
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitForSlot(phoneNumberId, perSecond) {
  const gap = 1000 / perSecond;
  const now = Date.now();
  const at = Math.max(now, nextSlot.get(phoneNumberId) ?? 0);
  nextSlot.set(phoneNumberId, at + gap);
  if (at > now) await sleep(at - now);
}

function slowDown(phoneNumberId) {
  nextSlot.set(phoneNumberId, Math.max(nextSlot.get(phoneNumberId) ?? 0, Date.now()) + SLOW_DOWN_MS);
}

// ---- Campaign state changes by the engine ----

async function pauseBy(campaignId, { reason, message }) {
  const updated = await WhatsAppCampaign.findOneAndUpdate(
    { _id: campaignId, status: S.RUNNING },
    {
      $set: {
        status: S.PAUSED,
        paused: { by: null, at: new Date(), reason, message: message?.slice(0, 400) ?? null },
      },
    },
  );
  if (updated)
    logger.warn({ campaignId: String(campaignId), reason }, 'WhatsApp campaign paused by the engine');
}

async function failBy(campaignId, { reason, message }) {
  const updated = await WhatsAppCampaign.findOneAndUpdate(
    { _id: campaignId, status: { $in: [S.RUNNING, S.SCHEDULED] } },
    {
      $set: {
        status: S.FAILED,
        failure: { reason, message: message?.slice(0, 400) ?? null, at: new Date() },
      },
    },
  );
  if (updated) {
    await WhatsAppCampaignRecipient.updateMany(
      { campaign: campaignId, status: R.PENDING },
      { $set: { status: R.CANCELLED, nextAttemptAt: null } },
    );
    logger.warn({ campaignId: String(campaignId), reason }, 'WhatsApp campaign failed');
  }
}

async function applyGate(campaign, gate) {
  if (gate.final) await failBy(campaign._id, gate);
  else await pauseBy(campaign._id, gate);
}

/** Scheduled campaigns whose time has come start (after the same checks as a launch). */
async function startDue() {
  for (;;) {
    const campaign = await WhatsAppCampaign.findOneAndUpdate(
      { status: S.SCHEDULED, 'schedule.at': { $lte: new Date() } },
      { $set: { status: S.RUNNING, startedAt: new Date() } },
      { returnDocument: 'after' },
    );
    if (!campaign) return;
    const gate = await sendGate(campaign);
    if (gate) await applyGate(campaign, gate);
    else logger.info({ campaignId: String(campaign._id) }, 'Scheduled WhatsApp campaign started');
  }
}

// ---- Working one campaign ----

let timer = null;
let current = null;
let stopping = false;
let again = false;

async function claimCampaign(skip = []) {
  const now = new Date();
  return WhatsAppCampaign.findOneAndUpdate(
    {
      status: S.RUNNING,
      _id: { $nin: skip },
      $or: [{ 'lock.until': null }, { 'lock.until': { $lt: now } }],
    },
    { $set: { lock: { owner: WORKER_ID, until: new Date(now.getTime() + LEASE_MS) } } },
    { sort: { 'lock.until': 1 }, returnDocument: 'after' },
  );
}

async function renewLease(campaignId) {
  const result = await WhatsAppCampaign.updateOne(
    { _id: campaignId, 'lock.owner': WORKER_ID },
    { $set: { 'lock.until': new Date(Date.now() + LEASE_MS) } },
  );
  return result.matchedCount === 1;
}

async function releaseLease(campaignId) {
  // "until" now (not null): campaigns take turns, the least recently worked first.
  await WhatsAppCampaign.updateOne(
    { _id: campaignId, 'lock.owner': WORKER_ID },
    { $set: { lock: { owner: null, until: new Date() } } },
  );
}

/** A previous worker stopped mid-send: those recipients are ambiguous (see the top). */
async function recoverInterrupted(campaignId) {
  const result = await WhatsAppCampaignRecipient.updateMany(
    { campaign: campaignId, status: R.SENDING },
    {
      $set: {
        status: R.UNKNOWN,
        attemptId: null,
        error: {
          code: null,
          kind: 'interrupted',
          title: 'The CRM stopped while sending: it may or may not have been sent',
        },
      },
    },
  );
  if (result.modifiedCount > 0) {
    logger.warn(
      { campaignId: String(campaignId), recipients: result.modifiedCount },
      'WhatsApp campaign: recipients left mid-send marked unknown (not resent)',
    );
  }
}

async function claimBatch(campaignId, size) {
  const now = new Date();
  const ids = await WhatsAppCampaignRecipient.find({
    campaign: campaignId,
    status: R.PENDING,
    $or: [{ nextAttemptAt: null }, { nextAttemptAt: { $lte: now } }],
  })
    .sort({ _id: 1 })
    .limit(size)
    .select('_id')
    .lean();
  if (ids.length === 0) return { attemptId: null, recipients: [] };
  const attemptId = randomUUID();
  await WhatsAppCampaignRecipient.updateMany(
    { _id: { $in: ids.map((r) => r._id) }, status: R.PENDING },
    { $set: { status: R.SENDING, attemptId, claimedAt: now }, $inc: { attempts: 1 } },
  );
  const recipients = await WhatsAppCampaignRecipient.find({ attemptId, status: R.SENDING })
    .sort({ _id: 1 })
    .lean();
  return { attemptId, recipients };
}

/** Claimed but not tried (the campaign stopped): back to pending, as if never claimed. */
async function releaseClaims(attemptId, ids) {
  if (!ids.length) return;
  await WhatsAppCampaignRecipient.updateMany(
    { _id: { $in: ids }, attemptId, status: R.SENDING },
    { $set: { status: R.PENDING, attemptId: null, claimedAt: null }, $inc: { attempts: -1 } },
  );
}

/** Writes one result, only if the claim is still ours. */
async function settle(recipient, attemptId, result, settings) {
  const mine = { _id: recipient._id, attemptId, status: R.SENDING };
  const now = new Date();
  if (result.outcome === R.SENT) {
    const done = await WhatsAppCampaignRecipient.updateOne(mine, {
      $set: { status: R.SENT, waMessageId: result.waMessageId, sentAt: now, error: null, attemptId: null },
    });
    // A webhook was quicker and already moved it on: only add the id.
    if (done.matchedCount === 0) {
      await WhatsAppCampaignRecipient.updateOne(
        { _id: recipient._id, waMessageId: null },
        { $set: { waMessageId: result.waMessageId, sentAt: now } },
      );
    }
    return;
  }
  if (result.outcome === 'skipped') {
    await WhatsAppCampaignRecipient.updateOne(mine, {
      $set: { status: R.SKIPPED, skipReason: result.skipReason, attemptId: null },
    });
    return;
  }
  if (result.outcome === 'retry' && recipient.attempts < settings.maxAttempts) {
    await WhatsAppCampaignRecipient.updateOne(mine, {
      $set: {
        status: R.PENDING,
        attemptId: null,
        error: result.error,
        nextAttemptAt: new Date(now.getTime() + result.retryAfterMs * 2 ** (recipient.attempts - 1)),
      },
    });
    return;
  }
  // failed, unknown, or a retry with no tries left (then it is failed: Meta never took it).
  await WhatsAppCampaignRecipient.updateOne(mine, {
    $set: {
      status: result.outcome === R.UNKNOWN ? R.UNKNOWN : R.FAILED,
      ...(result.outcome !== R.UNKNOWN && { failedAt: now }),
      error: result.error,
      attemptId: null,
    },
  });
}

async function hasWorkLeft(campaignId) {
  return WhatsAppCampaignRecipient.exists({ campaign: campaignId, status: { $in: [R.PENDING, R.SENDING] } });
}

async function complete(campaignId) {
  const updated = await WhatsAppCampaign.findOneAndUpdate(
    { _id: campaignId, status: S.RUNNING },
    { $set: { status: S.COMPLETED, completedAt: new Date() } },
  );
  if (updated) logger.info({ campaignId: String(campaignId) }, 'WhatsApp campaign completed');
}

async function acceptedCount(campaignId) {
  return WhatsAppCampaignRecipient.countDocuments({
    campaign: campaignId,
    status: { $in: ['sent', 'delivered', 'read', 'unknown'] },
  });
}

/**
 * Sends for one campaign until its slice is used up, it has nothing to send right now, or it
 * stops. Returns true if there may be more to do soon.
 */
async function work(claimed, deadline) {
  await recoverInterrupted(claimed._id);
  const settings = await loadSettings();
  // At least one batch per turn, however short the slice.
  for (let first = true; !stopping && (first || Date.now() < deadline); first = false) {
    const campaign = await WhatsAppCampaign.findById(claimed._id).lean();
    if (!campaign || campaign.status !== S.RUNNING || campaign.lock?.owner !== WORKER_ID) return false;
    const gate = await sendGate(campaign);
    if (gate) {
      await applyGate(campaign, gate);
      return false;
    }
    const rate = Number.isFinite(campaign.cost?.rate) ? campaign.cost.rate : null;
    const cap = campaign.cost?.budgetCap;
    // "unknown" counts against the budget too: it may have been sent (and charged).
    let spent =
      rate !== null && cap !== null && cap !== undefined ? (await acceptedCount(campaign._id)) * rate : 0;
    const budgetFull = () => rate !== null && cap !== null && cap !== undefined && spent + rate > cap + 1e-9;
    if (budgetFull()) {
      await pauseBy(campaign._id, {
        reason: 'budget_reached',
        message: `The budget of ₹${cap} is used up. Raise it to send to the rest.`,
      });
      return false;
    }

    const { attemptId, recipients } = await claimBatch(campaign._id, settings.batchSize);
    if (recipients.length === 0) {
      if (!(await hasWorkLeft(campaign._id))) await complete(campaign._id);
      return false;
    }

    // The Audience module's word on consent, opt-out and blocks, just before sending.
    const eligibility = await audienceProvider().checkEligibility({
      brand: campaign.brand,
      purpose: campaign.purpose,
      recipients: recipients.map((r) => ({
        phoneHash: r.phoneHash,
        lead: r.lead ? String(r.lead) : null,
        contactRef: r.contactRef,
        consent: r.consent,
      })),
    });

    const untried = new Set(recipients.map((r) => String(r._id)));
    for (const recipient of recipients) {
      if (stopping) {
        await releaseClaims(attemptId, [...untried]);
        return false;
      }
      const verdict = eligibility.get(recipient.phoneHash);
      if (!verdict?.eligible) {
        await settle(
          recipient,
          attemptId,
          { outcome: 'skipped', skipReason: verdict?.reason ?? 'other' },
          settings,
        );
        untried.delete(String(recipient._id));
        continue;
      }
      if (budgetFull()) {
        await releaseClaims(attemptId, [...untried]);
        await pauseBy(campaign._id, {
          reason: 'budget_reached',
          message: `The budget of ₹${cap} is used up. Raise it to send to the rest.`,
        });
        return false;
      }
      await waitForSlot(campaign.sending.phoneNumberId, settings.messagesPerSecond);
      let result;
      try {
        result = await sendToRecipient(campaign, recipient);
      } catch (error) {
        // Our own failure before or after the call: treat as ambiguous, never resend.
        logger.error({ err: error, campaignId: String(campaign._id) }, 'WhatsApp campaign send crashed');
        result = { outcome: R.UNKNOWN, error: { kind: 'internal', title: 'The CRM failed while sending' } };
      }
      if (result.outcome === 'not_attempted') {
        await releaseClaims(attemptId, [...untried]);
        await pauseBy(campaign._id, result.stop);
        return false;
      }
      untried.delete(String(recipient._id));
      await settle(recipient, attemptId, result, settings);
      if (result.outcome === R.SENT || result.outcome === R.UNKNOWN) spent += rate ?? 0;
      if (result.signal) {
        await audienceProvider()
          .recordSignal({
            brand: campaign.brand,
            phoneHash: recipient.phoneHash,
            signal: result.signal,
            source: `campaign:${campaign._id}`,
          })
          .catch((error) =>
            logger.warn({ err: error }, 'Could not pass the WhatsApp signal to the Audience module'),
          );
      }
      if (result.slowDown) slowDown(campaign.sending.phoneNumberId);
      const streak = result.outcome === R.SENT || result.outcome === 'skipped' ? 0 : null;
      const updated = await WhatsAppCampaign.findOneAndUpdate(
        { _id: campaign._id },
        streak === 0 ? { $set: { failureStreak: 0 } } : { $inc: { failureStreak: 1 } },
        { returnDocument: 'after', projection: { failureStreak: 1, status: 1 } },
      );
      if (result.stop) {
        await releaseClaims(attemptId, [...untried]);
        await pauseBy(campaign._id, result.stop);
        return false;
      }
      if (updated.failureStreak >= settings.failureStreakLimit) {
        await releaseClaims(attemptId, [...untried]);
        await pauseBy(campaign._id, {
          reason: 'too_many_failures',
          message: `${updated.failureStreak} messages in a row didn't go. Check the failures, then resume.`,
        });
        return false;
      }
      // Paused or cancelled by a person meanwhile: stop after this message.
      if (updated.status !== S.RUNNING) {
        await releaseClaims(attemptId, [...untried]);
        if (updated.status === S.CANCELLED) {
          await WhatsAppCampaignRecipient.updateMany(
            { campaign: campaign._id, status: R.PENDING },
            { $set: { status: R.CANCELLED, nextAttemptAt: null } },
          );
        }
        return false;
      }
    }
    if (!(await renewLease(campaign._id))) return false;
  }
  return true;
}

// ---- The loop ----

/** One round: start due campaigns, then give a slice to each running campaign that is free. */
export async function runCampaignEngineOnce({ sliceMs = SLICE_MS } = {}) {
  await startDue();
  // Each running campaign gets at most one turn per round.
  const worked = [];
  for (let i = 0; i < MAX_CAMPAIGNS_PER_TICK && !stopping; i += 1) {
    const campaign = await claimCampaign(worked);
    if (!campaign) break;
    worked.push(campaign._id);
    try {
      await work(campaign, Date.now() + sliceMs);
    } catch (error) {
      logger.error({ err: error, campaignId: String(campaign._id) }, 'WhatsApp campaign engine error');
    } finally {
      await releaseLease(campaign._id).catch(() => {});
    }
  }
}

function schedule(ms) {
  if (stopping) return;
  clearTimeout(timer);
  timer = setTimeout(tick, ms);
  timer.unref?.();
}

async function tick() {
  if (current) {
    again = true;
    return;
  }
  current = runCampaignEngineOnce()
    .catch((error) => logger.error({ err: error }, 'WhatsApp campaign engine round failed'))
    .finally(() => {
      current = null;
      const soon = again;
      again = false;
      schedule(soon ? 0 : TICK_MS);
    });
}

export function startCampaignEngine() {
  stopping = false;
  onCampaignLaunched(() => schedule(0));
  schedule(TICK_MS);
}

/** Stops after the message in flight (its result is written), then releases the campaign. */
export async function stopCampaignEngine() {
  stopping = true;
  clearTimeout(timer);
  await current;
}

/** For tests: forget per-number send slots. */
export function resetCampaignEngine() {
  nextSlot.clear();
}

export { WORKER_ID };
