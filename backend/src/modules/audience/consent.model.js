/**
 * WhatsApp marketing consent: the collections behind collecting it (docs/whatsapp-audience.md,
 * "Collecting consent").
 *
 *   AudienceConsentWording        the exact words a person agrees to, per brand and channel.
 *                                 Versioned: the text is never edited; a change is a new version,
 *                                 and every opt-in points at the version the person saw.
 *   AudienceConsentSettings       per brand: may staff send consent requests, and may the CRM send
 *                                 them by itself (off unless someone turns it on).
 *   AudienceConsentPrompt         one WhatsApp consent request sent to a person, and its answer.
 *   AudienceConsentImport(+Row)   an opt-out list (e.g. ConvertWay unsubscribes) or an evidence-
 *                                 checked opt-in file. Opt-in files need a second person's approval.
 */
import mongoose from 'mongoose';
import { LEAD_BRAND_KEYS } from '#constants/leads.js';
import { CONSENT_CHANNEL_KEYS } from './audience.constants.js';

const { ObjectId } = mongoose.Schema.Types;

// ---- Wording ----------------------------------------------------------------------------------

export const WORDING_STATUSES = Object.freeze({ ACTIVE: 'active', RETIRED: 'retired' });

const wordingSchema = new mongoose.Schema(
  {
    brand: { type: String, enum: LEAD_BRAND_KEYS, required: true },
    channel: { type: String, enum: CONSENT_CHANNEL_KEYS, required: true },
    version: { type: Number, required: true, min: 1 },
    text: { type: String, required: true, maxlength: 1024 },
    // WhatsApp request buttons (whatsapp_button only).
    yesLabel: { type: String, maxlength: 20, default: null },
    noLabel: { type: String, maxlength: 20, default: null },
    // Meta lead forms: the custom checkbox's key in the form ("checkbox_key"), and the forms it is
    // on (empty: any form of the brand).
    checkboxKey: { type: String, maxlength: 100, default: null },
    formIds: { type: [String], default: [] },
    status: {
      type: String,
      enum: Object.values(WORDING_STATUSES),
      default: WORDING_STATUSES.ACTIVE,
    },
    note: { type: String, maxlength: 300, default: null },
    createdBy: { type: ObjectId, ref: 'User', required: true },
    retiredAt: { type: Date, default: null },
    retiredBy: { type: ObjectId, ref: 'User', default: null },
  },
  { timestamps: true },
);
wordingSchema.index({ brand: 1, channel: 1, version: 1 }, { unique: true });
// One active wording per brand and channel.
wordingSchema.index(
  { brand: 1, channel: 1 },
  { unique: true, partialFilterExpression: { status: WORDING_STATUSES.ACTIVE } },
);
wordingSchema.index({ brand: 1, channel: 1, checkboxKey: 1 });
// The words themselves can never change: only the status may (retiring a version).
const LOCKED = ['brand', 'channel', 'version', 'text', 'yesLabel', 'noLabel', 'checkboxKey', 'formIds'];
function refuseWordingEdits() {
  const update = this.getUpdate() ?? {};
  const touched = Object.keys({ ...update, ...update.$set, ...update.$unset, ...update.$setOnInsert });
  if (touched.some((key) => LOCKED.includes(key))) {
    throw new Error('Consent wording can’t be changed: create a new version');
  }
}
function refuseReplace() {
  throw new Error('Consent wording can’t be replaced');
}
for (const op of ['updateOne', 'updateMany', 'findOneAndUpdate']) wordingSchema.pre(op, refuseWordingEdits);
for (const op of ['replaceOne', 'findOneAndReplace']) wordingSchema.pre(op, refuseReplace);
export const AudienceConsentWording = mongoose.model('AudienceConsentWording', wordingSchema);

// ---- Settings ---------------------------------------------------------------------------------

const settingsSchema = new mongoose.Schema(
  {
    brand: { type: String, enum: LEAD_BRAND_KEYS, required: true, unique: true },
    // Staff may send a consent request from an open chat (needs active WhatsApp wording).
    manualPrompts: { type: Boolean, default: true },
    // The CRM sends a request by itself at the end of a conversation. Off until someone turns it on.
    autoPrompts: { type: Boolean, default: false },
    cooldownDays: { type: Number, default: 30, min: 7, max: 365 },
    updatedBy: { type: ObjectId, ref: 'User', default: null },
  },
  { timestamps: true },
);
export const AudienceConsentSettings = mongoose.model('AudienceConsentSettings', settingsSchema);

// ---- Prompts ----------------------------------------------------------------------------------

export const PROMPT_STATUSES = Object.freeze({
  SENDING: 'sending',
  SENT: 'sent',
  FAILED: 'failed',
  YES: 'answered_yes',
  NO: 'answered_no',
});

const promptSchema = new mongoose.Schema(
  {
    brand: { type: String, enum: LEAD_BRAND_KEYS, required: true },
    contact: { type: ObjectId, ref: 'AudienceContact', default: null },
    phoneHash: { type: String, required: true },
    lead: { type: ObjectId, ref: 'Lead', default: null },
    conversation: { type: ObjectId, ref: 'WhatsAppConversation', default: null },
    wording: { type: ObjectId, ref: 'AudienceConsentWording', required: true },
    wordingVersion: { type: Number, required: true },
    status: { type: String, enum: Object.values(PROMPT_STATUSES), default: PROMPT_STATUSES.SENDING },
    message: { type: ObjectId, ref: 'WhatsAppMessage', default: null },
    waMessageId: { type: String, maxlength: 256, default: null },
    // Who sent it: a person, or null with auto = true.
    sentBy: { type: ObjectId, ref: 'User', default: null },
    auto: { type: Boolean, default: false },
    // Sent to someone who had opted out, because they asked to hear from us again.
    resubscribeRequest: { type: Boolean, default: false },
    sentAt: { type: Date, required: true },
    validUntil: { type: Date, required: true },
    answeredAt: { type: Date, default: null },
    answerWaMessageId: { type: String, maxlength: 256, default: null },
    // What the answer did: opted_in, declined, ignored_opted_out, expired…
    outcome: { type: String, default: null },
    error: { type: String, maxlength: 300, default: null },
  },
  { timestamps: true },
);
promptSchema.index({ brand: 1, phoneHash: 1, sentAt: -1 });
promptSchema.index({ brand: 1, sentAt: -1 });
promptSchema.index({ sentAt: -1 });
export const AudienceConsentPrompt = mongoose.model('AudienceConsentPrompt', promptSchema);

// ---- Consent imports --------------------------------------------------------------------------

export const CONSENT_IMPORT_KINDS = Object.freeze({ OPT_OUT: 'opt_out', OPT_IN: 'opt_in' });
export const CONSENT_IMPORT_STATUSES = Object.freeze({
  CHECKING: 'checking',
  // Opt-in files wait here for someone else's approval.
  AWAITING_APPROVAL: 'awaiting_approval',
  APPLYING: 'applying',
  COMPLETED: 'completed',
  REJECTED: 'rejected',
  CANCELLED: 'cancelled',
  FAILED: 'failed',
});

const countsSchema = new mongoose.Schema(
  {
    received: { type: Number, default: 0 },
    valid: { type: Number, default: 0 },
    invalid: { type: Number, default: 0 },
    duplicate: { type: Number, default: 0 },
    // Opt-in rows refused because the person opted out or is on the do-not-contact list.
    blocked: { type: Number, default: 0 },
    applied: { type: Number, default: 0 },
    unchanged: { type: Number, default: 0 },
    skipped: { type: Number, default: 0 },
  },
  { _id: false },
);

const consentImportSchema = new mongoose.Schema(
  {
    kind: { type: String, enum: Object.values(CONSENT_IMPORT_KINDS), required: true },
    brand: { type: String, enum: LEAD_BRAND_KEYS, required: true },
    // Where the file came from, e.g. "ConvertWay".
    origin: { type: String, trim: true, maxlength: 60, required: true },
    fileName: { type: String, trim: true, maxlength: 200, required: true },
    totalRows: { type: Number, default: 0 },
    defaultCountry: { type: String, default: 'IN' },
    note: { type: String, trim: true, maxlength: 500, default: null },
    status: {
      type: String,
      enum: Object.values(CONSENT_IMPORT_STATUSES),
      default: CONSENT_IMPORT_STATUSES.CHECKING,
    },
    counts: { type: countsSchema, default: () => ({}) },
    createdBy: { type: ObjectId, ref: 'User', required: true },
    submittedAt: { type: Date, default: null },
    reviewedBy: { type: ObjectId, ref: 'User', default: null },
    reviewedAt: { type: Date, default: null },
    reviewNote: { type: String, trim: true, maxlength: 500, default: null },
    startedAt: { type: Date, default: null },
    completedAt: { type: Date, default: null },
    error: { type: String, default: null },
  },
  { timestamps: true },
);
consentImportSchema.index({ brand: 1, createdAt: -1 });
consentImportSchema.index({ status: 1, createdAt: -1 });
consentImportSchema.index({ createdAt: -1 });
export const AudienceConsentImport = mongoose.model('AudienceConsentImport', consentImportSchema);

const consentImportRowSchema = new mongoose.Schema(
  {
    import: { type: ObjectId, ref: 'AudienceConsentImport', required: true },
    rowNumber: { type: Number, required: true },
    // valid | invalid | duplicate | blocked (opt-in for someone who opted out / do-not-contact)
    status: { type: String, required: true },
    problems: { type: [String], default: [] },
    phoneHash: { type: String, default: null },
    phoneMasked: { type: String, default: null },
    // Encrypted until the import is applied, rejected or cancelled.
    phoneEnc: { type: String, default: null },
    // The row's evidence, as checked (opt-ins: when, how, the words, a reference).
    data: {
      type: new mongoose.Schema(
        {
          at: { type: Date, default: null },
          method: { type: String, default: null },
          wording: { type: String, maxlength: 1024, default: null },
          reference: { type: String, maxlength: 200, default: null },
          note: { type: String, maxlength: 300, default: null },
        },
        { _id: false },
      ),
      default: null,
    },
    // After applying: applied | unchanged | skipped_opted_out | skipped_suppressed | failed
    outcome: { type: String, default: null },
    contact: { type: ObjectId, ref: 'AudienceContact', default: null },
  },
  { timestamps: false },
);
consentImportRowSchema.index({ import: 1, rowNumber: 1 }, { unique: true });
consentImportRowSchema.index(
  { import: 1, phoneHash: 1 },
  { unique: true, partialFilterExpression: { status: { $in: ['valid', 'blocked'] } } },
);
consentImportRowSchema.index({ import: 1, status: 1, rowNumber: 1 });
export const AudienceConsentImportRow = mongoose.model('AudienceConsentImportRow', consentImportRowSchema);
