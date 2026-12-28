/**
 * Consent ticked on a lead form: the brand's website forms and Meta lead ads. Called after the
 * lead itself is saved; a problem here never loses the lead (it is logged instead).
 *
 * Consent belongs to the phone number the person typed in the form. The lead may carry another main
 * number (two leads of one person merged), so the number is never taken from the lead.
 *
 * Website: the form sends, next to its fields, `consent: { whatsapp: true, text: "…" }` with the words
 * next to the box (an unticked box sends `whatsapp: false` or nothing). They must be the exact words
 * of one of the brand's website wordings in the CRM. A form may send the wording's `version` as well,
 * or instead; the text, when sent, must then be that version's.
 *
 * Meta: an Instant Form's optional custom checkbox comes back as
 * `custom_disclaimer_responses: [{ checkbox_key, is_checked }]`. A ticked box whose key matches the
 * brand's Meta wording (for that form, or any form when none are listed) is an opt-in, with the
 * version that was active when the person submitted.
 *
 * Unticked, unknown, or not matching: no consent. Never re-subscribes someone who opted out.
 */
import { logger } from '#config/logger.js';
import { normalizePhone } from '#utils/phone.js';
import { AudienceConsentWording } from './consent.model.js';
import { recordOptIn } from './consent.service.js';
import { wordingVersion } from './consent-wording.service.js';

const sameWords = (a, b) =>
  String(a ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase() ===
  String(b ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();

const ticked = (value) =>
  value === true || value === 1 || ['1', 'true', 'yes', 'on'].includes(String(value).toLowerCase());

/** The brand's website wording a form showed: by version, or by its exact words (the newest match). */
async function websiteWordingFor(brand, version, text) {
  if (version !== null) return wordingVersion(brand, 'website_form', version);
  const versions = await AudienceConsentWording.find({ brand, channel: 'website_form' })
    .sort({ version: -1 })
    .lean();
  return versions.find((wording) => sameWords(wording.text, text)) ?? null;
}

/**
 * @param {object} input
 * @param {string} input.brand
 * @param {string} input.phone       the phone number typed in the form
 * @param {object} [input.consent]   the submission's `consent` object
 * @param {string} input.reference   the submission's id
 * @param {Date}   [input.capturedAt]
 * @returns {Promise<{ outcome: string } | null>} null when there was no ticked box
 */
export async function captureWebsiteConsent({
  brand,
  phone,
  consent,
  reference,
  capturedAt = new Date(),
  page,
}) {
  if (!consent || !ticked(consent.whatsapp)) return null;
  const version = Number.isInteger(consent.version) && consent.version > 0 ? consent.version : null;
  if (version === null && !consent.text) {
    logger.warn({ brand }, 'Website consent ignored: the form sent neither the words nor their version');
    return { outcome: 'no_wording' };
  }
  const wording = await websiteWordingFor(brand, version, consent.text);
  if (!wording) {
    logger.warn({ brand, version }, 'Website consent ignored: the CRM has no such website wording');
    return { outcome: 'unknown_wording' };
  }
  if (consent.text && !sameWords(consent.text, wording.text)) {
    logger.warn({ brand, version }, 'Website consent ignored: the form showed different words');
    return { outcome: 'wording_mismatch' };
  }
  const e164 = normalizePhone(phone);
  if (!e164) return { outcome: 'no_phone' };
  const result = await recordOptIn({
    brand,
    e164,
    source: 'website_form',
    channel: 'website_form',
    wording,
    reference: `website:${reference}`,
    capturedAt,
    evidence: page
      ? `Ticked the WhatsApp box on ${String(page).slice(0, 200)}`
      : 'Ticked the WhatsApp box on a website form',
  });
  return { outcome: result.outcome };
}

/** The Meta wording a ticked checkbox stands for: same key, this form (or any), active then. */
async function metaWordingFor(brand, keys, formId, at) {
  const candidates = await AudienceConsentWording.find({
    brand,
    channel: 'meta_lead_form',
    checkboxKey: { $in: keys },
  })
    .sort({ version: -1 })
    .lean();
  return (
    candidates.find(
      (wording) =>
        (!wording.formIds?.length || wording.formIds.includes(String(formId ?? ''))) &&
        wording.createdAt <= at &&
        (!wording.retiredAt || wording.retiredAt > at),
    ) ?? null
  );
}

/**
 * @param {object} input
 * @param {string} input.brand
 * @param {string} input.phone      the phone number given in the lead form
 * @param {object} input.metaLead    GET /{leadgen_id} response (with custom_disclaimer_responses)
 * @param {Date}   [input.capturedAt] when the person submitted (the lead's created_time)
 */
export async function captureMetaConsent({ brand, phone, metaLead, capturedAt = new Date() }) {
  const keys = (metaLead?.custom_disclaimer_responses ?? [])
    .filter((response) => response?.checkbox_key && ticked(response.is_checked))
    .map((response) => String(response.checkbox_key).slice(0, 100));
  if (!keys.length) return null;
  const wording = await metaWordingFor(brand, keys, metaLead.form_id, capturedAt);
  if (!wording) {
    logger.warn(
      { brand, formId: metaLead.form_id },
      'Meta consent box ticked, but no matching wording in the CRM',
    );
    return { outcome: 'unknown_wording' };
  }
  const e164 = normalizePhone(phone);
  if (!e164) return { outcome: 'no_phone' };
  const result = await recordOptIn({
    brand,
    e164,
    source: 'meta_lead_form',
    channel: 'meta_lead_form',
    wording,
    reference: `meta-lead:${metaLead.id}`,
    capturedAt,
    evidence:
      `Ticked the consent box “${wording.checkboxKey}” on Meta lead form ${metaLead.form_id ?? ''}`.trim(),
  });
  return { outcome: result.outcome };
}

/** For the lead pipelines: never lets a consent problem fail the lead. */
export async function safely(label, fn) {
  try {
    return await fn();
  } catch (error) {
    logger.error({ err: error }, `${label}: consent not recorded`);
    return { outcome: 'error' };
  }
}
