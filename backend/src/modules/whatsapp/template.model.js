/**
 * The WhatsApp template library: a copy of each brand's message templates, read from Meta by
 * polling (template-library.js). Only the brand's own template account is ever read (its sending
 * profile's), and every row carries brand + account, so one brand's templates never show for another.
 *
 * Nothing here is customer data: templates are the business's own approved texts.
 */
import mongoose from 'mongoose';
import { LEAD_BRAND_KEYS } from '#constants/leads.js';

/** Meta's template statuses, grouped for the filters (anything else counts as "other"). */
export const TEMPLATE_STATUS_GROUPS = Object.freeze({
  approved: ['APPROVED'],
  pending: ['PENDING', 'IN_APPEAL'],
  rejected: ['REJECTED'],
  paused: ['PAUSED'],
  disabled: ['DISABLED', 'LIMIT_EXCEEDED', 'ARCHIVED', 'PENDING_DELETION', 'DELETED'],
});
export const TEMPLATE_CATEGORIES = Object.freeze(['MARKETING', 'UTILITY', 'AUTHENTICATION']);
export const TEMPLATE_QUALITIES = Object.freeze(['GREEN', 'YELLOW', 'RED', 'UNKNOWN']);

const buttonSchema = new mongoose.Schema(
  {
    // QUICK_REPLY, URL, PHONE_NUMBER, COPY_CODE, OTP, FLOW, CATALOG, MPM…
    type: { type: String, maxlength: 30, required: true },
    text: { type: String, maxlength: 200, default: null },
    url: { type: String, maxlength: 2000, default: null },
    phone: { type: String, maxlength: 40, default: null },
    // A link with a {{1}} at the end: filled in per message.
    dynamic: { type: Boolean, default: false },
    example: { type: String, maxlength: 2000, default: null },
  },
  { _id: false },
);

const variableSchema = new mongoose.Schema(
  {
    // Where it is: header, body or a button (button-0, button-1…).
    part: { type: String, maxlength: 20, required: true },
    // "1", "2"… (positional) or a name (named parameters).
    key: { type: String, maxlength: 60, required: true },
    // The sample value given to Meta for review, when there is one.
    example: { type: String, maxlength: 1000, default: null },
  },
  { _id: false },
);

const templateSchema = new mongoose.Schema(
  {
    brand: { type: String, enum: LEAD_BRAND_KEYS, required: true },
    // The Messaging (template) account it was read from.
    accountId: { type: String, maxlength: 32, required: true },
    // Meta's template id.
    metaId: { type: String, maxlength: 32, required: true },
    name: { type: String, maxlength: 512, required: true },
    language: { type: String, maxlength: 15, required: true },
    category: { type: String, maxlength: 30, default: null },
    status: { type: String, maxlength: 30, required: true },
    quality: { type: String, enum: TEMPLATE_QUALITIES, default: 'UNKNOWN' },
    rejectedReason: { type: String, maxlength: 100, default: null },
    parameterFormat: { type: String, maxlength: 20, default: null },
    header: {
      type: new mongoose.Schema(
        {
          // TEXT, IMAGE, VIDEO, DOCUMENT, LOCATION
          format: { type: String, maxlength: 20, required: true },
          text: { type: String, maxlength: 200, default: null },
        },
        { _id: false },
      ),
      default: null,
    },
    body: { type: String, maxlength: 2000, default: '' },
    footer: { type: String, maxlength: 200, default: null },
    buttons: { type: [buttonSchema], default: [] },
    variables: { type: [variableSchema], default: [] },
    // The chat's "Send a template" can send it today (text header and body, plain buttons).
    crmSendable: { type: Boolean, default: false },
    // When it was first and last seen at Meta.
    firstSeenAt: { type: Date, required: true },
    syncedAt: { type: Date, required: true },
  },
  { timestamps: true },
);

templateSchema.index({ accountId: 1, metaId: 1 }, { unique: true });
templateSchema.index({ brand: 1, status: 1, name: 1 });

export const WhatsAppTemplate = mongoose.model('WhatsAppTemplate', templateSchema);

/** One per brand: when its templates were last read, from which account, and the last problem. */
const syncSchema = new mongoose.Schema(
  {
    brand: { type: String, enum: LEAD_BRAND_KEYS, required: true, unique: true },
    accountId: { type: String, maxlength: 32, default: null },
    lastAttemptAt: { type: Date, default: null },
    lastSyncedAt: { type: Date, default: null },
    // Why the last attempt failed (cleared by a good one). Never a token or a URL.
    lastError: {
      type: new mongoose.Schema(
        {
          code: { type: String, maxlength: 60 },
          message: { type: String, maxlength: 300 },
          at: { type: Date },
        },
        { _id: false },
      ),
      default: null,
    },
    count: { type: Number, default: 0 },
  },
  { timestamps: true },
);

export const WhatsAppTemplateSync = mongoose.model('WhatsAppTemplateSync', syncSchema);
