/**
 * WhatsApp chats (see docs/whatsapp.md).
 *
 * Incoming messages arrive through the webhook and the inbound lead queue
 * (integration/whatsapp/whatsapp.webhook.js), which calls receiveMessage(). A new chat, a chat
 * from an ad, or a message after a quiet spell is an enquiry: it goes through ingestLead(), so
 * it becomes a lead (or re-enquires the person's open lead) exactly like a Meta or website lead,
 * and distribution gives it to someone in the brand team. Every other message is just added to
 * the chat of the lead it belongs to.
 *
 * Who can see a chat is who can see its lead (lead.access.js): reading needs lead.view, replying
 * lead.update.
 */
import { randomUUID } from 'node:crypto';
import { config } from '#config/env.js';
import { logger } from '#config/logger.js';
import { LEAD_BRANDS, LEAD_LIMITS, LEAD_SOURCES } from '#constants/leads.js';
import { consentReplyFromMessage } from '#modules/audience/consent-prompt.service.js';
import { marketingBlock, optOutFromMessage } from '#modules/audience/consent.service.js';
import { isOptOutError, optOutFromRefusal } from '#modules/audience/opt-out.signals.js';
import { compactCampaign } from '#modules/integration/form-answers.js';
import { ingestInboundLead } from '#modules/integration/inbound-lead.service.js';
import { MetaGraphError } from '#modules/integration/meta/meta.graph.js';
import { findLeadInScope, leadAccessFilter } from '#modules/lead/lead.access.js';
import { Lead } from '#modules/lead/lead.model.js';
import { publish, publishTopic } from '#modules/notification/notification.bus.js';
import { Notification, NOTIFICATION_TYPES } from '#modules/notification/notification.model.js';
import { notify } from '#modules/notification/notification.service.js';
import { extensionFor, fileLink, saveFile } from '#services/file-storage.js';
import { ApiError } from '#utils/api-error.js';
import { phoneHashFor } from '#utils/contact.js';
import { decryptField, encryptField } from '#utils/field-encryption.js';
import { paginationMeta, skipFor } from '#utils/pagination.js';
import { escapeRegex } from '#utils/string.js';
import * as assistant from './ai/ai.service.js';
import { aiModel } from '#constants/ai.js';
import { historyCursor, historyMessageDTO, historyPage } from './history/history.store.js';
import * as graph from './whatsapp.graph.js';
import {
  classifyFailure,
  isBusinessInitiated,
  logSendFailure,
  recordDeliveryFailure,
  recordSendAccepted,
  recordSendFailure,
  sendingBlock,
  sendingContext,
} from './send-status.js';
import { WhatsAppPendingStatus } from './send-status.model.js';
import { profileFor, SENDING_MODES, sendingCredentials } from './sending-profile.js';
import { MESSAGE_STATUSES, STATUS_RANK, WhatsAppConversation, WhatsAppMessage } from './whatsapp.model.js';

const HOUR = 60 * 60 * 1000;
// WhatsApp's customer service window: free-form replies until 24 h after their last message.
export const REPLY_WINDOW_MS = 24 * HOUR;
// A message after this long without one from the customer counts as a new enquiry.
export const ENQUIRY_GAP_MS = 72 * HOUR;
const PAGE_SIZE = 40;
const DUPLICATE_KEY = 11000;
const TEMPLATE_CACHE_MS = 5 * 60 * 1000;
// At most one "new WhatsApp message" notification per chat in this time, however much they write.
const NOTIFY_EVERY_MS = 10 * 60 * 1000;

const brandLabel = (key) => LEAD_BRANDS.find((brand) => brand.key === key)?.label ?? key;
const clip = (value, max) => (typeof value === 'string' && value ? value.slice(0, max) : undefined);

// ---- Numbers ----

/** The brand of one of our WhatsApp numbers (by Meta's phone number id), or null. */
export const brandForNumber = (phoneNumberId) =>
  config.whatsapp.numberBrands.get(String(phoneNumberId)) ?? null;

/**
 * The WhatsApp number (phone number id) a brand starts new chats from, or null: its profile's
 * outbound number (WHATSAPP_OUTBOUND_NUMBERS, or the brand's only number). Never "the first one"
 * when a brand has several: replies always go from the chat's own number.
 */
export function numberForBrand(brand) {
  return profileFor(brand)?.phoneNumberId ?? null;
}

/** What kind of operation a message is, for the sending profile (messaging_account_id). */
export function operationFor(type) {
  if (type === 'text' || type === 'template' || type === 'interactive' || type === 'reaction') return type;
  return 'media';
}

/** Brands with a connected number (for the UI). */
export const connectedBrands = () =>
  config.whatsapp.enabled ? [...new Set(config.whatsapp.numberBrands.values())] : [];

// ---- Message content ----

const MEDIA_TYPES = new Set(['image', 'video', 'audio', 'document', 'sticker']);
const TYPE_LABELS = {
  image: 'Photo',
  video: 'Video',
  audio: 'Audio',
  document: 'Document',
  sticker: 'Sticker',
  location: 'Location',
  contacts: 'Contact',
  reaction: 'Reaction',
};

const encryptJson = (value) => encryptField(JSON.stringify(value));

function readContent(message) {
  if (!message.contentEnc) return {};
  try {
    return JSON.parse(decryptField(message.contentEnc)) ?? {};
  } catch {
    return {};
  }
}

/** A WhatsApp webhook message -> { type, content, media, referral } as stored. */
export function parseIncoming(message) {
  const type = clip(message.type, 30) ?? 'unsupported';
  const content = {};
  let media = null;
  if (type === 'text') content.text = clip(message.text?.body, 4096);
  else if (MEDIA_TYPES.has(type)) {
    const part = message[type] ?? {};
    media = {
      waMediaId: clip(String(part.id ?? ''), 64) ?? null,
      mimeType: clip(String(part.mime_type ?? '').split(';')[0], 100) ?? null,
    };
    content.text = clip(part.caption, 4096);
    content.filename = clip(part.filename, 255);
    if (type === 'audio' && part.voice) content.voice = true;
  } else if (type === 'location') {
    const place = message.location ?? {};
    content.location = {
      latitude: Number(place.latitude),
      longitude: Number(place.longitude),
      name: clip(place.name, 200),
      address: clip(place.address, 500),
    };
  } else if (type === 'contacts') {
    content.text = clip(
      (message.contacts ?? [])
        .map((card) =>
          [card.name?.formatted_name, ...(card.phones ?? []).map((phone) => phone.phone)]
            .filter(Boolean)
            .join(' '),
        )
        .join('\n'),
      1000,
    );
  } else if (type === 'button') content.text = clip(message.button?.text, 1000);
  else if (type === 'interactive') {
    const reply = message.interactive?.button_reply ?? message.interactive?.list_reply;
    content.text = clip(reply?.title, 1000);
  } else if (type === 'reaction') content.text = clip(message.reaction?.emoji, 20) ?? 'Removed a reaction';
  else if (type === 'order') content.text = 'Sent an order from the catalogue';

  const ad = message.referral;
  const referral = ad
    ? {
        sourceType: clip(ad.source_type, 20),
        sourceId: clip(String(ad.source_id ?? ''), 64),
        sourceUrl: clip(ad.source_url, 500),
        headline: clip(ad.headline, 200),
      }
    : null;
  return { type, content, media, referral };
}

/** Short text for the inbox list: "Photo: caption", "Voice message", or the text itself. */
function previewText(type, content) {
  const label = type === 'audio' && content.voice ? 'Voice message' : TYPE_LABELS[type];
  const text = content.text ?? content.filename ?? content.location?.name;
  if (label && text) return `${label}: ${text}`.slice(0, 120);
  return (text ?? label ?? 'Message').slice(0, 120);
}

/** What a quoted (replied-to) message shows: who wrote it and a short text. */
function toQuoteDTO(message) {
  const content = readContent(message);
  return {
    id: String(message._id),
    direction: message.direction,
    type: message.type,
    text: (content.text ?? content.filename ?? content.location?.name ?? '').slice(0, 160) || null,
  };
}

/** Quotes for the messages' replyTo ids, looked up in one go: Map(waMessageId -> quote). */
async function quotesFor(messages, conversationId) {
  const ids = [...new Set(messages.map((message) => message.replyTo).filter(Boolean))];
  if (ids.length === 0) return new Map();
  const quoted = await WhatsAppMessage.find({
    conversation: conversationId,
    waMessageId: { $in: ids },
  }).lean();
  return new Map(quoted.map((message) => [message.waMessageId, toQuoteDTO(message)]));
}

function toMessageDTO(message, quotes = new Map()) {
  const content = readContent(message);
  const sentBy = message.sentBy?._id ? { id: String(message.sentBy._id), name: message.sentBy.name } : null;
  return {
    id: String(message._id),
    direction: message.direction,
    type: message.type,
    text: content.text ?? null,
    filename: content.filename ?? null,
    voice: Boolean(content.voice),
    location: content.location ?? null,
    media: message.media
      ? {
          mimeType: message.media.mimeType ?? null,
          size: message.media.size ?? null,
          available: Boolean(
            message.media.key || (message.media.waMediaId && message.media.problem !== 'too_large'),
          ),
          problem: message.media.problem ?? null,
        }
      : null,
    template: message.template?.name ?? null,
    referral: message.referral
      ? { headline: message.referral.headline ?? null, sourceUrl: message.referral.sourceUrl ?? null }
      : null,
    reactions: {
      customer: message.reactions?.customer ?? null,
      business: message.reactions?.business ?? null,
    },
    replyTo: message.replyTo
      ? (quotes.get(message.replyTo) ?? { id: null, text: null, deleted: true })
      : null,
    status: message.status,
    error: message.error ? { code: message.error.code ?? null, title: message.error.title ?? null } : null,
    sentBy,
    // Sent by the AI assistant: which model (shown on the bubble), and staff's 👍 / 👎.
    ai: message.ai?.model
      ? { model: message.ai.model, label: aiModel(message.ai.model)?.label ?? message.ai.model }
      : null,
    rating: message.rating?.value ?? null,
    // 'standby': copied to the CRM while another app owned the chat; 'other_app': sent by that app.
    origin: message.origin ?? null,
    // Sent by a WhatsApp campaign (its id).
    campaign: message.campaign ? String(message.campaign) : null,
    at: message.at,
  };
}

const windowOpenUntil = (conversation) =>
  conversation?.lastInboundAt ? new Date(conversation.lastInboundAt.getTime() + REPLY_WINDOW_MS) : null;
const isWindowOpen = (conversation) => (windowOpenUntil(conversation)?.getTime() ?? 0) > Date.now();

// ---- Live updates ----

/** Live updates for open chats and inboxes (GET /whatsapp/stream filters them by lead scope). */
export const WHATSAPP_TOPIC = 'whatsapp';

/**
 * Tells every open WhatsApp screen that may show this lead that its chat changed (new message,
 * ticks, read). The lead's owner also hears it on their notification stream (menu badge).
 * Only the lead id reaches the browser; it then reloads the chat through the scoped API.
 *
 * @param {object} lead  with assignedTo, team and region (for the scope check)
 * @param {'message'|'sent'|'status'|'reaction'|'read'} [kind]  what changed: only a new customer
 *   message makes an open chat mark itself read
 */
export function publishChat(lead, kind = 'message') {
  if (!lead) return;
  const leadId = String(lead._id);
  const idOf = (value) => (value ? String(value._id ?? value) : null);
  publishTopic(WHATSAPP_TOPIC, {
    leadId,
    kind,
    lead: { assignedTo: idOf(lead.assignedTo), team: idOf(lead.team), region: idOf(lead.region) },
  });
  if (lead.assignedTo) publish(idOf(lead.assignedTo), { type: 'whatsapp', leadId, kind });
}

// ---- Conversations ----

/** Finds or creates the chat between one of our numbers and a customer. */
async function upsertConversation({ phoneNumberId, brand, phone, phoneHash, phoneEnc }) {
  const filter = { phoneNumberId, phoneHash };
  const update = {
    $setOnInsert: { phoneNumberId, phoneHash, brand, phoneEnc: phoneEnc ?? encryptField(phone) },
  };
  try {
    return await WhatsAppConversation.findOneAndUpdate(filter, update, {
      upsert: true,
      returnDocument: 'after',
    });
  } catch (error) {
    // Created by a parallel request a moment ago.
    if (error.code === DUPLICATE_KEY) return WhatsAppConversation.findOne(filter);
    throw error;
  }
}

/**
 * Points the chat at `leadId`. A chat follows the person's current lead; the lead it leaves
 * drops out of the WhatsApp inbox (its drawer still shows the chat).
 */
async function linkConversation(conversation, leadId) {
  const previous = conversation.lead ? String(conversation.lead) : null;
  if (previous === String(leadId)) return;
  await WhatsAppConversation.updateOne({ _id: conversation._id }, { $set: { lead: leadId } });
  if (previous) await Lead.updateOne({ _id: previous }, { $set: { whatsappAt: null, whatsappUnread: 0 } });
  conversation.lead = leadId;
}

/** The chat shown on a lead: the person's chat with the brand's number (latest, if several). */
function conversationForLead(lead) {
  return WhatsAppConversation.findOne({ brand: lead.brand, phoneHash: lead.phoneHash }).sort({
    lastMessageAt: -1,
  });
}

// ---- Receiving ----

function leadInput({ brand, phone, profileName, waMessageId, at, referral }) {
  const name = (profileName ?? '').replace(/\s+/g, ' ').trim().slice(0, LEAD_LIMITS.name);
  return {
    name: name || 'WhatsApp contact',
    phone,
    brand,
    source: LEAD_SOURCES.WHATSAPP,
    sourceRef: waMessageId,
    receivedAt: at,
    campaign: referral
      ? compactCampaign({
          name: 'Click to WhatsApp',
          adId: referral.sourceType === 'ad' ? referral.sourceId : undefined,
          adName: referral.headline,
          formName: 'WhatsApp ad',
        })
      : compactCampaign({ formName: 'WhatsApp chat' }),
    formAnswers: referral?.sourceUrl ? [{ question: 'Ad link', answer: referral.sourceUrl }] : [],
  };
}

function mediaKey(mimeType, at = new Date()) {
  const month = String(at.getUTCMonth() + 1).padStart(2, '0');
  return `whatsapp/${at.getUTCFullYear()}/${month}/${randomUUID()}.${extensionFor(mimeType)}`;
}

/** Downloads a received file and keeps a copy. Never throws: the message is shown without it. */
async function storeMedia(message, phoneNumberId) {
  try {
    const { buffer, mimeType, size } = await graph.downloadMedia(message.media.waMediaId, phoneNumberId);
    const key = mediaKey(mimeType);
    await saveFile(key, buffer, { contentType: mimeType });
    const media = { ...(message.media.toObject?.() ?? message.media), key, mimeType, size, problem: null };
    await WhatsAppMessage.updateOne({ _id: message._id }, { $set: { media } });
    message.media = media;
  } catch (error) {
    const problem = error instanceof graph.MediaTooLargeError ? 'too_large' : 'download_failed';
    logger.warn({ err: error, messageId: String(message._id), problem }, 'WhatsApp file not downloaded');
    const set = { 'media.problem': problem };
    if (error.size) set['media.size'] = error.size;
    await WhatsAppMessage.updateOne({ _id: message._id }, { $set: set });
    message.media.problem = problem;
  }
}

/**
 * Adds one incoming message (from the inbound queue). Safe to run twice for the same message.
 *
 * @param {object} input
 * @param {string} input.phoneNumberId  our number that received it
 * @param {string} input.brand
 * @param {string} input.phone          the sender, E.164
 * @param {string} [input.profileName]  their WhatsApp name
 * @param {object} input.message        the webhook's message object
 * @returns {Promise<{ lead: object|null, outcome: string }>}
 */
export async function receiveMessage({ phoneNumberId, brand, phone, profileName, message, standby = false }) {
  const waMessageId = String(message.id);
  const seconds = Number(message.timestamp);
  const at = Number.isFinite(seconds) && seconds > 0 ? new Date(seconds * 1000) : new Date();
  const parsed = parseIncoming(message);
  const phoneHash = phoneHashFor(phone);
  // STOP: opted out of the brand's marketing. The webhook did this already; this makes sure of it
  // (once per message). Everything else about the message goes on as usual.
  const optedOut = await optOutFromMessage({ brand, e164: phone, message, at });
  // A tap on one of our consent requests' buttons (never from a copy another app owns).
  if (!standby && !optedOut) await consentReplyFromMessage({ brand, e164: phone, message, at });

  // A reaction changes the message it's on, like in WhatsApp; it is not a message of its own.
  if (parsed.type === 'reaction') return receiveReaction({ phoneNumberId, phoneHash, message, at });

  const stored = await WhatsAppMessage.findOne({ waMessageId }).select('conversation').lean();
  if (stored) {
    const chat = await WhatsAppConversation.findById(stored.conversation).select('lead').lean();
    return { lead: chat?.lead ?? null, outcome: 'message_duplicate' };
  }

  const conversation = await upsertConversation({ phoneNumberId, brand, phone, phoneHash });
  let lead = conversation.lead
    ? await Lead.findById(conversation.lead).select('name isOpen assignedTo')
    : null;

  // A new chat, a chat from an ad, or a message after a quiet spell is an enquiry.
  const quiet = !conversation.lastInboundAt || at - conversation.lastInboundAt > ENQUIRY_GAP_MS;
  let outcome = 'message';
  if (!lead || !lead.isOpen || parsed.referral || quiet) {
    const result = await ingestInboundLead(
      leadInput({ brand, phone, profileName, waMessageId, at, referral: parsed.referral }),
    );
    outcome = result.outcome;
    lead = await Lead.findById(result.lead).select('name isOpen assignedTo');
    await WhatsAppConversation.updateOne({ _id: conversation._id }, { $set: { enquiryAt: at } });
  }
  await linkConversation(conversation, lead._id);

  let saved;
  try {
    saved = await WhatsAppMessage.create({
      conversation: conversation._id,
      waMessageId,
      direction: 'in',
      type: parsed.type,
      contentEnc: encryptJson(parsed.content),
      media: parsed.media,
      referral: parsed.referral,
      replyTo: clip(message.context?.id, 256) ?? null,
      status: MESSAGE_STATUSES.RECEIVED,
      origin: standby ? 'standby' : null,
      at,
    });
  } catch (error) {
    if (error.code === DUPLICATE_KEY) return { lead: lead._id, outcome: 'message_duplicate' };
    throw error;
  }

  // Timestamps only move forward (a retried message can be older than the latest one).
  await WhatsAppConversation.updateOne(
    { _id: conversation._id },
    {
      $max: { lastInboundAt: at },
      $inc: { inboundSeq: 1 },
      ...(profileName && { $set: { profileName: clip(profileName, 100) } }),
    },
  );
  await updateOwnership(conversation._id, { owned: !standby, at, source: 'standby' });
  await WhatsAppConversation.updateOne(
    { _id: conversation._id, $or: [{ lastMessageAt: null }, { lastMessageAt: { $lte: at } }] },
    {
      $set: {
        lastMessageAt: at,
        lastDirection: 'in',
        lastFromOtherApp: false,
        previewEnc: encryptField(previewText(parsed.type, parsed.content)),
      },
    },
  );
  const updated = await Lead.findOneAndUpdate(
    { _id: lead._id },
    { $max: { whatsappAt: at }, $inc: { whatsappUnread: 1 } },
    {
      returnDocument: 'after',
      projection: { name: 1, brand: 1, assignedTo: 1, team: 1, region: 1, whatsappUnread: 1 },
    },
  );

  if (saved.media?.waMediaId) await storeMedia(saved, phoneNumberId);

  // One notification per unread spell (and at most one per chat every 10 minutes), not one per message.
  if (updated?.assignedTo && updated.whatsappUnread === 1) {
    const recent = await Notification.exists({
      user: updated.assignedTo,
      lead: updated._id,
      type: NOTIFICATION_TYPES.WHATSAPP_MESSAGE,
      createdAt: { $gte: new Date(Date.now() - NOTIFY_EVERY_MS) },
    });
    if (!recent) {
      notify([updated.assignedTo], {
        type: NOTIFICATION_TYPES.WHATSAPP_MESSAGE,
        title: `WhatsApp message from ${updated.name}`,
        body: brandLabel(updated.brand),
        lead: updated._id,
        data: { link: `/whatsapp?chat=${updated._id}` },
      });
    }
  }
  publishChat(updated);
  // The AI assistant (if on for this brand) answers or suggests a reply, a few seconds later.
  // Never for a standby copy: another app owns that chat. Nor to a bare STOP: it needs no answer.
  if (!standby && !optedOut) assistant.onIncomingMessage(conversation._id);
  return { lead: lead._id, outcome };
}

// ---- Conversation Routing: chats another app owns (see docs/whatsapp.md) ----

/**
 * Who owns the chat, from what reached the CRM (Meta has no API to ask). `owned`: a customer
 * message as the owner, or a "control passed" to us. Otherwise a standby copy or a "control
 * taken": the chat becomes read-only, unless the CRM already owned it at a later time (events
 * can arrive out of order).
 */
async function updateOwnership(conversationId, { owned, at, source }) {
  if (owned) {
    await WhatsAppConversation.updateOne({ _id: conversationId }, { $max: { ownedAt: at } });
    await WhatsAppConversation.updateOne(
      { _id: conversationId, 'standby.at': { $lte: at } },
      { $set: { standby: null } },
    );
    return;
  }
  // A handover is an explicit change, so it wins over an owned message of the same second; a
  // standby copy only counts if it is newer than the last message the CRM got as the owner.
  const notOwnedSince = source === 'control_taken' ? { $lte: at } : { $lt: at };
  await WhatsAppConversation.updateOne(
    { _id: conversationId, $or: [{ ownedAt: null }, { ownedAt: notOwnedSince }] },
    [
      {
        $set: {
          standby: {
            since: { $ifNull: ['$standby.since', at] },
            at: { $max: ['$standby.at', at] },
            source,
          },
        },
      },
    ],
    { updatePipeline: true },
  );
}

/**
 * A "messaging_handovers" webhook for one customer: `control_passed` gives us the chat,
 * `control_taken` takes it away. Nothing happens for a customer the CRM has no chat with.
 */
export async function receiveHandover({ phoneNumberId, phone, type, at = new Date() }) {
  if (!['control_passed', 'control_taken'].includes(type)) return false;
  return changeOwner({ phoneNumberId, phone, owned: type === 'control_passed', at, source: 'control_taken' });
}

/**
 * A standby copy of a customer's message the CRM may not keep (the brand isn't in
 * WHATSAPP_STANDBY_LEADS): nothing of it is stored, but a chat the CRM already has with that
 * customer becomes read-only, since another app owns it now. Returns whether there was a chat.
 */
export function receiveStandbySign({ phoneNumberId, phone, at = new Date() }) {
  return changeOwner({ phoneNumberId, phone, owned: false, at, source: 'standby' });
}

async function changeOwner({ phoneNumberId, phone, owned, at, source }) {
  const conversation = await WhatsAppConversation.findOne({ phoneNumberId, phoneHash: phoneHashFor(phone) })
    .select('_id lead')
    .lean();
  if (!conversation) return false;
  await updateOwnership(conversation._id, { owned, at, source });
  if (conversation.lead) {
    publishChat(await Lead.findById(conversation.lead).select('assignedTo team region').lean(), 'status');
  }
  return true;
}

/** What a standby "echo" (a message another app sent) shows: its text or caption, or its template. */
function echoContent(echo) {
  const text =
    echo.text ?? (typeof echo.caption === 'string' ? echo.caption : null) ?? echo.interactiveText ?? null;
  return { content: text ? { text: clip(text, 4096) } : {}, template: echo.template ?? null };
}

/**
 * A message another app sent on a chat the CRM already has (a standby echo): kept, read-only, as
 * the business's reply, so staff see the whole conversation. Never starts a chat or a lead, and
 * never counts as a CRM send. Returns the queue result.
 */
export async function receiveEcho({ phoneNumberId, phone, echo }) {
  const waMessageId = clip(echo.id, 256);
  if (!waMessageId) return { status: 'ignored', outcome: 'echo_invalid', note: 'No message id' };
  const conversation = await WhatsAppConversation.findOne({ phoneNumberId, phoneHash: phoneHashFor(phone) });
  if (!conversation) {
    return {
      status: 'ignored',
      outcome: 'echo_no_chat',
      note: 'Sent by another app to someone with no chat here',
    };
  }
  const seconds = Number(echo.timestamp);
  const at = Number.isFinite(seconds) && seconds > 0 ? new Date(seconds * 1000) : new Date();
  const type = clip(echo.type, 30) || 'unsupported';
  const { content, template } = echoContent(echo);
  try {
    await WhatsAppMessage.create({
      conversation: conversation._id,
      waMessageId,
      direction: 'out',
      type,
      contentEnc: encryptJson(content),
      template,
      status: MESSAGE_STATUSES.SENT,
      origin: 'other_app',
      at,
    });
  } catch (error) {
    if (error.code === DUPLICATE_KEY)
      return { status: 'done', lead: conversation.lead, outcome: 'echo_duplicate' };
    throw error;
  }
  await WhatsAppConversation.updateOne(
    { _id: conversation._id, $or: [{ lastMessageAt: null }, { lastMessageAt: { $lte: at } }] },
    {
      $set: {
        lastMessageAt: at,
        lastDirection: 'out',
        lastFromOtherApp: true,
        previewEnc: encryptField(previewText(template ? 'template' : type, content)),
        // Someone answered (in the other app): the CRM's AI steps back, as after a staff reply.
        'ai.humanAt': at,
        'ai.suggestionEnc': null,
        'ai.suggestionForSeq': null,
      },
    },
  );
  if (conversation.lead) {
    await Lead.updateOne({ _id: conversation.lead }, { $max: { whatsappAt: at } });
    publishChat(await Lead.findById(conversation.lead).select('assignedTo team region').lean(), 'sent');
  }
  return { status: 'done', lead: conversation.lead, outcome: 'echo' };
}

/** A failed status meaning "this person turned marketing off", for a message stored here. */
async function optOutForStatus(waMessageId, code, { otherApp = false } = {}) {
  if (!isOptOutError(code)) return;
  const message = await WhatsAppMessage.findOne({
    waMessageId,
    direction: 'out',
    origin: otherApp ? 'other_app' : { $ne: 'other_app' },
  })
    .select('conversation')
    .lean();
  if (!message) return;
  const chat = await WhatsAppConversation.findById(message.conversation).select('brand phoneHash').lean();
  await optOutFromRefusal({ brand: chat?.brand, phoneHash: chat?.phoneHash, code, waMessageId });
}

/**
 * Ticks from standby ("statuses" of messages another app sent): applied only to that app's
 * messages kept here, and only sent / delivered / read. Never to the CRM's own messages, and
 * never counted against a number. Returns how many were applied.
 */
export async function applyStandbyStatuses(statuses) {
  let applied = 0;
  for (const update of statuses) {
    const waMessageId = typeof update?.id === 'string' ? update.id.slice(0, 256) : null;
    if (waMessageId && update.status === MESSAGE_STATUSES.FAILED) {
      // The other app's message was refused because the person turned marketing off: the same
      // opt-out as for our own messages (docs/whatsapp-audience.md, "Opt-out signals").
      await optOutForStatus(waMessageId, update.errors?.[0]?.code, { otherApp: true });
      continue;
    }
    if (!waMessageId || !['sent', 'delivered', 'read'].includes(update.status)) continue;
    const change = statusChange(update);
    if (change && (await applyStatusChange(waMessageId, change, { otherApp: true }))) applied += 1;
  }
  return applied;
}

/** The chat's read-only block (another app owns it), in the shape of sendingBlock(), or null. */
function readOnlyBlock(conversation) {
  if (!conversation?.standby) return null;
  return {
    reason: 'standby',
    code: 'WHATSAPP_READ_ONLY',
    message:
      'Another app (for example ConvertWay) is handling this chat on WhatsApp, so the CRM only keeps a read-only copy. Reply from that app.',
  };
}

function assertNotReadOnly(conversation) {
  const block = readOnlyBlock(conversation);
  if (block) throw ApiError.conflict(block.message, { code: block.code, details: { reason: block.reason } });
}

/**
 * The customer reacted to a message (or removed their reaction: empty emoji). Updates that
 * message; a new reaction also moves the chat up, without counting as unread.
 */
async function receiveReaction({ phoneNumberId, phoneHash, message, at }) {
  const targetId = clip(message.reaction?.message_id, 256);
  const emoji = clip(message.reaction?.emoji, 16) ?? null;
  const conversation = await WhatsAppConversation.findOne({ phoneNumberId, phoneHash });
  if (!conversation || !targetId) return { lead: conversation?.lead ?? null, outcome: 'reaction_ignored' };

  const target = await WhatsAppMessage.findOne({ conversation: conversation._id, waMessageId: targetId });
  if (!target) return { lead: conversation.lead, outcome: 'reaction_ignored' };
  // The whole object is written: messages stored before reactions existed have `reactions: null`.
  await WhatsAppMessage.updateOne(
    { _id: target._id },
    {
      $set: {
        reactions: {
          customer: emoji,
          business: target.reactions?.business ?? null,
          businessBy: target.reactions?.businessBy ?? null,
        },
      },
    },
  );

  if (emoji) {
    const quoted = toQuoteDTO(target).text;
    await WhatsAppConversation.updateOne(
      { _id: conversation._id, $or: [{ lastMessageAt: null }, { lastMessageAt: { $lte: at } }] },
      {
        $set: {
          lastMessageAt: at,
          lastDirection: 'in',
          lastFromOtherApp: false,
          previewEnc: encryptField(`Reacted ${emoji}${quoted ? ` to “${quoted}”` : ''}`.slice(0, 120)),
        },
      },
    );
    if (conversation.lead) await Lead.updateOne({ _id: conversation.lead }, { $max: { whatsappAt: at } });
  }
  if (conversation.lead)
    publishChat(await Lead.findById(conversation.lead).select('assignedTo team region').lean(), 'reaction');
  return { lead: conversation.lead, outcome: 'reaction' };
}

/**
 * What Meta says it charges for a message we sent (a status's "pricing": billable, category,
 * model, type; no amounts), kept for WhatsApp → Templates → Analytics. Whatever order the
 * statuses come in, the latest one Meta sends is kept.
 */
async function recordPricing(waMessageId, pricing) {
  const kept = pricingOf(pricing);
  if (!kept) return;
  await WhatsAppMessage.updateOne(
    { waMessageId, direction: 'out', origin: { $ne: 'other_app' } },
    { $set: { pricing: kept } },
  );
}

/** What is kept of a status's "pricing", or null. */
function pricingOf(pricing) {
  if (!pricing || typeof pricing !== 'object') return null;
  const text = (value, max) => (typeof value === 'string' && value ? value.slice(0, max) : null);
  return {
    billable: typeof pricing.billable === 'boolean' ? pricing.billable : null,
    category: text(pricing.category, 40),
    model: text(pricing.pricing_model ?? pricing.model, 20),
    type: text(pricing.type, 40),
  };
}

/** One webhook status -> the change it makes to our stored message, or null to ignore it. */
function statusChange(update) {
  const status = update?.status;
  if (status === MESSAGE_STATUSES.FAILED) {
    const problem = update.errors?.[0] ?? {};
    return {
      status,
      filter: { status: { $in: ['pending', 'sent', 'delivered'] } },
      set: {
        status,
        error: {
          code: Number.isFinite(Number(problem.code)) ? Number(problem.code) : null,
          title: clip(problem.error_data?.details ?? problem.title ?? problem.message, 300) ?? null,
        },
      },
    };
  }
  if (status in STATUS_RANK) {
    const lower = Object.keys(STATUS_RANK).filter((key) => STATUS_RANK[key] < STATUS_RANK[status]);
    return { status, filter: { status: { $in: lower } }, set: { status } };
  }
  return null;
}

const PENDING_STATUS_MS = 15 * 60 * 1000;

/**
 * Applies one change to our message with that WhatsApp id (or, with `otherApp`, to a message
 * another app sent, from a standby tick). Returns the message, or null.
 */
async function applyStatusChange(waMessageId, change, { otherApp = false } = {}) {
  const message = await WhatsAppMessage.findOneAndUpdate(
    {
      waMessageId,
      direction: 'out',
      origin: otherApp ? 'other_app' : { $ne: 'other_app' },
      ...change.filter,
    },
    { $set: change.set },
    { projection: { conversation: 1, type: 1 } },
  );
  if (!message) return null;
  const chat = await WhatsAppConversation.findById(message.conversation)
    .select('lead phoneNumberId brand phoneHash')
    .lean();
  if (change.status === MESSAGE_STATUSES.FAILED && isOptOutError(change.set.error?.code)) {
    await optOutFromRefusal({
      brand: chat?.brand,
      phoneHash: chat?.phoneHash,
      code: change.set.error.code,
      waMessageId,
    });
  }
  // Meta took the message, then reported it failed for the number's own reasons (not the
  // customer's): that counts against the number like a refused send.
  if (change.status === MESSAGE_STATUSES.FAILED && chat?.phoneNumberId && change.set.error?.code) {
    await recordDeliveryFailure(chat.phoneNumberId, change.set.error, {
      operation: operationFor(message.type),
    }).catch((error) => logger.warn({ err: error }, 'Could not record the WhatsApp delivery failure'));
  }
  if (chat?.lead)
    publishChat(await Lead.findById(chat.lead).select('assignedTo team region').lean(), 'status');
  return message;
}

/**
 * Delivery ticks and failures for messages we sent (webhook `statuses`). Ticks only move
 * forward, whatever order they arrive in. A tick for a message we haven't stored yet (the webhook
 * was quicker than our save) is kept 15 minutes and applied when the message is saved; ticks for
 * messages sent from another tool are never applied to anything.
 */
export async function applyStatuses(statuses) {
  let applied = 0;
  for (const update of statuses) {
    const waMessageId = typeof update?.id === 'string' ? update.id.slice(0, 256) : null;
    if (!waMessageId) continue;
    await recordPricing(waMessageId, update?.pricing);
    const change = statusChange(update);
    if (!change) continue;
    if (await applyStatusChange(waMessageId, change)) {
      applied += 1;
      continue;
    }
    if (await WhatsAppMessage.exists({ waMessageId })) continue; // ours, already further along
    await WhatsAppPendingStatus.updateOne(
      { waMessageId, status: change.status },
      {
        $setOnInsert: {
          waMessageId,
          status: change.status,
          error: change.set.error ?? null,
          pricing: pricingOf(update.pricing),
          expiresAt: new Date(Date.now() + PENDING_STATUS_MS),
        },
      },
      { upsert: true },
    ).catch((error) => {
      if (error.code !== DUPLICATE_KEY) throw error;
    });
  }
  return applied;
}

/** Ticks that arrived before the message was stored, applied in order. Returns how many. */
async function applyPendingStatuses(waMessageId) {
  const pending = await WhatsAppPendingStatus.find({ waMessageId }).lean();
  if (pending.length === 0) return 0;
  let applied = 0;
  const order = (status) => (status === MESSAGE_STATUSES.FAILED ? 99 : (STATUS_RANK[status] ?? -1));
  for (const item of pending.sort((a, b) => order(a.status) - order(b.status))) {
    const change = statusChange({
      status: item.status,
      errors: item.error ? [{ code: item.error.code, title: item.error.title }] : [],
    });
    if (change && (await applyStatusChange(waMessageId, change))) applied += 1;
    await recordPricing(waMessageId, item.pricing);
  }
  await WhatsAppPendingStatus.deleteMany({ waMessageId });
  return applied;
}

// ---- Reading ----

/**
 * One page of a person's chat with a brand, newest first (one more than PAGE_SIZE when there are
 * more): live messages, and the ones imported from before the CRM (history/). Those are in their
 * own collection, read only here. `before`: the id of a message of either kind.
 */
async function chatPage(lead, conversation, before) {
  const liveFilter = conversation ? { conversation: conversation._id } : null;
  let historyBefore = null;
  if (before) {
    const cursor = conversation
      ? await WhatsAppMessage.findOne({ _id: before, conversation: conversation._id }).select('at').lean()
      : null;
    if (cursor) {
      liveFilter.$or = [{ at: { $lt: cursor.at } }, { at: cursor.at, _id: { $lt: cursor._id } }];
      historyBefore = { at: cursor.at };
    } else {
      historyBefore = await historyCursor(lead, before);
      if (historyBefore && liveFilter) liveFilter.at = { $lt: historyBefore.at };
    }
  }
  const [live, history] = await Promise.all([
    liveFilter
      ? WhatsAppMessage.find(liveFilter)
          .sort({ at: -1, _id: -1 })
          .limit(PAGE_SIZE + 1)
          .populate('sentBy', 'name')
          .lean()
      : [],
    historyPage(lead, { before: historyBefore, limit: PAGE_SIZE + 1 }),
  ]);
  if (history.length === 0) return live;
  // Same second: the live message counts as the newer one (as the cursor above does).
  const isHistory = new Set(history);
  return [...live, ...history]
    .sort((a, b) => b.at - a.at || Number(isHistory.has(a)) - Number(isHistory.has(b)))
    .slice(0, PAGE_SIZE + 1);
}

/**
 * A lead's chat: the messages (newest PAGE_SIZE, or older ones before `before`, a message id)
 * and whether the viewer can reply now.
 */
export async function getLeadChat(actor, leadId, { before } = {}) {
  const lead = await findLeadInScope(actor, leadId);
  const conversation = await conversationForLead(lead);
  const phoneNumberId = conversation?.phoneNumberId ?? numberForBrand(lead.brand);

  const messages = await chatPage(lead, conversation, before);
  const hasMore = messages.length > PAGE_SIZE;
  const connected = Boolean(
    config.whatsapp.enabled &&
    (phoneNumberId ? brandForNumber(phoneNumberId) : connectedBrands().includes(lead.brand)),
  );
  // Why the CRM won't send from this chat's number now (send-status.js), or null.
  let block = readOnlyBlock(conversation);
  if (connected && !block) {
    block = phoneNumberId
      ? await sendingBlock(phoneNumberId, 'text')
      : {
          reason: 'no_outbound_number',
          code: 'WHATSAPP_NO_NUMBER',
          message: `${brandLabel(lead.brand)} has several WhatsApp numbers and none is set for new chats, so the CRM can't start one.`,
        };
  }
  // Templates can be refused while replies still go (no payment method on the account).
  const templateBlock =
    connected && !block && phoneNumberId ? await sendingBlock(phoneNumberId, 'template') : null;
  return {
    chat: {
      connected,
      canSend: !block,
      sendBlock: block ? { reason: block.reason, code: block.code, message: block.message } : null,
      templateBlock: templateBlock
        ? { reason: templateBlock.reason, code: templateBlock.code, message: templateBlock.message }
        : null,
      brand: lead.brand,
      started: Boolean(conversation),
      // Another app owns this chat (Conversation Routing): the CRM has a read-only copy.
      readOnly: conversation?.standby
        ? { since: conversation.standby.since ?? null, source: conversation.standby.source ?? 'standby' }
        : null,
      profileName: conversation?.profileName ?? null,
      windowOpenUntil: windowOpenUntil(conversation),
      unread: lead.whatsappUnread ?? 0,
      templatesAvailable: templatesConfigured(lead.brand),
      ai: await assistant.chatAiState(lead.brand, conversation),
    },
    messages: await (async () => {
      const page = messages.slice(0, PAGE_SIZE).reverse();
      const quotes = conversation ? await quotesFor(page, conversation._id) : new Map();
      return page.map((message) =>
        message.body ? historyMessageDTO(message) : toMessageDTO(message, quotes),
      );
    })(),
    hasMore,
  };
}

/**
 * Marks a lead's chat as read, for everyone (one shared inbox, like one WhatsApp phone): whoever
 * opens the chat has seen it. The customer then sees blue ticks.
 */
export async function markChatRead(actor, leadId) {
  const lead = await findLeadInScope(actor, leadId);
  if (!lead.whatsappUnread) return { unread: 0 };

  await Lead.updateOne({ _id: lead._id }, { $set: { whatsappUnread: 0 } });
  const conversation = await conversationForLead(lead);
  const last = conversation
    ? await WhatsAppMessage.findOne({ conversation: conversation._id, direction: 'in' })
        .sort({ at: -1 })
        .lean()
    : null;
  if (last?.waMessageId && config.whatsapp.enabled && !conversation.standby)
    sendReadReceipt(conversation.phoneNumberId, last.waMessageId);
  publishChat(lead, 'read');
  return { unread: 0 };
}

/**
 * Blue ticks, when the number may send at all (not when its sending is off, disabled or
 * misconfigured). Never throws; a refusal is logged, not counted against the number.
 */
function sendReadReceipt(phoneNumberId, waMessageId) {
  (async () => {
    if (await sendingBlock(phoneNumberId, 'read')) return;
    const context = await sendingContext(phoneNumberId, 'read');
    try {
      await graph.markMessageRead(context, waMessageId);
    } catch (error) {
      logSendFailure(context, 'read', error);
    }
  })().catch((error) => logger.warn({ err: error }, 'Could not mark the WhatsApp message as read'));
}

/** Chats the viewer can see (through their leads), latest message first. */
export async function listInbox(actor, { page, limit, unread, brand, mine, q }) {
  const conditions = [leadAccessFilter(actor), { whatsappAt: { $type: 'date' } }];
  if (unread) conditions.push({ whatsappUnread: { $gt: 0 } });
  if (brand) conditions.push({ brand });
  if (mine) conditions.push({ assignedTo: actor.id });
  // Search by name, like the lead search (name words start with what was typed).
  if (q) conditions.push({ nameKeys: { $regex: `^${escapeRegex(q.trim().toLowerCase())}` } });
  const filter = { $and: conditions };

  const [leads, total] = await Promise.all([
    Lead.find(filter)
      .sort({ whatsappAt: -1, _id: -1 })
      .skip(skipFor({ page, limit }))
      .limit(limit)
      .select('name brand status isOpen assignedTo whatsappAt whatsappUnread')
      .populate('assignedTo', 'name')
      .lean(),
    Lead.countDocuments(filter),
  ]);
  const conversations = await WhatsAppConversation.find({ lead: { $in: leads.map((lead) => lead._id) } })
    .select('lead previewEnc lastDirection lastFromOtherApp lastInboundAt profileName')
    .lean();
  const byLead = new Map(conversations.map((conversation) => [String(conversation.lead), conversation]));

  return {
    chats: leads.map((lead) => {
      const conversation = byLead.get(String(lead._id));
      let preview;
      try {
        preview = conversation?.previewEnc ? decryptField(conversation.previewEnc) : null;
      } catch {
        preview = null;
      }
      return {
        lead: {
          id: String(lead._id),
          name: lead.name,
          brand: lead.brand,
          status: lead.status,
          isOpen: lead.isOpen,
          assignedTo: lead.assignedTo
            ? { id: String(lead.assignedTo._id), name: lead.assignedTo.name }
            : null,
        },
        lastMessageAt: lead.whatsappAt,
        unread: lead.whatsappUnread ?? 0,
        preview,
        lastDirection: conversation?.lastDirection ?? null,
        lastFromOtherApp: Boolean(conversation?.lastFromOtherApp),
        windowOpenUntil: windowOpenUntil(conversation),
      };
    }),
    pagination: paginationMeta({ page, limit }, total),
  };
}

/** For the menu badge: the viewer's own chats with unread messages (not ones in History). */
export async function inboxSummary(actor) {
  if (!config.whatsapp.enabled) return { enabled: false, mine: 0 };
  const mine = await Lead.countDocuments({
    assignedTo: actor.id,
    whatsappUnread: { $gt: 0 },
    isHistory: { $ne: true },
  });
  return { enabled: true, mine };
}

/** A short-lived link to a message's file, after checking the viewer can see the chat. */
export async function mediaLink(actor, messageId) {
  const message = await WhatsAppMessage.findById(messageId);
  if (!message?.media) throw ApiError.notFound('File not found');
  const conversation = await WhatsAppConversation.findById(message.conversation)
    .select('brand phoneHash phoneNumberId')
    .lean();
  const visible =
    conversation &&
    (await Lead.exists({
      $and: [{ brand: conversation.brand, phoneHash: conversation.phoneHash }, leadAccessFilter(actor)],
    }));
  if (!visible) throw ApiError.notFound('File not found');

  // Not kept yet (the download failed when it arrived): try again while WhatsApp still has it.
  if (
    !message.media.key &&
    message.media.waMediaId &&
    message.media.problem !== 'too_large' &&
    config.whatsapp.enabled
  ) {
    await storeMedia(message, conversation.phoneNumberId);
  }
  if (!message.media.key) {
    throw ApiError.conflict(
      message.media.problem === 'too_large'
        ? 'This file is too big to keep in the CRM. Ask them to send it another way.'
        : "This file couldn't be downloaded from WhatsApp.",
      { code: 'WHATSAPP_FILE_UNAVAILABLE' },
    );
  }
  const link = await fileLink(message.media.key, { contentType: message.media.mimeType });
  return { ...link, mimeType: message.media.mimeType, filename: readContent(message).filename ?? null };
}

// ---- Sending ----

const errorLabel = (error) => `Meta error ${error.code ?? '?'}${error.subcode ? `/${error.subcode}` : ''}`;

/**
 * A Meta failure as the API's answer, logged once with Meta's diagnostics (never secrets or the
 * customer's details). Error 10 / 2593181 is a permission refusal; its cause isn't confirmed, so
 * the message doesn't name one.
 */
function sendError(error, context = null, operation = 'text') {
  if (!(error instanceof MetaGraphError)) return error;
  const kind = logSendFailure(context, operation, error);
  if (error.code === 131047) {
    return ApiError.conflict(
      "It's been more than 24 hours since their last message, so WhatsApp only allows a template now.",
      { code: 'WHATSAPP_WINDOW_CLOSED' },
    );
  }
  if (error.isTokenError) {
    return new ApiError(
      503,
      "WhatsApp refused the CRM's access. An admin needs to check the WhatsApp token.",
      {
        code: 'WHATSAPP_ACCESS',
      },
    );
  }
  if (kind === 'authorization') {
    return ApiError.conflict(
      `WhatsApp refused to let the CRM send from this number (${errorLabel(error)}: a permission refusal whose cause isn't confirmed). Reply from ConvertWay for now.`,
      {
        code: 'WHATSAPP_SEND_REFUSED',
        details: { meta: { code: error.code, subcode: error.subcode, fbtraceId: error.fbtraceId ?? null } },
      },
    );
  }
  if (kind === 'thread_control') {
    return ApiError.conflict(
      `Another app (for example ConvertWay) is handling this chat on WhatsApp right now, so WhatsApp didn't let the CRM reply (${errorLabel(error)}). Reply from that app for now.`,
      {
        code: 'WHATSAPP_NOT_THREAD_OWNER',
        details: { meta: { code: error.code, subcode: error.subcode, fbtraceId: error.fbtraceId ?? null } },
      },
    );
  }
  if (kind === 'payment') {
    return isBusinessInitiated(operation)
      ? ApiError.conflict(
          `WhatsApp refused this template: the number's WhatsApp account has no valid payment method (${errorLabel(error)}). Replies to customers who wrote in the last 24 hours still go.`,
          {
            code: 'WHATSAPP_BUSINESS_INITIATED_RESTRICTED',
            details: {
              meta: { code: error.code, subcode: error.subcode, fbtraceId: error.fbtraceId ?? null },
            },
          },
        )
      : ApiError.conflict(
          `WhatsApp refused this reply because of the account's payment method (${errorLabel(error)}): the number's free monthly allowance may be used up. The CRM won't send from this number until a Developer lets staff try again. Reply from ConvertWay for now.`,
          {
            code: 'WHATSAPP_SEND_BLOCKED',
            details: {
              meta: { code: error.code, subcode: error.subcode, fbtraceId: error.fbtraceId ?? null },
            },
          },
        );
  }
  if (kind === 'account') {
    return ApiError.conflict(
      `WhatsApp says this number can't send right now (${errorLabel(error)}). Reply from ConvertWay for now.`,
      {
        code: 'WHATSAPP_SEND_BLOCKED',
        details: { meta: { code: error.code, subcode: error.subcode, fbtraceId: error.fbtraceId ?? null } },
      },
    );
  }
  if (kind === 'template') {
    return ApiError.badRequest(`WhatsApp didn't accept this template (${errorLabel(error)}).`, {
      code: 'WHATSAPP_TEMPLATE_REFUSED',
    });
  }
  if (kind === 'recipient') {
    return ApiError.conflict(`WhatsApp couldn't send this to the customer (${errorLabel(error)}).`, {
      code: 'WHATSAPP_RECIPIENT',
    });
  }
  if (error.isRateLimit)
    return ApiError.tooManyRequests('WhatsApp asked us to slow down. Try again in a minute.');
  if (error.isNetworkError) {
    return new ApiError(
      503,
      "Couldn't reach WhatsApp. The message may not have been sent; check before trying again.",
      {
        code: 'WHATSAPP_UNREACHABLE',
      },
    );
  }
  return new ApiError(502, `WhatsApp didn't accept the message (${errorLabel(error)}).`, {
    code: 'WHATSAPP_SEND_FAILED',
  });
}

/** The lead, its chat and the number to write from. Throws if WhatsApp can't be used for it. */
async function replyTarget(actor, leadId) {
  return targetForLead(await findLeadInScope(actor, leadId));
}

/**
 * The chat and the number to write from for a lead the caller already holds (server code that
 * has checked access itself, e.g. campaigns). Same checks as a reply, without the person's scope.
 */
async function targetForLead(lead) {
  if (!config.whatsapp.enabled) {
    throw ApiError.conflict('WhatsApp is not connected yet.', { code: 'WHATSAPP_NOT_CONFIGURED' });
  }
  const conversation = await conversationForLead(lead);
  const phoneNumberId = conversation?.phoneNumberId ?? numberForBrand(lead.brand);
  if (!phoneNumberId || !brandForNumber(phoneNumberId)) {
    throw ApiError.conflict(
      !phoneNumberId && connectedBrands().includes(lead.brand)
        ? `${brandLabel(lead.brand)} has several WhatsApp numbers and none is set for new chats, so the CRM can't start one.`
        : `No WhatsApp number is connected for ${brandLabel(lead.brand)}.`,
      { code: 'WHATSAPP_NO_NUMBER' },
    );
  }
  assertNotReadOnly(conversation);
  return { lead, conversation, phoneNumberId };
}

const windowClosed = (conversation) =>
  ApiError.conflict(
    conversation?.lastInboundAt
      ? "It's been more than 24 hours since their last message, so WhatsApp only allows a template now."
      : "They haven't messaged this number yet, so WhatsApp only allows a template to start the chat.",
    { code: 'WHATSAPP_WINDOW_CLOSED' },
  );

function requireOpenWindow(conversation) {
  if (!isWindowOpen(conversation)) throw windowClosed(conversation);
}

/**
 * A message Meta refused (or didn't answer): kept on the chat as failed, so staff see what didn't
 * go. It has no WhatsApp id, never moves the chat up and is never shown to the AI as said.
 */
async function storeFailedAttempt(
  actor,
  chat,
  { type, content, media, template, replyTo, ai, context, error, kind, sendKey = null },
) {
  if (!chat) return null;
  const diagnostics = error instanceof MetaGraphError ? error.diagnostics() : {};
  const title =
    kind === 'network'
      ? 'No answer from WhatsApp: it may or may not have been sent'
      : (diagnostics.title ?? diagnostics.message ?? 'Not sent');
  const message = await WhatsAppMessage.create({
    conversation: chat._id,
    waMessageId: null,
    direction: 'out',
    type,
    contentEnc: encryptJson(content),
    media,
    template,
    replyTo: replyTo?.waMessageId ?? null,
    status: MESSAGE_STATUSES.FAILED,
    error: {
      code: diagnostics.code ?? null,
      subcode: diagnostics.subcode ?? null,
      title: String(title).slice(0, 300),
      kind,
      fbtraceId: diagnostics.fbtraceId ?? null,
    },
    sentBy: actor?.id ?? null,
    ai,
    messagingAccountId: context?.messagingAccountId ?? null,
    sendKey,
    at: new Date(Math.floor(Date.now() / 1000) * 1000),
  });
  return message;
}

/**
 * Sends through WhatsApp, then stores the message on the chat. The sending context (the brand's
 * profile: credentials, Messaging account) is checked first; a send it doesn't allow never
 * reaches Meta. A thrown error carries `send`: { outcome: blocked | failed | unknown, … }.
 */
async function deliver(
  actor,
  { lead, conversation, phoneNumberId },
  {
    type,
    content,
    media = null,
    template = null,
    replyTo = null,
    ai = null,
    payload,
    context = null,
    sendKey = null,
  },
) {
  const operation = operationFor(type);
  if (conversation?._id) {
    const owner = await WhatsAppConversation.findById(conversation._id).select('standby').lean();
    try {
      assertNotReadOnly(owner);
    } catch (error) {
      error.send = { outcome: 'blocked', reason: 'standby' };
      throw error;
    }
  }
  // Anything but a template is a customer-service reply: only inside the 24-hour window, for
  // every sender (staff and AI), whatever the number's payment status. Never reaches Meta.
  if (operation !== 'template') {
    const fresh = conversation?._id
      ? await WhatsAppConversation.findById(conversation._id).select('lastInboundAt').lean()
      : null;
    if (!isWindowOpen(fresh)) {
      const error = windowClosed(fresh);
      error.send = { outcome: 'blocked', reason: 'window_closed' };
      throw error;
    }
  }
  let sending = context;
  if (!sending) {
    try {
      sending = await sendingContext(phoneNumberId, operation);
    } catch (error) {
      error.send = { outcome: 'blocked', reason: error.details?.reason ?? null };
      throw error;
    }
  }
  let waMessageId;
  try {
    waMessageId = await graph.sendMessage(sending, decryptField(lead.phoneEnc), payload);
  } catch (error) {
    const kind = await recordSendFailure(sending, operation, error).catch((failure) => {
      logger.error({ err: failure }, 'Could not record the WhatsApp send failure');
      return classifyFailure(error);
    });
    const failed = await storeFailedAttempt(actor, conversation, {
      type,
      content,
      media,
      template,
      replyTo,
      ai,
      context: sending,
      error,
      kind,
      sendKey,
    }).catch((failure) => {
      logger.error({ err: failure }, 'Could not keep the failed WhatsApp message');
      return null;
    });
    if (failed) publishChat(lead, 'sent');
    if (isOptOutError(error.code)) {
      await optOutFromRefusal({ brand: lead.brand, phoneHash: lead.phoneHash, code: error.code }).catch(
        (failure) => logger.error({ err: failure }, 'WhatsApp opt-out (refused send) not saved'),
      );
    }
    const answer = sendError(error, sending, operation);
    answer.send = {
      outcome: kind === 'network' ? 'unknown' : 'failed',
      kind,
      code: error.code ?? null,
      subcode: error.subcode ?? null,
      fbtraceId: error.fbtraceId ?? null,
      failedMessageId: failed?._id ?? null,
    };
    throw answer;
  }
  await recordSendAccepted(sending, operation).catch((failure) =>
    logger.error({ err: failure }, 'Could not record the WhatsApp send'),
  );
  // To the second, like WhatsApp's timestamps on incoming messages, so a quick reply from the
  // customer never sorts before the message it answers (same second: stored order decides).
  const now = new Date(Math.floor(Date.now() / 1000) * 1000);
  const chat =
    conversation ??
    (await upsertConversation({
      phoneNumberId,
      brand: lead.brand,
      phoneHash: lead.phoneHash,
      phoneEnc: lead.phoneEnc,
    }));
  await linkConversation(chat, lead._id);
  const message = await WhatsAppMessage.create({
    conversation: chat._id,
    waMessageId,
    direction: 'out',
    type,
    contentEnc: encryptJson(content),
    media,
    template,
    replyTo: replyTo?.waMessageId ?? null,
    status: MESSAGE_STATUSES.PENDING,
    sentBy: actor?.id ?? null,
    ai,
    messagingAccountId: sending.messagingAccountId ?? null,
    sendKey,
    at: now,
  });
  // Ticks that came in before this save (the webhook can be quicker than we are).
  const early = await applyPendingStatuses(waMessageId);
  await WhatsAppConversation.updateOne(
    { _id: chat._id },
    {
      $set: {
        lastMessageAt: now,
        lastDirection: 'out',
        lastFromOtherApp: false,
        previewEnc: encryptField(previewText(type, content)),
        // A person replied: the AI assistant steps back in this enquiry. Their reply also makes
        // any AI suggestion out of date.
        ...(actor && { 'ai.humanAt': now, 'ai.suggestionEnc': null, 'ai.suggestionForSeq': null }),
      },
    },
  );
  // A person replying counts as reading; an AI reply doesn't (staff still need to see the chat).
  await Lead.updateOne(
    { _id: lead._id },
    { $set: { whatsappAt: now, ...(actor && { whatsappUnread: 0, lastActivityAt: now }) } },
  );
  publishChat(lead, 'sent');
  const quotes = replyTo ? new Map([[replyTo.waMessageId, toQuoteDTO(replyTo)]]) : new Map();
  const stored = early ? await WhatsAppMessage.findById(message._id).lean() : message.toObject();
  return toMessageDTO({ ...stored, sentBy: actor ? { _id: actor.id, name: actor.name } : null }, quotes);
}

/**
 * Keeps a campaign's template on the customer's chat (campaign/campaign.sender.js). Unlike a staff
 * send it doesn't move the chat up, count as a reply or touch the inbox or unread counts: a
 * broadcast to thousands must not flood the inbox. The chat shows it in its place when opened,
 * and its ticks arrive like any other message's (including ticks that came before this save).
 */
export async function recordCampaignMessage({
  phoneNumberId,
  brand,
  phoneHash,
  phoneEnc,
  leadId = null,
  waMessageId,
  text,
  template,
  media = null,
  messagingAccountId = null,
  campaignId,
}) {
  const chat = await upsertConversation({ phoneNumberId, brand, phoneHash, phoneEnc });
  if (leadId && !chat.lead) await linkConversation(chat, leadId);
  const message = await WhatsAppMessage.create({
    conversation: chat._id,
    waMessageId,
    direction: 'out',
    type: 'template',
    contentEnc: encryptJson({ text, ...(media?.filename && { filename: media.filename }) }),
    media: media
      ? {
          waMediaId: media.waMediaId,
          key: media.key,
          mimeType: media.mimeType,
          size: media.size,
          problem: null,
        }
      : null,
    // The same record as a template sent from a chat, so Templates → Analytics counts it too.
    template: { ...template, origin: 'campaign', campaignId: String(campaignId) },
    status: MESSAGE_STATUSES.PENDING,
    sentBy: null,
    campaign: campaignId,
    messagingAccountId,
    at: new Date(Math.floor(Date.now() / 1000) * 1000),
  });
  await applyPendingStatuses(waMessageId);
  return message;
}

/**
 * Keeps an automation's template on the customer's chat (automation/automation.sender.js), like a
 * campaign's: it doesn't move the chat up, count as a reply or touch unread counts (an order
 * confirmation for every buyer must not flood the inbox). Ticks arrive like any other message's.
 */
export async function recordAutomationMessage({
  phoneNumberId,
  brand,
  phoneHash,
  phoneEnc,
  leadId = null,
  waMessageId,
  text,
  template,
  media = null,
  messagingAccountId = null,
  automationId,
}) {
  const chat = await upsertConversation({ phoneNumberId, brand, phoneHash, phoneEnc });
  if (leadId && !chat.lead) await linkConversation(chat, leadId);
  const message = await WhatsAppMessage.create({
    conversation: chat._id,
    waMessageId,
    direction: 'out',
    type: 'template',
    contentEnc: encryptJson({ text, ...(media?.filename && { filename: media.filename }) }),
    media: media
      ? {
          waMediaId: media.waMediaId,
          key: media.key,
          mimeType: media.mimeType,
          size: media.size,
          problem: null,
        }
      : null,
    // The same record as a template sent from a chat, so Templates → Analytics counts it too.
    template: { ...template, origin: 'automation', automationId: String(automationId) },
    status: MESSAGE_STATUSES.PENDING,
    sentBy: null,
    messagingAccountId,
    at: new Date(Math.floor(Date.now() / 1000) * 1000),
  });
  await applyPendingStatuses(waMessageId);
  return message;
}

/** Is this chat read-only (another app owns it under Conversation Routing)? */
export async function chatIsReadOnly(phoneNumberId, phoneHash) {
  const chat = await WhatsAppConversation.findOne({ phoneNumberId, phoneHash }).select('standby').lean();
  return Boolean(readOnlyBlock(chat));
}

/**
 * Sends the AI assistant's reply on a chat (auto mode). No user: the message is marked as the
 * assistant's, with its model. Returns the message, or throws like a normal send.
 */
export async function sendAsAssistant({ lead, conversation, text, model }) {
  return deliver(
    null,
    { lead, conversation, phoneNumberId: conversation.phoneNumberId },
    {
      type: 'text',
      content: { text },
      ai: { model },
      payload: { type: 'text', text: { body: text, preview_url: true } },
    },
  );
}

/** The chat as the AI assistant reads it: the latest messages, oldest first (decrypted). */
export async function messagesForAssistant(conversationId, limit = 30) {
  // Not messages Meta never took (failed attempts have no WhatsApp id): the customer never saw them.
  const messages = await WhatsAppMessage.find({
    conversation: conversationId,
    $or: [{ direction: 'in' }, { waMessageId: { $type: 'string' } }],
  })
    .sort({ at: -1, _id: -1 })
    .limit(limit)
    .lean();
  return messages.reverse().map((message) => toMessageDTO(message));
}

/** For rating an AI message: the message, if the viewer can see its chat. */
export async function visibleMessage(actor, messageId) {
  const message = await WhatsAppMessage.findById(messageId);
  if (!message) throw ApiError.notFound('Message not found');
  const conversation = await WhatsAppConversation.findById(message.conversation)
    .select('brand phoneHash')
    .lean();
  const visible =
    conversation &&
    (await Lead.exists({
      $and: [{ brand: conversation.brand, phoneHash: conversation.phoneHash }, leadAccessFilter(actor)],
    }));
  if (!visible) throw ApiError.notFound('Message not found');
  return message;
}

/** For the AI assistant's suggestion button: the lead's chat (in scope) and its lead. */
export async function leadChatForAssistant(actor, leadId) {
  const lead = await findLeadInScope(actor, leadId);
  return { lead, conversation: await conversationForLead(lead) };
}

/** A message of this lead's chat that can be replied or reacted to (it has a WhatsApp id). */
async function chatMessage(conversation, messageId) {
  const message = conversation
    ? await WhatsAppMessage.findOne({ _id: messageId, conversation: conversation._id })
    : null;
  if (!message?.waMessageId) throw ApiError.notFound('Message not found');
  return message;
}

/** Free text, optionally as a reply to one of the chat's messages (`replyTo`: our message id). */
export async function sendText(actor, leadId, { text, replyTo }) {
  const target = await replyTarget(actor, leadId);
  requireOpenWindow(target.conversation);
  const quoted = replyTo ? await chatMessage(target.conversation, replyTo) : null;
  return deliver(actor, target, {
    type: 'text',
    content: { text },
    replyTo: quoted,
    payload: {
      type: 'text',
      text: { body: text, preview_url: true },
      ...(quoted && { context: { message_id: quoted.waMessageId } }),
    },
  });
}

/**
 * Our reaction on one of the chat's messages, like in WhatsApp: one emoji per message, replaced
 * by a new one, removed with an empty emoji. Within the 24-hour window only (WhatsApp's rule).
 */
export async function sendReaction(actor, leadId, messageId, { emoji }) {
  const target = await replyTarget(actor, leadId);
  requireOpenWindow(target.conversation);
  const message = await chatMessage(target.conversation, messageId);
  const context = await sendingContext(target.phoneNumberId, 'reaction');
  try {
    await graph.sendMessage(context, decryptField(target.lead.phoneEnc), {
      type: 'reaction',
      reaction: { message_id: message.waMessageId, emoji: emoji ?? '' },
    });
  } catch (error) {
    await recordSendFailure(context, 'reaction', error).catch(() => null);
    throw sendError(error, context, 'reaction');
  }
  await recordSendAccepted(context, 'reaction').catch(() => null);
  const reactions = {
    customer: message.reactions?.customer ?? null,
    business: emoji || null,
    businessBy: emoji ? actor.id : null,
  };
  await WhatsAppMessage.updateOne({ _id: message._id }, { $set: { reactions } });
  publishChat(target.lead, 'reaction');
  return { customer: reactions.customer, business: reactions.business };
}

// What a file is sent as. WhatsApp's limits: photos 5 MB, video and audio 16 MB.
const IMAGE_TYPES = new Set(['image/jpeg', 'image/png']);
const AUDIO_TYPES = new Set(['audio/mpeg', 'audio/ogg', 'audio/mp4', 'audio/aac', 'audio/amr']);
const VIDEO_TYPES = new Set(['video/mp4', 'video/3gpp']);
export const SENDABLE_FILE_TYPES = [
  ...IMAGE_TYPES,
  ...AUDIO_TYPES,
  ...VIDEO_TYPES,
  'application/pdf',
  'text/plain',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
];
export const MAX_SEND_BYTES = 16 * 1024 * 1024;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

function sendKind(mimeType, size) {
  if (IMAGE_TYPES.has(mimeType)) return size <= MAX_IMAGE_BYTES ? 'image' : 'document';
  if (AUDIO_TYPES.has(mimeType)) return 'audio';
  if (VIDEO_TYPES.has(mimeType)) return 'video';
  return 'document';
}

/** Sends a file (photo, PDF, video…) with an optional caption. */
export async function sendFile(actor, leadId, buffer, { mimeType, filename, caption }) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) throw ApiError.badRequest('Choose a file to send.');
  if (!SENDABLE_FILE_TYPES.includes(mimeType)) {
    throw ApiError.badRequest('WhatsApp can’t send this kind of file.', { code: 'WHATSAPP_FILE_TYPE' });
  }
  const target = await replyTarget(actor, leadId);
  requireOpenWindow(target.conversation);

  // Checked before the upload: nothing goes to Meta for a number that may not send.
  const context = await sendingContext(target.phoneNumberId, 'media');
  const kind = sendKind(mimeType, buffer.length);
  const name = clip(filename, 200) ?? `file.${extensionFor(mimeType)}`;
  const key = mediaKey(mimeType);
  await saveFile(key, buffer, { contentType: mimeType });
  let waMediaId;
  try {
    waMediaId = await graph.uploadMedia(context, buffer, { mimeType, filename: name });
  } catch (error) {
    throw sendError(error, context, 'media_upload');
  }
  const text = clip(caption, 1024);
  return deliver(actor, target, {
    context,
    type: kind,
    content: { text, filename: kind === 'document' ? name : undefined },
    media: { waMediaId, key, mimeType, size: buffer.length, problem: null },
    payload: {
      type: kind,
      [kind]: {
        id: waMediaId,
        ...(text && kind !== 'audio' && { caption: text }),
        ...(kind === 'document' && { filename: name }),
      },
    },
  });
}

// ---- Templates ----

// Templates belong to a WhatsApp (Messaging) account. Independent profiles read only their own
// template account; legacy ones keep the old lookup unless WHATSAPP_TEMPLATE_ACCOUNTS names one.
let templateCache = new Map(); // account id -> { at, templates }
let accountOfNumber = { at: 0, map: new Map() }; // phone number id -> wabaId (legacy lookup)

/** For tests. */
export function resetTemplateCache() {
  templateCache = new Map();
  accountOfNumber = { at: 0, map: new Map() };
}

/** Legacy only: the WhatsApp Business Account (from WHATSAPP_WABA_ID) a number is in, or null. */
async function discoveredAccountFor(phoneNumberId) {
  const { wabaIds } = config.whatsapp;
  if (wabaIds.length === 1) return wabaIds[0];
  if (Date.now() - accountOfNumber.at > TEMPLATE_CACHE_MS)
    accountOfNumber = { at: Date.now(), map: new Map() };
  if (!accountOfNumber.map.has(String(phoneNumberId))) {
    // A number's token only reaches the accounts in its own business portfolio.
    const credentials = graph.credentialsFor(phoneNumberId);
    for (const wabaId of wabaIds) {
      try {
        for (const id of await graph.fetchAccountNumbers(wabaId, credentials))
          accountOfNumber.map.set(id, wabaId);
      } catch {
        // Not reachable with this number's token: another portfolio's account.
      }
    }
  }
  return accountOfNumber.map.get(String(phoneNumberId)) ?? null;
}

/** Can this brand have templates at all (an account to read them from)? */
function templatesConfigured(brand) {
  const profile = profileFor(brand);
  if (!profile || profile.mode === SENDING_MODES.DISABLED) return false;
  if (profile.templateSource === 'discovery') return config.whatsapp.wabaIds.length > 0;
  return Boolean(profile.templateAccountId);
}

/**
 * Where a number's templates come from, and with which credentials. Independent: only the
 * profile's template account, with the profile's credentials (no lookup, no fallback). Legacy:
 * the configured template account, else the old lookup.
 */
async function templateSourceFor(phoneNumberId) {
  const brand = brandForNumber(phoneNumberId);
  const profile = brand ? profileFor(brand) : null;
  if (!profile || profile.mode === SENDING_MODES.DISABLED) return null;
  if (profile.templateSource === 'invalid') {
    throw ApiError.conflict(`${brandLabel(brand)}'s template account setting is not valid.`, {
      code: 'WHATSAPP_SENDING_CONFIG',
    });
  }
  if (profile.mode === SENDING_MODES.INDEPENDENT) {
    const credentials = sendingCredentials(brand);
    if (!profile.templateAccountId || !credentials) {
      throw ApiError.conflict(
        `${brandLabel(brand)} has no usable template account for its sending profile.`,
        {
          code: 'WHATSAPP_SENDING_CONFIG',
        },
      );
    }
    return { accountId: profile.templateAccountId, credentials };
  }
  if (profile.templateSource === 'configured') {
    return { accountId: profile.templateAccountId, credentials: graph.credentialsFor(phoneNumberId) };
  }
  if (config.whatsapp.wabaIds.length === 0) return null;
  const accountId = await discoveredAccountFor(phoneNumberId);
  return accountId ? { accountId, credentials: graph.credentialsFor(phoneNumberId) } : { accountId: null };
}

/**
 * Where a brand's templates are read from, for the template library: the same account and
 * credentials as the chat's "Send a template" (its outbound number's source), so both always agree.
 * Null when the brand has no number or its sending is disabled.
 */
export async function templateSourceForBrand(brand) {
  const phoneNumberId = numberForBrand(brand);
  if (!phoneNumberId) return null;
  return templateSourceFor(phoneNumberId);
}

/** Forget one account's cached template list (the library just read it again). */
export function forgetTemplates(accountId) {
  templateCache.delete(String(accountId));
}

/** "Hi {{1}}, your {{2}}" -> ['1', '2']; "Hi {{name}}" -> ['name']. In order, once each. */
const placeholders = (text) => [
  ...new Set([...String(text ?? '').matchAll(/\{\{\s*([\w]+)\s*\}\}/g)].map((m) => m[1])),
];

function fill(text, values) {
  return String(text ?? '').replace(/\{\{\s*([\w]+)\s*\}\}/g, (match, key) => values?.[key] ?? match);
}

/**
 * The parts of a template the CRM can send: text header and body with text placeholders, plain
 * buttons. Templates needing a file header or a dynamic button link are left out for now.
 */
function toTemplateDTO(template) {
  const components = template.components ?? [];
  const header = components.find((part) => part.type === 'HEADER');
  const body = components.find((part) => part.type === 'BODY');
  const footer = components.find((part) => part.type === 'FOOTER');
  const buttons = components.find((part) => part.type === 'BUTTONS')?.buttons ?? [];
  if (!body?.text) return null;
  if (header && header.format !== 'TEXT') return null;
  if (
    buttons.some(
      (button) =>
        (button.type === 'URL' && /\{\{/.test(button.url ?? '')) ||
        !['URL', 'PHONE_NUMBER', 'QUICK_REPLY'].includes(button.type),
    )
  ) {
    return null;
  }
  return {
    name: template.name,
    language: template.language,
    category: template.category ?? null,
    header: header?.text ?? null,
    body: body.text,
    footer: footer?.text ?? null,
    buttons: buttons.map((button) => button.text).filter(Boolean),
    params: { header: placeholders(header?.text), body: placeholders(body.text) },
  };
}

/** Approved templates a number can send (its account's; cached for a few minutes). */
async function templatesForNumber(phoneNumberId, { fresh = false } = {}) {
  if (!config.whatsapp.enabled) return { configured: false, templates: [] };
  const source = await templateSourceFor(phoneNumberId);
  if (!source) return { configured: false, templates: [] };
  if (!source.accountId) return { configured: true, templates: [] };
  const { accountId, credentials } = source;
  const cached = templateCache.get(accountId);
  if (fresh || !cached || Date.now() - cached.at > TEMPLATE_CACHE_MS) {
    let all;
    try {
      all = await graph.fetchTemplates(accountId, credentials);
    } catch (error) {
      throw sendError(error, { brand: brandForNumber(phoneNumberId), phoneNumberId }, 'template_list');
    }
    templateCache.set(accountId, {
      at: Date.now(),
      templates: all
        .filter((template) => template.status === 'APPROVED')
        .map(toTemplateDTO)
        .filter(Boolean)
        .sort((a, b) => a.name.localeCompare(b.name)),
    });
  }
  return { configured: true, templates: templateCache.get(accountId).templates };
}

/** Approved templates the CRM can send to this lead (from its brand's template account). */
export async function listTemplates(actor, leadId, { fresh = false } = {}) {
  const lead = await findLeadInScope(actor, leadId);
  const conversation = await conversationForLead(lead);
  const phoneNumberId = conversation?.phoneNumberId ?? numberForBrand(lead.brand);
  if (!phoneNumberId) return { configured: templatesConfigured(lead.brand), templates: [] };
  return templatesForNumber(phoneNumberId, { fresh });
}

const parameter = (key, value) => ({
  type: 'text',
  text: value,
  ...(!/^\d+$/.test(key) && { parameter_name: key }),
});

/** Sends an approved template: works outside the 24-hour window and to people who never wrote. */
export async function sendTemplate(actor, leadId, { name, language, params = {} }) {
  const target = await replyTarget(actor, leadId);
  // May this number send at all? (Before reading templates: a switched-off brand says so.)
  const context = await sendingContext(target.phoneNumberId, 'template');
  const { templates } = await templatesForNumber(target.phoneNumberId);
  const template = templates.find((item) => item.name === name && item.language === language);
  if (!template)
    throw ApiError.badRequest(
      `This template isn't in ${brandLabel(target.lead.brand)}'s template account (it may not be approved yet).`,
      { code: 'WHATSAPP_TEMPLATE' },
    );

  if (template.category === 'MARKETING') {
    // Marketing needs a valid opt-in (audience/consent.service.js marketingBlock).
    const blocked = await marketingBlock({
      brand: target.lead.brand,
      phoneHash: target.lead.phoneHash,
    });
    if (blocked) {
      throw ApiError.conflict(blocked.message, {
        code:
          { no_consent: 'WHATSAPP_NO_MARKETING_CONSENT', not_whatsapp: 'WHATSAPP_SEND_BLOCKED' }[
            blocked.reason
          ] ?? 'WHATSAPP_OPTED_OUT',
        details: { reason: blocked.reason },
      });
    }
  }

  const values = {};
  const missing = [];
  for (const part of ['header', 'body']) {
    values[part] = {};
    for (const key of template.params[part]) {
      const value = String(params[part]?.[key] ?? '').trim();
      if (!value) missing.push(`${part}.${key}`);
      values[part][key] = value.slice(0, 1000);
    }
  }
  if (missing.length > 0) {
    throw ApiError.badRequest('Fill in every blank in the template.', {
      code: 'VALIDATION_ERROR',
      details: missing.map((field) => ({ field: `params.${field}`, message: 'Required' })),
    });
  }

  const components = ['header', 'body']
    .filter((part) => template.params[part].length > 0)
    .map((part) => ({
      type: part,
      parameters: template.params[part].map((key) => parameter(key, values[part][key])),
    }));
  const text = [fill(template.header, values.header), fill(template.body, values.body), template.footer]
    .filter(Boolean)
    .join('\n\n');
  return deliver(actor, target, {
    context,
    type: 'template',
    content: { text },
    template: { name, language },
    payload: {
      type: 'template',
      template: { name, language: { code: language }, ...(components.length && { components }) },
    },
  });
}

// For the template service (template-send.js): the same checks and sending as every chat message.
export {
  deliver as deliverMessage,
  replyTarget as sendTarget,
  targetForLead,
  templateSourceFor,
  isWindowOpen,
};
