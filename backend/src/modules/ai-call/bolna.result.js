/** Reads a Bolna execution (https://www.bolna.ai/docs/post-call/execution-payload) into our terms. */
import { config } from '#config/env.js';
import { normalizePhone } from '#utils/phone.js';
import { AI_CALL_RESULTS as RESULT } from './ai-call.model.js';

const FINAL = new Set([
  'completed',
  'no-answer',
  'busy',
  'failed',
  'canceled',
  'stopped',
  'error',
  'balance-low',
]);
const LIMITS = { summary: 2000, transcript: 30_000, answers: 20, label: 80, value: 300 };

const text = (value, max) => (typeof value === 'string' ? value.trim().slice(0, max) : '');
const meaningful = (value) =>
  /^(null|none|n\/?a|-|unknown|not (mentioned|provided|given))?\.?$/i.test(value) ? '' : value;

/** Bolna leaves the time zone off some times; they are UTC. */
function date(value) {
  if (typeof value !== 'string' || !value) return null;
  const parsed = new Date(/(z|[+-]\d{2}:?\d{2})$/i.test(value) ? value : `${value}Z`);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/**
 * Staff see customers' numbers masked, so long numbers said on the call are hidden in what the CRM
 * shows. PIN codes, sizes and prices stay.
 */
export const hideNumbers = (value) =>
  String(value ?? '').replace(/\+?\d(?:[\s().-]*\d){7,}/g, '[number hidden]');

/**
 * Every question with a result, in the agent's own words: [{ key, label, value, choice }]. An empty
 * value means it was asked and there was nothing to say.
 */
function answersFrom(extracted) {
  const answers = [];
  for (const group of Object.values(extracted && typeof extracted === 'object' ? extracted : {})) {
    for (const [name, item] of Object.entries(group && typeof group === 'object' ? group : {})) {
      if (!item || typeof item !== 'object' || item.status === 'skipped') continue;
      const choice = meaningful(text(item.objective, LIMITS.value));
      const value = meaningful(text(item.subjective, LIMITS.value)) || choice;
      const key = name.toLowerCase().replace(/[^a-z]/g, '');
      answers.push({ key, label: name.trim().slice(0, LIMITS.label), value, choice });
    }
  }
  return answers;
}

// Shown in their own place, not among the answers.
const SUMMARY_KEYS = ['callsummary', 'conversationsummary'];
const CALLBACK_NUMBER_KEYS = ['callbackphonenumber', 'callbacknumber'];

const DO_NOT_CALL_KEYS = ['donotcall', 'donotcallrequest', 'donotcallrequested', 'donotcontact', 'dnc'];

const isYes = (answer) => /^(yes|true|haan|ha)\b/i.test(answer?.choice || answer?.value || '');

const JUST_NO = /^(no|nope|false|nahi|nahin|not (asked|requested|applicable))\W*$/i;
const DID_NOT_ASK =
  /\b(did not|didn['’]?t|has not|never) (ask|request|say|said|mention)|^no (such )?(request|mention)/i;
const NO_AND_MORE = /^(no|false)\s*[,.;:–-]/i;
const STOP = /\b(don['’]?t|do not|not to|stop|never|no more)\b/i;
const isNo = (value) =>
  JUST_NO.test(value) || DID_NOT_ASK.test(value) || (NO_AND_MORE.test(value) && !STOP.test(value));

/**
 * Did the customer ask not to be called? true / false, or null if the agent didn't report it. Only
 * a clear no counts as no: a wrongly blocked number costs one AI call, a missed request rings
 * someone who said stop. The chosen answer and the free text are both read, and either can say yes.
 */
function askedNotToBeCalled(answers) {
  if (!answers.length) return null;
  const said = answers.flatMap((answer) => [answer.choice, answer.value]).filter(Boolean);
  return said.some((value) => !isNo(value));
}

/** Which brand an agent of ours belongs to, or null. */
export function brandForAgent(agentId) {
  const id = String(agentId ?? '').toLowerCase();
  if (!id) return null;
  for (const [brand, agent] of config.bolna.agents) {
    if (agent.incomingAgentId === id || agent.outgoingAgentId === id) return brand;
  }
  return null;
}

function resultOf(execution, { duration, spoke }) {
  if (execution.answered_by_voice_mail || execution.termination_reason === 'voicemail_reached') {
    return RESULT.NOT_ANSWERED;
  }
  // "completed" only says the line is closed: someone has to have spoken.
  if (duration > 0 && spoke) return RESULT.ANSWERED;
  if (execution.status === 'busy') return RESULT.BUSY;
  if (['failed', 'error', 'balance-low', 'canceled', 'stopped'].includes(execution.status)) {
    return RESULT.FAILED;
  }
  return RESULT.NOT_ANSWERED;
}

export function parseExecution(execution) {
  const telephony = execution.telephony_data ?? {};
  const transcript = text(execution.transcript, LIMITS.transcript);
  const duration = Number.isFinite(execution.conversation_duration)
    ? Math.max(0, execution.conversation_duration)
    : 0;
  const answers = answersFrom(execution.extracted_data);
  const named = (...keys) => answers.find((answer) => answer.value && keys.includes(answer.key));
  const shownApart = new Set([...SUMMARY_KEYS, ...CALLBACK_NUMBER_KEYS]);
  const final = FINAL.has(execution.status);
  const startedAt = date(execution.initiated_at) ?? date(execution.created_at) ?? new Date();
  const recordingUrl = text(telephony.recording_url, 1000);
  return {
    executionId: String(execution.id),
    agentId: text(execution.agent_id, 64).toLowerCase(),
    brand: brandForAgent(execution.agent_id),
    incoming: telephony.call_type === 'inbound',
    reference: text(execution.context_details?.recipient_data?.crm_ref, 64) || null,
    callerPhone: normalizePhone(text(execution.user_number, 32)),
    final,
    result: final ? resultOf(execution, { duration, spoke: /^user:\s*\S/im.test(transcript) }) : null,
    endReason: text(execution.termination_reason, 120) || text(execution.status, 120) || null,
    startedAt,
    endedAt: final ? new Date(startedAt.getTime() + (telephony.duration || duration || 0) * 1000) : null,
    duration,
    costCents: Number.isFinite(execution.total_cost) ? Math.max(0, execution.total_cost) : null,
    details: {
      summary: text(execution.summary, LIMITS.summary) || (named(...SUMMARY_KEYS)?.value ?? ''),
      // The number they asked to be called back on. They may also have been misheard.
      callbackPhone: normalizePhone(named(...CALLBACK_NUMBER_KEYS)?.value ?? '') || null,
      answers: answers
        .filter(({ key, value }) => value && !shownApart.has(key))
        .slice(0, LIMITS.answers)
        .map(({ label, value }) => ({ label, value })),
      recordingUrl: recordingUrl.startsWith('https://') ? recordingUrl : null,
    },
    transcript,
    // What the CRM acts on. The question names are set in the agent (docs/ai-calls.md).
    callbackRequested: isYes(named('followuprequired', 'callback', 'callbackneeded', 'callbackrequested')),
    doNotCall: askedNotToBeCalled(answers.filter(({ key }) => DO_NOT_CALL_KEYS.includes(key))),
    name: named('customername', 'name')?.value ?? null,
    city: named('city')?.value ?? null,
  };
}
