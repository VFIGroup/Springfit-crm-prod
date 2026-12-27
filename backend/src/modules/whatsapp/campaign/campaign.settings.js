/**
 * Campaign settings: the business's own per-message rates (optional; they come before Meta's rate
 * card, see ../pricing/pricing.service.js, which is the only place that turns them into amounts),
 * throughput and the approval rule.
 */
import { recordAudit } from '#modules/audit/audit.service.js';
import { AUDIT_ACTIONS } from '#modules/audit/audit-log.model.js';
import { WhatsAppCampaignSettings } from './campaign.model.js';

const CACHE_MS = 30_000;
let cached = null;

export const RATE_CATEGORIES = Object.freeze(['MARKETING', 'UTILITY', 'AUTHENTICATION']);

export async function loadSettings({ fresh = false } = {}) {
  if (!fresh && cached && Date.now() - cached.at < CACHE_MS) return cached.value;
  const value =
    (await WhatsAppCampaignSettings.findOne({ key: 'default' }).lean()) ??
    (await WhatsAppCampaignSettings.findOneAndUpdate(
      { key: 'default' },
      { $setOnInsert: { key: 'default' } },
      { upsert: true, returnDocument: 'after', lean: true },
    ));
  cached = { at: Date.now(), value };
  return value;
}

/** For tests. */
export function resetSettingsCache() {
  cached = null;
}

export function settingsDTO(settings) {
  return {
    rates: Object.fromEntries(
      RATE_CATEGORIES.map((category) => {
        const rate = settings.rates?.[category] ?? {};
        return [
          category,
          {
            inr: Number.isFinite(rate.inr) ? rate.inr : null,
            note: rate.note ?? null,
            updatedAt: rate.updatedAt ?? null,
          },
        ];
      }),
    ),
    batchSize: settings.batchSize,
    messagesPerSecond: settings.messagesPerSecond,
    maxAttempts: settings.maxAttempts,
    failureStreakLimit: settings.failureStreakLimit,
    maxRecipients: settings.maxRecipients,
    separateApprover: settings.separateApprover,
    updatedAt: settings.updatedAt ?? null,
  };
}

const TUNABLE = ['batchSize', 'messagesPerSecond', 'maxAttempts', 'failureStreakLimit', 'maxRecipients'];

export async function updateSettings(actor, body, requestInfo) {
  const before = settingsDTO(await loadSettings({ fresh: true }));
  const set = { updatedBy: actor.id };
  for (const key of TUNABLE) if (body[key] !== undefined) set[key] = body[key];
  if (body.separateApprover !== undefined) set.separateApprover = body.separateApprover;
  for (const category of RATE_CATEGORIES) {
    const rate = body.rates?.[category];
    if (!rate) continue;
    // Saving the form without touching a rate must not make it look checked today.
    const kept = before.rates[category];
    if ((rate.inr ?? null) === kept.inr && (rate.note?.trim() || null) === kept.note) continue;
    set[`rates.${category}`] = {
      inr: rate.inr ?? null,
      note: rate.note?.trim() || null,
      updatedAt: new Date(),
      updatedBy: actor.id,
    };
  }
  const saved = await WhatsAppCampaignSettings.findOneAndUpdate(
    { key: 'default' },
    { $set: set },
    { upsert: true, returnDocument: 'after', lean: true },
  );
  cached = null;
  const after = settingsDTO(saved);
  await recordAudit({
    actor,
    action: AUDIT_ACTIONS.WHATSAPP_CAMPAIGN_SETTINGS,
    target: { type: 'WhatsAppCampaignSettings', id: saved._id },
    changes: { before: { ...before, updatedAt: undefined }, after: { ...after, updatedAt: undefined } },
    requestInfo,
  });
  return after;
}
