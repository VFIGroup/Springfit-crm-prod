/**
 * Asking for WhatsApp marketing consent inside a chat, with two reply buttons ("Yes, send me
 * offers" / "No thanks"), in the brand's own approved wording.
 *
 *   - Only while the chat is open (within 24 hours of the customer's last message): it is a normal
 *     service message, never a template, and costs nothing extra. Never in a read-only chat
 *     (another app such as ConvertWay owns it), never to someone on the do-not-contact list.
 *   - Staff send it from the chat (the brand's "staff requests" setting, on by default, and active
 *     wording needed). The CRM sends it by itself only for brands that turned automatic requests on
 *     (off by default): at the end of a conversation, at most once per cooldown.
 *   - The person's tap is the evidence: the opt-in records the request's exact wording and version,
 *     the reply's WhatsApp message id, and when they tapped. "Yes" counts for a few days
 *     (promptValidDays); the first answer to a request is the one that counts.
 *   - Someone who opted out is only asked again when they asked to hear from us (staff confirm
 *     it). Their "Yes" then re-subscribes them, because the request was sent after the opt-out.
 *     Tapping "Yes" on an older request never does.
 */
import { config } from '#config/env.js';
import { logger } from '#config/logger.js';
import { AUDIT_ACTIONS } from '#modules/audit/audit-log.model.js';
import { recordAudit } from '#modules/audit/audit.service.js';
import { withJobLease } from '#modules/system/job-lease.model.js';
import { Lead } from '#modules/lead/lead.model.js';
import { WhatsAppConversation, WhatsAppMessage } from '#modules/whatsapp/whatsapp.model.js';
import {
  deliverMessage,
  isWindowOpen,
  sendTarget,
  targetForLead,
} from '#modules/whatsapp/whatsapp.service.js';
import { ApiError } from '#utils/api-error.js';
import { inBackground } from '#utils/background-work.js';
import { phoneHashFor } from '#utils/contact.js';
import { AUDIENCE_LIMITS as LIMITS, CONSENT_STATUSES } from './audience.constants.js';
import { AudienceConsentEvent, AudienceContact } from './audience.model.js';
import { hasValidConsent } from './audience.query.js';
import {
  AudienceConsentPrompt,
  AudienceConsentSettings,
  AudienceConsentWording,
  PROMPT_STATUSES,
} from './consent.model.js';
import { recordOptIn } from './consent.service.js';
import { activeWording, brandLabel, consentSettings } from './consent-wording.service.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;
const idOf = (value) => (value ? String(value._id ?? value) : null);
const BUTTON_ID = /^consent\.(yes|no)\.([a-f\d]{24})$/;
const DUPLICATE_KEY = 11000;

const REASONS = {
  no_wording: (brand) =>
    `${brandLabel(brand)} has no WhatsApp consent wording yet (Audience → Consent → Wording).`,
  manual_off: (brand) => `Consent requests are switched off for ${brandLabel(brand)}.`,
  window_closed: () =>
    'Consent can only be asked while the chat is open: within 24 hours of their last message.',
  opted_in: () => 'They have already agreed to WhatsApp marketing from this brand.',
  suppressed: () => 'This person is on the do-not-contact list.',
  not_whatsapp: () => 'This number can’t receive WhatsApp messages.',
  pending: () => 'A consent request was sent recently and is still waiting for their answer.',
};

function toPromptDTO(prompt, now = new Date()) {
  if (!prompt) return null;
  const waiting = [PROMPT_STATUSES.SENT, PROMPT_STATUSES.SENDING].includes(prompt.status);
  return {
    id: idOf(prompt),
    status: waiting && prompt.validUntil <= now ? 'expired' : prompt.status,
    sentAt: prompt.sentAt,
    validUntil: prompt.validUntil,
    answeredAt: prompt.answeredAt ?? null,
    auto: Boolean(prompt.auto),
    wordingVersion: prompt.wordingVersion,
    outcome: prompt.outcome ?? null,
  };
}

/** Whether a consent request may go to this person now, and if not why. */
async function eligibility({ brand, phoneHash, conversation, settings, wording, now = new Date() }) {
  const [contact, last] = await Promise.all([
    AudienceContact.findOne({ brand, phoneHash }).select('consent suppression whatsappCapable').lean(),
    AudienceConsentPrompt.findOne({ brand, phoneHash }).sort({ sentAt: -1 }).lean(),
  ]);
  const base = { contact, last };
  if (!wording) return { ...base, reason: 'no_wording' };
  if (!settings.manualPrompts) return { ...base, reason: 'manual_off' };
  if (contact?.suppression?.active) return { ...base, reason: 'suppressed' };
  if (contact && contact.whatsappCapable === false) return { ...base, reason: 'not_whatsapp' };
  if (contact && hasValidConsent(contact)) return { ...base, reason: 'opted_in' };
  if (!isWindowOpen(conversation)) return { ...base, reason: 'window_closed' };
  if (
    last &&
    [PROMPT_STATUSES.SENT, PROMPT_STATUSES.SENDING].includes(last.status) &&
    last.validUntil > now
  ) {
    return { ...base, reason: 'pending' };
  }
  return { ...base, reason: null, optedOut: contact?.consent?.status === CONSENT_STATUSES.OPTED_OUT };
}

function consentSummary(contact) {
  const consent = contact?.consent ?? {};
  return {
    status: hasValidConsent(contact)
      ? CONSENT_STATUSES.OPTED_IN
      : consent.status === CONSENT_STATUSES.OPTED_OUT
        ? CONSENT_STATUSES.OPTED_OUT
        : CONSENT_STATUSES.UNKNOWN,
    source: consent.source ?? null,
    capturedAt: consent.capturedAt ?? consent.at ?? null,
    optedOutAt: consent.optedOutAt ?? null,
    declinedAt: consent.declinedAt ?? null,
  };
}

/** For the chat: the person's consent, and whether (and what) can be asked now. */
export async function chatConsent(actor, leadId) {
  const target = await sendTarget(actor, leadId);
  const { brand, phoneHash } = target.lead;
  const [settings, wording] = await Promise.all([
    consentSettings(brand),
    activeWording(brand, 'whatsapp_button'),
  ]);
  const check = await eligibility({ brand, phoneHash, conversation: target.conversation, settings, wording });
  return {
    brand,
    consent: consentSummary(check.contact),
    canAsk: !check.reason,
    reason: check.reason,
    message: check.reason ? REASONS[check.reason](brand) : null,
    // Someone who opted out: staff must confirm they asked to hear from us again.
    needsResubscribeConfirm: Boolean(check.optedOut),
    wording: wording
      ? {
          version: wording.version,
          text: wording.text,
          yesLabel: wording.yesLabel,
          noLabel: wording.noLabel,
        }
      : null,
    lastPrompt: toPromptDTO(check.last),
  };
}

/** Sends the request (the prompt record first, so its id is on the buttons). */
async function deliverPrompt({ actor, target, contact, wording, auto = false, resubscribeRequest = false }) {
  const { lead, conversation } = target;
  const now = new Date();
  const prompt = await AudienceConsentPrompt.create({
    brand: lead.brand,
    contact: contact?._id ?? null,
    phoneHash: lead.phoneHash,
    lead: lead._id,
    conversation: conversation?._id ?? null,
    wording: wording._id,
    wordingVersion: wording.version,
    sentBy: actor?.id ?? null,
    auto,
    resubscribeRequest,
    sentAt: now,
    validUntil: new Date(now.getTime() + LIMITS.promptValidDays * DAY_MS),
  });
  const id = idOf(prompt);
  let sent;
  try {
    sent = await deliverMessage(actor, target, {
      type: 'interactive',
      content: { text: `${wording.text}\n\n[ ${wording.yesLabel} ]   [ ${wording.noLabel} ]` },
      payload: {
        type: 'interactive',
        interactive: {
          type: 'button',
          body: { text: wording.text },
          action: {
            buttons: [
              { type: 'reply', reply: { id: `consent.yes.${id}`, title: wording.yesLabel } },
              { type: 'reply', reply: { id: `consent.no.${id}`, title: wording.noLabel } },
            ],
          },
        },
      },
    });
  } catch (error) {
    await AudienceConsentPrompt.updateOne(
      { _id: prompt._id },
      { $set: { status: PROMPT_STATUSES.FAILED, error: String(error.message ?? 'Not sent').slice(0, 300) } },
    );
    throw error;
  }
  const message = await WhatsAppMessage.findById(sent.id).select('waMessageId').lean();
  await AudienceConsentPrompt.updateOne(
    { _id: prompt._id, status: PROMPT_STATUSES.SENDING },
    { $set: { status: PROMPT_STATUSES.SENT, message: sent.id, waMessageId: message?.waMessageId ?? null } },
  );
  if (contact) {
    await AudienceContact.updateOne(
      { _id: contact._id },
      { $set: { 'consent.promptedAt': now } },
      { timestamps: false },
    );
    await AudienceConsentEvent.create({
      contact: contact._id,
      brand: lead.brand,
      kind: 'prompt',
      from: contact.consent?.status ?? CONSENT_STATUSES.UNKNOWN,
      to: 'sent',
      source: 'whatsapp_button',
      channel: 'whatsapp_button',
      wording: wording._id,
      wordingVersion: wording.version,
      wordingText: wording.text,
      reference: message?.waMessageId ?? null,
      ref: `prompt:${id}`,
      by: actor?.id ?? null,
      note: auto ? 'Sent automatically' : resubscribeRequest ? 'They asked to hear from us again' : null,
      at: now,
    });
  }
  return { prompt: toPromptDTO(await AudienceConsentPrompt.findById(prompt._id).lean()), message: sent };
}

/** Staff ask for consent from an open chat. */
export async function sendConsentRequest(actor, leadId, { resubscribeRequest = false } = {}, requestInfo) {
  const target = await sendTarget(actor, leadId);
  const { brand, phoneHash } = target.lead;
  const [settings, wording] = await Promise.all([
    consentSettings(brand),
    activeWording(brand, 'whatsapp_button'),
  ]);
  const check = await eligibility({ brand, phoneHash, conversation: target.conversation, settings, wording });
  if (check.reason) {
    throw ApiError.conflict(REASONS[check.reason](brand), {
      code: 'CONSENT_REQUEST_UNAVAILABLE',
      details: { reason: check.reason },
    });
  }
  if (check.optedOut && !resubscribeRequest) {
    throw ApiError.conflict(
      'This person opted out. Only ask again if they asked to hear from us: confirm that first.',
      { code: 'CONSENT_RESUBSCRIBE_CONFIRM' },
    );
  }
  const result = await deliverPrompt({
    actor,
    target,
    contact: check.contact,
    wording,
    resubscribeRequest: Boolean(check.optedOut && resubscribeRequest),
  });
  await recordAudit({
    actor,
    action: AUDIT_ACTIONS.AUDIENCE_CONSENT_PROMPT,
    target: { type: 'lead', id: target.lead._id },
    changes: { brand, wordingVersion: wording.version, resubscribeRequest: Boolean(check.optedOut) },
    requestInfo,
  });
  return result;
}

// ---- Answers ----------------------------------------------------------------------------------

/** The consent request a button reply answers, from the button id, or null. */
export function consentButtonOf(message) {
  if (message?.type !== 'interactive') return null;
  const id = message.interactive?.button_reply?.id;
  const match = typeof id === 'string' ? BUTTON_ID.exec(id) : null;
  return match ? { answer: match[1], promptId: match[2] } : null;
}

/**
 * A customer's tap on a consent request's button (from the inbound message queue). Returns what
 * it did, or null when the message isn't a consent answer. Handled once per message.
 */
export async function consentReplyFromMessage({ brand, e164, message, at = new Date() }) {
  const button = consentButtonOf(message);
  if (!button) return null;
  const waMessageId = String(message.id).slice(0, 200);
  const phoneHash = phoneHashFor(e164);
  const prompt = await AudienceConsentPrompt.findById(button.promptId).lean();
  // Only the person it was sent to, on the brand's own number.
  if (!prompt || prompt.brand !== brand || prompt.phoneHash !== phoneHash) return { outcome: 'not_ours' };

  const answered = await AudienceConsentPrompt.findOneAndUpdate(
    { _id: prompt._id, status: { $in: [PROMPT_STATUSES.SENT, PROMPT_STATUSES.SENDING] } },
    {
      $set: {
        status: button.answer === 'yes' ? PROMPT_STATUSES.YES : PROMPT_STATUSES.NO,
        answeredAt: at,
        answerWaMessageId: waMessageId,
      },
    },
    { returnDocument: 'after' },
  ).lean();
  if (!answered) return { outcome: 'already_answered' };

  let outcome;
  if (at > prompt.validUntil) {
    outcome = 'expired';
  } else if (button.answer === 'yes') {
    const wording = await AudienceConsentWording.findById(prompt.wording).lean();
    const result = await recordOptIn({
      brand,
      e164,
      source: 'whatsapp_button',
      channel: 'whatsapp_button',
      wording,
      reference: waMessageId,
      capturedAt: at,
      evidence: `Tapped “${wording?.yesLabel ?? 'Yes'}” on a WhatsApp consent request`,
      waMessageId: `consent.${waMessageId}`.slice(0, 256),
      ref: `prompt:${idOf(prompt)}`,
      by: null,
      // Meta's message times are to the second: a STOP in the same second as the request counts as after it.
      resubscribeBefore: new Date(prompt.sentAt.getTime() - 1000),
    });
    outcome = result.outcome === 'kept_opted_out' ? 'ignored_opted_out' : result.outcome;
  } else {
    outcome = 'declined';
    const contact = await AudienceContact.findOneAndUpdate(
      { brand, phoneHash },
      { $set: { 'consent.declinedAt': at } },
      { returnDocument: 'after', timestamps: false, projection: { consent: 1 } },
    ).lean();
    if (contact) {
      try {
        await AudienceConsentEvent.create({
          contact: contact._id,
          brand,
          kind: 'prompt',
          from: contact.consent?.status ?? CONSENT_STATUSES.UNKNOWN,
          to: 'declined',
          source: 'whatsapp_button',
          channel: 'whatsapp_button',
          wording: prompt.wording,
          wordingVersion: prompt.wordingVersion,
          reference: waMessageId,
          capturedAt: at,
          waMessageId: `consent.${waMessageId}`.slice(0, 256),
          ref: `prompt:${idOf(prompt)}`,
          at: new Date(),
        });
      } catch (error) {
        if (error.code !== DUPLICATE_KEY) throw error;
      }
    }
  }
  await AudienceConsentPrompt.updateOne({ _id: prompt._id }, { $set: { outcome } });
  return { outcome, promptId: idOf(prompt) };
}

// ---- Automatic requests (off by default) -------------------------------------------------------

/**
 * One round of automatic requests: for brands that turned them on, chats where the customer wrote
 * in the last 23 hours, someone answered, and it has been quiet for promptQuietMinutes. Skips
 * anyone with a decision, on the do-not-contact list, asked within the brand's cooldown, or who
 * said "No" within it. At most autoPromptsPerRun a round. Returns { sent, skipped }.
 */
export async function runAutoPrompts(now = new Date()) {
  const brands = await AudienceConsentSettings.find({ autoPrompts: true }).lean();
  let sent = 0;
  let skipped = 0;
  for (const settings of brands) {
    if (sent >= LIMITS.autoPromptsPerRun) break;
    const brand = settings.brand;
    const wording = await activeWording(brand, 'whatsapp_button');
    if (!wording || settings.manualPrompts === false) continue;
    const cooldownFrom = new Date(
      now.getTime() - (settings.cooldownDays ?? LIMITS.promptCooldownDays) * DAY_MS,
    );
    const chats = await WhatsAppConversation.find({
      brand,
      lead: { $ne: null },
      standby: null,
      lastDirection: 'out',
      lastInboundAt: { $gte: new Date(now.getTime() - 23 * 60 * MINUTE_MS) },
      lastMessageAt: { $lte: new Date(now.getTime() - LIMITS.promptQuietMinutes * MINUTE_MS) },
    })
      .sort({ lastMessageAt: 1 })
      .limit(100)
      .lean();
    for (const chat of chats) {
      if (sent >= LIMITS.autoPromptsPerRun) break;
      const [contact, recent] = await Promise.all([
        AudienceContact.findOne({ brand, phoneHash: chat.phoneHash })
          .select('consent suppression whatsappCapable')
          .lean(),
        AudienceConsentPrompt.exists({ brand, phoneHash: chat.phoneHash, sentAt: { $gte: cooldownFrom } }),
      ]);
      const status = contact?.consent?.status ?? CONSENT_STATUSES.UNKNOWN;
      if (
        recent ||
        status !== CONSENT_STATUSES.UNKNOWN ||
        contact?.suppression?.active ||
        contact?.whatsappCapable === false ||
        (contact?.consent?.declinedAt && contact.consent.declinedAt >= cooldownFrom)
      ) {
        skipped += 1;
        continue;
      }
      try {
        const lead = await Lead.findById(chat.lead).select(
          'name brand phoneHash phoneEnc assignedTo team region',
        );
        if (!lead) continue;
        const target = await targetForLead(lead);
        await deliverPrompt({ actor: null, target, contact, wording, auto: true });
        sent += 1;
      } catch (error) {
        skipped += 1;
        logger.warn({ err: error, brand }, 'Automatic WhatsApp consent request not sent');
      }
    }
  }
  return { sent, skipped };
}

let timer = null;

/** Every minute; does nothing unless a brand turned automatic requests on. */
export function startConsentPrompts({ everyMs = 60 * 1000 } = {}) {
  if (timer || !config.whatsapp.enabled) return;
  timer = setInterval(() => {
    inBackground(withJobLease('audience-consent-prompts', () => runAutoPrompts())).catch((error) =>
      logger.error({ err: error }, 'WhatsApp consent requests: round failed'),
    );
  }, everyMs);
  timer.unref();
}

export function stopConsentPrompts() {
  if (timer) clearInterval(timer);
  timer = null;
}
