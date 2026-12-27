import mongoose from 'mongoose';
import { LEAD_BRAND_KEYS } from '#constants/leads.js';

const { ObjectId } = mongoose.Schema.Types;

/**
 * A WhatsApp chat: one customer phone number with one of our brand numbers.
 *
 * The customer's number is stored like a lead's (encrypted, plus the blind index used to find
 * the person's lead), never in plain text. Message text is encrypted too (WhatsAppMessage).
 */
const conversationSchema = new mongoose.Schema(
  {
    // Our number (Meta's phone number id) and the brand it belongs to (WHATSAPP_NUMBER_BRANDS).
    phoneNumberId: { type: String, required: true, maxlength: 32 },
    brand: { type: String, enum: LEAD_BRAND_KEYS, required: true },
    // The customer.
    phoneEnc: { type: String, required: true },
    phoneHash: { type: String, required: true },
    // Their WhatsApp profile name (as they set it; shown until the lead has a better name).
    profileName: { type: String, trim: true, maxlength: 100, default: null },
    // The lead this chat is worked on: the person's open lead for this brand. A new enquiry after
    // that lead was closed starts a new lead, and the chat moves to it.
    lead: { type: ObjectId, ref: 'Lead', default: null },
    lastMessageAt: { type: Date, default: null },
    // Free-form replies are allowed until 24 hours after this (WhatsApp's customer service window).
    lastInboundAt: { type: Date, default: null },
    // Encrypted short text of the last message, for the inbox list.
    previewEnc: { type: String, default: null },
    lastDirection: { type: String, enum: ['in', 'out', null], default: null },
    // The last message was sent by another app (a standby echo), not by the CRM: the inbox says
    // "Other app:" instead of "You:".
    lastFromOtherApp: { type: Boolean, default: false },
    // Counts customer messages, so each one is answered once (times are only to the second).
    inboundSeq: { type: Number, default: 0 },
    // When the current enquiry started (a new chat, an ad, or a message after a quiet spell).
    // The AI assistant stops once a person has replied in the current enquiry.
    enquiryAt: { type: Date, default: null },
    // Meta's Conversation Routing: another app (e.g. ConvertWay) owns this chat, and the CRM only
    // gets copies ("standby"). Set by a standby message or a "control taken" handover; cleared when
    // a customer message reaches the CRM as the owner, or a "control passed" hands it to us. While
    // set, the chat is read-only: no replies, files, templates, reactions, blue ticks or AI.
    standby: {
      type: new mongoose.Schema(
        {
          since: { type: Date, default: null },
          at: { type: Date, default: null },
          source: { type: String, enum: ['standby', 'control_taken'], default: 'standby' },
        },
        { _id: false },
      ),
      default: null,
    },
    // When a customer message last reached the CRM as the chat's owner (or a "control passed"
    // handed it over): a standby copy older than this never makes the chat read-only again.
    ownedAt: { type: Date, default: null },
    // AI assistant state (modules/whatsapp/ai): the customer message it last answered, when a
    // person last replied, its suggestion for staff, and a lock while it works.
    ai: {
      type: new mongoose.Schema(
        {
          answeredSeq: { type: Number, default: 0 },
          humanAt: { type: Date, default: null },
          // "Take over" on the chat: who pressed it and when (it also sets humanAt, like a reply).
          takenOverAt: { type: Date, default: null },
          takenOverBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
          takenOverByName: { type: String, default: null },
          // The short summary shown after Take over (encrypted: it can mention what they want and
          // where they are), and the newest message it covers, so it's only rewritten after new ones.
          summaryEnc: { type: String, default: null },
          summaryAt: { type: Date, default: null },
          summaryForMessage: { type: String, default: null },
          handedOverAt: { type: Date, default: null },
          lockedUntil: { type: Date, default: null },
          suggestionEnc: { type: String, default: null },
          suggestionModel: { type: String, default: null },
          suggestionForSeq: { type: Number, default: null },
        },
        { _id: false },
      ),
      default: () => ({}),
    },
  },
  { timestamps: true },
);

conversationSchema.index({ phoneNumberId: 1, phoneHash: 1 }, { unique: true });
// A lead's chat (the lead knows its brand and phone hash).
conversationSchema.index({ brand: 1, phoneHash: 1, lastMessageAt: -1 });
conversationSchema.index({ lead: 1 });
// WhatsApp → Audience sync: chats changed since the last sync (engagement, last interaction).
conversationSchema.index({ updatedAt: 1, _id: 1 });

export const WhatsAppConversation = mongoose.model('WhatsAppConversation', conversationSchema);

export const MESSAGE_STATUSES = Object.freeze({
  // Outgoing: handed to WhatsApp, then the ticks.
  PENDING: 'pending',
  SENT: 'sent',
  DELIVERED: 'delivered',
  READ: 'read',
  FAILED: 'failed',
  // Incoming.
  RECEIVED: 'received',
});

/** Outgoing ticks only ever move forward (webhooks can arrive out of order). */
export const STATUS_RANK = Object.freeze({ pending: 0, sent: 1, delivered: 2, read: 3 });

const mediaSchema = new mongoose.Schema(
  {
    // WhatsApp's media id (usable for about 30 days) and our stored copy (file-storage.js key).
    waMediaId: { type: String, maxlength: 64, default: null },
    key: { type: String, maxlength: 200, default: null },
    mimeType: { type: String, maxlength: 100, default: null },
    size: { type: Number, default: null },
    // Downloading failed or the file is too big to keep: the reason, for the chat to show.
    problem: { type: String, enum: ['too_large', 'download_failed', null], default: null },
  },
  { _id: false },
);

/**
 * One WhatsApp message, in or out.
 *
 * `contentEnc` is encrypted JSON: { text?, filename?, location? }. Customers type anything into a
 * chat (phone numbers, addresses), so none of it is stored in plain text.
 */
const messageSchema = new mongoose.Schema(
  {
    conversation: { type: ObjectId, ref: 'WhatsAppConversation', required: true },
    // WhatsApp's message id ("wamid…"): a webhook delivered twice is stored once.
    waMessageId: { type: String, maxlength: 256, default: null },
    direction: { type: String, enum: ['in', 'out'], required: true },
    // text, image, audio, video, document, sticker, location, contacts, interactive, button,
    // reaction, template, unsupported…
    type: { type: String, maxlength: 30, required: true },
    contentEnc: { type: String, default: null },
    media: { type: mediaSchema, default: null },
    // Outgoing templates: which one, its category, where the send came from (chat, campaign,
    // automation; set by the template service) and the cost estimated when it was sent (INR).
    template: {
      type: new mongoose.Schema(
        {
          name: { type: String, maxlength: 512 },
          language: { type: String, maxlength: 15 },
          metaId: { type: String, maxlength: 32, default: null },
          category: { type: String, maxlength: 30, default: null },
          origin: { type: String, enum: ['chat', 'campaign', 'automation', null], default: null },
          campaignId: { type: String, maxlength: 64, default: null },
          automationId: { type: String, maxlength: 64, default: null },
          estimate: { type: Number, default: null },
          // The price it was sent at (pricing.service.js priceRecord): kept, so a new rate card or
          // setting never changes what past messages cost.
          rate: { type: Number, default: null },
          rateSource: { type: String, maxlength: 20, default: null },
          market: { type: String, maxlength: 60, default: null },
        },
        { _id: false },
      ),
      default: null,
    },
    // The sender's own key for one send (template service): a second send with the same key is
    // never sent again, it returns this message.
    sendKey: { type: String, maxlength: 120, default: null },
    // What Meta said it charges for this message (status webhooks' "pricing"; no amounts). `type` is
    // the one to read (pricing.service.js chargeOf): Meta is retiring `billable`.
    pricing: {
      type: new mongoose.Schema(
        {
          billable: { type: Boolean, default: null },
          category: { type: String, maxlength: 40, default: null },
          model: { type: String, maxlength: 20, default: null },
          type: { type: String, maxlength: 40, default: null },
        },
        { _id: false },
      ),
      default: null,
    },
    // Click-to-WhatsApp: the ad the customer came from (first message of a chat from an ad).
    referral: {
      type: new mongoose.Schema(
        {
          sourceType: { type: String, maxlength: 20 },
          sourceId: { type: String, maxlength: 64 },
          sourceUrl: { type: String, maxlength: 500 },
          headline: { type: String, maxlength: 200 },
        },
        { _id: false },
      ),
      default: null,
    },
    status: { type: String, enum: Object.values(MESSAGE_STATUSES), required: true },
    // Why WhatsApp didn't take or deliver it (outgoing): Meta's error code and title, and for a
    // send Meta refused at once (no waMessageId) the subcode, what kind of failure it was
    // (send-status.js classifyFailure) and Meta's trace id for support.
    error: {
      type: new mongoose.Schema(
        {
          code: { type: Number },
          subcode: { type: Number, default: null },
          title: { type: String, maxlength: 300 },
          kind: { type: String, maxlength: 20, default: null },
          fbtraceId: { type: String, maxlength: 64, default: null },
        },
        { _id: false },
      ),
      default: null,
    },
    // How the CRM got it: null (as the chat's owner, or sent by the CRM), 'standby' (a customer
    // message copied to the CRM while another app owned the chat), or 'other_app' (a message another
    // app sent to the customer, copied to the CRM as a standby "echo").
    origin: { type: String, enum: ['standby', 'other_app', null], default: null },
    // Outgoing, independent sending profile: the Messaging account it was sent (billed) on.
    messagingAccountId: { type: String, maxlength: 32, default: null },
    // Emoji reactions, as in WhatsApp: one from the customer, one from us (null when removed).
    reactions: {
      type: new mongoose.Schema(
        {
          customer: { type: String, maxlength: 16, default: null },
          business: { type: String, maxlength: 16, default: null },
          businessBy: { type: ObjectId, ref: 'User', default: null },
        },
        { _id: false },
      ),
      default: null,
    },
    // A reply to an earlier message: that message's WhatsApp id (shown quoted above this one).
    replyTo: { type: String, maxlength: 256, default: null },
    // Sent by the AI assistant (outgoing, sentBy is null): which model, and the run's record.
    ai: {
      type: new mongoose.Schema(
        { model: { type: String, maxlength: 60 }, run: { type: ObjectId, ref: 'WhatsAppAiRun' } },
        { _id: false },
      ),
      default: null,
    },
    // Staff's thumbs up / down on an AI message, to compare models.
    rating: {
      type: new mongoose.Schema(
        { value: { type: Number, enum: [1, -1] }, by: { type: ObjectId, ref: 'User' }, at: Date },
        { _id: false },
      ),
      default: null,
    },
    // Who sent it from the CRM (outgoing).
    sentBy: { type: ObjectId, ref: 'User', default: null },
    // Sent by a WhatsApp campaign (broadcast), not by a person or the AI.
    campaign: { type: ObjectId, ref: 'WhatsAppCampaign', default: null },
    // When it was sent (WhatsApp's timestamp for incoming messages).
    at: { type: Date, required: true },
  },
  { timestamps: true },
);

messageSchema.index(
  { waMessageId: 1 },
  { unique: true, partialFilterExpression: { waMessageId: { $type: 'string' } } },
);
// Looking a message up by its WhatsApp id (every tick webhook). MongoDB can't use the unique index
// above for that: it doesn't take "= 'wamid…'" as proof of "is a string".
messageSchema.index(
  { waMessageId: 1 },
  { name: 'waMessageId_lookup', partialFilterExpression: { waMessageId: { $gt: '' } } },
);
messageSchema.index({ conversation: 1, at: -1, _id: -1 });
messageSchema.index(
  { sendKey: 1 },
  { unique: true, partialFilterExpression: { sendKey: { $type: 'string' } } },
);
messageSchema.index(
  { type: 1, 'template.name': 1, at: -1 },
  { partialFilterExpression: { type: 'template' } },
);

export const WhatsAppMessage = mongoose.model('WhatsAppMessage', messageSchema);
