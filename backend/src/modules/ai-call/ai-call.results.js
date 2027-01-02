/**
 * What happened on AI calls: Bolna's results are stored, matched to their customer and put on the
 * lead. See docs/ai-calls.md.
 *
 * Bolna doesn't sign its webhooks, so a webhook only says "look at this call": the result itself
 * is always read from Bolna with our key (syncExecution). Every step is safe to repeat.
 */
import { config } from '#config/env.js';
import { logger } from '#config/logger.js';
import { LEAD_BRANDS, LEAD_LIMITS } from '#constants/leads.js';
import { IvrCall } from '#modules/ivr/ivr-call.model.js';
import { LEAD_ACTIVITY_TYPES, LeadActivity } from '#modules/lead/lead-activity.model.js';
import { Lead } from '#modules/lead/lead.model.js';
import { NOTIFICATION_TYPES } from '#modules/notification/notification.model.js';
import { notify } from '#modules/notification/notification.service.js';
import { nameKeysFor, phoneHashFor } from '#utils/contact.js';
import { decryptField, encryptField } from '#utils/field-encryption.js';
import { maskE164 } from '#utils/phone.js';
import { AI_CALL_RESULTS as RESULT, AI_CALL_STATES as STATE, AiCall, AiCallOptOut } from './ai-call.model.js';
import { getExecution } from './bolna.client.js';
import { parseExecution } from './bolna.result.js';

const MINUTE = 60 * 1000;
/** MyOperator rings the AI a little after the customer's call began (greeting, staff rung first). */
const RANG_BEFORE_MS = 10 * MINUTE;
const CLOCK_SLACK_MS = MINUTE;
/** Without the customer's number, both systems must have had time to report before we compare. */
const SETTLE_MS = 3 * MINUTE;
/** A known customer who rang the AI's number directly has no MyOperator call to wait for. */
const DIRECT_AFTER_MS = 15 * MINUTE;
const DUPLICATE_KEY = 11000;
const UNNAMED_CALLER = 'Phone caller'; // the name MyOperator leads start with

const brandLabel = (key) => LEAD_BRANDS.find((brand) => brand.key === key)?.label ?? key;
const encryptJson = (value) => encryptField(JSON.stringify(value));

/** The caller's number, unless it is one of our own AI numbers. */
function customerNumber(phone) {
  if (!phone) return null;
  return [...config.bolna.agents.values()].some((agent) => agent.number === phone) ? null : phone;
}

function callerFields(call) {
  const phone = customerNumber(call.callerPhone);
  return phone ? { callerHash: phoneHashFor(phone), callerMasked: maskE164(phone) } : {};
}

/** Finds our record of a Bolna call, making one for a call the AI answered. Null: not ours. */
async function recordFor(call) {
  const known = await AiCall.findOne({ executionId: call.executionId });
  if (known) return known;
  // A call we placed whose answer from Bolna got lost, or hasn't been saved yet.
  if (call.reference) {
    const placed = await AiCall.findOneAndUpdate(
      { reference: call.reference, executionId: null },
      { $set: { executionId: call.executionId, state: STATE.ACTIVE } },
      { returnDocument: 'after' },
    );
    if (placed) return placed;
  }
  if (!call.incoming || !call.brand) return null;
  try {
    return await AiCall.create({
      direction: 'incoming',
      brand: call.brand,
      executionId: call.executionId,
      agentId: call.agentId,
      state: STATE.ACTIVE,
      startedAt: call.startedAt,
      ...callerFields(call),
    });
  } catch (error) {
    if (error.code !== DUPLICATE_KEY) throw error;
    return AiCall.findOne({ executionId: call.executionId }); // two webhooks at the same moment
  }
}

/** Reads a call from Bolna and stores what is new. Returns { ignored } or { done }. */
export async function syncExecution(executionId) {
  const call = parseExecution(await getExecution(executionId));
  const record = await recordFor(call);
  if (!record) return { ignored: true };
  if (!call.final) return { done: false };
  const saved = await AiCall.findOneAndUpdate(
    { _id: record._id, state: { $ne: STATE.DONE } },
    {
      $set: {
        state: STATE.DONE,
        lock: null,
        result: call.result,
        endReason: call.endReason,
        ...(record.direction === 'incoming' && { startedAt: call.startedAt, ...callerFields(call) }),
        endedAt: call.endedAt,
        duration: call.duration,
        costCents: call.costCents,
        callbackRequested: call.callbackRequested,
        detailsEnc: encryptJson({
          ...call.details,
          // Kept for the customer's record until the call is matched.
          name: call.name,
          city: call.city,
          doNotCall: call.doNotCall,
        }),
        transcriptEnc: call.transcript ? encryptField(call.transcript) : null,
      },
    },
    { returnDocument: 'after' },
  );
  if (!saved) return { done: true }; // already recorded
  logger.info({ brand: saved.brand, direction: saved.direction, result: saved.result }, 'AI call finished');
  if (saved.direction === 'outgoing') await putOnLead(saved, call);
  else await matchIncoming(saved, call);
  return { done: true };
}

// ---------------------------------------------------------------------------------------------
// Which customer was it?
// ---------------------------------------------------------------------------------------------

const windowFor = (call) => ({
  $gte: new Date(call.startedAt.getTime() - RANG_BEFORE_MS),
  $lte: new Date(call.startedAt.getTime() + CLOCK_SLACK_MS),
});

/** Could these two records be the same phone call, going by their times? */
function fits(aiCall, ivrCall) {
  const started = aiCall.startedAt - ivrCall.startedAt;
  if (started > RANG_BEFORE_MS || started < -CLOCK_SLACK_MS) return false;
  if (!aiCall.endedAt || !ivrCall.endedAt) return true;
  return Math.abs(aiCall.endedAt - ivrCall.endedAt) <= CLOCK_SLACK_MS;
}

async function notTaken(ivrCalls) {
  const taken = await AiCall.find({ ivrCall: { $in: ivrCalls.map((call) => call._id) } }).distinct('ivrCall');
  const ids = new Set(taken.map(String));
  return ivrCalls.filter((call) => !ids.has(String(call._id)));
}

/** MyOperator calls an unmatched AI call could be (for matching by time, and for choosing by hand). */
export async function candidatesFor(aiCall) {
  const calls = await IvrCall.find({
    brand: aiCall.brand,
    byAi: true,
    startedAt: windowFor(aiCall),
  }).lean();
  return (await notTaken(calls)).filter((call) => fits(aiCall, call));
}

/**
 * Finds the customer of a call the AI answered: by their number when Bolna was given it, else by
 * time, and then only when no other call could be meant. Never guesses: an unclear call stays in
 * the "Not matched" list. Tried again by the worker, as either side can report first.
 */
export async function matchIncoming(aiCall, call = null, now = new Date()) {
  let known = [];
  if (aiCall.callerHash) {
    known = await Lead.find({
      brand: aiCall.brand,
      $or: [{ phoneHash: aiCall.callerHash }, { 'altPhones.hash': aiCall.callerHash }],
    })
      .sort({ isOpen: -1, updatedAt: -1 })
      .select('_id')
      .lean();
    const calls = known.length
      ? await IvrCall.find({
          lead: { $in: known.map((lead) => lead._id) },
          startedAt: windowFor(aiCall),
        })
          .sort({ startedAt: -1 })
          .lean()
      : [];
    const [own] = await notTaken(calls);
    if (own) return link(aiCall, { lead: own.lead, ivrCall: own._id, by: 'number' }, call);
  }

  const waited = now - (aiCall.endedAt ?? aiCall.startedAt);
  if (known.length) {
    return waited >= DIRECT_AFTER_MS ? link(aiCall, { lead: known[0]._id, by: 'number' }, call) : null;
  }
  if (waited < SETTLE_MS) return null;

  const [only, another] = await candidatesFor(aiCall);
  if (!only || another) return null;
  const others = await AiCall.find({
    _id: { $ne: aiCall._id },
    brand: aiCall.brand,
    direction: 'incoming',
    lead: null,
    startedAt: {
      $gte: new Date(only.startedAt.getTime() - CLOCK_SLACK_MS),
      $lte: new Date(only.startedAt.getTime() + RANG_BEFORE_MS),
    },
  })
    .select('startedAt endedAt')
    .lean();
  if (others.some((other) => fits(other, only))) return null;
  return link(aiCall, { lead: only.lead, ivrCall: only._id, by: 'time' }, call);
}

/** Puts a call with its customer. Returns the matched call, or null if something else got there first. */
export async function link(aiCall, { lead, ivrCall = null, by }, call = null) {
  let matched;
  try {
    matched = await AiCall.findOneAndUpdate(
      { _id: aiCall._id, lead: null },
      { $set: { lead, ivrCall, matchedBy: by } },
      { returnDocument: 'after' },
    );
  } catch (error) {
    if (error.code === DUPLICATE_KEY) return null;
    throw error;
  }
  if (matched) await putOnLead(matched, call ?? storedDetails(matched));
  return matched;
}

/** What was learned on the call, from our own record. */
export function storedDetails(aiCall) {
  return aiCall.detailsEnc ? JSON.parse(decryptField(aiCall.detailsEnc)) : {};
}

// ---------------------------------------------------------------------------------------------
// On the lead
// ---------------------------------------------------------------------------------------------

const isName = (value) =>
  typeof value === 'string' && value.length <= LEAD_LIMITS.name && /^\p{L}[\p{L}\p{M} .'-]+$/u.test(value);

async function putOnLead(aiCall, { name, city, doNotCall }) {
  const lead = await Lead.findById(aiCall.lead).select('name city assignedTo phoneHash lastIvrCall').lean();
  if (!lead) return;
  const answered = aiCall.result === RESULT.ANSWERED;

  const set = { lastActivityAt: new Date() };
  // Only fills in what nobody knew; never changes what staff or the customer's form said.
  if (answered && lead.name === UNNAMED_CALLER && isName(name)) {
    set.name = name.replace(/\s+/g, ' ');
    set.nameKeys = nameKeysFor(set.name);
  }
  if (answered && !lead.city && isName(city) && city.length <= LEAD_LIMITS.city) set.city = city;
  await Lead.updateOne({ _id: lead._id }, { $set: set });
  if (aiCall.ivrCall && aiCall.callbackRequested) {
    await Lead.updateOne(
      { _id: lead._id, 'lastIvrCall.byAi': true },
      { $set: { 'lastIvrCall.callback': true } },
    );
  }

  if (answered && doNotCall) {
    await AiCallOptOut.updateOne(
      { phoneHash: lead.phoneHash },
      { $setOnInsert: { aiCall: aiCall._id } },
      { upsert: true },
    );
  }
  await LeadActivity.create({
    lead: lead._id,
    type: LEAD_ACTIVITY_TYPES.AI_CALL,
    actor: null,
    data: {
      direction: aiCall.direction,
      result: aiCall.result,
      ...(aiCall.callbackRequested && { callback: true }),
      ...(answered && doNotCall && { doNotCall: true }),
    },
    createdAt: aiCall.endedAt ?? aiCall.startedAt,
  });
  // A caller the AI answered was already announced when MyOperator reported the call.
  if (lead.assignedTo && answered && (aiCall.callbackRequested || aiCall.direction === 'outgoing')) {
    const who = set.name ?? lead.name;
    await notify([lead.assignedTo], {
      type: NOTIFICATION_TYPES.AI_CALL_RESULT,
      title: aiCall.callbackRequested ? `${who} wants a call back` : `The AI spoke to ${who}`,
      body: `${brandLabel(aiCall.brand)} · see what they said on the lead`,
      lead: lead._id,
    });
  }
}
