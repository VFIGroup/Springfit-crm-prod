/**
 * Calling customers from the CRM through MyOperator ("click to call"). See docs/calls.md.
 *
 * Staff press Call on a lead. MyOperator rings their phone first, then the customer, who sees the
 * brand's number. The browser never gets the customer's number. When the call ends, MyOperator's
 * call summary webhook (direction "outgoing") fills in the result, talk time and recording.
 *
 * Outgoing calls are stored in OutboundCall, apart from IvrCall (calls INTO the IVR), so the IVR
 * desk, missed-call lists and lead call counts don't change.
 */
import { randomUUID } from 'node:crypto';
import { config } from '#config/env.js';
import { logger } from '#config/logger.js';
import { aiIsCalling } from '#modules/ai-call/ai-call.service.js';
import { AUDIT_ACTIONS } from '#modules/audit/audit-log.model.js';
import { recordAudit } from '#modules/audit/audit.service.js';
import { findLeadInScope } from '#modules/lead/lead.access.js';
import { Lead } from '#modules/lead/lead.model.js';
import { ApiError } from '#utils/api-error.js';
import { phoneHashFor } from '#utils/contact.js';
import { decryptField } from '#utils/field-encryption.js';
import { normalizePhone } from '#utils/phone.js';
import { IvrAgent } from './ivr-agent.model.js';
import { hasPlayableRecording } from './ivr-recording.js';
import { OUTBOUND_CALL_STATUSES as STATUS, OutboundCall } from './outbound-call.model.js';

const DIAL_TIMEOUT_MS = 15_000;
const MINUTE = 60 * 1000;
/** A call still "dialing" after this long is treated as over (its webhook never came). */
const DIALING_FOR_AT_MOST_MS = 15 * MINUTE;
/** A webhook without our reference matches a call we placed this close in time. */
const MATCH_WINDOW_MS = 15 * MINUTE;
export const CALL_LIMITS = Object.freeze({ perHour: 60 });

const text = (value, max = 200) =>
  typeof value === 'string' || typeof value === 'number' ? String(value).trim().slice(0, max) : undefined;

/** Brands whose MyOperator account is set up for calling from the CRM. */
export const callingBrands = () => [...config.myOperator.callAccounts.keys()];

const linkedAgents = (userId) => IvrAgent.find({ user: userId, uuid: { $type: 'string' } }).lean();

/**
 * How well a MyOperator agent fits a brand's account; 0 = it's another brand's user, which
 * MyOperator would refuse. The account is known from calls the agent answered; until then the brand
 * it was seen in decides, and an agent we know nothing about yet may try.
 */
function fitFor(agent, brand) {
  const accounts = config.myOperator.callAccounts.get(brand) ?? [];
  if (accounts.some((account) => agent.companyIds?.includes(account.companyId))) return 3;
  if (agent.companyIds?.length) return 0;
  if (agent.brands?.includes(brand)) return 2;
  return agent.brands?.length ? 0 : 1;
}

/** This person's MyOperator agent for the brand, or undefined. */
const agentFor = (agents, brand) =>
  agents.filter((agent) => fitFor(agent, brand) > 0).sort((a, b) => fitFor(b, brand) - fitFor(a, brand))[0];

/**
 * For the Call button: the brands set up for calling, and those this person can call for (they have
 * a MyOperator user in that brand's account). Elsewhere Call opens their phone's dialler.
 */
export async function callingStatus(actor) {
  const brands = callingBrands();
  if (!brands.length) return { brands, linked: false, callable: [] };
  const agents = await linkedAgents(actor.id);
  return {
    brands,
    linked: agents.length > 0,
    callable: brands.filter((brand) => agentFor(agents, brand)),
  };
}

/** The account to call through: the one the agent is in, else the brand's first. */
function accountFor(brand, agent) {
  const accounts = config.myOperator.callAccounts.get(brand) ?? [];
  return accounts.find((account) => agent.companyIds?.includes(account.companyId)) ?? accounts[0] ?? null;
}

export function toCallDTO(call) {
  const stale =
    call.status === STATUS.DIALING &&
    Date.now() - new Date(call.startedAt).getTime() > DIALING_FOR_AT_MOST_MS;
  return {
    id: String(call._id),
    direction: 'outgoing',
    status: stale ? STATUS.FAILED : call.status,
    ended: call.status !== STATUS.DIALING || stale,
    startedAt: call.startedAt,
    endedAt: call.endedAt ?? null,
    duration: call.duration ?? null,
    placedBy: call.placedBy?.name
      ? { id: String(call.placedBy._id), name: call.placedBy.name }
      : call.placedBy
        ? { id: String(call.placedBy), name: null }
        : null,
    agentName: call.agentName ?? null,
    via: call.via,
    error: stale ? 'No result came back from MyOperator.' : (call.error ?? null),
    hasRecording: hasPlayableRecording(call),
  };
}

/** What a refusal from MyOperator's OBD API says, or null if it accepted the call. */
function refusalFrom(status, body) {
  const said = String(body?.status ?? '').toLowerCase();
  if (status >= 200 && status < 300 && !/error|fail|reject/.test(said) && !(Number(body?.code) >= 400))
    return null;
  const message = text(body?.message ?? body?.error ?? body?.details, 200);
  return message || `MyOperator answered ${status}`;
}

/**
 * Asks MyOperator to ring our person, then the customer. Never retried: a lost answer can still
 * mean the phone is ringing. Returns { accepted: true } / { accepted: false, reason } /
 * { unconfirmed: true } (timeout or a server error: it may or may not ring).
 */
async function dial(account, { agentId, number, reference }) {
  let response;
  try {
    response = await fetch(config.myOperator.obdUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': account.apiKey,
        'secret-key': account.secret,
      },
      body: JSON.stringify({
        company_id: account.companyId,
        secret_token: account.secret,
        type: '1', // person to person: rings our person first (the campaign's "Dial first: Agent")
        user_id: agentId,
        number,
        public_ivr_id: account.publicIvrId,
        reference_id: reference,
      }),
      signal: AbortSignal.timeout(DIAL_TIMEOUT_MS),
    });
  } catch (error) {
    logger.warn({ err: error.name }, 'MyOperator click to call: no answer');
    return { unconfirmed: true };
  }
  const body = await response.json().catch(() => null);
  if (response.status >= 500 || response.status === 408) return { unconfirmed: true };
  const reason = refusalFrom(response.status, body);
  // Only the shape is logged (never numbers or keys), so the real fields can be checked.
  logger.info(
    { status: response.status, fields: body ? Object.keys(body) : null },
    'MyOperator click to call',
  );
  return reason ? { accepted: false, reason } : { accepted: true };
}

/** Press "Call" on a lead: rings the person's phone, then the customer. */
export async function placeCall(actor, leadId, requestInfo) {
  const lead = await findLeadInScope(actor, leadId);
  if (!config.myOperator.callAccounts.has(lead.brand)) {
    throw ApiError.conflict(
      'Calling from the CRM isn’t set up for this brand yet. Use “Call from my phone”.',
      {
        code: 'CALLING_NOT_SET_UP',
      },
    );
  }
  const agent = agentFor(await linkedAgents(actor.id), lead.brand);
  if (!agent) {
    throw ApiError.conflict(
      'You’re not linked to a MyOperator user for this brand, so the CRM can’t ring your phone. Ask an admin to link you on the IVR desk (Agents), or use “Call from my phone”.',
      { code: 'NOT_A_CALLER' },
    );
  }
  const now = Date.now();
  const ongoing = await OutboundCall.findOne({
    placedBy: actor.id,
    status: STATUS.DIALING,
    startedAt: { $gte: new Date(now - 3 * MINUTE) },
  }).lean();
  if (ongoing) {
    throw ApiError.conflict('You’re already on a call from the CRM. Finish it first.', {
      code: 'CALL_IN_PROGRESS',
    });
  }
  const lastHour = await OutboundCall.countDocuments({
    placedBy: actor.id,
    startedAt: { $gte: new Date(now - 60 * MINUTE) },
  });
  if (lastHour >= CALL_LIMITS.perHour) {
    throw ApiError.tooManyRequests(
      `At most ${CALL_LIMITS.perHour} calls an hour from the CRM. Please wait a little.`,
    );
  }

  if (await aiIsCalling(lead._id)) {
    throw ApiError.conflict('The AI is on the phone with this customer. Try again in a few minutes.', {
      code: 'AI_CALL_IN_PROGRESS',
    });
  }

  const account = accountFor(lead.brand, agent);
  const reference = randomUUID();
  const call = await OutboundCall.create({
    lead: lead._id,
    brand: lead.brand,
    placedBy: actor.id,
    agent: agent._id,
    agentName: agent.name,
    companyId: account.companyId,
    reference,
    startedAt: new Date(now),
  });
  const result = await dial(account, {
    agentId: agent.uuid,
    number: decryptField(lead.phoneEnc),
    reference,
  });
  if (result.accepted === false) {
    await OutboundCall.updateOne(
      { _id: call._id },
      { $set: { status: STATUS.FAILED, endedAt: new Date(), error: result.reason } },
    );
    throw new ApiError(422, `MyOperator didn’t place the call: ${result.reason}`, { code: 'CALL_REFUSED' });
  }
  await recordAudit({
    actor,
    action: AUDIT_ACTIONS.LEAD_CALL,
    target: { type: 'lead', id: lead._id },
    requestInfo,
  });
  return {
    call: toCallDTO(await OutboundCall.findById(call._id).lean()),
    unconfirmed: Boolean(result.unconfirmed),
  };
}

/** One call placed on this lead (for the caller's screen, polled until it ends). */
export async function getCall(actor, leadId, callId) {
  const lead = await findLeadInScope(actor, leadId);
  const call = await OutboundCall.findOne({ _id: callId, lead: lead._id })
    .populate('placedBy', 'name')
    .lean();
  if (!call) throw ApiError.notFound('Call not found');
  return toCallDTO(call);
}

/** A lead's outgoing calls, newest first (access checked by the caller). */
export async function listOutboundCalls(leadId) {
  const calls = await OutboundCall.find({ lead: leadId })
    .sort({ startedAt: -1 })
    .limit(200)
    .populate('placedBy', 'name')
    .lean();
  return calls.map(toCallDTO);
}

// ---------------------------------------------------------------------------------------------
// MyOperator's webhook for outgoing calls
// ---------------------------------------------------------------------------------------------

const REFERENCE_KEYS = ['reference_id', 'client_ref_id', 'ref_id', 'client_reference_id', 'reference'];

/** Our reference, wherever MyOperator puts it back. */
function referenceIn(event, call) {
  for (const source of [
    call,
    event,
    call.meta,
    event.meta,
    call.additional_parameters,
    event.additional_parameters,
  ]) {
    if (!source || typeof source !== 'object') continue;
    for (const key of REFERENCE_KEYS) {
      const value = text(source[key], 64);
      if (value) return value;
    }
  }
  return null;
}

/** How an outgoing call ended, from MyOperator's summary. */
export function outgoingStatus(call) {
  const legs = Array.isArray(call.legs) ? call.legs : [];
  const results = legs.map((leg) => `${leg?.result ?? ''} ${leg?.dial_status ?? ''}`.toLowerCase());
  const status = String(call.status ?? '').toLowerCase();
  if (status === 'bridged' || status === 'answered' || status === 'connected') return STATUS.ANSWERED;
  if ([status, ...results].some((value) => value.includes('busy'))) return STATUS.BUSY;
  const agentLegs = legs.filter((leg) => leg?.type === 'agent');
  // "connected" is our person on a call they started in the MyOperator app.
  const agentAnswered = agentLegs.some(
    (leg) => ['answered', 'connected'].includes(leg.result) || leg.dial_status === 'ANSWER',
  );
  if (agentLegs.length > 0 && !agentAnswered) return STATUS.AGENT_MISSED;
  return STATUS.NOT_ANSWERED;
}

/**
 * Seconds spent talking to the customer. The call's own duration also counts the ringing, so the
 * customer's leg is used when MyOperator sends it. A call the customer didn't take has none.
 */
export function talkSeconds(call, status) {
  if (status !== STATUS.ANSWERED) return 0;
  const legs = Array.isArray(call.legs) ? call.legs : [];
  const talked = legs.find((leg) => leg?.type === 'customer')?.talk_duration;
  if (Number.isFinite(talked)) return talked;
  return Number.isFinite(call.duration) ? call.duration : null;
}

function agentUuidIn(call) {
  const legs = Array.isArray(call.legs) ? call.legs : [];
  const leg = legs.find((item) => item?.type === 'agent' && item.agent);
  return { uuid: text(leg?.agent?.uuid ?? leg?.agent?.id, 64), name: text(leg?.agent?.name, 120) };
}

let shapesLogged = 0;

const validDate = (value) => (value && !Number.isNaN(Date.parse(value)) ? new Date(value) : null);
const recordingFileOf = (value) =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,254}$/.test(value.trim()) ? value.trim() : null;

/**
 * MyOperator's summary of an outgoing call: completes the call we placed (by our reference, else by
 * the person and the customer's number), or records a call made from the MyOperator app on the
 * customer's lead. Never creates a lead. Safe to run twice.
 *
 * @returns {Promise<{ matched?: boolean, created?: boolean, ignored?: string }>}
 */
export async function recordOutgoingCall(brand, event, { log = logger, campaign = false } = {}) {
  const call = event.payload && typeof event.payload === 'object' ? event.payload : {};
  const callId = text(call.id ?? event.session_id, 100);
  // The field names (never values) of the first few, to check MyOperator's format (docs/calls.md).
  if (shapesLogged < 20) {
    shapesLogged += 1;
    log.info(
      {
        brand,
        eventFields: Object.keys(event),
        callFields: Object.keys(call),
        status: text(call.status, 20),
      },
      'MyOperator outgoing call fields',
    );
  }
  if (!callId) return { ignored: 'no call id' };
  const externalId = `myoperator:${callId}`;
  if (await OutboundCall.exists({ callId: externalId })) return { matched: true }; // delivered twice

  const startedAt = validDate(call.started_at) ?? new Date();
  const status = outgoingStatus(call);
  const result = {
    callId: externalId,
    status,
    endedAt: validDate(call.ended_at) ?? new Date(),
    duration: talkSeconds(call, status),
    recordingFile: recordingFileOf(call.recording_filename),
  };

  const phone = normalizePhone(text(call.customer_number ?? event.customer_identifier, 32));
  const agentInfo = agentUuidIn(call);
  const agent = agentInfo.uuid ? await IvrAgent.findOne({ uuid: agentInfo.uuid }).lean() : null;

  // 1. Our reference came back.
  const reference = referenceIn(event, call);
  let placed = reference ? await OutboundCall.findOne({ reference }).lean() : null;
  if (placed && placed.status !== STATUS.DIALING && placed.callId) return { matched: true }; // already filled in
  // 2. Else: a call we placed to this number (for this person), around that time.
  let lead = null;
  if (!placed && phone) {
    lead = await Lead.findOne({ brand, phoneHash: phoneHashFor(phone) })
      .sort({ isOpen: -1, updatedAt: -1 })
      .lean();
    if (lead) {
      placed = await OutboundCall.findOne({
        lead: lead._id,
        status: STATUS.DIALING,
        ...(agent?.user ? { placedBy: agent.user } : {}),
        startedAt: {
          $gte: new Date(startedAt.getTime() - MATCH_WINDOW_MS),
          $lte: new Date(startedAt.getTime() + MATCH_WINDOW_MS),
        },
      })
        .sort({ startedAt: -1 })
        .lean();
    }
  }
  if (placed) {
    await OutboundCall.updateOne({ _id: placed._id }, { $set: result });
    return { matched: true };
  }
  // 3. A call made from the MyOperator app: kept on the customer's lead, if we have one.
  //    An automated campaign call that wasn't ours is left out.
  if (campaign) return { ignored: 'campaign call' };
  if (!lead) return { ignored: phone ? 'no lead for this number' : 'no customer number' };
  try {
    await OutboundCall.create({
      ...result,
      lead: lead._id,
      brand,
      via: 'myoperator_app',
      placedBy: agent?.user ?? null,
      agent: agent?._id ?? null,
      agentName: agent?.name ?? agentInfo.name ?? null,
      companyId: text(event.company_id, 40) ?? null,
      startedAt,
    });
  } catch (error) {
    if (error.code === 11000) return { matched: true };
    throw error;
  }
  return { created: true };
}
