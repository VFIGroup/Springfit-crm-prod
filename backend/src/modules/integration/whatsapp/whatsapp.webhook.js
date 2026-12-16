/**
 * WhatsApp Cloud API webhook: POST /api/v1/webhooks/whatsapp (field "messages").
 *
 * Meta signs every call with the app secret (META_APP_SECRET; the same app as lead ads).
 * Each incoming message is queued in the inbound lead queue (encrypted: the sender's number and
 * what they wrote) and answered at once; the worker then adds it to the CRM (processWhatsAppMessage).
 * So a slow database or a brand not mapped yet never loses a message. Delivery ticks for messages
 * we sent ("statuses") are applied straight away.
 */
import { timingSafeEqual } from 'node:crypto';
import { config } from '#config/env.js';
import { logger } from '#config/logger.js';
import { LEAD_SOURCES } from '#constants/leads.js';
import { applyStatuses, brandForNumber, receiveMessage } from '#modules/whatsapp/whatsapp.service.js';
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

/**
 * Queues the messages of one webhook call and applies its delivery statuses.
 * Never logs phone numbers or message text.
 *
 * @returns {Promise<{ received: number, queued: number, statuses: number }>}
 */
export async function recordWhatsAppWebhook(payload, log = logger) {
  let received = 0;
  let queued = 0;
  const statuses = [];
  if (!isObject(payload) || payload.object !== 'whatsapp_business_account') {
    log.info({ object: payload?.object }, 'WhatsApp webhook: not a WhatsApp Business Account event, ignored');
    return { received, queued, statuses: 0 };
  }

  for (const entry of list(payload.entry)) {
    for (const change of list(entry.changes)) {
      if (change.field !== 'messages' || !isObject(change.value)) continue;
      const value = change.value;
      const phoneNumberId = String(value.metadata?.phone_number_id ?? '');
      if (!/^\d{1,32}$/.test(phoneNumberId)) continue;
      statuses.push(...list(value.statuses));

      const names = new Map(
        list(value.contacts).map((contact) => [String(contact.wa_id), contact.profile?.name]),
      );
      for (const message of list(value.messages)) {
        if (typeof message.id !== 'string' || !message.id || typeof message.from !== 'string') continue;
        received += 1;
        const isNew = await enqueueInboundLead({
          source: LEAD_SOURCES.WHATSAPP,
          externalId: message.id.slice(0, 512),
          payload: { phoneNumberId, type: String(message.type ?? '').slice(0, 30) },
          dataEnc: encryptField(JSON.stringify({ message, profileName: names.get(message.from) ?? null })),
        });
        if (isNew) queued += 1;
      }
    }
  }

  const applied = statuses.length > 0 ? await applyStatuses(statuses) : 0;
  if (received > 0 || statuses.length > 0) {
    log.info({ received, queued, statuses: statuses.length, applied }, 'WhatsApp webhook received');
  }
  return { received, queued, statuses: statuses.length };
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
  if (!item.dataEnc) {
    throw new InboundLeadError('NO_DATA', "The message's details are missing.", { retryable: false });
  }
  const { message, profileName } = JSON.parse(decryptField(item.dataEnc));
  const phone = normalizePhone(`+${String(message.from).replace(/\D/g, '')}`);
  if (!phone) {
    throw new InboundLeadError('INVALID_PHONE', "The sender's number is not a valid phone number.", {
      retryable: false,
    });
  }
  const { lead, outcome } = await receiveMessage({ phoneNumberId, brand, phone, profileName, message });
  return { status: 'done', lead, outcome };
}
