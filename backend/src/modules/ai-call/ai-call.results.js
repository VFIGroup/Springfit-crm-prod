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
import { getExecution, stopBolnaCall } from './bolna.client.js';
import { parseExecution } from './bolna.result.js';

const MINUTE = 60 * 1000;
/** MyOperator rings the AI a little after the customer's call began (greeting, staff rung first). */
const RANG_BEFORE_MS = 10 * MINUTE;
const CLOCK_SLACK_MS = MINUTE;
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

/**
 * Never let the AI call these numbers again, from this moment: saved first, then calls to them still
 * waiting at Bolna are taken out of its queue (one that already rings can't be stopped).
 */
async function stopCalling(phoneHashes, aiCallId = null) {
  const hashes = [...new Set(phoneHashes.filter(Boolean))];
  if (!hashes.length) return;
  await AiCallOptOut.bulkWrite(
    hashes.map((phoneHash) => ({
      updateOne: { filter: { phoneHash }, update: { $setOnInsert: { aiCall: aiCallId } }, upsert: true },
    })),
    { ordered: false },
  ).catch((error) => {
    if (error.code !== DUPLICATE_KEY) throw error; // saved by another delivery at the same moment
  });
  const waiting = await AiCall.find({
    _id: { $ne: aiCallId },
    direction: 'outgoing',
    callerHash: { $in: hashes },
    state: { $in: [STATE.PLACING, STATE.UNCONFIRMED, STATE.ACTIVE] },
    executionId: { $ne: null },
  })
    .select('executionId')
    .lean();
  await Promise.all(waiting.map((call) => stopBolnaCall(call.executionId)));
}

/** Reads a call from Bolna and stores what is new. Returns { ignored } or { done }. */
export async function syncExecution(executionId) {
  const call = parseExecution(await getExecution(executionId));
  const record = await recordFor(call);
  // Before anything else, and whoever the call turns out to belong to. Calls placed by hand in Bolna
  // have no record here, but the request counts all the same.
  if (call.doNotCall && call.brand) {
    const phone = customerNumber(call.callerPhone);
    await stopCalling([phone && phoneHashFor(phone), record?.callerHash], record?._id);
  }
  if (!record) return { ignored: true };
  if (!call.final) {
    if (record.direction === 'incoming' && !record.callerHash && customerNumber(call.callerPhone)) {
      await AiCall.updateOne({ _id: record._id }, { $set: callerFields(call) });
    }
    return { done: false };
  }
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
        doNotCall: call.doNotCall,
        // Name and city are kept for the customer's record until the call is matched.
        detailsEnc: encryptJson({ ...call.details, name: call.name, city: call.city }),
        transcriptEnc: call.transcript ? encryptField(call.transcript) : null,
      },
    },
    { returnDocument: 'after' },
  );
  if (!saved) {
    await addLateAnswers(record._id, call);
    return { done: true };
  }
  logger.info({ brand: saved.brand, direction: saved.direction, result: saved.result }, 'AI call finished');
  if (saved.direction === 'outgoing') await putOnLead(saved, call);
  else await matchIncoming(saved, call);
  return { done: true };
}

/** A call already recorded without its answers, in case Bolna sends them with a later delivery. */
async function addLateAnswers(id, call) {
  if (call.doNotCall === null) return;
  const updated = await AiCall.findOneAndUpdate(
    { _id: id, doNotCall: { $in: call.doNotCall ? [null, false] : [null] } },
    {
      $set: {
        doNotCall: call.doNotCall,
        callbackRequested: call.callbackRequested,
        detailsEnc: encryptJson({ ...call.details, name: call.name, city: call.city }),
      },
    },
    { returnDocument: 'after' },
  );
  if (updated?.doNotCall && updated.lead) {
    const lead = await Lead.findById(updated.lead).select('phoneHash').lean();
    await stopCalling([lead?.phoneHash], updated._id);
  }
}

/**
 * Of these numbers' owners, did one perhaps ask not to be called, on a call nobody could match yet?
 * Nobody knows who it was, so the AI calls none of the people it could have been until someone says.
 */
export async function mayHaveRefused(phoneHashes) {
  const calls = await AiCall.find({
    direction: 'incoming',
    state: STATE.DONE,
    lead: null,
    callerHash: null,
    doNotCall: true,
  }).lean();
  for (const call of calls) {
    const given = storedDetails(call).callbackPhone;
    if (given && phoneHashes.includes(phoneHashFor(given))) return true;
    const callers = (await candidatesFor(call)).map((candidate) => candidate.lead);
    if (await Lead.exists({ _id: { $in: callers }, phoneHash: { $in: phoneHashes } })) return true;
  }
  return false;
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

/**
 * MyOperator calls the AI could have answered: the ones its user answered, and answered ones where
 * MyOperator named nobody (how it reports a fallback to a virtual user isn't documented).
 */
const AI_MAY_HAVE_ANSWERED = { status: 'answered', $or: [{ byAi: true }, { agent: null }] };

/** MyOperator calls an unmatched AI call could be, going by the time. Suggestions for a person. */
export async function candidatesFor(aiCall) {
  const calls = await IvrCall.find({
    ...AI_MAY_HAVE_ANSWERED,
    brand: aiCall.brand,
    startedAt: windowFor(aiCall),
  }).lean();
  return (await notTaken(calls)).filter((call) => fits(aiCall, call));
}

/** This brand's leads with the number: as their own number, else the one lead that has it as a second. */
async function leadsWithNumber(brand, hash) {
  const own = await Lead.find({ brand, phoneHash: hash })
    .sort({ isOpen: -1, updatedAt: -1 })
    .select('_id')
    .lean();
  if (own.length) return own;
  const second = await Lead.find({ brand, 'altPhones.hash': hash }).limit(2).select('_id').lean();
  return second.length === 1 ? second : []; // a number two people share says nothing
}

/**
 * Finds the customer of a call the AI answered. Only a phone number proves who it was:
 *
 *   1. the number Bolna saw belongs to a customer of this brand; or
 *   2. the number the caller gave for the call back is the one MyOperator says was calling then.
 *
 * Anything else, a matching time included, waits under "Not matched" for a person to decide.
 * Tried again by the worker, as either side can report first.
 */
export async function matchIncoming(aiCall, call = null, now = new Date()) {
  const known = aiCall.callerHash ? await leadsWithNumber(aiCall.brand, aiCall.callerHash) : [];
  if (known.length) {
    const calls = await IvrCall.find({
      ...AI_MAY_HAVE_ANSWERED,
      lead: { $in: known.map((lead) => lead._id) },
      startedAt: windowFor(aiCall),
    })
      .sort({ startedAt: -1 })
      .lean();
    const [own] = (await notTaken(calls)).filter((item) => fits(aiCall, item));
    if (own) return link(aiCall, { lead: own.lead, ivrCall: own._id, by: 'number' }, call);
    // They may have rung the AI's number directly, so MyOperator has nothing to report.
    const waited = now - (aiCall.endedAt ?? aiCall.startedAt);
    return waited >= DIRECT_AFTER_MS ? link(aiCall, { lead: known[0]._id, by: 'number' }, call) : null;
  }

  const given = (call?.details ?? storedDetails(aiCall)).callbackPhone;
  if (!given) return null;
  const candidates = await candidatesFor(aiCall);
  const callers = await Lead.find({
    _id: { $in: candidates.map((item) => item.lead) },
    phoneHash: phoneHashFor(given),
  }).distinct('_id');
  const same = candidates.filter((item) => callers.some((id) => id.equals(item.lead)));
  if (same.length !== 1) return null;
  return link(aiCall, { lead: same[0].lead, ivrCall: same[0]._id, by: 'number_given' }, call);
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
  if (!matched) return null;
  if (ivrCall) {
    // MyOperator may not have said that the AI answered: someone still has to call them back.
    const answered = await IvrCall.findOneAndUpdate({ _id: ivrCall }, { $set: { byAi: true } }).lean();
    await Lead.updateOne(
      { _id: lead, 'lastIvrCall.at': answered?.startedAt },
      { $set: { 'lastIvrCall.byAi': true } },
    );
  }
  await putOnLead(matched, call ?? storedDetails(matched));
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

async function putOnLead(aiCall, { name, city }) {
  const lead = await Lead.findById(aiCall.lead).select('name city assignedTo phoneHash lastIvrCall').lean();
  if (!lead) return;
  const answered = aiCall.result === RESULT.ANSWERED;
  const doNotCall = aiCall.doNotCall === true;
  // First: the rest can fail, this must not be lost.
  if (doNotCall) await stopCalling([lead.phoneHash, aiCall.callerHash], aiCall._id);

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

  await LeadActivity.create({
    lead: lead._id,
    type: LEAD_ACTIVITY_TYPES.AI_CALL,
    actor: null,
    data: {
      direction: aiCall.direction,
      result: aiCall.result,
      ...(aiCall.callbackRequested && { callback: true }),
      ...(doNotCall && { doNotCall: true }),
    },
    createdAt: aiCall.endedAt ?? aiCall.startedAt,
  });
  // A caller the AI answered was already announced when MyOperator reported the call.
  const news = doNotCall || (answered && (aiCall.callbackRequested || aiCall.direction === 'outgoing'));
  if (lead.assignedTo && news) {
    const who = set.name ?? lead.name;
    await notify([lead.assignedTo], {
      type: NOTIFICATION_TYPES.AI_CALL_RESULT,
      title: doNotCall
        ? `${who} asked not to be called again`
        : aiCall.callbackRequested
          ? `${who} needs a call back`
          : `The AI spoke to ${who}`,
      body: `${brandLabel(aiCall.brand)} · see what they said on the lead`,
      lead: lead._id,
    });
  }
}
