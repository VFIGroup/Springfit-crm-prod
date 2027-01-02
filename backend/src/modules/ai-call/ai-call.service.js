/** AI calls for the screens: on a lead, and the AI calls page. See docs/ai-calls.md. */
import { config } from '#config/env.js';
import { LEAD_BRANDS } from '#constants/leads.js';
import { AUDIT_ACTIONS } from '#modules/audit/audit-log.model.js';
import { recordAudit } from '#modules/audit/audit.service.js';
import { startOfDayIST } from '#modules/distribution/office-hours.js';
import { IvrCall } from '#modules/ivr/ivr-call.model.js';
import { Lead } from '#modules/lead/lead.model.js';
import { findLeadInScope } from '#modules/lead/lead.access.js';
import { ApiError } from '#utils/api-error.js';
import { phoneHashFor } from '#utils/contact.js';
import { decryptField } from '#utils/field-encryption.js';
import { paginationMeta, skipFor } from '#utils/pagination.js';
import { maskE164 } from '#utils/phone.js';
import { callLead, IN_PROGRESS, leadBlocked, outgoingBlocked } from './ai-call.engine.js';
import { AI_CALL_RESULTS as RESULT, AI_CALL_STATES as STATE, AiCall } from './ai-call.model.js';
import { candidatesFor, link, storedDetails } from './ai-call.results.js';
import {
  AI_CALL_LIMITS,
  brandSwitches,
  callingAgent,
  loadAiCallSettings,
  updateAiCallSettings,
} from './ai-call.settings.js';
import { stopBolnaCall } from './bolna.client.js';
import { hideNumbers } from './bolna.result.js';

const DAY = 24 * 60 * 60 * 1000;
const WEEK = 7 * DAY;
const LOW_WALLET_USD = 5;
const idOf = (value) => (value ? String(value._id ?? value) : null);

/** A call as the lead's Calls list shows it. Long numbers said on the call are hidden. */
function toDTO(call, leadPhoneHash = null) {
  const { summary, answers = [], recordingUrl, callbackPhone } = storedDetails(call);
  return {
    id: idOf(call),
    ai: true,
    direction: call.direction,
    status: call.state === STATE.DONE ? call.result : call.state === STATE.PLANNED ? 'planned' : 'dialing',
    startedAt: call.startedAt,
    endedAt: call.endedAt ?? null,
    duration: call.duration ?? null,
    callbackRequested: Boolean(call.callbackRequested),
    doNotCall: call.doNotCall === true,
    // The number they asked to be called on. `same`: it is the lead's own.
    callbackNumber: callbackPhone
      ? {
          phone: maskE164(callbackPhone),
          same: leadPhoneHash ? phoneHashFor(callbackPhone) === leadPhoneHash : null,
        }
      : null,
    summary: hideNumbers(summary) || null,
    answers: answers.map(({ label, value }) => ({
      label,
      // "15000-20000" is a budget, not a phone number.
      value: /budget|price/i.test(label) && !/\d{7,}/.test(value) ? value : hideNumbers(value),
    })),
    hasTranscript: Boolean(call.transcriptEnc),
    hasRecording: Boolean(recordingUrl) && config.bolna.configured,
  };
}

/** A lead's AI calls, newest first (access checked by the caller). Dry-run entries stay out. */
export async function listAiCalls(leadId) {
  const [calls, lead] = await Promise.all([
    AiCall.find({ lead: leadId, state: { $ne: STATE.PLANNED } })
      .sort({ startedAt: -1 })
      .limit(50)
      .lean(),
    Lead.findById(leadId).select('phoneHash').lean(),
  ]);
  return calls.map((call) => ({ ...toDTO(call, lead?.phoneHash), ivrCallId: idOf(call.ivrCall) }));
}

/** How many AI calls a lead has that MyOperator's own list doesn't already show. */
export const countAiCalls = (leadId) =>
  AiCall.countDocuments({ lead: leadId, state: { $ne: STATE.PLANNED }, ivrCall: null });

/** Is the AI on the phone with this customer (or about to be)? */
export const aiIsCalling = (leadId) =>
  AiCall.exists({
    lead: leadId,
    direction: 'outgoing',
    state: { $in: IN_PROGRESS },
    startedAt: { $gte: new Date(Date.now() - 20 * 60 * 1000) },
  });

export async function getTranscript(actor, leadId, callId) {
  const lead = await findLeadInScope(actor, leadId);
  const call = await AiCall.findOne({ _id: callId, lead: lead._id }).select('transcriptEnc').lean();
  if (!call?.transcriptEnc) throw ApiError.notFound('This call has no transcript.');
  const lines = decryptField(call.transcriptEnc)
    .split('\n')
    .map((line) => /^(assistant|user):\s*(.*)$/i.exec(line.trim()))
    .filter((match) => match?.[2])
    .map(([, speaker, said]) => ({
      speaker: speaker.toLowerCase() === 'user' ? 'customer' : 'ai',
      text: hideNumbers(said),
    }));
  return { lines };
}

/** Where a call's recording is, or null. Only for the server: the link never reaches the browser. */
export async function aiRecordingUrl(leadId, callId) {
  const call = await AiCall.findOne({ _id: callId, lead: leadId }).select('detailsEnc').lean();
  return call ? (storedDetails(call).recordingUrl ?? null) : undefined;
}

/** A manager asks the AI to call this lead now. Every rule but "staff already called" still holds. */
export async function placeAiCall(actor, leadId, requestInfo) {
  const lead = await findLeadInScope(actor, leadId);
  if (config.bolna.mode !== 'live') {
    throw ApiError.conflict('Calls by the AI aren’t switched on yet.', { code: 'AI_CALLING_OFF' });
  }
  if (!callingAgent(lead.brand)) {
    throw ApiError.conflict('This brand has no AI agent with a Bolna number for placing calls yet.', {
      code: 'AI_AGENT_MISSING',
    });
  }
  const now = new Date();
  const blocked =
    (await outgoingBlocked(await loadAiCallSettings({ fresh: true }), now)) ??
    (await leadBlocked(lead, now, { byHand: true }));
  if (blocked) throw ApiError.conflict(blocked, { code: 'AI_CALL_NOT_ALLOWED' });
  const call = await callLead(lead, { actor, now });
  if (!call) throw ApiError.conflict('The AI is already calling this person.', { code: 'CALL_IN_PROGRESS' });
  await recordAudit({
    actor,
    action: AUDIT_ACTIONS.AI_CALL_PLACE,
    target: { type: 'lead', id: lead._id },
    requestInfo,
  });
  if (call.result === RESULT.FAILED) {
    throw new ApiError(422, 'Bolna didn’t place the call. Check the agent, number and wallet in Bolna.', {
      code: 'CALL_REFUSED',
    });
  }
  return toDTO(call.toObject());
}

// ---------------------------------------------------------------------------------------------
// The AI calls page (ai_call.manage)
// ---------------------------------------------------------------------------------------------

export async function getOverview(now = new Date()) {
  const settings = await loadAiCallSettings({ fresh: true });
  const since = new Date(now - WEEK);
  const today = startOfDayIST(now);
  const [calls, ivr, notMatched] = await Promise.all([
    AiCall.aggregate([
      { $match: { startedAt: { $gte: since }, state: { $ne: STATE.PLANNED } } },
      {
        $group: {
          _id: { brand: '$brand', direction: '$direction' },
          week: { $sum: 1 },
          today: { $sum: { $cond: [{ $gte: ['$startedAt', today] }, 1, 0] } },
          spoke: { $sum: { $cond: [{ $eq: ['$result', RESULT.ANSWERED] }, 1, 0] } },
          callbacks: { $sum: { $cond: ['$callbackRequested', 1, 0] } },
          seconds: { $sum: '$duration' },
          cents: { $sum: '$costCents' },
        },
      },
    ]),
    // What MyOperator did with this week's calls: shows whether its forwarding matches the switch.
    IvrCall.aggregate([
      { $match: { startedAt: { $gte: since } } },
      {
        $group: {
          _id: '$brand',
          total: { $sum: 1 },
          byAi: { $sum: { $cond: ['$byAi', 1, 0] } },
          lastByAi: { $max: { $cond: ['$byAi', '$startedAt', null] } },
          byStaff: {
            $sum: { $cond: [{ $and: [{ $eq: ['$status', 'answered'] }, { $ne: ['$byAi', true] }] }, 1, 0] },
          },
        },
      },
    ]),
    AiCall.countDocuments({
      direction: 'incoming',
      state: STATE.DONE,
      lead: null,
      startedAt: { $gte: since },
    }),
  ]);
  const numbers = (brand, direction) => {
    const row = calls.find((item) => item._id.brand === brand && item._id.direction === direction);
    return {
      today: row?.today ?? 0,
      week: row?.week ?? 0,
      spoke: row?.spoke ?? 0,
      callbacks: row?.callbacks ?? 0,
      minutes: Math.round((row?.seconds ?? 0) / 60),
      usd: Math.round(row?.cents ?? 0) / 100,
    };
  };
  return {
    configured: config.bolna.configured,
    webhookReady: Boolean(config.bolna.webhookKey),
    mode: config.bolna.mode,
    wallet: settings.wallet ?? null,
    stopped: Boolean(settings.stopped),
    limits: Object.fromEntries(AI_CALL_LIMITS.map((key) => [key, settings[key]])),
    notMatched,
    brands: LEAD_BRANDS.map(({ key, label }) => {
      const agent = config.bolna.agents.get(key);
      const phone = ivr.find((item) => item._id === key);
      const { incoming, outgoing } = brandSwitches(settings, key);
      return {
        key,
        label,
        number: agent?.number ?? null,
        hasAgents: { incoming: Boolean(agent), outgoing: Boolean(agent?.outgoingAgentId) },
        canAnswer: Boolean(agent?.number),
        canCall: Boolean(callingAgent(key)),
        staffCallsKnown: config.myOperator.callAccounts.has(key),
        incoming,
        outgoing,
        answered: numbers(key, 'incoming'),
        placed: numbers(key, 'outgoing'),
        phone: {
          total: phone?.total ?? 0,
          byAi: phone?.byAi ?? 0,
          byStaff: phone?.byStaff ?? 0,
          lastByAi: phone?.lastByAi ?? null,
        },
      };
    }),
  };
}

export async function listCalls({ page, limit, brand, view }) {
  const filter = {
    ...(brand && { brand }),
    ...(view === 'planned' ? { state: STATE.PLANNED } : { state: { $ne: STATE.PLANNED } }),
    ...(view === 'not_matched' && { direction: 'incoming', state: STATE.DONE, lead: null }),
  };
  const [calls, total] = await Promise.all([
    AiCall.find(filter)
      .sort({ startedAt: -1 })
      .skip(skipFor({ page, limit }))
      .limit(limit)
      .populate('lead', 'name phoneMasked phoneHash')
      .lean(),
    AiCall.countDocuments(filter),
  ]);
  const rows = await Promise.all(
    calls.map(async (call) => ({
      ...toDTO(call, call.lead?.phoneHash),
      brand: call.brand,
      endReason: call.endReason ?? null,
      caller: call.callerMasked ?? null,
      lead: call.lead ? { id: idOf(call.lead), name: call.lead.name, phone: call.lead.phoneMasked } : null,
      ...(view === 'not_matched' && { candidates: await possibleCallers(call) }),
    })),
  );
  return { calls: rows, pagination: paginationMeta({ page, limit }, total) };
}

async function possibleCallers(call) {
  const calls = await candidatesFor(call);
  const named = await IvrCall.populate(calls, { path: 'lead', select: 'name phoneMasked' });
  return named
    .filter((item) => item.lead)
    .map((item) => ({
      ivrCallId: idOf(item),
      startedAt: item.startedAt,
      name: item.lead.name,
      phone: item.lead.phoneMasked,
    }));
}

/** Someone listened and says which MyOperator call this was. */
export async function matchByHand(callId, ivrCallId) {
  const call = await AiCall.findOne({ _id: callId, direction: 'incoming', state: STATE.DONE, lead: null });
  if (!call) throw ApiError.notFound('This call is already matched.');
  const chosen = (await candidatesFor(call)).find((item) => idOf(item) === String(ivrCallId));
  if (!chosen || !(await link(call, { lead: chosen.lead, ivrCall: chosen._id, by: 'hand' }))) {
    throw ApiError.conflict('That call was matched just now. Reload and try again.', {
      code: 'ALREADY_MATCHED',
    });
  }
}

/** Saves the switches. Stopping also takes calls still waiting at Bolna out of its queue. */
export async function saveSettings(actor, body, requestInfo) {
  await updateAiCallSettings(actor, body, requestInfo);
  if (body.stopped) {
    const waiting = await AiCall.find({ direction: 'outgoing', state: STATE.ACTIVE })
      .select('executionId')
      .lean();
    await Promise.all(waiting.map((call) => stopBolnaCall(call.executionId)));
  }
  return getOverview();
}

/** For the system monitor: what is wrong with AI calls right now. */
export async function aiCallProblems(now = new Date()) {
  if (!config.bolna.configured || config.bolna.agents.size === 0) return [];
  const day = { startedAt: { $gte: new Date(now - DAY) } };
  const [settings, noMoney, failed, unmatched, unsaid, stopUnknown] = await Promise.all([
    loadAiCallSettings(),
    AiCall.exists({ ...day, endReason: /balance/i }),
    AiCall.countDocuments({ ...day, result: RESULT.FAILED }),
    AiCall.countDocuments({
      startedAt: { $gte: new Date(now - DAY), $lte: new Date(now - 30 * 60 * 1000) },
      direction: 'incoming',
      state: STATE.DONE,
      lead: null,
    }),
    AiCall.countDocuments({ ...day, state: STATE.DONE, result: RESULT.ANSWERED, doNotCall: null }),
    AiCall.countDocuments({ state: STATE.DONE, lead: null, callerHash: null, doNotCall: true }),
  ]);
  const problems = [];
  const { wallet } = settings;
  if (noMoney || (Number.isFinite(wallet?.usd) && wallet.usd < LOW_WALLET_USD)) {
    problems.push({
      key: 'bolna-wallet',
      title: 'Bolna’s wallet is almost empty',
      detail: `${Number.isFinite(wallet?.usd) ? `$${wallet.usd.toFixed(2)} is left. ` : ''}The AI stops answering when it runs out. Add money in Bolna.`,
    });
  }
  if (wallet?.error) {
    problems.push({
      key: 'bolna-unreachable',
      title: 'The CRM can’t reach Bolna',
      detail: `${wallet.error}. AI calls may still be answered, but their results are late.`,
    });
  }
  if (unsaid > 0) {
    problems.push({
      key: 'bolna-do-not-call',
      title: `${unsaid} AI ${unsaid === 1 ? 'call' : 'calls'} came without a “Do Not Call” answer`,
      detail:
        'Check in Bolna that the agent has the “Do Not Call” question and that its extractions work. Until then the AI won’t call these people again.',
    });
  }
  if (stopUnknown > 0) {
    problems.push({
      key: 'bolna-do-not-call-unmatched',
      title: `${stopUnknown} ${stopUnknown === 1 ? 'person' : 'people'} asked not to be called, but the CRM doesn’t know who`,
      detail: 'Open AI calls → Not matched and choose who it was. The AI calls none of the possible callers.',
    });
  }
  if (failed >= 3) {
    problems.push({
      key: 'bolna-failures',
      title: `${failed} AI calls failed in the last 24 hours`,
      detail: 'Open the AI calls page for the reasons.',
    });
  }
  if (unmatched > 0) {
    problems.push({
      key: 'bolna-unmatched',
      title: `${unmatched} AI ${unmatched === 1 ? 'call' : 'calls'} couldn’t be matched to a customer`,
      detail: 'Open AI calls → Not matched, listen, and choose who it was.',
    });
  }
  return problems;
}
