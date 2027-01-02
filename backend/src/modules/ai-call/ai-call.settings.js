/** AI call settings: one document, cached briefly (the worker reads it every 30 seconds). */
import { config } from '#config/env.js';
import { LEAD_BRAND_KEYS } from '#constants/leads.js';
import { AUDIT_ACTIONS } from '#modules/audit/audit-log.model.js';
import { recordAudit } from '#modules/audit/audit.service.js';
import { ApiError } from '#utils/api-error.js';
import { AiCallSettings } from './ai-call.model.js';

const CACHE_MS = 10_000;
const KEY = { key: 'default' };
export const AI_CALL_LIMITS = Object.freeze([
  'delayMinutes',
  'startHour',
  'endHour',
  'maxPerDay',
  'maxMinutesPerMonth',
]);
let cached = null;

export async function loadAiCallSettings({ fresh = false } = {}) {
  if (!fresh && cached && Date.now() - cached.at < CACHE_MS) return cached.value;
  const value = await AiCallSettings.findOneAndUpdate(
    KEY,
    { $setOnInsert: KEY },
    { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true, lean: true },
  );
  cached = { at: Date.now(), value };
  return value;
}

export function resetAiCallSettingsCache() {
  cached = null;
}

/** The brand's agent for placing calls, if it has one and a number to call from. Else null. */
export function callingAgent(brand) {
  const agent = config.bolna.agents.get(brand);
  return agent?.outgoingAgentId && agent.number ? agent : null;
}

/** A brand's switches, all off unless someone changed them. */
export function brandSwitches(settings, brand) {
  const saved = settings.brands instanceof Map ? settings.brands.get(brand) : settings.brands?.[brand];
  return {
    incoming: saved?.incoming ?? 'off',
    outgoing: Boolean(saved?.outgoing),
    outgoingSince: saved?.outgoingSince ?? null,
  };
}

export async function saveWallet(wallet) {
  await AiCallSettings.updateOne(KEY, { $set: { wallet } }, { upsert: true, setDefaultsOnInsert: true });
  resetAiCallSettingsCache();
}

/** body: { brands?: { [brand]: { incoming?, outgoing? } }, stopped?, ...limits } */
export async function updateAiCallSettings(actor, body, requestInfo) {
  const before = await loadAiCallSettings({ fresh: true });
  const set = {};
  const changes = {};
  for (const brand of LEAD_BRAND_KEYS) {
    const wanted = body.brands?.[brand];
    if (!wanted) continue;
    const now = brandSwitches(before, brand);
    const agent = config.bolna.agents.get(brand);
    const next = { ...now, ...wanted };
    if (next.incoming !== 'off' && next.incoming !== now.incoming && !agent?.number) {
      throw ApiError.badRequest('This brand has no AI agent with a Bolna number yet.', {
        code: 'AI_AGENT_MISSING',
      });
    }
    if (next.outgoing && !now.outgoing) {
      if (!callingAgent(brand)) {
        throw ApiError.badRequest('This brand has no AI agent with a Bolna number for placing calls yet.', {
          code: 'AI_AGENT_MISSING',
        });
      }
      // Without MyOperator's record of staff calls, the AI would ring people staff already spoke to.
      if (!config.myOperator.callAccounts.has(brand)) {
        throw ApiError.badRequest(
          'The CRM can’t see this brand’s staff calls yet, so the AI could call people who were already called. Set up calling from the CRM for it first.',
          { code: 'STAFF_CALLS_UNKNOWN' },
        );
      }
      next.outgoingSince = new Date();
    }
    for (const key of ['incoming', 'outgoing']) {
      if (next[key] !== now[key]) changes[`${brand}.${key}`] = { from: now[key], to: next[key] };
    }
    set[`brands.${brand}`] = next;
  }
  for (const key of [...AI_CALL_LIMITS, 'stopped']) {
    if (body[key] === undefined || body[key] === before[key]) continue;
    set[key] = body[key];
    changes[key] = { from: before[key], to: body[key] };
  }
  if ((set.startHour ?? before.startHour) >= (set.endHour ?? before.endHour)) {
    throw ApiError.badRequest('The calling hours must end after they start.', { code: 'INVALID_HOURS' });
  }
  if (Object.keys(changes).length === 0) return before;
  const after = await AiCallSettings.findOneAndUpdate(
    KEY,
    { $set: set },
    { returnDocument: 'after', lean: true },
  );
  resetAiCallSettingsCache();
  await recordAudit({
    actor,
    action: AUDIT_ACTIONS.AI_CALL_SETTINGS,
    target: { type: 'ai_call_settings', id: after._id },
    changes,
    requestInfo,
  });
  return after;
}
