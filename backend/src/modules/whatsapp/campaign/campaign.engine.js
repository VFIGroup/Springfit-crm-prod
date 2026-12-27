/**
 * The campaign engine: sends running campaigns in the background, a batch at a time. See
 * docs/whatsapp-campaigns.md → "How sending works".
 *
 * Safe to restart and to run on several processes:
 *   - Everything lives in MongoDB. A campaign is worked by one worker at a time (a lease on the
 *     campaign, with a new owner id per turn, renewed before every message; a dead worker's lease
 *     simply runs out).
 *   - Before each message, one atomic update on the campaign checks that it is still running, that
 *     the lease is still ours and that the budget has room, and reserves the message's cost. A worker
 *     that lost its lease, or two at once, can't get past it, and can't overspend the budget.
 *   - Recipients are claimed per batch (pending -> sending, with the batch's attempt id), and marked
 *     (`sendingAt`) right before the call to Meta. Results are written only while the claim is ours.
 *   - A worker that takes over a campaign puts recipients that were claimed but not marked back to
 *     pending (nothing went out), and turns marked ones into "unknown": the message may have gone.
 *     Unknown is never sent again automatically; a status webhook with its callback id reconciles it.
 *   - The rate limit is a slot per sending number in the database, so all campaigns of a number, on
 *     every process, share it.
 *   - The unique (campaign, phone) index means nobody is in a send list twice.
 *
 * Before every batch: the campaign is still running, the server mode allows it, the brand's
 * profile is unchanged, the number may send, and the template is still approved and unchanged.
 * Before every recipient, after waiting for its slot: the Audience module says they may still be
 * messaged (opt-out, consent, do-not-contact), then the budget reservation above.
 */
import { randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import { config } from '#config/env.js';
import { logger } from '#config/logger.js';
import {
  CAMPAIGN_STATUSES as S,
  RECIPIENT_STATUSES as R,
  WhatsAppCampaign,
  WhatsAppCampaignRecipient,
  WhatsAppSendSlot,
} from './campaign.model.js';
import { headerMediaFor, sendToRecipient } from './campaign.sender.js';
import { onCampaignLaunched, sendGate } from './campaign.service.js';
import { isRate } from '../pricing/pricing.service.js';
import { loadSettings } from './campaign.settings.js';
import { audienceProvider } from './providers/audience.js';

const WORKER_ID = `${hostname()}:${process.pid}:${randomUUID().slice(0, 8)}`;
const LEASE_MS = 60_000;
const TICK_MS = 2_000;
// While campaigns are off there is nothing to send: look now and then, only to pause what still runs.
const OFF_TICK_MS = 60_000;
// How long one worker keeps one campaign before letting others have a turn.
const SLICE_MS = 20_000;
const MAX_CAMPAIGNS_PER_TICK = 5;
const SLOW_DOWN_MS = 5_000;
const DUPLICATE_KEY = 11000;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ---- Rate limiting (per number, shared by every process) ----

/** Moves the number's next slot on by one step, whatever process asks. Uses the database's clock. */
async function takeSlot(phoneNumberId, gapMs) {
  const change = [
    {
      $set: { askedAt: '$$NOW', grantedAt: { $max: ['$$NOW', { $ifNull: ['$nextAt', '$$NOW'] }] } },
    },
    { $set: { nextAt: { $add: ['$grantedAt', gapMs] } } },
  ];
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await WhatsAppSendSlot.findOneAndUpdate({ _id: String(phoneNumberId) }, change, {
        upsert: true,
        returnDocument: 'after',
        updatePipeline: true,
        lean: true,
      });
    } catch (error) {
      // Two workers created the number's record at the same moment.
      if (error.code !== DUPLICATE_KEY || attempt > 2) throw error;
    }
  }
}

async function waitForSlot(phoneNumberId, perSecond) {
  const slot = await takeSlot(phoneNumberId, Math.ceil(1000 / perSecond));
  const wait = slot.grantedAt.getTime() - slot.askedAt.getTime();
  if (wait > 0) await sleep(wait);
}

/** Meta said "too fast": nothing goes from this number for a while, from any process. */
const slowDown = (phoneNumberId) => takeSlot(phoneNumberId, SLOW_DOWN_MS);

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
    // A new owner id every turn: a turn that overran its lease is another owner, even in here.
    {
      $set: {
        lock: {
          owner: `${WORKER_ID}:${randomUUID().slice(0, 8)}`,
          until: new Date(now.getTime() + LEASE_MS),
        },
      },
    },
    { sort: { 'lock.until': 1 }, returnDocument: 'after' },
  );
}

async function releaseLease(campaignId, owner) {
  // "until" now (not null): campaigns take turns, the least recently worked first.
  await WhatsAppCampaign.updateOne(
    { _id: campaignId, 'lock.owner': owner },
    { $set: { lock: { owner: null, until: new Date() } } },
  );
}

/**
 * A previous worker stopped in the middle (see the top): recipients it had claimed but not begun go
 * back to `backTo`; the one it was sending is ambiguous.
 */
async function recoverInterrupted(campaignId, backTo = R.PENDING) {
  await WhatsAppCampaignRecipient.updateMany(
    { campaign: campaignId, status: R.SENDING, sendingAt: null },
    { $set: { status: backTo, attemptId: null, claimedAt: null }, $inc: { attempts: -1 } },
  );
  const result = await WhatsAppCampaignRecipient.updateMany(
    { campaign: campaignId, status: R.SENDING, sendingAt: { $ne: null } },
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

/** Campaigns that were stopped while a worker that then died was sending: settle its recipients. */
async function sweepInterrupted() {
  const stopped = await WhatsAppCampaign.find({
    status: { $in: [S.PAUSED, S.CANCELLED, S.FAILED] },
    'lock.until': { $lt: new Date() },
    'lock.owner': { $ne: null },
  })
    .select('status lock')
    .limit(20)
    .lean();
  for (const campaign of stopped) {
    await recoverInterrupted(campaign._id, campaign.status === S.PAUSED ? R.PENDING : R.CANCELLED);
    await releaseLease(campaign._id, campaign.lock.owner);
  }
}

/**
 * What the budget is committed to, counted from the send list: sent, unknown (it may have been
 * charged) and being sent. Set by the lease holder at the start of its turn, which also gives back
 * what a dead worker had reserved and what WhatsApp later reported as not delivered.
 */
async function recountReserved(campaign, owner) {
  const [sum] = await WhatsAppCampaignRecipient.aggregate([
    {
      $match: {
        campaign: campaign._id,
        status: { $in: [R.SENT, R.DELIVERED, R.READ, R.UNKNOWN, R.SENDING] },
      },
    },
    { $group: { _id: null, n: { $sum: 1 }, inr: { $sum: { $ifNull: ['$rate', oneRate(campaign) ?? 0] } } } },
  ]);
  await WhatsAppCampaign.updateOne(
    { _id: campaign._id, 'lock.owner': owner },
    { $set: { 'cost.reserved': sum?.n ?? 0, 'cost.reservedInr': sum?.inr ?? 0 } },
  );
}

/** A campaign launched before each recipient had their own rate: its one rate, else null. */
const oneRate = (campaign) =>
  !campaign.cost?.rates && isRate(campaign.cost?.rate) ? campaign.cost.rate : null;

/** What this message costs at its rate, or null when no rate is known. */
const rateOf = (campaign, recipient) => (isRate(recipient.rate) ? recipient.rate : oneRate(campaign));

/**
 * Permission for one message, in one atomic step: the campaign is running, the lease is ours, and
 * this message, at its own rate, fits the budget (when there is one). A message without a known rate
 * never fits a budget. Also renews the lease.
 */
async function reserveMessage(campaignId, owner, rate) {
  const now = new Date();
  const campaign = await WhatsAppCampaign.findOneAndUpdate(
    {
      _id: campaignId,
      status: S.RUNNING,
      'lock.owner': owner,
      'lock.until': { $gt: now },
      $or: [
        { 'cost.budgetCap': null },
        ...(rate === null
          ? []
          : [
              {
                $expr: {
                  $lte: [
                    { $add: [{ $ifNull: ['$cost.reservedInr', 0] }, rate] },
                    { $add: ['$cost.budgetCap', 1e-6] },
                  ],
                },
              },
            ]),
      ],
    },
    {
      $inc: { 'cost.reserved': 1, 'cost.reservedInr': rate ?? 0 },
      $set: { 'lock.until': new Date(now.getTime() + LEASE_MS) },
    },
    { returnDocument: 'after', projection: { _id: 1 } },
  );
  if (campaign) return null;
  const current = await WhatsAppCampaign.findById(campaignId).select('status lock cost').lean();
  if (!current || current.lock?.owner !== owner || current.lock.until <= now) return { stop: 'lease' };
  if (current.status !== S.RUNNING) return { stop: 'status', status: current.status };
  return { stop: rate === null ? 'no_rate' : 'budget', status: current.status };
}

/** Keeps the lease through recipients that aren't sent to. False: it isn't ours any more. */
async function renewLease(campaignId, owner) {
  const result = await WhatsAppCampaign.updateOne(
    { _id: campaignId, 'lock.owner': owner },
    { $set: { 'lock.until': new Date(Date.now() + LEASE_MS) } },
  );
  return result.matchedCount === 1;
}

/** The message definitely didn't go: its cost is free again (only while the lease is ours). */
async function unreserve(campaignId, owner, rate) {
  await WhatsAppCampaign.updateOne(
    { _id: campaignId, 'lock.owner': owner, 'cost.reserved': { $gt: 0 } },
    { $inc: { 'cost.reserved': -1, 'cost.reservedInr': -(rate ?? 0) } },
  );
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
    { $set: { status: R.SENDING, attemptId, claimedAt: now, sendingAt: null }, $inc: { attempts: 1 } },
  );
  const recipients = await WhatsAppCampaignRecipient.find({ attemptId, status: R.SENDING })
    .sort({ _id: 1 })
    .lean();
  return { attemptId, recipients };
}

/**
 * Claimed but not tried (the campaign stopped): back to pending, as if never claimed. If it was
 * cancelled or failed meanwhile, whoever is still pending is not sent, for good. (Pending first,
 * then the status: a cancel in between is caught by one side or the other.)
 */
async function releaseClaims(campaignId, attemptId, ids) {
  if (ids.length) {
    await WhatsAppCampaignRecipient.updateMany(
      { _id: { $in: ids }, attemptId, status: R.SENDING, sendingAt: null },
      { $set: { status: R.PENDING, attemptId: null, claimedAt: null }, $inc: { attempts: -1 } },
    );
  }
  const over = await WhatsAppCampaign.exists({
    _id: campaignId,
    status: { $in: [S.CANCELLED, S.FAILED] },
  });
  if (over) {
    await WhatsAppCampaignRecipient.updateMany(
      { campaign: campaignId, status: R.PENDING },
      { $set: { status: R.CANCELLED, nextAttemptAt: null } },
    );
  }
}

/** Marks the recipient as going out now. False: the claim isn't ours any more, so don't send. */
async function markSending(recipient, attemptId) {
  const result = await WhatsAppCampaignRecipient.updateOne(
    { _id: recipient._id, attemptId, status: R.SENDING, sendingAt: null },
    { $set: { sendingAt: new Date() } },
  );
  return result.modifiedCount === 1;
}

/** Writes one result, only if the claim is still ours. */
async function settle(recipient, attemptId, result, settings) {
  const mine = { _id: recipient._id, attemptId, status: R.SENDING };
  const now = new Date();
  if (result.outcome === R.SENT) {
    const done = await WhatsAppCampaignRecipient.updateOne(mine, {
      $set: { status: R.SENT, waMessageId: result.waMessageId, sentAt: now, error: null, attemptId: null },
    });
    if (done.matchedCount === 0) {
      // Another worker took over and wrote "unknown" meanwhile: now we know it went.
      const known = await WhatsAppCampaignRecipient.updateOne(
        { _id: recipient._id, status: R.UNKNOWN, waMessageId: null },
        { $set: { status: R.SENT, waMessageId: result.waMessageId, sentAt: now, error: null } },
      );
      // Or a webhook was quicker and already moved it on: only add the id.
      if (known.matchedCount === 0) {
        await WhatsAppCampaignRecipient.updateOne(
          { _id: recipient._id, waMessageId: null },
          { $set: { waMessageId: result.waMessageId } },
        );
      }
    }
    return;
  }
  if (result.outcome === 'skipped') {
    await WhatsAppCampaignRecipient.updateOne(mine, {
      $set: { status: R.SKIPPED, skipReason: result.skipReason, attemptId: null, sendingAt: null },
    });
    return;
  }
  if (result.outcome === 'retry' && recipient.attempts < settings.maxAttempts) {
    await WhatsAppCampaignRecipient.updateOne(mine, {
      $set: {
        status: R.PENDING,
        attemptId: null,
        sendingAt: null,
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

const pauseForBudget = (campaign) =>
  pauseBy(campaign._id, {
    reason: 'budget_reached',
    message: `The budget of ₹${campaign.cost?.budgetCap} is used up. Raise it to send to the rest.`,
  });

const pauseForRate = (campaign) =>
  pauseBy(campaign._id, {
    reason: 'cost_unknown',
    message:
      'No rate is known for the next message, so the budget can’t be kept. Set the rate in Rates and limits, or resume without a budget.',
  });

/**
 * Sends for one campaign until its slice is used up, it has nothing to send right now, or it
 * stops.
 */
async function work(claimed, deadline) {
  const owner = claimed.lock.owner;
  await recoverInterrupted(claimed._id);
  await recountReserved(claimed, owner);
  const settings = await loadSettings();
  let header = null;
  // At least one batch per turn, however short the slice.
  for (let first = true; !stopping && (first || Date.now() < deadline); first = false) {
    const campaign = await WhatsAppCampaign.findOneAndUpdate(
      { _id: claimed._id, status: S.RUNNING, 'lock.owner': owner },
      { $set: { 'lock.until': new Date(Date.now() + LEASE_MS) } },
      { returnDocument: 'after', lean: true },
    );
    if (!campaign) return;
    const gate = await sendGate(campaign);
    if (gate) {
      await applyGate(campaign, gate);
      return;
    }
    // The header file is given to WhatsApp once, before anyone is claimed.
    header ??= await headerMediaFor(campaign);
    if (header.stop) {
      await pauseBy(campaign._id, header.stop);
      return;
    }

    const { attemptId, recipients } = await claimBatch(campaign._id, settings.batchSize);
    if (recipients.length === 0) {
      if (!(await hasWorkLeft(campaign._id))) await complete(campaign._id);
      return;
    }
    if (!(await sendBatch({ campaign, owner, attemptId, recipients, settings, media: header.media }))) return;
  }
}

/** Sends one claimed batch. False when the campaign (or this turn) must stop. */
async function sendBatch({ campaign, owner, attemptId, recipients, settings, media }) {
  const untried = new Set(recipients.map((recipient) => String(recipient._id)));
  const giveBack = () => releaseClaims(campaign._id, attemptId, [...untried]);
  const phones = await audienceProvider.phones(recipients.map((recipient) => recipient.contact));

  for (const recipient of recipients) {
    const id = String(recipient._id);
    const skip = async (skipReason) => {
      untried.delete(id);
      await settle(recipient, attemptId, { outcome: 'skipped', skipReason }, settings);
    };
    if (stopping) {
      await giveBack();
      return false;
    }
    await waitForSlot(campaign.sending.phoneNumberId, settings.messagesPerSecond);

    // The Audience module's word on opt-out, consent and do-not-contact, at the last moment.
    const reason = await audienceProvider.stopReason({
      contactId: recipient.contact,
      phoneHash: recipient.phoneHash,
      brand: campaign.brand,
    });
    const phone = phones.get(String(recipient.contact));
    if (reason || !phone) {
      await skip(reason ?? 'removed');
      if (await renewLease(campaign._id, owner)) continue;
      await giveBack();
      return false;
    }

    const rate = rateOf(campaign, recipient);
    const refused = await reserveMessage(campaign._id, owner, rate);
    if (refused) {
      await giveBack();
      if (refused.stop === 'budget') await pauseForBudget(campaign);
      if (refused.stop === 'no_rate') await pauseForRate(campaign);
      return false;
    }
    if (!(await markSending(recipient, attemptId))) {
      await unreserve(campaign._id, owner, rate);
      await giveBack();
      return false;
    }
    untried.delete(id);

    let result;
    try {
      result = await sendToRecipient(campaign, recipient, { phone, media });
    } catch (error) {
      // Our own failure before or after the call: treat as ambiguous, never resend.
      logger.error({ err: error, campaignId: String(campaign._id) }, 'WhatsApp campaign send crashed');
      result = { outcome: R.UNKNOWN, error: { kind: 'internal', title: 'The CRM failed while sending' } };
    }
    if (result.outcome === 'not_attempted') {
      // Nothing reached Meta: this one goes back with the rest.
      await WhatsAppCampaignRecipient.updateOne(
        { _id: recipient._id, attemptId, status: R.SENDING },
        { $set: { sendingAt: null } },
      );
      untried.add(id);
      await unreserve(campaign._id, owner, rate);
      await giveBack();
      await pauseBy(campaign._id, result.stop);
      return false;
    }
    await settle(recipient, attemptId, result, settings);
    if (result.outcome !== R.SENT && result.outcome !== R.UNKNOWN) await unreserve(campaign._id, owner, rate);
    if (result.marketingStopped) {
      await audienceProvider
        .marketingStopped({
          brand: campaign.brand,
          phoneHash: recipient.phoneHash,
          campaignId: campaign._id,
          waMessageId: `send.${recipient._id}`,
        })
        .catch((error) => logger.error({ err: error }, 'WhatsApp marketing opt-out not saved'));
    }
    if (result.slowDown) await slowDown(campaign.sending.phoneNumberId);

    const good = result.outcome === R.SENT || result.outcome === 'skipped';
    const updated = await WhatsAppCampaign.findOneAndUpdate(
      { _id: campaign._id },
      good ? { $set: { failureStreak: 0 } } : { $inc: { failureStreak: 1 } },
      { returnDocument: 'after', projection: { failureStreak: 1, status: 1 } },
    );
    if (result.stop) {
      await giveBack();
      await pauseBy(campaign._id, result.stop);
      return false;
    }
    if (updated.failureStreak >= settings.failureStreakLimit) {
      await giveBack();
      await pauseBy(campaign._id, {
        reason: 'too_many_failures',
        message: `${updated.failureStreak} messages in a row didn't go. Check the failures, then resume.`,
      });
      return false;
    }
    // Paused or cancelled by a person meanwhile: stop after this message.
    if (updated.status !== S.RUNNING) {
      await giveBack();
      return false;
    }
  }
  return true;
}

// ---- The loop ----

/** One round: start due campaigns, then give a slice to each running campaign that is free. */
export async function runCampaignEngineOnce({ sliceMs = SLICE_MS } = {}) {
  await sweepInterrupted();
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
      await releaseLease(campaign._id, campaign.lock.owner).catch(() => {});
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
      schedule(soon ? 0 : config.whatsapp.campaigns.mode === 'off' ? OFF_TICK_MS : TICK_MS);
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

export { WORKER_ID };
