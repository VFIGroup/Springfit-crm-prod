/**
 * What WhatsApp tells us about a person's marketing preference, handled the same way everywhere
 * (chats, campaigns, the webhook). Checked against Meta's documentation on 2026-12-26:
 * developers.facebook.com/documentation/business-messaging/whatsapp/support/error-codes and
 * …/webhooks/reference/user_preferences.
 *
 * Opt-outs (the person's own choice, for the brand whose number it is):
 *   - error 131050 "This recipient has chosen to stop receiving marketing messages on WhatsApp from
 *     your business". Meta: do not retry.
 *   - webhook field `user_preferences`, category `marketing_messages`, value `stop`.
 *
 * Not opt-outs (consent is untouched; they are delivery problems):
 *   - 131049 healthy-ecosystem limit (try again later), 130472 Meta's marketing experiment,
 *     131026 undeliverable, 130403 the business blocked the user, 131066 template quality/price.
 *
 * `user_preferences` value `resume` is NOT consent to the brand's marketing: it only says WhatsApp
 * will deliver again. It is kept in the history and changes nothing.
 */
import { optOutByPhone, recordPreferenceResumed } from './consent.service.js';

/** Error codes that mean "this person stopped marketing from this business". */
export const OPT_OUT_ERROR_CODES = Object.freeze(new Set([131050]));

/** Codes that look related but are not an opt-out (documented here so nobody adds them). */
export const NOT_OPT_OUT_ERROR_CODES = Object.freeze(new Set([131049, 130472, 131026, 130403, 131066]));

export const isOptOutError = (code) => OPT_OUT_ERROR_CODES.has(Number(code));

/**
 * WhatsApp refused a message because the person turned marketing off: opted out for the brand.
 * The same message seen twice (chat ticks and campaign tracking both get it) counts once.
 */
export function optOutFromRefusal({
  brand,
  phoneHash,
  code,
  waMessageId = null,
  ref = null,
  at = new Date(),
}) {
  if (!isOptOutError(code) || !brand || !phoneHash) return null;
  return optOutByPhone({
    brand,
    phoneHash,
    source: 'whatsapp_preference',
    evidence: `WhatsApp refused a message: the person turned marketing messages off (${code})`,
    waMessageId: waMessageId ? `pref.${waMessageId}`.slice(0, 256) : null,
    reference: waMessageId ? String(waMessageId).slice(0, 300) : null,
    ref,
    at,
  });
}

const timeOf = (seconds) => {
  const value = Number(seconds);
  return Number.isFinite(value) && value > 0 ? new Date(value * 1000) : new Date();
};

/**
 * One `user_preferences` entry for a brand's number: `stop` opts out, `resume` is only noted.
 * Returns 'opted_out' | 'noted' | 'ignored'.
 */
export async function applyUserPreference({ brand, e164, preference }) {
  if (!brand || !e164 || preference?.category !== 'marketing_messages') return 'ignored';
  const at = timeOf(preference.timestamp);
  const key = `userpref.${preference.wa_id ?? e164}.${preference.timestamp ?? at.getTime()}.${preference.value}`;
  if (preference.value === 'stop') {
    await optOutByPhone({
      brand,
      e164,
      source: 'whatsapp_preference',
      evidence: 'WhatsApp: the person stopped marketing messages from this business',
      waMessageId: key.slice(0, 256),
      at,
    });
    return 'opted_out';
  }
  if (preference.value === 'resume') {
    await recordPreferenceResumed({ brand, e164, key: key.slice(0, 256), at });
    return 'noted';
  }
  return 'ignored';
}
