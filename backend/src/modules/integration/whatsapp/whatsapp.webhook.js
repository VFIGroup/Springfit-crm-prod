/**
 * WhatsApp Cloud API webhook: POST /api/v1/webhooks/whatsapp (field "messages").
 *
 * Meta signs every call with the app secret (META_APP_SECRET; the same app as lead ads).
 * Each incoming message is queued in the inbound lead queue (encrypted: the sender's number and
 * what they wrote) and answered at once; the worker then adds it to the CRM (processWhatsAppMessage).
 * So a slow database or a brand not mapped yet never loses a message. Delivery ticks for messages
 * we sent ("statuses") are applied straight away.
 *
 * The account the event came from (entry.id: the WhatsApp or Messaging account) is kept with the
 * message. The brand is always the number's (WHATSAPP_NUMBER_BRANDS); an account that belongs to
 * another brand (WHATSAPP_ACCOUNT_BRANDS) is held, never processed for either brand. The same
 * message delivered twice (twice by Meta, or once per account or app) is stored once: the queue
 * and the messages are both unique on WhatsApp's message id.
 *
 * A customer who writes with a WhatsApp username has no phone number in the event. The CRM can't
 * make a lead of that yet, so the message is queued (encrypted) and held there as failed
 * (USERNAME_ONLY) rather than dropped, and counted.
 *
 * Conversation Routing (several apps on one number; Meta gives each chat one owner):
 *   - "standby" carries copies of chats another app owns. They are kept only for brands in
 *     WHATSAPP_STANDBY_LEADS (off by default: Meta doesn't say explicitly that turning them into
 *     leads is allowed). Otherwise nothing of a copy is stored: it only makes a chat the CRM
 *     already has with that customer read-only, and is counted.
 *     Kept: customer messages are queued like normal ones (same queue, same id, so a message seen
 *     both ways is stored once) and become leads, but their chat is read-only and the AI never
 *     answers them. Echoes (messages the other app sent) are queued too and kept on an existing
 *     chat only. Their ticks apply to those echoes only.
 *   - "messaging_handovers" says who owns a chat now: taken from us, or passed to us.
 *   - Either one is also kept as a routing sign on the number, which stops AI replies until a
 *     Developer allows them again.
 * The app isn't subscribed to either field today (2026-12-23); this is in case it is.
 *
 * A message that is nothing but "STOP" (or another opt-out word) opts the customer out of marketing
 * for that brand right here, before the queue gets to it, so a campaign that is sending now skips
 * them. The message still goes through the queue like any other: the lead, the chat and staff
 * replies are unaffected. This also holds for a standby copy (whether or not the copy is kept).
 *
 * Anything not added (a username, a standby copy not kept, an unknown field, an event without
 * ids) is counted per day, number and reason (WhatsAppUnhandledEvent): never who or what.
 */
import { optOutFromMessage } from '#modules/audience/consent.service.js';
import { applyUserPreference } from '#modules/audience/opt-out.signals.js';
import { applyCampaignStatuses } from '#modules/whatsapp/campaign/campaign.tracking.js';
import { applyAutomationStatuses } from '#modules/whatsapp/automation/automation.tracking.js';
import { timingSafeEqual } from 'node:crypto';
import { config } from '#config/env.js';
import { logger } from '#config/logger.js';
import { LEAD_SOURCES } from '#constants/leads.js';
import {
  applyStandbyStatuses,
  applyStatuses,
  brandForNumber,
  receiveEcho,
  receiveHandover,
  receiveMessage,
  receiveStandbySign,
} from '#modules/whatsapp/whatsapp.service.js';
import { checkWebhookAccount, standbyLeadsAllowed } from '#modules/whatsapp/sending-profile.js';
import { recordRoutingSignal, recordUnhandled } from '#modules/whatsapp/send-status.js';
import { UNHANDLED_REASONS } from '#modules/whatsapp/send-status.model.js';
import { decryptField, encryptField } from '#utils/field-encryption.js';
import { normalizePhone } from '#utils/phone.js';
import { enqueueInboundLead, InboundLeadError } from '../inbound-lead.service.js';

export function isValidVerifyToken(token) {
  const expected = config.whatsapp.verifyToken;
  if (typeof token !== 'string' || !expected) return false;
  const given = Buffer.from(token);
  const wanted = Buffer.from(expected);
  return given.length === wanted.length && timingSafeEqual(given, wanted);
}

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const list = (value) => (Array.isArray(value) ? value.filter(isObject) : []);
const ROUTING_FIELDS = new Set(['standby', 'messaging_handovers']);
const HANDOVER_TYPES = new Set(['control_passed', 'control_taken']);

const ECHO_PREFIX = 'echo.';
const customerPhone = (value) =>
  typeof value === 'string' && /\d/.test(value) ? normalizePhone(`+${value.replace(/\D/g, '')}`) : null;
/** A message with no phone number at all: the customer writes with a WhatsApp username. */
const usernameOnly = (message) => typeof message.from !== 'string' || !/\d/.test(message.from);
const timeOf = (timestamp) => {
  const seconds = Number(timestamp);
  return Number.isFinite(seconds) && seconds > 0 ? new Date(seconds * 1000) : new Date();
};

/**
 * STOP: opted out at once. A problem here never loses the message: the queue worker does the same
 * check again when it adds the message to the chat (once per message id). Returns 1 or 0.
 */
async function optOutNow(phoneNumberId, message, log) {
  const brand = brandForNumber(phoneNumberId);
  const phone = customerPhone(message.from);
  if (!brand || !phone) return 0;
  try {
    const result = await optOutFromMessage({ brand, e164: phone, message, at: timeOf(message.timestamp) });
    return result?.changed ? 1 : 0;
  } catch (error) {
    log.error(
      { err: error, phoneNumberId },
      'WhatsApp opt-out not saved from the webhook (tried again soon)',
    );
    return 0;
  }
}

/** Only what the CRM keeps of an echo (the send request another app made). */
function echoRecord(echo) {
  const message = isObject(echo.message) ? echo.message : {};
  const type = String(message.type ?? '').slice(0, 30);
  const part = isObject(message[type]) ? message[type] : {};
  return {
    id: String(echo.id),
    timestamp: echo.timestamp ?? null,
    to: typeof message.to === 'string' ? message.to : null,
    type,
    text: typeof message.text?.body === 'string' ? message.text.body : null,
    caption: typeof part.caption === 'string' ? part.caption : null,
    interactiveText:
      typeof message.interactive?.body?.text === 'string' ? message.interactive.body.text : null,
    template:
      type === 'template' && typeof message.template?.name === 'string'
        ? {
            name: message.template.name.slice(0, 512),
            language: String(message.template.language?.code ?? '').slice(0, 15) || null,
          }
        : null,
  };
}

/** The routing sign one standby or messaging_handovers change gives, with its number. */
function routingSign(change) {
  const value = change.value;
  if (change.field === 'standby') {
    return { phoneNumberId: String(value.metadata?.phone_number_id ?? ''), source: 'standby' };
  }
  const type = String(value.type ?? '');
  return {
    phoneNumberId: String(value.recipient?.phone_number_id ?? value.metadata?.phone_number_id ?? ''),
    source: HANDOVER_TYPES.has(type) ? type : 'handover',
  };
}

/**
 * Field "user_preferences": the person stopped (or resumed) marketing messages from the business in
 * WhatsApp itself. "stop" opts them out of the brand at once; "resume" is only noted (it is not
 * consent). Only for our own accounts' numbers. Returns how many opted out.
 */
async function recordUserPreferences(value, accountId, log) {
  const phoneNumberId = String(value.metadata?.phone_number_id ?? '');
  const brand = /^\d{1,32}$/.test(phoneNumberId) ? brandForNumber(phoneNumberId) : null;
  if (!brand) {
    await recordUnhandled(phoneNumberId, UNHANDLED_REASONS.MALFORMED, 'user_preferences');
    return 0;
  }
  const account = checkWebhookAccount(accountId, brand);
  if (account === 'mismatch' || account === 'conflict') return 0;
  let optedOut = 0;
  for (const preference of list(value.user_preferences)) {
    const phone = customerPhone(preference?.wa_id);
    if (!phone) continue;
    try {
      if ((await applyUserPreference({ brand, e164: phone, preference })) === 'opted_out') optedOut += 1;
    } catch (error) {
      log.error({ err: error, phoneNumberId }, 'WhatsApp marketing preference not saved');
    }
  }
  return optedOut;
}

/**
 * Queues the messages of one webhook call and applies its delivery statuses.
 * Never logs phone numbers or message text.
 *
 * @returns {Promise<{ received: number, queued: number, statuses: number, routing: number }>}
 */
export async function recordWhatsAppWebhook(payload, log = logger) {
  let received = 0;
  let queued = 0;
  const statuses = [];
  // The same statuses, per number, for campaign delivery tracking (after the chats' own ticks).
  const campaignStatuses = [];
  if (!isObject(payload) || payload.object !== 'whatsapp_business_account') {
    log.info({ object: payload?.object }, 'WhatsApp webhook: not a WhatsApp Business Account event, ignored');
    return { received, queued, statuses: 0 };
  }

  let held = 0;
  let routing = 0;
  let optedOut = 0;
  for (const entry of list(payload.entry)) {
    const accountId = /^\d{1,32}$/.test(String(entry.id ?? '')) ? String(entry.id) : null;
    for (const change of list(entry.changes)) {
      if (ROUTING_FIELDS.has(change.field) && isObject(change.value)) {
        const sign = routingSign(change);
        if (!/^\d{1,32}$/.test(sign.phoneNumberId)) {
          await recordUnhandled('', UNHANDLED_REASONS.MALFORMED, change.field);
          continue;
        }
        const account = checkWebhookAccount(accountId, brandForNumber(sign.phoneNumberId));
        if (account === 'mismatch' || account === 'conflict') {
          held += 1;
          continue;
        }
        routing += 1;
        await recordRoutingSignal(sign.phoneNumberId, sign.source);
        const counts =
          change.field === 'standby'
            ? await recordStandby(change.value, sign.phoneNumberId, accountId, log)
            : await recordHandover(change.value, sign.phoneNumberId);
        received += counts.received ?? 0;
        queued += counts.queued ?? 0;
        optedOut += counts.optedOut ?? 0;
        log.info(
          { field: change.field, source: sign.source, phoneNumberId: sign.phoneNumberId, ...counts },
          'WhatsApp conversation routing event',
        );
        continue;
      }
      if (change.field === 'user_preferences' && isObject(change.value)) {
        optedOut += await recordUserPreferences(change.value, accountId, log);
        continue;
      }
      if (change.field !== 'messages' || !isObject(change.value)) {
        const field = typeof change.field === 'string' ? change.field : '';
        await recordUnhandled(
          change.value?.metadata?.phone_number_id,
          ROUTING_FIELDS.has(field) || field === 'messages'
            ? UNHANDLED_REASONS.MALFORMED
            : UNHANDLED_REASONS.UNKNOWN_FIELD,
          field,
        );
        continue;
      }
      const value = change.value;
      const phoneNumberId = String(value.metadata?.phone_number_id ?? '');
      if (!/^\d{1,32}$/.test(phoneNumberId)) {
        await recordUnhandled('', UNHANDLED_REASONS.MALFORMED, 'messages');
        continue;
      }
      const account = checkWebhookAccount(accountId, brandForNumber(phoneNumberId));
      if (account === 'mismatch' || account === 'conflict') {
        // Ticks from another brand's account are never applied; messages are queued but held.
        held += 1;
      } else {
        statuses.push(...list(value.statuses));
        if (list(value.statuses).length)
          campaignStatuses.push({ phoneNumberId, statuses: list(value.statuses) });
      }
      if (account === 'unknown') {
        log.warn({ accountId, phoneNumberId }, 'WhatsApp webhook from an account not in the configuration');
      }

      const names = new Map(
        list(value.contacts).map((contact) => [String(contact.wa_id), contact.profile?.name]),
      );
      const ours = account !== 'mismatch' && account !== 'conflict';
      let usernames = 0;
      for (const message of list(value.messages)) {
        if (typeof message.id !== 'string' || !message.id) {
          await recordUnhandled(phoneNumberId, UNHANDLED_REASONS.MALFORMED, 'messages');
          continue;
        }
        received += 1;
        const username = usernameOnly(message);
        if (username) usernames += 1;
        const isNew = await enqueueInboundLead({
          source: LEAD_SOURCES.WHATSAPP,
          externalId: message.id.slice(0, 512),
          payload: {
            phoneNumberId,
            type: String(message.type ?? '').slice(0, 30),
            ...(accountId && { accountId }),
            ...(username && { usernameOnly: true }),
          },
          dataEnc: encryptField(
            JSON.stringify({ message, profileName: username ? null : (names.get(message.from) ?? null) }),
          ),
        });
        if (isNew) queued += 1;
        if (ours) optedOut += await optOutNow(phoneNumberId, message, log);
      }
      await recordUnhandled(phoneNumberId, UNHANDLED_REASONS.USERNAME_ONLY, 'messages', usernames);
    }
  }

  const applied = statuses.length > 0 ? await applyStatuses(statuses) : 0;
  if (campaignStatuses.length > 0) {
    // Never lets a campaign problem affect chats, leads or the webhook's answer.
    await applyCampaignStatuses(campaignStatuses).catch((error) =>
      log.error({ err: error }, 'WhatsApp campaign statuses not applied'),
    );
    // Automation messages' ticks, the same way (never affects chats, leads or the answer).
    await applyAutomationStatuses(campaignStatuses).catch((error) =>
      log.error({ err: error }, 'WhatsApp automation statuses not applied'),
    );
  }
  if (received > 0 || statuses.length > 0 || held > 0 || routing > 0) {
    log.info(
      { received, queued, statuses: statuses.length, applied, held, routing, optedOut },
      'WhatsApp webhook received',
    );
  }
  if (held > 0) log.warn({ held }, "WhatsApp webhook from another brand's account: held, not processed");
  return { received, queued, statuses: statuses.length, routing };
}

/**
 * A standby copy. For a brand in WHATSAPP_STANDBY_LEADS, customer messages and echoes are queued
 * (encrypted, like every message); otherwise none of it is stored, and a customer message only
 * makes an existing chat read-only. Ticks go to the other app's messages only. Returns counts for
 * the log (no numbers, no text).
 */
async function recordStandby(value, phoneNumberId, accountId, log = logger) {
  const standby = isObject(value.standby) ? value.standby : {};
  const keep = standbyLeadsAllowed(brandForNumber(phoneNumberId));
  const counts = {
    kept: keep,
    received: 0,
    queued: 0,
    echoes: 0,
    ticks: 0,
    notKept: 0,
    readOnly: 0,
    optedOut: 0,
  };
  const unhandled = { usernames: 0, echoesNoPhone: 0, messagesNotKept: 0, echoesNotKept: 0, malformed: 0 };
  const names = new Map(
    list(standby.contacts).map((contact) => [String(contact.wa_id), contact.profile?.name]),
  );
  for (const message of list(standby.messages)) {
    if (typeof message.id !== 'string' || !message.id) {
      unhandled.malformed += 1;
      continue;
    }
    const phone = customerPhone(message.from);
    counts.optedOut += await optOutNow(phoneNumberId, message, log);
    if (!keep) {
      // Not stored. Another app owns this chat: one the CRM has becomes read-only.
      unhandled.messagesNotKept += 1;
      if (phone && (await receiveStandbySign({ phoneNumberId, phone, at: timeOf(message.timestamp) }))) {
        counts.readOnly += 1;
      }
      continue;
    }
    counts.received += 1;
    const username = usernameOnly(message);
    if (username) unhandled.usernames += 1;
    const isNew = await enqueueInboundLead({
      source: LEAD_SOURCES.WHATSAPP,
      externalId: message.id.slice(0, 512),
      payload: {
        phoneNumberId,
        type: String(message.type ?? '').slice(0, 30),
        standby: true,
        ...(accountId && { accountId }),
        ...(username && { usernameOnly: true }),
      },
      dataEnc: encryptField(
        JSON.stringify({ message, profileName: username ? null : (names.get(message.from) ?? null) }),
      ),
    });
    if (isNew) counts.queued += 1;
  }
  for (const echo of list(standby.message_echoes)) {
    if (typeof echo.id !== 'string' || !echo.id) {
      unhandled.malformed += 1;
      continue;
    }
    if (!keep) {
      unhandled.echoesNotKept += 1;
      continue;
    }
    const record = echoRecord(echo);
    if (!customerPhone(record.to)) {
      unhandled.echoesNoPhone += 1; // sent to a username: no chat to put it on
      continue;
    }
    counts.echoes += 1;
    await enqueueInboundLead({
      source: LEAD_SOURCES.WHATSAPP,
      externalId: `${ECHO_PREFIX}${echo.id}`.slice(0, 512),
      payload: { phoneNumberId, kind: 'standby_echo', type: record.type, ...(accountId && { accountId }) },
      dataEnc: encryptField(JSON.stringify(record)),
    });
  }
  const ticks = list(standby.statuses);
  if (ticks.length > 0) counts.ticks = await applyStandbyStatuses(ticks);

  const { USERNAME_ONLY, STANDBY_NOT_KEPT, ECHO_NO_PHONE, MALFORMED } = UNHANDLED_REASONS;
  await recordUnhandled(phoneNumberId, USERNAME_ONLY, 'standby', unhandled.usernames);
  await recordUnhandled(phoneNumberId, STANDBY_NOT_KEPT, 'message', unhandled.messagesNotKept);
  await recordUnhandled(phoneNumberId, STANDBY_NOT_KEPT, 'echo', unhandled.echoesNotKept);
  await recordUnhandled(phoneNumberId, ECHO_NO_PHONE, 'echo', unhandled.echoesNoPhone);
  await recordUnhandled(phoneNumberId, MALFORMED, 'standby', unhandled.malformed);
  counts.notKept = unhandled.messagesNotKept + unhandled.echoesNotKept;
  return counts;
}

/** A messaging_handovers event: who owns the customer's chat now. */
async function recordHandover(value, phoneNumberId) {
  const phone = customerPhone(value.sender?.phone_number);
  if (!phone) {
    // A username: the chat can't be found. If it was taken from the CRM, Meta refuses our replies
    // with 131070, which also stops the AI on the number.
    await recordUnhandled(phoneNumberId, UNHANDLED_REASONS.HANDOVER_NO_PHONE, String(value.type ?? ''));
    return { owner: 'unknown' };
  }
  const at = timeOf(value.timestamp);
  const changed = await receiveHandover({ phoneNumberId, phone, type: String(value.type ?? ''), at });
  return { owner: changed ? String(value.type) : 'no_chat' };
}

/** Adds one queued message to the CRM. See inbound-lead.worker.js for the contract. */
export async function processWhatsAppMessage(item) {
  if (!config.whatsapp.enabled) {
    throw new InboundLeadError(
      'WHATSAPP_NOT_CONFIGURED',
      'WhatsApp is not set up on this server (WHATSAPP_ACCESS_TOKEN, WHATSAPP_NUMBER_BRANDS).',
    );
  }
  const phoneNumberId = String(item.payload?.phoneNumberId ?? '');
  const brand = brandForNumber(phoneNumberId);
  if (!brand) {
    throw new InboundLeadError(
      'BRAND_NOT_MAPPED',
      `WhatsApp number ${phoneNumberId} has no brand: add "${phoneNumberId}=<brand>" to WHATSAPP_NUMBER_BRANDS.`,
    );
  }
  // The event came from an account that belongs to another brand (or to several): never
  // processed for either, kept in the queue for a Developer to look at.
  const account = checkWebhookAccount(item.payload?.accountId, brand);
  if (account === 'mismatch' || account === 'conflict') {
    throw new InboundLeadError(
      'ACCOUNT_BRAND_MISMATCH',
      `WhatsApp account ${item.payload.accountId} is not ${brand}'s (WHATSAPP_ACCOUNT_BRANDS), so this message was not added.`,
      { retryable: false },
    );
  }
  if (!item.dataEnc) {
    throw new InboundLeadError('NO_DATA', "The message's details are missing.", { retryable: false });
  }
  if (item.payload?.usernameOnly === true) {
    // Kept here (encrypted, until a Developer deals with it) instead of being lost.
    throw new InboundLeadError(
      'USERNAME_ONLY',
      'This customer writes with a WhatsApp username and no phone number; the CRM cannot make a lead of that yet.',
      { retryable: false },
    );
  }
  if (item.payload?.kind === 'standby_echo') {
    const echo = JSON.parse(decryptField(item.dataEnc));
    const phone = customerPhone(echo.to);
    if (!phone) return { status: 'ignored', outcome: 'echo_invalid', note: 'No customer number' };
    return receiveEcho({ phoneNumberId, phone, echo });
  }
  const { message, profileName } = JSON.parse(decryptField(item.dataEnc));
  const phone = normalizePhone(`+${String(message.from).replace(/\D/g, '')}`);
  if (!phone) {
    throw new InboundLeadError('INVALID_PHONE', "The sender's number is not a valid phone number.", {
      retryable: false,
    });
  }
  const { lead, outcome } = await receiveMessage({
    phoneNumberId,
    brand,
    phone,
    profileName,
    message,
    standby: item.payload?.standby === true,
  });
  return { status: 'done', lead, outcome };
}
