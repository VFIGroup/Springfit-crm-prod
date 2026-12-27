/**
 * Consent wording and consent settings, per brand.
 *
 * Wording is what a person agrees to, per channel (WhatsApp request, website checkbox, Meta lead
 * form checkbox). It must be explicit: name the brand, say WhatsApp, and say how to stop. It is
 * never edited: saving new words makes a new version and retires the old one, so every opt-in
 * points at the exact version the person saw. Settings say whether staff may send WhatsApp consent
 * requests, and whether the CRM may send them by itself (off unless someone turns it on).
 */
import { LEAD_BRANDS } from '#constants/leads.js';
import { AUDIT_ACTIONS } from '#modules/audit/audit-log.model.js';
import { recordAudit } from '#modules/audit/audit.service.js';
import { User } from '#modules/user/user.model.js';
import { ApiError } from '#utils/api-error.js';
import { AUDIENCE_LIMITS as LIMITS, CONSENT_CHANNELS } from './audience.constants.js';
import { AudienceConsentSettings, AudienceConsentWording, WORDING_STATUSES } from './consent.model.js';
import { isOptOutText } from './opt-out.keywords.js';

const idOf = (value) => (value ? String(value._id ?? value) : null);
const DUPLICATE_KEY = 11000;

export const brandLabel = (key) => LEAD_BRANDS.find((brand) => brand.key === key)?.label ?? key;

/** Words that show the text names the brand: its key ("simmons") or its full label. */
function namesBrand(text, brand) {
  const lower = text.toLowerCase();
  return lower.includes(brand.toLowerCase()) || lower.includes(brandLabel(brand).toLowerCase());
}

/**
 * Problems with proposed wording, as [{ field, message }] (empty when it may be saved).
 * Exported for the tests and the imports (an imported opt-in's words get the same basic check).
 */
export function wordingProblems({ brand, channel, text, yesLabel, noLabel, checkboxKey }) {
  const problems = [];
  const words = String(text ?? '').trim();
  if (words.length < 30)
    problems.push({ field: 'text', message: 'Write the full sentence the person agrees to' });
  if (words.length > LIMITS.wordingText)
    problems.push({ field: 'text', message: `At most ${LIMITS.wordingText} characters` });
  if (!/whatsapp/i.test(words))
    problems.push({ field: 'text', message: 'Say that the messages come on WhatsApp' });
  if (!namesBrand(words, brand))
    problems.push({ field: 'text', message: `Name the brand (${brandLabel(brand)})` });
  if (!/\b(stop|unsubscribe|opt[\s-]?out)\b/i.test(words))
    problems.push({ field: 'text', message: 'Say how to stop (for example “Reply STOP anytime”)' });
  if (channel === 'whatsapp_button') {
    const yes = String(yesLabel ?? '').trim();
    const no = String(noLabel ?? '').trim();
    for (const [field, label] of [
      ['yesLabel', yes],
      ['noLabel', no],
    ]) {
      if (!label) problems.push({ field, message: 'Required' });
      else if (label.length > LIMITS.wordingButton)
        problems.push({ field, message: `At most ${LIMITS.wordingButton} characters (WhatsApp’s limit)` });
      else if (isOptOutText(label))
        problems.push({ field, message: 'A button can’t say “stop”: that opts people out' });
    }
    if (yes && no && yes.toLowerCase() === no.toLowerCase())
      problems.push({ field: 'noLabel', message: 'The two buttons need different words' });
  }
  if (channel === 'meta_lead_form' && !String(checkboxKey ?? '').trim())
    problems.push({ field: 'checkboxKey', message: 'Give the checkbox key of the form’s consent box' });
  return problems;
}

function toWordingDTO(doc, names = new Map()) {
  return {
    id: idOf(doc),
    brand: doc.brand,
    channel: doc.channel,
    version: doc.version,
    text: doc.text,
    yesLabel: doc.yesLabel ?? null,
    noLabel: doc.noLabel ?? null,
    checkboxKey: doc.checkboxKey ?? null,
    formIds: doc.formIds ?? [],
    status: doc.status,
    note: doc.note ?? null,
    createdBy: names.get(String(doc.createdBy)) ?? null,
    createdAt: doc.createdAt,
    retiredAt: doc.retiredAt ?? null,
    retiredBy: doc.retiredBy ? (names.get(String(doc.retiredBy)) ?? null) : null,
  };
}

async function namesFor(docs) {
  const ids = docs.flatMap((doc) => [doc.createdBy, doc.retiredBy]).filter(Boolean);
  const people = await User.find({ _id: { $in: ids } })
    .select('name')
    .lean();
  return new Map(people.map((person) => [String(person._id), person.name]));
}

/** Every version for one brand (or all brands), grouped by channel; the active one first. */
export async function listWordings({ brand } = {}) {
  const docs = await AudienceConsentWording.find(brand ? { brand } : {})
    .sort({ brand: 1, channel: 1, version: -1 })
    .lean();
  const names = await namesFor(docs);
  return { wordings: docs.map((doc) => toWordingDTO(doc, names)) };
}

/** The wording a channel uses now, or null. */
export function activeWording(brand, channel) {
  return AudienceConsentWording.findOne({ brand, channel, status: WORDING_STATUSES.ACTIVE }).lean();
}

/** One version of a channel's wording (retired ones too: a form may still show it), or null. */
export function wordingVersion(brand, channel, version) {
  return AudienceConsentWording.findOne({ brand, channel, version: Number(version) }).lean();
}

/** Saves new wording as the next version and retires the one before. */
export async function createWording(actor, body, requestInfo) {
  const { brand, channel } = body;
  const problems = wordingProblems(body);
  if (problems.length) {
    throw ApiError.badRequest('This wording isn’t explicit enough yet', {
      code: 'CONSENT_WORDING_INVALID',
      details: problems,
    });
  }
  const latest = await AudienceConsentWording.findOne({ brand, channel }).sort({ version: -1 }).lean();
  const version = (latest?.version ?? 0) + 1;
  if (version > LIMITS.wordingVersionsPerChannel) {
    throw ApiError.conflict('Too many versions for this channel', { code: 'CONSENT_WORDING_LIMIT' });
  }
  const now = new Date();
  // The old version first (one active per channel), then the new one.
  await AudienceConsentWording.updateMany(
    { brand, channel, status: WORDING_STATUSES.ACTIVE },
    { $set: { status: WORDING_STATUSES.RETIRED, retiredAt: now, retiredBy: actor.id } },
  );
  let doc;
  try {
    doc = await AudienceConsentWording.create({
      brand,
      channel,
      version,
      text: body.text.trim(),
      yesLabel: channel === 'whatsapp_button' ? body.yesLabel.trim() : null,
      noLabel: channel === 'whatsapp_button' ? body.noLabel.trim() : null,
      checkboxKey: channel === 'meta_lead_form' ? body.checkboxKey.trim() : null,
      formIds: channel === 'meta_lead_form' ? [...new Set(body.formIds ?? [])] : [],
      note: body.note?.trim() || null,
      createdBy: actor.id,
    });
  } catch (error) {
    if (error.code === DUPLICATE_KEY) {
      throw ApiError.conflict('Someone saved wording for this channel at the same time. Try again.', {
        code: 'CONSENT_WORDING_CONFLICT',
      });
    }
    throw error;
  }
  await recordAudit({
    actor,
    action: AUDIT_ACTIONS.AUDIENCE_CONSENT_WORDING,
    target: { type: 'consent_wording', id: doc._id },
    changes: {
      brand,
      channel,
      version,
      retired: latest?.status === WORDING_STATUSES.ACTIVE ? latest.version : null,
    },
    requestInfo,
  });
  return { wording: toWordingDTO(doc.toObject(), new Map([[String(actor.id), actor.name]])) };
}

/** Stops using a version (collection on that channel stops until new wording is saved). */
export async function retireWording(actor, wordingId, requestInfo) {
  const doc = await AudienceConsentWording.findOneAndUpdate(
    { _id: wordingId, status: WORDING_STATUSES.ACTIVE },
    { $set: { status: WORDING_STATUSES.RETIRED, retiredAt: new Date(), retiredBy: actor.id } },
    { returnDocument: 'after' },
  ).lean();
  if (!doc) throw ApiError.notFound('No active wording with this id');
  await recordAudit({
    actor,
    action: AUDIT_ACTIONS.AUDIENCE_CONSENT_WORDING,
    target: { type: 'consent_wording', id: doc._id },
    changes: { brand: doc.brand, channel: doc.channel, version: doc.version, retired: doc.version },
    requestInfo,
  });
  return { wording: toWordingDTO(doc, await namesFor([doc])) };
}

// ---- Settings ---------------------------------------------------------------------------------

const DEFAULT_SETTINGS = Object.freeze({
  manualPrompts: true,
  autoPrompts: false,
  cooldownDays: LIMITS.promptCooldownDays,
});

function toSettingsDTO(brand, doc, active) {
  return {
    brand,
    manualPrompts: doc?.manualPrompts ?? DEFAULT_SETTINGS.manualPrompts,
    autoPrompts: doc?.autoPrompts ?? DEFAULT_SETTINGS.autoPrompts,
    cooldownDays: doc?.cooldownDays ?? DEFAULT_SETTINGS.cooldownDays,
    updatedAt: doc?.updatedAt ?? null,
    // Which channels can collect consent right now (they have active wording).
    channels: Object.fromEntries(CONSENT_CHANNELS.map((channel) => [channel.key, active.has(channel.key)])),
  };
}

/** One brand's settings (defaults when never saved). */
export async function consentSettings(brand) {
  const [doc, active] = await Promise.all([
    AudienceConsentSettings.findOne({ brand }).lean(),
    AudienceConsentWording.find({ brand, status: WORDING_STATUSES.ACTIVE }).select('channel').lean(),
  ]);
  return toSettingsDTO(brand, doc, new Set(active.map((item) => item.channel)));
}

export async function listConsentSettings() {
  const [docs, active] = await Promise.all([
    AudienceConsentSettings.find().lean(),
    AudienceConsentWording.find({ status: WORDING_STATUSES.ACTIVE }).select('brand channel').lean(),
  ]);
  const byBrand = new Map(docs.map((doc) => [doc.brand, doc]));
  return {
    settings: LEAD_BRANDS.map(({ key }) =>
      toSettingsDTO(
        key,
        byBrand.get(key),
        new Set(active.filter((item) => item.brand === key).map((item) => item.channel)),
      ),
    ),
  };
}

export async function updateConsentSettings(actor, brand, body, requestInfo) {
  if (body.autoPrompts === true && !(await activeWording(brand, 'whatsapp_button'))) {
    throw ApiError.conflict(
      `Save the WhatsApp consent request wording for ${brandLabel(brand)} before turning on automatic requests.`,
      { code: 'CONSENT_WORDING_MISSING' },
    );
  }
  const set = {};
  for (const key of ['manualPrompts', 'autoPrompts', 'cooldownDays']) {
    if (body[key] !== undefined) set[key] = body[key];
  }
  const before = await AudienceConsentSettings.findOne({ brand }).lean();
  await AudienceConsentSettings.updateOne(
    { brand },
    { $set: { ...set, updatedBy: actor.id } },
    { upsert: true },
  );
  await recordAudit({
    actor,
    action: AUDIT_ACTIONS.AUDIENCE_CONSENT_SETTINGS,
    changes: {
      brand,
      ...Object.fromEntries(
        Object.entries(set).map(([key, value]) => [
          key,
          { from: before?.[key] ?? DEFAULT_SETTINGS[key], to: value },
        ]),
      ),
    },
    requestInfo,
  });
  return { settings: await consentSettings(brand) };
}
