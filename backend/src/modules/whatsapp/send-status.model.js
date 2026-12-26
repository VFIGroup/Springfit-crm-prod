import mongoose from 'mongoose';
import { LEAD_BRAND_KEYS } from '#constants/leads.js';

const { ObjectId } = mongoose.Schema.Types;

export const NUMBER_SEND_STATUSES = Object.freeze({
  // Nothing proves yet that Meta takes the CRM's messages from this number with this profile.
  UNVERIFIED: 'unverified',
  // A real message was accepted by Meta with the current profile.
  VERIFIED: 'verified',
  // Meta refused a message for authorization (e.g. code 10 / 2593181). The cause isn't claimed.
  REFUSED: 'refused',
  // Meta says the number or its account can't send (health BLOCKED for a reason other than a
  // missing payment method, an account error, or a refused customer-service reply).
  BLOCKED: 'blocked',
});

/**
 * Error codes that only say the WhatsApp account has no valid payment method. Meta then refuses
 * business-initiated messages (templates) but still delivers customer-service replies inside the
 * 24-hour window, within the number's free monthly allowance (Meta's pricing page).
 */
export const PAYMENT_ERROR_CODES = Object.freeze([141006, 131042]);

/** What one failed Meta call said, without anything secret or personal (see diagnostics()). */
const failureSchema = new mongoose.Schema(
  {
    at: Date,
    operation: { type: String, maxlength: 20 },
    // authorization, account, payment, recipient, template, thread_control, rate_limit, request,
    // network, meta_error, unknown
    kind: { type: String, maxlength: 20 },
    http: Number,
    code: Number,
    subcode: Number,
    type: { type: String, maxlength: 60 },
    title: { type: String, maxlength: 300 },
    message: { type: String, maxlength: 300 },
    fbtraceId: { type: String, maxlength: 64 },
    requestId: { type: String, maxlength: 64 },
    isTransient: { type: Boolean, default: null },
    messagingAccountId: { type: String, maxlength: 32, default: null },
  },
  { _id: false },
);

/**
 * Can the CRM send from one of our numbers? Kept in the database (a restart changes nothing) and
 * tied to the sending profile's fingerprint: a different profile means "unverified" again.
 */
const numberStatusSchema = new mongoose.Schema(
  {
    phoneNumberId: { type: String, required: true, maxlength: 32 },
    brand: { type: String, enum: LEAD_BRAND_KEYS, required: true },
    fingerprint: { type: String, required: true, maxlength: 64 },
    status: {
      type: String,
      enum: Object.values(NUMBER_SEND_STATUSES),
      default: NUMBER_SEND_STATUSES.UNVERIFIED,
    },
    statusAt: { type: Date, default: null },
    // Why: profile_changed, send_accepted, send_refused, account_blocked, health_blocked,
    // send_payment_refused, delivery_payment_refused, reset…
    statusReason: { type: String, maxlength: 40, default: null },
    lastAcceptedAt: { type: Date, default: null },
    lastAcceptedOperation: { type: String, maxlength: 20, default: null },
    lastFailure: { type: failureSchema, default: null },
    // Meta's health_status (read-only GET). AVAILABLE never verifies a number. BLOCKED blocks it,
    // except when every blocking error is a payment one: then only business-initiated messages are
    // restricted (`blockScope`, and `restriction` below).
    health: {
      type: new mongoose.Schema(
        {
          checkedAt: Date,
          overall: { type: String, maxlength: 20, default: null },
          entities: {
            type: [
              {
                _id: false,
                type: { type: String, maxlength: 30 },
                id: { type: String, maxlength: 32 },
                canSend: { type: String, maxlength: 20 },
                errorCodes: { type: [Number], default: [] },
              },
            ],
            default: [],
          },
          // What the answer blocks: 'all', 'business_initiated' (payment errors only) or null.
          blockScope: { type: String, maxlength: 20, default: null },
          // The check itself failed (no answer, refused): what Meta said.
          problem: { type: String, maxlength: 300, default: null },
        },
        { _id: false },
      ),
      default: null,
    },
    // AI auto-replies are allowed only after a Developer switched them on for this number, with
    // this fingerprint, while it was verified. A refusal, a block or a profile change clears it.
    ai: {
      type: new mongoose.Schema(
        {
          activatedAt: Date,
          activatedBy: { type: ObjectId, ref: 'User' },
          activatedByName: { type: String, maxlength: 120 },
          fingerprint: { type: String, maxlength: 64 },
        },
        { _id: false },
      ),
      default: null,
    },
    // Business-initiated messages (templates) are refused: the account has no valid payment method
    // (PAYMENT_ERROR_CODES), seen in the health check, a refused template or a failed template
    // delivery. Customer-service replies inside the 24-hour window still go. Cleared by a health
    // check that no longer says so (when health set it), an accepted template, or a Developer's
    // reset. While set, AI replies are not allowed.
    restriction: {
      type: new mongoose.Schema(
        {
          scope: { type: String, enum: ['business_initiated'], default: 'business_initiated' },
          source: { type: String, enum: ['health', 'send', 'delivery'] },
          codes: { type: [Number], default: [] },
          since: Date,
          seenAt: Date,
        },
        { _id: false },
      ),
      default: null,
    },
    // Signs that Meta's Conversation Routing gives this number's chats to another app: a standby
    // or messaging_handovers webhook, or a send refused with 131070 ("another app is controlling
    // this thread"). Each one clears the AI activation. Information only: it never blocks staff.
    routing: {
      type: new mongoose.Schema(
        {
          seenAt: Date,
          firstSeenAt: Date,
          source: {
            type: String,
            enum: [
              'standby',
              'control_passed',
              'control_taken',
              'handover',
              'send_131070',
              'delivery_131070',
            ],
          },
          count: { type: Number, default: 0 },
        },
        { _id: false },
      ),
      default: null,
    },
  },
  { timestamps: true },
);

numberStatusSchema.index({ phoneNumberId: 1 }, { unique: true });

export const WhatsAppNumberStatus = mongoose.model('WhatsAppNumberStatus', numberStatusSchema);

/**
 * A brand's emergency sending switch (WhatsApp → AI assistant → Sending). No document means on:
 * sending works as configured. Off stops every send from the CRM for the brand at once, without a
 * restart; incoming messages are untouched.
 */
const brandSendingSchema = new mongoose.Schema(
  {
    brand: { type: String, enum: LEAD_BRAND_KEYS, required: true },
    enabled: { type: Boolean, default: true },
    changedAt: { type: Date, default: null },
    changedBy: { type: ObjectId, ref: 'User', default: null },
    changedByName: { type: String, maxlength: 120, default: null },
    note: { type: String, maxlength: 300, default: null },
    // Set the first time the brand sends (or starts) as a valid independent profile, and kept
    // whatever the configuration later says: while it is set, the brand never sends in legacy
    // mode (that could bill the partner's account). Only a Developer releases it.
    independentLock: {
      type: new mongoose.Schema(
        {
          messagingAccountId: { type: String, maxlength: 32, default: null },
          lockedAt: { type: Date, default: null },
          seenAt: { type: Date, default: null },
        },
        { _id: false },
      ),
      default: null,
    },
    lockReleasedAt: { type: Date, default: null },
    lockReleasedBy: { type: ObjectId, ref: 'User', default: null },
    lockReleasedByName: { type: String, maxlength: 120, default: null },
  },
  { timestamps: true },
);

brandSendingSchema.index({ brand: 1 }, { unique: true });

export const WhatsAppBrandSending = mongoose.model('WhatsAppBrandSending', brandSendingSchema);

/**
 * Delivery ticks that arrived before the message they're about was stored (the webhook can be
 * faster than our own save after Meta accepted it). Applied as soon as the message is saved;
 * kept 15 minutes only.
 */
const pendingStatusSchema = new mongoose.Schema(
  {
    waMessageId: { type: String, required: true, maxlength: 256 },
    status: { type: String, required: true, maxlength: 20 },
    error: {
      type: new mongoose.Schema(
        {
          code: Number,
          title: { type: String, maxlength: 300 },
        },
        { _id: false },
      ),
      default: null,
    },
    // The status's "pricing" (what Meta says it charges for), so an early tick doesn't lose it.
    pricing: { type: mongoose.Schema.Types.Mixed, default: null },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: true },
);

pendingStatusSchema.index({ waMessageId: 1, status: 1 }, { unique: true });
pendingStatusSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const WhatsAppPendingStatus = mongoose.model('WhatsAppPendingStatus', pendingStatusSchema);

/** Why a webhook event (or part of one) was not added to the CRM. See UNHANDLED_REASONS below. */
export const UNHANDLED_REASONS = Object.freeze({
  /** A customer message with no phone number (a WhatsApp username): held in the queue. */
  USERNAME_ONLY: 'username_only',
  /** A standby copy for a brand not in WHATSAPP_STANDBY_LEADS: not kept. */
  STANDBY_NOT_KEPT: 'standby_not_kept',
  /** Another app's reply to a username (no phone number): not kept. */
  ECHO_NO_PHONE: 'echo_no_phone',
  /** A handover for a username (no phone number): the chat can't be found. */
  HANDOVER_NO_PHONE: 'handover_no_phone',
  /** A webhook field the CRM doesn't handle. */
  UNKNOWN_FIELD: 'unknown_field',
  /** An event without the ids the CRM needs (no message id, no number). */
  MALFORMED: 'malformed',
});

/**
 * Counts of webhook events the CRM could not (or may not) add, per day, number and reason: so
 * nothing is dropped unseen. Privacy-safe by design: only counts, the business's own number id
 * and Meta's field or event name. Never a customer's number, name, id or what they wrote.
 * Kept 90 days.
 */
const unhandledEventSchema = new mongoose.Schema(
  {
    day: { type: String, required: true, maxlength: 10 }, // YYYY-MM-DD (UTC)
    phoneNumberId: { type: String, default: '', maxlength: 32 },
    reason: { type: String, enum: Object.values(UNHANDLED_REASONS), required: true },
    // Meta's word for what it was: "messages", "standby", "echo", a field name.
    detail: { type: String, default: '', maxlength: 40 },
    count: { type: Number, default: 0 },
    firstAt: { type: Date, default: null },
    lastAt: { type: Date, default: null },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: false },
);

unhandledEventSchema.index({ day: 1, phoneNumberId: 1, reason: 1, detail: 1 }, { unique: true });
unhandledEventSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const WhatsAppUnhandledEvent = mongoose.model('WhatsAppUnhandledEvent', unhandledEventSchema);
