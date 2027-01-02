/**
 * The AI call worker: collects results that never arrived, matches answered calls to customers,
 * reads Bolna's wallet, and (only when BOLNA_MODE allows) calls new enquiries. Runs every 30 s,
 * one server at a time. Does nothing without a Bolna key. See docs/ai-calls.md.
 */
import { randomUUID } from 'node:crypto';
import { config } from '#config/env.js';
import { logger } from '#config/logger.js';
import { LEAD_BRANDS, LEAD_SOURCES, LEAD_STATUSES, LEAD_TYPES } from '#constants/leads.js';
import { AudienceContact } from '#modules/audience/audience.model.js';
import { startOfDayIST } from '#modules/distribution/office-hours.js';
import { OutboundCall } from '#modules/ivr/outbound-call.model.js';
import { Lead } from '#modules/lead/lead.model.js';
import { withJobLease } from '#modules/system/job-lease.model.js';
import { inBackground } from '#utils/background-work.js';
import { decryptField } from '#utils/field-encryption.js';
import { AI_CALL_RESULTS as RESULT, AI_CALL_STATES as STATE, AiCall, AiCallOptOut } from './ai-call.model.js';
import { matchIncoming, syncExecution } from './ai-call.results.js';
import { brandSwitches, loadAiCallSettings, saveWallet } from './ai-call.settings.js';
import { getExecution, getWallet, listExecutions, placeBolnaCall } from './bolna.client.js';
import { normalizePhone } from '#utils/phone.js';

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const IST_OFFSET_MS = 330 * MINUTE;
const TICK_MS = 30 * 1000;
const SLOW_MS = 10 * MINUTE;
export const TRANSCRIPT_DAYS = 180;
/** TRAI (18 Sep 2026): an enquiry allows commercial calls for seven days only. Never widen this. */
export const ENQUIRY_DAYS = 7;
export const MAX_ATTEMPTS = 2;
const RETRY_AFTER_MS = 3 * HOUR;
const AT_ONCE = 2;
/** Written or digital enquiries only, as TRAI asks. */
const SOURCES = [LEAD_SOURCES.META, LEAD_SOURCES.GOOGLE, LEAD_SOURCES.WEBSITE];
/** Calls where staff reached for the customer, whatever came of it. */
const STAFF_TRIED = ['dialing', 'answered', 'not_answered', 'busy'];
export const IN_PROGRESS = [STATE.PLACING, STATE.UNCONFIRMED, STATE.ACTIVE];

const istHour = (now) => new Date(now.getTime() + IST_OFFSET_MS).getUTCHours();
const startOfMonthIST = (now) => {
  const ist = new Date(now.getTime() + IST_OFFSET_MS);
  return new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), 1) - IST_OFFSET_MS);
};

// ---------------------------------------------------------------------------------------------
// May the AI call this person?
// ---------------------------------------------------------------------------------------------

/** Why no AI call can be placed at all right now, or null. */
export async function outgoingBlocked(settings, now) {
  if (settings.stopped) return 'AI calling is stopped.';
  const hour = istHour(now);
  if (hour < settings.startHour || hour >= settings.endHour) {
    return `The AI only calls between ${settings.startHour}:00 and ${settings.endHour}:00.`;
  }
  const dry = config.bolna.mode !== 'live';
  const mine = { direction: 'outgoing', state: dry ? STATE.PLANNED : { $ne: STATE.PLANNED } };
  const today = await AiCall.countDocuments({ ...mine, startedAt: { $gte: startOfDayIST(now) } });
  if (today >= settings.maxPerDay) return 'Today’s limit of AI calls is reached.';
  if (dry) return null;
  const [month] = await AiCall.aggregate([
    { $match: { direction: 'outgoing', startedAt: { $gte: startOfMonthIST(now) } } },
    { $group: { _id: null, seconds: { $sum: '$duration' } } },
  ]);
  if ((month?.seconds ?? 0) / 60 >= settings.maxMinutesPerMonth) {
    return 'This month’s limit of AI call minutes is reached.';
  }
  if ((await AiCall.countDocuments({ direction: 'outgoing', state: { $in: IN_PROGRESS } })) >= AT_ONCE) {
    return 'The AI is already on other calls. Try again in a few minutes.';
  }
  return null;
}

/**
 * Why this lead must not be called, or null. Checked just before dialling, on a fresh copy of the
 * lead. `byHand`: a manager chose this lead, so staff having called it is fine; the rest still holds.
 */
export async function leadBlocked(lead, now, { byHand = false } = {}) {
  if (!lead?.isOpen || lead.isHistory) return 'This lead is closed or in History.';
  if (lead.leadType === LEAD_TYPES.HOTEL) return 'The AI doesn’t call hotel leads.';
  if (!SOURCES.includes(lead.source)) {
    return 'The AI only calls people who filled in a form (Meta, Google or website).';
  }
  if (now - lead.receivedAt > ENQUIRY_DAYS * DAY) {
    return `The enquiry is more than ${ENQUIRY_DAYS} days old, so the rules don’t allow an AI call.`;
  }
  const [optedOut, suppressed, calls, staffCall] = await Promise.all([
    AiCallOptOut.exists({ phoneHash: lead.phoneHash }),
    AudienceContact.exists({ phoneHash: lead.phoneHash, 'suppression.active': true }),
    AiCall.find({ lead: lead._id, direction: 'outgoing', state: { $ne: STATE.PLANNED } })
      .sort({ startedAt: -1 })
      .select('state result startedAt')
      .lean(),
    OutboundCall.exists({ lead: lead._id, status: { $in: byHand ? ['dialing'] : STAFF_TRIED } }),
  ]);
  if (optedOut || suppressed) return 'This person asked not to be called.';
  if (calls.some((call) => IN_PROGRESS.includes(call.state))) return 'The AI is already calling this person.';
  if (calls.some((call) => call.result === RESULT.ANSWERED)) return 'The AI already spoke to this person.';
  if (calls.length >= MAX_ATTEMPTS) return `The AI already tried ${MAX_ATTEMPTS} times.`;
  if (calls[0] && now - calls[0].startedAt < RETRY_AFTER_MS) return 'The AI tried less than 3 hours ago.';
  if (staffCall) return 'Staff already called this person.';
  if (!byHand && (lead.status !== LEAD_STATUSES.NEW || lead.callAttempts > 0)) {
    return 'Staff are already working on this lead.';
  }
  return null;
}

// ---------------------------------------------------------------------------------------------
// Placing calls
// ---------------------------------------------------------------------------------------------

/**
 * Calls one lead (already checked), or in a dry run only notes that it would have. Returns the
 * AiCall, or null if another call to this lead is being placed.
 */
export async function callLead(lead, { actor = null, now = new Date() } = {}) {
  const agent = config.bolna.agents.get(lead.brand);
  const live = config.bolna.mode === 'live';
  const reference = randomUUID();
  const earlier = await AiCall.countDocuments({
    lead: lead._id,
    direction: 'outgoing',
    state: { $ne: STATE.PLANNED },
  });
  let record;
  try {
    record = await AiCall.create({
      direction: 'outgoing',
      brand: lead.brand,
      lead: lead._id,
      agentId: agent.outgoingAgentId,
      reference,
      state: live ? STATE.PLACING : STATE.PLANNED,
      lock: `${live ? 'call' : 'dry'}:${lead._id}`,
      attempt: earlier + 1,
      placedBy: actor?.id ?? null,
      startedAt: now,
    });
  } catch (error) {
    if (error.code === 11000) return null;
    throw error;
  }
  if (!live) return record;

  const answer = await placeBolnaCall({
    agentId: agent.outgoingAgentId,
    to: decryptField(lead.phoneEnc),
    from: agent.number,
    data: {
      crm_ref: reference,
      customer_name: lead.name,
      brand: LEAD_BRANDS.find((brand) => brand.key === lead.brand)?.label ?? lead.brand,
      product: lead.interest || '',
      city: lead.city || '',
    },
  });
  const set = answer.executionId
    ? { state: STATE.ACTIVE, executionId: answer.executionId }
    : answer.unconfirmed
      ? { state: STATE.UNCONFIRMED }
      : {
          state: STATE.DONE,
          result: RESULT.FAILED,
          endReason: answer.refused,
          endedAt: new Date(),
          lock: null,
        };
  // Bolna's webhook can be faster than its answer; then the call is already further along.
  const saved = await AiCall.findOneAndUpdate(
    { _id: record._id, state: STATE.PLACING },
    { $set: set },
    { returnDocument: 'after' },
  );
  return saved ?? AiCall.findById(record._id);
}

/** New enquiries nobody has called, oldest first, one call per round. */
export async function callNewEnquiries(now = new Date()) {
  if (config.bolna.mode === 'off') return 0;
  const settings = await loadAiCallSettings();
  const brands = [...config.bolna.agents.keys()].filter(
    (brand) =>
      brandSwitches(settings, brand).outgoing &&
      config.bolna.agents.get(brand).outgoingAgentId &&
      config.myOperator.callAccounts.has(brand),
  );
  if (!brands.length || (await outgoingBlocked(settings, now))) return 0;
  const dry = config.bolna.mode !== 'live';
  for (const brand of brands) {
    const since = brandSwitches(settings, brand).outgoingSince;
    if (!since) continue;
    const handled = await AiCall.find({
      brand,
      direction: 'outgoing',
      startedAt: { $gte: new Date(now - ENQUIRY_DAYS * DAY) },
      // Once the AI starts calling for real, leads from the dry run count as not called.
      ...(dry
        ? {}
        : {
            $or: [
              { result: RESULT.ANSWERED },
              { attempt: { $gte: MAX_ATTEMPTS } },
              { state: { $in: IN_PROGRESS } },
            ],
          }),
      ...(dry ? { state: STATE.PLANNED } : {}),
    }).distinct('lead');
    // Left out here as well as in leadBlocked: staff rarely change the status after a call, so
    // called leads would fill the list and newer ones would never be reached.
    const staffCalled = await OutboundCall.find({
      brand,
      status: { $in: STAFF_TRIED },
      startedAt: { $gte: new Date(now - ENQUIRY_DAYS * DAY) },
    }).distinct('lead');
    const waiting = await Lead.find({
      _id: { $nin: [...handled, ...staffCalled] },
      brand,
      source: { $in: SOURCES },
      status: LEAD_STATUSES.NEW,
      isOpen: true,
      isHistory: { $ne: true },
      receivedAt: {
        $gte: new Date(Math.max(since.getTime(), now - ENQUIRY_DAYS * DAY)),
        $lte: new Date(now - settings.delayMinutes * MINUTE),
      },
    })
      .sort({ receivedAt: 1 })
      .limit(50)
      .lean();
    for (const lead of waiting) {
      if (await leadBlocked(lead, now)) continue;
      if (await callLead(lead, { now })) return 1;
    }
  }
  return 0;
}

// ---------------------------------------------------------------------------------------------
// Catching up
// ---------------------------------------------------------------------------------------------

const giveUp = (id, endReason) =>
  AiCall.updateOne(
    { _id: id, state: { $ne: STATE.DONE } },
    { $set: { state: STATE.DONE, result: RESULT.FAILED, endReason, endedAt: new Date(), lock: null } },
  );

/** Calls whose result never came: asks Bolna. After a day without one, the call is given up. */
export async function refreshActive(now = new Date()) {
  const calls = await AiCall.find({
    state: STATE.ACTIVE,
    startedAt: { $lte: new Date(now - SLOW_MS) },
  })
    .sort({ startedAt: 1 })
    .limit(50)
    .lean();
  for (const call of calls) {
    try {
      const { done } = await syncExecution(call.executionId);
      if (!done && now - call.startedAt > DAY) await giveUp(call._id, 'no result from Bolna');
    } catch (error) {
      logger.warn({ reason: error.message }, 'AI call: could not read its result');
      if (error.status === 404 || now - call.startedAt > DAY) await giveUp(call._id, 'no result from Bolna');
    }
  }
}

/**
 * Calls Bolna never confirmed: looks for them in Bolna's own list, by our reference or the number
 * dialled. Only when Bolna answered and doesn't have it is the call known not to have happened.
 */
export async function resolveUnconfirmed(now = new Date()) {
  const calls = await AiCall.find({
    state: { $in: [STATE.PLACING, STATE.UNCONFIRMED] },
    startedAt: { $lte: new Date(now - 2 * MINUTE) },
  })
    .limit(10)
    .populate('lead', 'phoneEnc')
    .lean();
  for (const call of calls) {
    try {
      const listed = await listExecutions(call.agentId, {
        from: new Date(call.startedAt.getTime() - MINUTE),
        to: new Date(call.startedAt.getTime() + 15 * MINUTE),
      });
      const number = call.lead ? decryptField(call.lead.phoneEnc) : null;
      let found = null;
      for (const item of listed) {
        const full = await getExecution(item.id);
        const same =
          full.context_details?.recipient_data?.crm_ref === call.reference ||
          (number && normalizePhone(String(full.user_number ?? '')) === number);
        if (same) {
          found = full.id;
          break;
        }
      }
      if (found) {
        await AiCall.updateOne(
          { _id: call._id, executionId: null },
          { $set: { executionId: found, state: STATE.ACTIVE } },
        );
        await syncExecution(found);
      } else if (now - call.startedAt > 20 * MINUTE) {
        await giveUp(call._id, 'never reached Bolna');
      }
    } catch (error) {
      if (error.code !== 11000) logger.warn({ reason: error.message }, 'AI call: still unconfirmed');
    }
  }
}

/** Answered calls still without a customer (a day at most; then they stay in "Not matched"). */
export async function matchWaiting(now = new Date()) {
  const calls = await AiCall.find({
    direction: 'incoming',
    state: STATE.DONE,
    lead: null,
    startedAt: { $gte: new Date(now - DAY) },
  })
    .sort({ startedAt: 1 })
    .limit(100);
  let matched = 0;
  for (const call of calls) if (await matchIncoming(call, null, now)) matched += 1;
  return matched;
}

async function readWallet(now) {
  try {
    await saveWallet({ usd: await getWallet(), at: now, error: null });
  } catch (error) {
    const { wallet } = await loadAiCallSettings();
    await saveWallet({
      usd: wallet?.usd ?? null,
      at: wallet?.at ?? null,
      error: error.message.slice(0, 200),
    });
  }
}

const dropOldTranscripts = (now) =>
  AiCall.updateMany(
    { transcriptEnc: { $ne: null }, startedAt: { $lt: new Date(now - TRANSCRIPT_DAYS * DAY) } },
    { $set: { transcriptEnc: null } },
  );

let timer = null;
let busy = false;
let lastSlow = 0;

/** One round (exported for tests). Each part runs even if another fails. */
export async function aiCallRound(now = new Date(), { slow = now - lastSlow >= SLOW_MS } = {}) {
  const parts = [
    () => resolveUnconfirmed(now),
    () => matchWaiting(now),
    ...(slow ? [() => refreshActive(now), () => readWallet(now), () => dropOldTranscripts(now)] : []),
    () => callNewEnquiries(now),
  ];
  if (slow) lastSlow = now.getTime();
  for (const part of parts) {
    try {
      await part();
    } catch (error) {
      logger.error({ err: error }, 'AI call worker: a step failed');
    }
  }
}

export function startAiCallWorker() {
  if (timer || !config.bolna.configured) return;
  logger.info(
    `Bolna AI calls: on for ${[...config.bolna.agents.keys()].join(', ') || 'no brand yet'}; calls it places: ${config.bolna.mode}`,
  );
  timer = setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      await inBackground(withJobLease('ai-calls', () => aiCallRound()));
    } catch (error) {
      logger.error({ err: error }, 'AI call worker round failed');
    } finally {
      busy = false;
    }
  }, TICK_MS);
  timer.unref();
}

export function stopAiCallWorker() {
  clearInterval(timer);
  timer = null;
}
