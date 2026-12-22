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
import * as graph from './whatsapp.graph.js';
import { BILLED_BY_PARTNER_SUBCODE, canSendFrom, recordSendResult } from './send-check.js';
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

/** The WhatsApp number (phone number id) a brand writes from, or null. */
export function numberForBrand(brand) {
  for (const [id, numberBrand] of config.whatsapp.numberBrands) if (numberBrand === brand) return id;
  return null;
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
export async function receiveMessage({ phoneNumberId, brand, phone, profileName, message }) {
  const waMessageId = String(message.id);
  const seconds = Number(message.timestamp);
  const at = Number.isFinite(seconds) && seconds > 0 ? new Date(seconds * 1000) : new Date();
  const parsed = parseIncoming(message);
  const phoneHash = phoneHashFor(phone);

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
  await WhatsAppConversation.updateOne(
    { _id: conversation._id, $or: [{ lastMessageAt: null }, { lastMessageAt: { $lte: at } }] },
    {
      $set: {
        lastMessageAt: at,
        lastDirection: 'in',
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
  assistant.onIncomingMessage(conversation._id);
  return { lead: lead._id, outcome };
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
 * Delivery ticks and failures for messages we sent (webhook `statuses`). Ticks only move
 * forward; unknown message ids (sent from another tool) are ignored.
 */
export async function applyStatuses(statuses) {
  let applied = 0;
  for (const update of statuses) {
    const status = update?.status;
    const waMessageId = typeof update?.id === 'string' ? update.id : null;
    if (!waMessageId) continue;
    let change;
    if (status === MESSAGE_STATUSES.FAILED) {
      const problem = update.errors?.[0] ?? {};
      change = {
        filter: { status: { $in: ['pending', 'sent', 'delivered'] } },
        set: {
          status,
          error: {
            code: Number.isFinite(Number(problem.code)) ? Number(problem.code) : null,
            title: clip(problem.error_data?.details ?? problem.title ?? problem.message, 300) ?? null,
          },
        },
      };
    } else if (status in STATUS_RANK) {
      const lower = Object.keys(STATUS_RANK).filter((key) => STATUS_RANK[key] < STATUS_RANK[status]);
      change = { filter: { status: { $in: lower } }, set: { status } };
    } else continue;

    const message = await WhatsAppMessage.findOneAndUpdate(
      { waMessageId, direction: 'out', ...change.filter },
      { $set: change.set },
      { projection: { conversation: 1 } },
    );
    if (!message) continue;
    applied += 1;
    const chat = await WhatsAppConversation.findById(message.conversation).select('lead').lean();
    if (chat?.lead)
      publishChat(await Lead.findById(chat.lead).select('assignedTo team region').lean(), 'status');
  }
  return applied;
}

// ---- Reading ----

/**
 * A lead's chat: the messages (newest PAGE_SIZE, or older ones before `before`, a message id)
 * and whether the viewer can reply now.
 */
export async function getLeadChat(actor, leadId, { before } = {}) {
  const lead = await findLeadInScope(actor, leadId);
  const conversation = await conversationForLead(lead);
  const phoneNumberId = conversation?.phoneNumberId ?? numberForBrand(lead.brand);

  let messages = [];
  if (conversation) {
    const filter = { conversation: conversation._id };
    if (before) {
      const cursor = await WhatsAppMessage.findOne({ _id: before, conversation: conversation._id }).select(
        'at',
      );
      if (cursor) filter.$or = [{ at: { $lt: cursor.at } }, { at: cursor.at, _id: { $lt: cursor._id } }];
    }
    messages = await WhatsAppMessage.find(filter)
      .sort({ at: -1, _id: -1 })
      .limit(PAGE_SIZE + 1)
      .populate('sentBy', 'name')
      .lean();
  }
  const hasMore = messages.length > PAGE_SIZE;
  return {
    chat: {
      connected: Boolean(config.whatsapp.enabled && phoneNumberId && brandForNumber(phoneNumberId)),
      // False while Meta refuses the CRM's sends from this number (see send-check.js).
      canSend: !phoneNumberId || canSendFrom(phoneNumberId),
      brand: lead.brand,
      started: Boolean(conversation),
      profileName: conversation?.profileName ?? null,
      windowOpenUntil: windowOpenUntil(conversation),
      unread: lead.whatsappUnread ?? 0,
      templatesAvailable: config.whatsapp.wabaIds.length > 0,
      ai: await assistant.chatAiState(lead.brand, conversation),
    },
    messages: await (async () => {
      const page = messages.slice(0, PAGE_SIZE).reverse();
      const quotes = conversation ? await quotesFor(page, conversation._id) : new Map();
      return page.map((message) => toMessageDTO(message, quotes));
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
  if (last?.waMessageId && config.whatsapp.enabled) {
    graph
      .markMessageRead(conversation.phoneNumberId, last.waMessageId)
      .catch((error) => logger.warn({ err: error }, 'Could not mark the WhatsApp message as read'));
  }
  publishChat(lead, 'read');
  return { unread: 0 };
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
    .select('lead previewEnc lastDirection lastInboundAt profileName')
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

const PARTNER_BILLING_MESSAGE =
  "WhatsApp doesn't let the CRM send from this number yet: its messages are paid for by ConvertWay's partner. Reply from ConvertWay for now.";

function sendError(error) {
  if (!(error instanceof MetaGraphError)) return error;
  logger.warn({ code: error.code, subcode: error.subcode, err: error }, 'WhatsApp send failed');
  if (error.code === 131047) {
    return ApiError.conflict(
      "It's been more than 24 hours since their last message, so WhatsApp only allows a template now.",
      { code: 'WHATSAPP_WINDOW_CLOSED' },
    );
  }
  // The account is billed on a partner's credit line (ConvertWay's Kaleyra): Meta lets only them send.
  if (error.code === 10 && error.subcode === BILLED_BY_PARTNER_SUBCODE) {
    return ApiError.conflict(PARTNER_BILLING_MESSAGE, { code: 'WHATSAPP_PARTNER_BILLING' });
  }
  if (error.isTokenError || error.isPermissionError) {
    return new ApiError(
      503,
      "WhatsApp refused the CRM's access. An admin needs to check the WhatsApp token.",
      {
        code: 'WHATSAPP_ACCESS',
      },
    );
  }
  if (error.isRateLimit)
    return ApiError.tooManyRequests('WhatsApp asked us to slow down. Try again in a minute.');
  if (error.isNetworkError) {
    return new ApiError(503, "Couldn't reach WhatsApp. Please try again.", { code: 'WHATSAPP_UNREACHABLE' });
  }
  return new ApiError(502, `WhatsApp didn't accept the message: ${error.message}`, {
    code: 'WHATSAPP_SEND_FAILED',
  });
}

/** The lead, its chat and the number to write from. Throws if WhatsApp can't be used for it. */
async function replyTarget(actor, leadId) {
  const lead = await findLeadInScope(actor, leadId);
  if (!config.whatsapp.enabled) {
    throw ApiError.conflict('WhatsApp is not connected yet.', { code: 'WHATSAPP_NOT_CONFIGURED' });
  }
  const conversation = await conversationForLead(lead);
  const phoneNumberId = conversation?.phoneNumberId ?? numberForBrand(lead.brand);
  if (!phoneNumberId || !brandForNumber(phoneNumberId)) {
    throw ApiError.conflict(`No WhatsApp number is connected for ${brandLabel(lead.brand)}.`, {
      code: 'WHATSAPP_NO_NUMBER',
    });
  }
  return { lead, conversation, phoneNumberId };
}

function requireOpenWindow(conversation) {
  if (!isWindowOpen(conversation)) {
    throw ApiError.conflict(
      conversation?.lastInboundAt
        ? "It's been more than 24 hours since their last message, so WhatsApp only allows a template now."
        : "They haven't messaged this number yet, so WhatsApp only allows a template to start the chat.",
      { code: 'WHATSAPP_WINDOW_CLOSED' },
    );
  }
}

/** Sends through WhatsApp, then stores the message on the chat. */
async function deliver(
  actor,
  { lead, conversation, phoneNumberId },
  { type, content, media = null, template = null, replyTo = null, ai = null, payload },
) {
  let waMessageId;
  try {
    waMessageId = await graph.sendMessage(phoneNumberId, decryptField(lead.phoneEnc), payload);
  } catch (error) {
    recordSendResult(phoneNumberId, error);
    throw sendError(error);
  }
  recordSendResult(phoneNumberId);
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
    at: now,
  });
  await WhatsAppConversation.updateOne(
    { _id: chat._id },
    {
      $set: {
        lastMessageAt: now,
        lastDirection: 'out',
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
  return toMessageDTO(
    { ...message.toObject(), sentBy: actor ? { _id: actor.id, name: actor.name } : null },
    quotes,
  );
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
  const messages = await WhatsAppMessage.find({ conversation: conversationId })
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
  try {
    await graph.sendMessage(target.phoneNumberId, decryptField(target.lead.phoneEnc), {
      type: 'reaction',
      reaction: { message_id: message.waMessageId, emoji: emoji ?? '' },
    });
  } catch (error) {
    throw sendError(error);
  }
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

  const kind = sendKind(mimeType, buffer.length);
  const name = clip(filename, 200) ?? `file.${extensionFor(mimeType)}`;
  const key = mediaKey(mimeType);
  await saveFile(key, buffer, { contentType: mimeType });
  let waMediaId;
  try {
    waMediaId = await graph.uploadMedia(target.phoneNumberId, buffer, { mimeType, filename: name });
  } catch (error) {
    throw sendError(error);
  }
  const text = clip(caption, 1024);
  return deliver(actor, target, {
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

// Templates belong to a WhatsApp Business Account, so each number uses its own account's.
let templateCache = new Map(); // wabaId -> { at, templates }
let accountOfNumber = { at: 0, map: new Map() }; // phone number id -> wabaId

/** For tests. */
export function resetTemplateCache() {
  templateCache = new Map();
  accountOfNumber = { at: 0, map: new Map() };
}

/** The WhatsApp Business Account (from WHATSAPP_WABA_ID) a number of ours is in, or null. */
async function accountFor(phoneNumberId) {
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
  if (!config.whatsapp.enabled || config.whatsapp.wabaIds.length === 0)
    return { configured: false, templates: [] };
  const wabaId = await accountFor(phoneNumberId);
  if (!wabaId) return { configured: true, templates: [] };
  const cached = templateCache.get(wabaId);
  if (fresh || !cached || Date.now() - cached.at > TEMPLATE_CACHE_MS) {
    let all;
    try {
      all = await graph.fetchTemplates(wabaId, graph.credentialsFor(phoneNumberId));
    } catch (error) {
      throw sendError(error);
    }
    templateCache.set(wabaId, {
      at: Date.now(),
      templates: all
        .filter((template) => template.status === 'APPROVED')
        .map(toTemplateDTO)
        .filter(Boolean)
        .sort((a, b) => a.name.localeCompare(b.name)),
    });
  }
  return { configured: true, templates: templateCache.get(wabaId).templates };
}

/** Approved templates the CRM can send to this lead (from its brand's WhatsApp account). */
export async function listTemplates(actor, leadId, { fresh = false } = {}) {
  const lead = await findLeadInScope(actor, leadId);
  const conversation = await conversationForLead(lead);
  const phoneNumberId = conversation?.phoneNumberId ?? numberForBrand(lead.brand);
  if (!phoneNumberId) return { configured: config.whatsapp.wabaIds.length > 0, templates: [] };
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
  const { templates } = await templatesForNumber(target.phoneNumberId);
  const template = templates.find((item) => item.name === name && item.language === language);
  if (!template)
    throw ApiError.badRequest('This template is not available (it may not be approved yet).', {
      code: 'WHATSAPP_TEMPLATE',
    });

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
    type: 'template',
    content: { text },
    template: { name, language },
    payload: {
      type: 'template',
      template: { name, language: { code: language }, ...(components.length && { components }) },
    },
  });
}
