/**
 * Phone calls from MyOperator (the IVR on the brands' sales numbers).
 *
 * Each brand's MyOperator account has a Webhooks v2 webhook on the "Call Summary" event
 * (call.summary), sent to POST /api/v1/webhooks/myoperator with an `x-crm-key` header. The key
 * identifies the account, and so the brand (MYOPERATOR_WEBHOOK_KEYS).
 *
 * Every incoming call becomes a lead (answered, missed or voicemail), merged into the caller's
 * open lead for that brand if there is one. For brands set up for calling from the CRM
 * (MYOPERATOR_CALL_ACCOUNTS), outgoing calls (our people calling customers, from the CRM or the
 * MyOperator app) are kept on the customer's lead and never make a lead (ivr-dial.js,
 * docs/calls.md); for other brands they are ignored. Automated campaigns count only when they are a call placed from
 * the CRM; OTP calls are ignored. MyOperator retries for 24 hours until it gets a 2xx, and may
 * deliver an event twice: the call id makes the second one a no-op.
 */
import { timingSafeEqual } from 'node:crypto';
import { config } from '#config/env.js';
import { logger } from '#config/logger.js';
import { LEAD_SOURCES } from '#constants/leads.js';
import { recordOutgoingCall } from '#modules/ivr/ivr-dial.js';
import { afterIvrCall, callFromMyOperator } from '#modules/ivr/ivr.service.js';
import { ApiError } from '#utils/api-error.js';
import { decryptField, encryptField } from '#utils/field-encryption.js';
import { compactCampaign } from '../form-answers.js';
import { enqueueInboundLead, ingestInboundLead, InboundLeadError } from '../inbound-lead.service.js';

export const KEY_HEADER = 'x-crm-key';
const IGNORED_CATEGORIES = new Set(['obd', 'otp']);

/** The brand for a webhook key, or null. Compared in constant time. */
export function brandForKey(key) {
  if (typeof key !== 'string' || !key) return null;
  const given = Buffer.from(key);
  let brand = null;
  for (const [known, knownBrand] of config.myOperator.keyBrands) {
    const expected = Buffer.from(known);
    if (expected.length === given.length && timingSafeEqual(expected, given)) brand = knownBrand;
  }
  return brand;
}

const text = (value, max = 200) =>
  typeof value === 'string' || typeof value === 'number' ? String(value).trim().slice(0, max) : undefined;

/** MyOperator's recording file name ("<hex>-v2.mp3"), or undefined. A bare name, never a path. */
const recordingFile = (value) =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,254}$/.test(value.trim())
    ? value.trim()
    : undefined;

/**
 * The agent who answered (the first agent leg that was answered), the department, and every
 * agent the IVR rang, with how each attempt ended.
 */
function whoAnswered(legs) {
  const agentLegs = (Array.isArray(legs) ? legs : []).filter((leg) => leg?.type === 'agent');
  const answered = agentLegs.find((leg) => leg.result === 'answered' || leg.dial_status === 'ANSWER');
  const department = [answered, ...agentLegs, ...(Array.isArray(legs) ? legs : [])].find(
    (leg) => leg?.department?.name,
  )?.department?.name;
  const agentsTried = agentLegs
    .map((leg) => ({ name: text(leg.agent?.name, 100), result: text(leg.result ?? leg.dial_status, 40) }))
    .filter((attempt) => attempt.name)
    .slice(0, 20);
  // Who answered, so the CRM can give the lead to them (matched by email/phone, or linked by hand).
  const who = answered?.agent;
  const agentInfo = who
    ? {
        uuid: text(who.uuid ?? who.id, 64),
        email: text(who.email, 254)?.toLowerCase(),
        contact: text(who.contact ?? who.contact_number, 32),
      }
    : undefined;
  return { agent: text(who?.name), agentInfo, department: text(department), agentsTried };
}

/**
 * Checks and queues one webhook delivery. Returns what happened; throws 401 for a wrong key.
 * Never logs phone numbers.
 *
 * @returns {Promise<{ queued: boolean, ignored?: string, outgoing?: boolean }>}
 */
export async function recordMyOperatorEvent(body, headers, log = logger) {
  const brand = brandForKey(headers[KEY_HEADER]);
  if (!brand) {
    log.warn('MyOperator webhook refused: the x-crm-key header does not match MYOPERATOR_WEBHOOK_KEYS');
    throw ApiError.unauthorized('Invalid webhook key', { code: 'INVALID_WEBHOOK_KEY' });
  }

  const event = body && typeof body === 'object' ? body : {};
  const call = event.payload && typeof event.payload === 'object' ? event.payload : {};
  const direction = call.direction ?? event.direction;
  const category = call.category;
  let ignored;
  if (event.event_type !== 'call.summary') ignored = `event ${text(event.event_type, 40) ?? 'unknown'}`;
  else if (
    config.myOperator.callAccounts.has(brand) &&
    category !== 'otp' &&
    (direction === 'outgoing' || category === 'obd')
  ) {
    // A call to a customer: completes the call placed from the CRM, or is kept on their lead. Only
    // for brands set up for calling from the CRM; for the others outgoing calls are ignored below.
    const result = await recordOutgoingCall(brand, event, { log, campaign: category === 'obd' });
    log.info({ brand, ...result }, 'MyOperator outgoing call');
    return { queued: false, outgoing: true, ...result };
  } else if (direction !== 'incoming') ignored = `direction ${text(direction, 20) ?? 'unknown'}`;
  else if (IGNORED_CATEGORIES.has(category)) ignored = `category ${category}`;
  const callerNumber = text(call.customer_number ?? event.customer_identifier, 32);
  if (!ignored && !callerNumber) ignored = 'no caller number';
  const callId = text(call.id ?? event.session_id, 100);
  if (!ignored && !callId) ignored = 'no call id';
  if (ignored) {
    log.info({ brand, ignored, companyId: text(event.company_id, 40) }, 'MyOperator event ignored');
    return { queued: false, ignored };
  }

  const { agent, agentInfo, department, agentsTried } = whoAnswered(call.legs);
  const data = {
    callerNumber,
    status: text(call.status, 20),
    category: text(category, 20),
    startedAt: text(call.started_at, 40),
    endedAt: text(call.ended_at, 40),
    duration: Number.isFinite(call.duration) ? call.duration : undefined,
    location: text(call.location, 100),
    calledNumber: text(call.did ?? event.system_identifier, 32),
    agent,
    agentInfo,
    agentsTried,
    department,
    recordingFile: recordingFile(call.recording_filename),
    notes: (Array.isArray(call.comments) ? call.comments : [])
      .map((comment) => text(comment?.content, 500))
      .filter(Boolean)
      .slice(0, 5),
  };
  const queued = await enqueueInboundLead({
    source: LEAD_SOURCES.IVR,
    externalId: `myoperator:${callId}`,
    payload: { brand, provider: 'myoperator', status: data.status, companyId: text(event.company_id, 40) },
    dataEnc: encryptField(JSON.stringify(data)),
  });
  // The steps the call went through, without names or numbers: shows where callers hang up, and how
  // MyOperator reports a call the AI answered (docs/ai-calls.md).
  const steps = (Array.isArray(call.legs) ? call.legs : [])
    .slice(0, 12)
    .map((leg) => [text(leg?.type, 20), text(leg?.result ?? leg?.dial_status, 20)].filter(Boolean).join(':'));
  log.info({ queued, brand, status: data.status, steps }, 'MyOperator call received');
  return { queued };
}

const STATUS_LABELS = { bridged: 'Answered', missed: 'Missed call', voicemail: 'Voicemail' };

function formatDuration(seconds) {
  if (!Number.isFinite(seconds) || seconds <= 0) return undefined;
  const minutes = Math.floor(seconds / 60);
  return minutes ? `${minutes} min ${seconds % 60} s` : `${seconds} s`;
}

/** Turns a queued call into ingestLead() input. */
export function mapMyOperatorCall(data, { brand, sourceRef }) {
  const status = STATUS_LABELS[data.status] ?? data.status;
  const receivedAt =
    data.startedAt && !Number.isNaN(Date.parse(data.startedAt)) ? new Date(data.startedAt) : undefined;
  const answers = [
    ['Call', status],
    ['Call time', receivedAt?.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })],
    ['Talk time', formatDuration(data.duration)],
    ['Answered by', data.agent],
    ['Department', data.department],
    ['Number called', data.calledNumber],
    ['Caller location', data.location],
    ...(data.notes ?? []).map((note) => ['Call note', note]),
  ]
    .filter(([, answer]) => answer)
    .map(([question, answer]) => ({ question, answer: String(answer).slice(0, 500) }));

  return {
    name: 'Phone caller',
    phone: data.callerNumber,
    brand,
    source: LEAD_SOURCES.IVR,
    sourceRef,
    receivedAt,
    formAnswers: answers,
    campaign: compactCampaign({
      name: data.department,
      formName: status === 'Answered' ? 'Phone call' : status,
    }),
  };
}

/** Adds one queued call to the CRM. See inbound-lead.worker.js for the contract. */
export async function processMyOperatorCall(item) {
  const { brand } = item.payload ?? {};
  if (!brand) throw new InboundLeadError('BRAND_NOT_MAPPED', 'No brand on this call.', { retryable: false });
  if (!item.dataEnc)
    throw new InboundLeadError('NO_DATA', "The call's details are missing.", { retryable: false });
  const data = JSON.parse(decryptField(item.dataEnc));
  const result = await ingestInboundLead(mapMyOperatorCall(data, { brand, sourceRef: item.externalId }));
  // The call's own record (call history) and the IVR desk's rotation. The lead is already safe:
  // a failure here is logged, never retried (retrying would add the call to the lead twice).
  try {
    await afterIvrCall(result, callFromMyOperator(data, item.externalId, item.payload?.companyId ?? null));
  } catch (error) {
    logger.error({ err: error, brand }, 'Could not record the IVR call on the desk');
  }
  return result;
}
