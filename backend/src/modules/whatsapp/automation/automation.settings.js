/**
 * Automation settings: per-brand and per-trigger switches (all off to start), limits, and the
 * ConvertWay overlap list. One document; cached briefly (the engine reads it every tick).
 */
import { config } from '#config/env.js';
import { LEAD_BRANDS, LEAD_BRAND_KEYS } from '#constants/leads.js';
import { AUDIT_ACTIONS } from '#modules/audit/audit-log.model.js';
import { recordAudit } from '#modules/audit/audit.service.js';
import { ApiError } from '#utils/api-error.js';
import { WhatsAppAutomationSettings } from './automation.model.js';
import { TRIGGER_KEYS, triggerInfo } from './automation.triggers.js';

const CACHE_MS = 10_000;
export const DEFAULT_MAX_PER_DAY = 500;
let cached = null;
const person = (actor) => (actor ? { id: actor.id, name: actor.name } : null);

/** off | dry_run | live (WHATSAPP_AUTOMATIONS_MODE). */
export const serverMode = () => config.whatsapp.automations?.mode ?? 'off';

export async function loadAutomationSettings({ fresh = false } = {}) {
  if (!fresh && cached && Date.now() - cached.at < CACHE_MS) return cached.value;
  const value =
    (await WhatsAppAutomationSettings.findOne({ key: 'default' }).lean()) ??
    (await WhatsAppAutomationSettings.findOneAndUpdate(
      { key: 'default' },
      { $setOnInsert: { key: 'default' } },
      { upsert: true, returnDocument: 'after', lean: true },
    ));
  cached = { at: Date.now(), value };
  return value;
}

export function resetAutomationSettingsCache() {
  cached = null;
}

// A lean Map field comes back as a plain object.
const switchOf = (map, key) => (map instanceof Map ? map.get(key) : map?.[key]) ?? null;
export const brandEnabled = (settings, brand) => Boolean(switchOf(settings.brands, brand)?.enabled);
export const triggerEnabled = (settings, trigger) => Boolean(switchOf(settings.triggers, trigger)?.enabled);
export const convertwayCleared = (settings, brand, trigger) =>
  (settings.convertway ?? []).find((entry) => entry.brand === brand && entry.trigger === trigger) ?? null;

export function automationSettingsDTO(settings) {
  const switchDTO = (entry) => ({
    enabled: Boolean(entry?.enabled),
    note: entry?.note ?? null,
    by: entry?.by?.name ?? null,
    at: entry?.at ?? null,
  });
  return {
    serverMode: serverMode(),
    brands: Object.fromEntries(
      LEAD_BRAND_KEYS.map((brand) => [brand, switchDTO(switchOf(settings.brands, brand))]),
    ),
    triggers: Object.fromEntries(
      TRIGGER_KEYS.map((key) => [key, switchDTO(switchOf(settings.triggers, key))]),
    ),
    convertway: (settings.convertway ?? []).map((entry) => ({
      brand: entry.brand,
      trigger: entry.trigger,
      note: entry.note,
      by: entry.by?.name ?? null,
      at: entry.at,
    })),
    maxPerContactPerDay: settings.maxPerContactPerDay,
    maxPerContactPerWeek: settings.maxPerContactPerWeek,
    shoppingGapHours: settings.shoppingGapHours ?? 24,
    maxPerDay: settings.maxPerDay ?? DEFAULT_MAX_PER_DAY,
    messagesPerMinute: settings.messagesPerMinute,
    maxAttempts: settings.maxAttempts,
    freshnessHours: settings.freshnessHours,
    maxLateHours: settings.maxLateHours,
    separateApprover: settings.separateApprover,
    updatedBy: settings.updatedBy?.name ?? null,
    updatedAt: settings.updatedAt ?? null,
  };
}

const LIMITS = [
  'maxPerContactPerDay',
  'maxPerContactPerWeek',
  'shoppingGapHours',
  'maxPerDay',
  'messagesPerMinute',
  'maxAttempts',
  'freshnessHours',
  'maxLateHours',
  'separateApprover',
];

/**
 * Changes switches, limits or the ConvertWay list. body:
 *   { brands?: { [brand]: { enabled, note? } }, triggers?: { [trigger]: { enabled, note? } },
 *     convertway?: { add?: [{ brand, trigger, note }], remove?: [{ brand, trigger }] }, ...limits }
 */
export async function updateAutomationSettings(actor, body, requestInfo) {
  const before = await loadAutomationSettings({ fresh: true });
  const set = {};
  const changes = {};
  const now = new Date();
  for (const [brand, value] of Object.entries(body.brands ?? {})) {
    const enabled = Boolean(value.enabled);
    if (brandEnabled(before, brand) === enabled) continue;
    set[`brands.${brand}`] = { enabled, note: value.note ?? null, by: person(actor), at: now };
    changes[`brand.${brand}`] = { from: !enabled, to: enabled };
  }
  for (const [trigger, value] of Object.entries(body.triggers ?? {})) {
    const enabled = Boolean(value.enabled);
    if (enabled && triggerInfo(trigger)?.availability !== 'available') {
      throw ApiError.badRequest(
        `“${triggerInfo(trigger)?.label ?? trigger}” isn’t available yet, so it can’t be switched on.`,
        {
          code: 'AUTOMATION_TRIGGER_UNAVAILABLE',
        },
      );
    }
    if (triggerEnabled(before, trigger) === enabled) continue;
    set[`triggers.${trigger}`] = { enabled, note: value.note ?? null, by: person(actor), at: now };
    changes[`trigger.${trigger}`] = { from: !enabled, to: enabled };
  }
  let convertway = before.convertway ?? [];
  if (body.convertway) {
    const remove = body.convertway.remove ?? [];
    convertway = convertway.filter(
      (entry) => !remove.some((item) => item.brand === entry.brand && item.trigger === entry.trigger),
    );
    for (const item of body.convertway.add ?? []) {
      convertway = convertway.filter(
        (entry) => !(entry.brand === item.brand && entry.trigger === item.trigger),
      );
      convertway.push({
        brand: item.brand,
        trigger: item.trigger,
        note: item.note,
        by: person(actor),
        at: now,
      });
    }
    set.convertway = convertway;
    changes.convertway = {
      added: (body.convertway.add ?? []).map((item) => `${item.brand}:${item.trigger}`),
      removed: remove.map((item) => `${item.brand}:${item.trigger}`),
    };
  }
  for (const key of LIMITS) {
    if (body[key] === undefined || body[key] === before[key]) continue;
    set[key] = body[key];
    changes[key] = { from: before[key], to: body[key] };
  }
  if (Object.keys(set).length === 0) return automationSettingsDTO(before);
  set.updatedBy = person(actor);
  const after = await WhatsAppAutomationSettings.findOneAndUpdate(
    { key: 'default' },
    { $set: set },
    { returnDocument: 'after', lean: true },
  );
  resetAutomationSettingsCache();
  await recordAudit({
    actor,
    action: AUDIT_ACTIONS.WHATSAPP_AUTOMATION_SETTINGS,
    target: {
      type: 'whatsapp_automation_settings',
      id: String(after._id),
      label: 'WhatsApp automation settings',
    },
    changes,
    requestInfo,
  });
  return automationSettingsDTO(after);
}

export const brandLabel = (key) => LEAD_BRANDS.find((brand) => brand.key === key)?.label ?? key;
