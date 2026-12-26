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
    // Meta's own parts of the template, as read (sending builds the message from these).
    components: { type: mongoose.Schema.Types.Mixed, default: [] },
    // The CRM can send it (template-compat.js analyzeTemplate), whatever its status.
    crmSendable: { type: Boolean, default: false },
    // Why the CRM can't send it, when it can't.
    sendProblems: { type: [String], default: [] },
    // Which CRM field fills each blank ({ "body:1": "lead.first_name", … }), set on the Templates
    // page; kept across reads.
    variableMap: { type: mongoose.Schema.Types.Mixed, default: {} },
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

/**
 * Files for media headers (images, videos, PDFs), per brand: uploaded once, then picked when a
 * template is sent (uploaded to WhatsApp for the sending number, again after 25 days) or used as
 * the sample of a new template (Meta's upload handle). Never shared between brands.
 */
const mediaSchema = new mongoose.Schema(
  {
    brand: { type: String, enum: LEAD_BRAND_KEYS, required: true },
    kind: { type: String, enum: ['IMAGE', 'VIDEO', 'DOCUMENT'], required: true },
    mimeType: { type: String, maxlength: 100, required: true },
    size: { type: Number, required: true },
    filename: { type: String, maxlength: 200, required: true },
    // Stored copy (file-storage.js key) and its fingerprint (the same file is kept once a brand).
    key: { type: String, maxlength: 200, required: true },
    sha256: { type: String, maxlength: 64, required: true },
    uploadedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    // WhatsApp media ids, one per sending number (they last about 30 days).
    uploads: {
      type: [
        new mongoose.Schema(
          {
            phoneNumberId: { type: String, maxlength: 32 },
            waMediaId: { type: String, maxlength: 64 },
            at: { type: Date },
          },
          { _id: false },
        ),
      ],
      default: [],
    },
    removedAt: { type: Date, default: null },
  },
  { timestamps: true },
);
mediaSchema.index({ brand: 1, removedAt: 1, createdAt: -1 });
mediaSchema.index({ brand: 1, sha256: 1 });

export const WhatsAppTemplateMedia = mongoose.model('WhatsAppTemplateMedia', mediaSchema);

// submitting: claimed by one submit (two presses never send it twice).
export const DRAFT_STATUSES = Object.freeze(['draft', 'submitting', 'submitted', 'failed']);

const draftButtonSchema = new mongoose.Schema(
  {
    type: { type: String, enum: ['QUICK_REPLY', 'URL', 'PHONE_NUMBER', 'COPY_CODE'], required: true },
    text: { type: String, maxlength: 40, default: '' },
    url: { type: String, maxlength: 2000, default: null },
    // The sample of a dynamic link's ending (the {{1}}), or the coupon code's sample.
    example: { type: String, maxlength: 2000, default: null },
    phone: { type: String, maxlength: 25, default: null },
  },
  { _id: false },
);

/**
 * A template being written in the CRM, before (and after) it is sent to Meta for review. A
 * draft for a new template has no metaId; one that changes an existing template has `editOf`.
 */
const draftSchema = new mongoose.Schema(
  {
    brand: { type: String, enum: LEAD_BRAND_KEYS, required: true },
    name: { type: String, maxlength: 512, default: '' },
    language: { type: String, maxlength: 15, default: 'en' },
    category: { type: String, enum: TEMPLATE_CATEGORIES, default: 'UTILITY' },
    parameterFormat: { type: String, enum: ['POSITIONAL', 'NAMED'], default: 'POSITIONAL' },
    header: {
      type: new mongoose.Schema(
        {
          format: { type: String, enum: ['NONE', 'TEXT', 'IMAGE', 'VIDEO', 'DOCUMENT'], default: 'NONE' },
          text: { type: String, maxlength: 200, default: '' },
          media: { type: mongoose.Schema.Types.ObjectId, ref: 'WhatsAppTemplateMedia', default: null },
        },
        { _id: false },
      ),
      default: () => ({}),
    },
    body: { type: String, maxlength: 2000, default: '' },
    footer: { type: String, maxlength: 200, default: '' },
    buttons: { type: [draftButtonSchema], default: [] },
    // Authentication templates: Meta writes the text; these are the only choices.
    auth: {
      type: new mongoose.Schema(
        {
          securityRecommendation: { type: Boolean, default: true },
          codeExpirationMinutes: { type: Number, min: 1, max: 90, default: null },
          buttonText: { type: String, maxlength: 25, default: '' },
        },
        { _id: false },
      ),
      default: () => ({}),
    },
    // Sample values for review: { "header:1": "…", "body:customer_name": "…" }.
    samples: { type: mongoose.Schema.Types.Mixed, default: {} },
    status: { type: String, enum: DRAFT_STATUSES, default: 'draft' },
    // Editing an existing (library) template: its Meta id and account.
    editOf: {
      type: new mongoose.Schema(
        { metaId: { type: String, maxlength: 32 }, accountId: { type: String, maxlength: 32 } },
        { _id: false },
      ),
      default: null,
    },
    // After it went to Meta.
    metaId: { type: String, maxlength: 32, default: null },
    accountId: { type: String, maxlength: 32, default: null },
    submittedAt: { type: Date, default: null },
    submittedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    lastError: {
      type: new mongoose.Schema(
        { code: { type: String, maxlength: 40 }, message: { type: String, maxlength: 400 }, at: Date },
        { _id: false },
      ),
      default: null,
    },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true },
);
draftSchema.index({ brand: 1, status: 1, updatedAt: -1 });

export const WhatsAppTemplateDraft = mongoose.model('WhatsAppTemplateDraft', draftSchema);

export const TEMPLATE_EVENT_ACTIONS = Object.freeze([
  'draft_created',
  'draft_updated',
  'draft_deleted',
  'duplicated',
  'submitted',
  'submit_failed',
  'edited',
  'edit_failed',
  'deleted',
  'delete_failed',
  'status_changed',
  'mapping_changed',
]);

/**
 * A template's history in the CRM: who did what, when (also in Admin → Activity logs), and the
 * status changes seen when templates are read. Never holds tokens or Meta's raw answers.
 */
const eventSchema = new mongoose.Schema(
  {
    brand: { type: String, enum: LEAD_BRAND_KEYS, required: true },
    accountId: { type: String, maxlength: 32, default: null },
    metaId: { type: String, maxlength: 32, default: null },
    draft: { type: mongoose.Schema.Types.ObjectId, ref: 'WhatsAppTemplateDraft', default: null },
    name: { type: String, maxlength: 512, default: null },
    language: { type: String, maxlength: 15, default: null },
    action: { type: String, enum: TEMPLATE_EVENT_ACTIONS, required: true },
    by: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    from: { type: String, maxlength: 30, default: null },
    to: { type: String, maxlength: 30, default: null },
    detail: { type: String, maxlength: 400, default: null },
    at: { type: Date, required: true },
  },
  { timestamps: false },
);
eventSchema.index({ brand: 1, metaId: 1, at: -1 });
eventSchema.index({ draft: 1, at: -1 });
eventSchema.index({ accountId: 1, action: 1, at: -1 });

export const WhatsAppTemplateEvent = mongoose.model('WhatsAppTemplateEvent', eventSchema);

/**
 * Send keys (template-send.js): the caller's key for one send, claimed before anything goes to
 * Meta, so the same key never sends twice, even when two requests arrive at once.
 */
const sendKeySchema = new mongoose.Schema(
  {
    key: { type: String, maxlength: 120, required: true, unique: true },
    state: { type: String, enum: ['sending', 'sent', 'failed'], default: 'sending' },
    message: { type: mongoose.Schema.Types.ObjectId, ref: 'WhatsAppMessage', default: null },
    at: { type: Date, required: true },
  },
  { timestamps: false },
);

export const WhatsAppTemplateSendKey = mongoose.model('WhatsAppTemplateSendKey', sendKeySchema);
