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
 * Conversation Routing (several apps on one number; Meta gives each chat one owner):
 *   - "standby" carries copies of chats another app owns. Customer messages are queued like
 *     normal ones (same queue, same id, so a message seen both ways is stored once) and become
 *     leads, but their chat is read-only and the AI never answers them. Echoes (messages the
 *     other app sent) are queued too and kept on an existing chat only. Their ticks apply to those
 *     echoes only. A copy without the customer's number (a username) is skipped.
 *   - "messaging_handovers" says who owns a chat now: taken from us, or passed to us.
 *   - Either one is also kept as a routing sign on the number, which stops AI replies until a
 *     Developer allows them again.
 * The app isn't subscribed to either field today (2026-12-23); this is in case it is.
 */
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
} from '#modules/whatsapp/whatsapp.service.js';
import { checkWebhookAccount } from '#modules/whatsapp/sending-profile.js';
import { recordRoutingSignal } from '#modules/whatsapp/send-status.js';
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
 * Queues the messages of one webhook call and applies its delivery statuses.
 * Never logs phone numbers or message text.
 *
 * @returns {Promise<{ received: number, queued: number, statuses: number, routing: number }>}
 */
export async function recordWhatsAppWebhook(payload, log = logger) {
  let received = 0;
  let queued = 0;
  const statuses = [];
  if (!isObject(payload) || payload.object !== 'whatsapp_business_account') {
    log.info({ object: payload?.object }, 'WhatsApp webhook: not a WhatsApp Business Account event, ignored');
    return { received, queued, statuses: 0 };
  }

  let held = 0;
  let routing = 0;
  for (const entry of list(payload.entry)) {
    const accountId = /^\d{1,32}$/.test(String(entry.id ?? '')) ? String(entry.id) : null;
    for (const change of list(entry.changes)) {
      if (ROUTING_FIELDS.has(change.field) && isObject(change.value)) {
        const sign = routingSign(change);
        if (!/^\d{1,32}$/.test(sign.phoneNumberId)) continue;
        const account = checkWebhookAccount(accountId, brandForNumber(sign.phoneNumberId));
        if (account === 'mismatch' || account === 'conflict') {
          held += 1;
          continue;
        }
        routing += 1;
        await recordRoutingSignal(sign.phoneNumberId, sign.source);
        const counts =
          change.field === 'standby'
            ? await recordStandby(change.value, sign.phoneNumberId, accountId)
            : await recordHandover(change.value, sign.phoneNumberId);
        received += counts.received ?? 0;
        queued += counts.queued ?? 0;
        log.info(
          { field: change.field, source: sign.source, phoneNumberId: sign.phoneNumberId, ...counts },
          'WhatsApp conversation routing event',
        );
        continue;
      }
      if (change.field !== 'messages' || !isObject(change.value)) continue;
      const value = change.value;
      const phoneNumberId = String(value.metadata?.phone_number_id ?? '');
      if (!/^\d{1,32}$/.test(phoneNumberId)) continue;
      const account = checkWebhookAccount(accountId, brandForNumber(phoneNumberId));
      if (account === 'mismatch' || account === 'conflict') {
        // Ticks from another brand's account are never applied; messages are queued but held.
        held += 1;
      } else {
        statuses.push(...list(value.statuses));
      }
      if (account === 'unknown') {
        log.warn({ accountId, phoneNumberId }, 'WhatsApp webhook from an account not in the configuration');
      }

      const names = new Map(
        list(value.contacts).map((contact) => [String(contact.wa_id), contact.profile?.name]),
      );
      for (const message of list(value.messages)) {
        if (typeof message.id !== 'string' || !message.id || typeof message.from !== 'string') continue;
        received += 1;
        const isNew = await enqueueInboundLead({
          source: LEAD_SOURCES.WHATSAPP,
          externalId: message.id.slice(0, 512),
          payload: {
            phoneNumberId,
            type: String(message.type ?? '').slice(0, 30),
            ...(accountId && { accountId }),
          },
          dataEnc: encryptField(JSON.stringify({ message, profileName: names.get(message.from) ?? null })),
        });
        if (isNew) queued += 1;
      }
    }
  }

  const applied = statuses.length > 0 ? await applyStatuses(statuses) : 0;
  if (received > 0 || statuses.length > 0 || held > 0 || routing > 0) {
    log.info(
      { received, queued, statuses: statuses.length, applied, held, routing },
      'WhatsApp webhook received',
    );
  }
  if (held > 0) log.warn({ held }, "WhatsApp webhook from another brand's account: held, not processed");
  return { received, queued, statuses: statuses.length, routing };
}

/**
 * A standby copy: customer messages and echoes are queued (encrypted, like every message), ticks
 * go to the other app's messages only. Returns counts for the log (no numbers, no text).
 */
async function recordStandby(value, phoneNumberId, accountId) {
  const standby = isObject(value.standby) ? value.standby : {};
  const counts = { received: 0, queued: 0, echoes: 0, ticks: 0, skipped: 0 };
  const names = new Map(
    list(standby.contacts).map((contact) => [String(contact.wa_id), contact.profile?.name]),
  );
  for (const message of list(standby.messages)) {
    if (typeof message.id !== 'string' || !message.id) continue;
    if (!customerPhone(message.from)) {
      counts.skipped += 1; // a username without a phone number: the CRM can't make a lead of it
      continue;
    }
    counts.received += 1;
    const isNew = await enqueueInboundLead({
      source: LEAD_SOURCES.WHATSAPP,
      externalId: message.id.slice(0, 512),
      payload: {
        phoneNumberId,
        type: String(message.type ?? '').slice(0, 30),
        standby: true,
        ...(accountId && { accountId }),
      },
      dataEnc: encryptField(JSON.stringify({ message, profileName: names.get(message.from) ?? null })),
    });
    if (isNew) counts.queued += 1;
  }
  for (const echo of list(standby.message_echoes)) {
    if (typeof echo.id !== 'string' || !echo.id) continue;
    const record = echoRecord(echo);
    if (!customerPhone(record.to)) {
      counts.skipped += 1;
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
  return counts;
}

/** A messaging_handovers event: who owns the customer's chat now. */
async function recordHandover(value, phoneNumberId) {
  const phone = customerPhone(value.sender?.phone_number);
  if (!phone) return { owner: 'unknown' };
  const seconds = Number(value.timestamp);
  const at = Number.isFinite(seconds) && seconds > 0 ? new Date(seconds * 1000) : new Date();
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
