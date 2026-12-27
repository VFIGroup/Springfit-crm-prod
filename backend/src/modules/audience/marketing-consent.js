/**
 * Marketing consent for other modules: the one door WhatsApp Automations (and anything else that
 * sends marketing on its own) uses to ask "may this brand send marketing to this number right now?"
 * and to report that WhatsApp refused a message because the person turned marketing off.
 * Contract: docs/whatsapp-audience.md → "Consent for automations".
 *
 * Same rule as campaigns (campaign-audience.service.js checkSendable) and staff marketing templates
 * (consent.service.js marketingBlock): allowed only when the person opted in to this brand with
 * accepted evidence (audience.query.js hasValidConsent), hasn't opted out since, and isn't on the
 * do-not-contact list. Nothing is cached: every call reads the contact again, so a STOP that arrived
 * a second ago wins over a reminder that was planned days ago.
 *
 * Not for replies or real transactional messages (order or delivery updates, OTPs): those never need
 * marketing consent. Abandoned-cart reminders, promotional follow-ups and re-engagement messages are
 * marketing whatever the template's category says, so they always go through here.
 */
import { LEAD_BRAND_KEYS } from '#constants/leads.js';
import { phoneHashFor } from '#utils/contact.js';
import { normalizePhone } from '#utils/phone.js';
import { AudienceContact } from './audience.model.js';
import { exclusionReason } from './audience.query.js';
import { isOptOutError, optOutFromRefusal } from './opt-out.signals.js';

/** What an automated marketing message is for. Every one of them needs marketing consent. */
export const MARKETING_PURPOSES = Object.freeze({
  ABANDONED_CART: 'abandoned_cart',
  PROMOTIONAL_FOLLOW_UP: 'promotional_follow_up',
  RE_ENGAGEMENT: 're_engagement',
  OTHER_MARKETING: 'other_marketing',
});
const PURPOSE_KEYS = Object.freeze(Object.values(MARKETING_PURPOSES));

/** Why a marketing message may not go out (stable keys: store them, show `message` to staff). */
export const MARKETING_BLOCK_REASONS = Object.freeze({
  SUPPRESSED: 'suppressed',
  OPTED_OUT: 'opted_out',
  NO_CONSENT: 'no_consent',
  INVALID_NUMBER: 'invalid_number',
});

const MESSAGES = {
  suppressed: 'On the do-not-contact list for this brand.',
  opted_out: 'Opted out of marketing messages from this brand.',
  no_consent: 'Hasn’t agreed to marketing messages from this brand on WhatsApp.',
  invalid_number: 'No valid mobile number for this person.',
};

const blocked = (reason, contact = null) => ({
  allowed: false,
  reason,
  message: MESSAGES[reason],
  contactId: contact ? String(contact._id) : null,
  consent: consentOf(contact),
  checkedAt: new Date(),
});

function consentOf(contact) {
  const consent = contact?.consent;
  if (!consent) return null;
  return {
    status: consent.status ?? 'unknown',
    source: consent.source ?? null,
    givenAt: consent.capturedAt ?? consent.at ?? null,
    wordingVersion: consent.wordingVersion ?? null,
    reference: consent.reference ?? null,
    optedOutAt: consent.optedOutAt ?? null,
  };
}

function hashOf({ e164, phoneHash }) {
  if (phoneHash) return String(phoneHash);
  const phone = e164 ? normalizePhone(String(e164)) : null;
  return phone ? phoneHashFor(phone) : null;
}

/**
 * May `brand` send marketing to this person right now? Give the number (`e164`) or its `phoneHash`.
 * Returns { allowed, reason, message, contactId, consent, checkedAt }; `reason` is null when allowed,
 * otherwise one of MARKETING_BLOCK_REASONS. Never throws for an unknown person: no contact means no
 * consent. Throws only for a programming mistake (unknown brand).
 */
export async function checkMarketingConsent({ brand, e164 = null, phoneHash = null } = {}) {
  if (!LEAD_BRAND_KEYS.includes(brand)) throw new TypeError(`Unknown brand: ${brand}`);
  const hash = hashOf({ e164, phoneHash });
  if (!hash) return blocked(MARKETING_BLOCK_REASONS.INVALID_NUMBER);
  const contact = await AudienceContact.findOne({ brand, phoneHash: hash })
    .select('consent suppression whatsappCapable')
    .lean();
  if (!contact) return blocked(MARKETING_BLOCK_REASONS.NO_CONSENT);
  const reason = exclusionReason(contact);
  // "Not WhatsApp" is about the number, not consent (the send itself will say so); like staff
  // templates, it doesn't block here.
  if (reason && reason !== 'not_whatsapp') return blocked(reason, contact);
  return {
    allowed: true,
    reason: null,
    message: null,
    contactId: String(contact._id),
    consent: consentOf(contact),
    checkedAt: new Date(),
  };
}

/**
 * WhatsApp refused or failed a marketing message with this error code. For 131050 the person is
 * opted out for the brand (same dedupe as chats and campaigns: one opt-out per WhatsApp message id).
 * Returns true when it was an opt-out signal, false for any other code (delivery problems like
 * 131049 or 131026 never change consent).
 */
export async function handleMarketingRefusal({
  brand,
  e164 = null,
  phoneHash = null,
  code,
  waMessageId = null,
  ref = null,
  at = new Date(),
}) {
  if (!isOptOutError(code)) return false;
  const hash = hashOf({ e164, phoneHash });
  if (!hash) return false;
  await optOutFromRefusal({ brand, phoneHash: hash, code, waMessageId, ref, at });
  return true;
}

/**
 * Checks consent immediately before sending, then sends. `send` is the caller's own function that
 * actually sends the message (and returns whatever it likes, e.g. { waMessageId }); it is only called
 * when consent is valid at this moment. A send refused with Meta's 131050 opts the person out.
 *
 * Returns one of:
 *   { status: 'sent', result, consent }
 *   { status: 'skipped', reason, message }              (no valid consent now; nothing was sent)
 *   { status: 'opted_out', reason: 'opted_out', error } (WhatsApp said they turned marketing off)
 * Any other send error is thrown unchanged, for the caller's retry rules.
 */
export async function sendMarketingWithConsent({
  brand,
  e164 = null,
  phoneHash = null,
  purpose,
  ref = null,
  send,
}) {
  if (!PURPOSE_KEYS.includes(purpose)) throw new TypeError(`Unknown marketing purpose: ${purpose}`);
  if (typeof send !== 'function') throw new TypeError('send must be a function');
  const check = await checkMarketingConsent({ brand, e164, phoneHash });
  if (!check.allowed) return { status: 'skipped', reason: check.reason, message: check.message };
  try {
    const result = await send();
    return { status: 'sent', result, consent: check.consent };
  } catch (error) {
    const optedOut = await handleMarketingRefusal({
      brand,
      e164,
      phoneHash,
      code: error?.code,
      waMessageId: error?.waMessageId ?? null,
      ref: ref ?? `automation:${purpose}`,
    });
    if (optedOut) return { status: 'opted_out', reason: MARKETING_BLOCK_REASONS.OPTED_OUT, error };
    throw error;
  }
}
