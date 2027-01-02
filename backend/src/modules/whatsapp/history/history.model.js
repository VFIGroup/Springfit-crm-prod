import mongoose from 'mongoose';
import { LEAD_BRAND_KEYS } from '#constants/leads.js';

const { ObjectId, Buffer: Bytes, Mixed } = mongoose.Schema.Types;

/**
 * WhatsApp chats from before the CRM, imported from ConvertWay's exports (docs/whatsapp-history.md).
 *
 * They are kept apart from WhatsAppConversation and WhatsAppMessage on purpose. Automations, the
 * AI, the audience sync, unread counts, analytics and the 24-hour window all read those two, so an
 * old message put there could set something off. Nothing but the chat screen and the import reads
 * these collections, and nothing here ever writes to a lead, a chat or a contact.
 */

// One file, one import: checked, imported and rolled back on its own.
export const IMPORT_STATUSES = Object.freeze({
  UPLOADING: 'uploading',
  CHECKING: 'checking', // the dry run
  NEEDS_SETTINGS: 'needs_settings', // the file doesn't say whether 05/11 is May or November
  READY: 'ready',
  IMPORTING: 'importing',
  STOPPED: 'stopped', // part of it is in: can go on, or be rolled back
  COMPLETED: 'completed',
  ROLLING_BACK: 'rolling_back',
  ROLLED_BACK: 'rolled_back',
  FAILED: 'failed',
  CANCELLED: 'cancelled',
});

const importSchema = new mongoose.Schema(
  {
    brand: { type: String, enum: LEAD_BRAND_KEYS, required: true },
    fileName: { type: String, maxlength: 200, required: true },
    size: { type: Number, required: true },
    parts: { type: Number, required: true },
    // SHA-256 of the file: the same file again, or for another brand, is noticed.
    sha256: { type: String, default: null },
    status: { type: String, enum: Object.values(IMPORT_STATUSES), default: IMPORT_STATUSES.UPLOADING },
    settings: {
      timezone: { type: String, default: 'Asia/Kolkata' },
      dateOrder: { type: String, default: 'auto' },
    },
    // Found by the dry run: encoding, rows, resolved date order, newest or oldest first.
    file: { type: Mixed, default: null },
    progress: { done: { type: Number, default: 0 }, total: { type: Number, default: 0 } },
    // The dry run's result, and the real import's.
    check: { type: Mixed, default: null },
    result: { type: Mixed, default: null },
    warnings: { type: [{ _id: false, code: String, message: String }], default: [] },
    // A few converted messages to look at (encrypted); removed with the uploaded file.
    sample: { type: Bytes, default: null },
    error: { type: String, maxlength: 500, default: null },
    createdBy: { type: ObjectId, ref: 'User', required: true },
    startedBy: { type: ObjectId, ref: 'User', default: null },
    startedAt: { type: Date, default: null },
    completedAt: { type: Date, default: null },
    rolledBackBy: { type: ObjectId, ref: 'User', default: null },
    rolledBackAt: { type: Date, default: null },
    removed: { type: Number, default: 0 },
  },
  { timestamps: true },
);
importSchema.index({ createdAt: -1 });
importSchema.index({ status: 1, updatedAt: 1 });
importSchema.index({ sha256: 1 });
export const HistoryImport = mongoose.model('WhatsAppHistoryImport', importSchema);

/** The uploaded file, in encrypted compressed parts. Removed once imported, or by itself after a week. */
const uploadSchema = new mongoose.Schema({
  import: { type: ObjectId, required: true },
  part: { type: Number, required: true },
  data: { type: Bytes, required: true },
  expiresAt: { type: Date, required: true },
});
uploadSchema.index({ import: 1, part: 1 }, { unique: true });
uploadSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
export const HistoryUpload = mongoose.model('WhatsAppHistoryUpload', uploadSchema);

/**
 * One person's old chat with one brand. Found by brand and phone hash, the same way a lead's live
 * chat is, so a lead that starts later gets the history too. Someone without a lead just has this.
 */
const chatSchema = new mongoose.Schema({
  brand: { type: String, enum: LEAD_BRAND_KEYS, required: true },
  phoneHash: { type: String, required: true },
  phoneEnc: { type: String, required: true },
  firstAt: { type: Date, default: null },
  lastAt: { type: Date, default: null },
  messages: { type: Number, default: 0 },
  incoming: { type: Number, default: 0 },
});
chatSchema.index({ brand: 1, phoneHash: 1 }, { unique: true });
chatSchema.index({ brand: 1, lastAt: -1 });
chatSchema.index({ lastAt: -1 });
export const HistoryChat = mongoose.model('WhatsAppHistoryChat', chatSchema);

/**
 * One old message. There can be hundreds of thousands, so it is kept small: short names and an
 * encrypted body stored as bytes.
 *
 * `_id` is made from what the message is (brand, phone, direction, time, text, and which of several
 * identical ones), with the CRM's secret key: the same message from another file, or an import that
 * was cut off and runs again, can't be stored twice. Its built-in time means nothing.
 */
const messageSchema = new mongoose.Schema(
  {
    _id: { type: ObjectId, required: true },
    chat: { type: ObjectId, ref: 'WhatsAppHistoryChat', required: true },
    batch: { type: ObjectId, ref: 'WhatsAppHistoryImport', required: true },
    // Other imports whose file had it too: rolling back one import keeps it for them.
    also: { type: [ObjectId], default: undefined },
    at: { type: Date, required: true },
    seq: { type: Number, required: true }, // order among messages of the same second
    dir: { type: String, enum: ['in', 'out'], required: true },
    cat: { type: String, enum: ['chat', 'campaign', 'flow', 'bot'], required: true },
    st: { type: String, default: null },
    // Encrypted { text, files: [[kind, url, name]], location, by, kind, status }, compressed when that helps.
    body: { type: Bytes, required: true },
  },
  { versionKey: false },
);
messageSchema.index({ chat: 1, at: -1, seq: -1 });
messageSchema.index({ batch: 1 });
messageSchema.index({ also: 1 }, { sparse: true });
export const HistoryMessage = mongoose.model('WhatsAppHistoryMessage', messageSchema);

export const REVIEW_REASONS = Object.freeze({
  time_apart: 'Same text as a message in the CRM, but 2 to 15 minutes apart',
  similar_text: 'Almost the same text as a message in the CRM at the same time',
  no_text: 'A message in the CRM at the same time has no text to compare (a file or a template)',
});

/** A message that may already be in the CRM: not shown in the chat until someone decides. */
const reviewSchema = new mongoose.Schema(
  {
    batch: { type: ObjectId, ref: 'WhatsAppHistoryImport', required: true },
    message: { type: ObjectId, required: true }, // the _id it gets if it is imported
    reason: { type: String, enum: Object.keys(REVIEW_REASONS), required: true },
    live: { type: ObjectId, ref: 'WhatsAppMessage', required: true },
    row: { type: Number, required: true },
    phoneHash: { type: String, required: true },
    phoneEnc: { type: String, required: true },
    fields: { type: Mixed, required: true }, // at, seq, dir, cat, st, body
    decision: { type: String, enum: ['import', 'skip', null], default: null },
    decidedBy: { type: ObjectId, ref: 'User', default: null },
    decidedAt: { type: Date, default: null },
  },
  { versionKey: false },
);
reviewSchema.index({ batch: 1, message: 1 }, { unique: true });
reviewSchema.index({ batch: 1, decision: 1, row: 1 });
export const HistoryReview = mongoose.model('WhatsAppHistoryReview', reviewSchema);

/** Rows that couldn't be used, or were changed on the way in. Row numbers and reasons only. */
const issueSchema = new mongoose.Schema(
  {
    batch: { type: ObjectId, ref: 'WhatsAppHistoryImport', required: true },
    row: { type: Number, required: true },
    level: { type: String, enum: ['error', 'note'], required: true },
    message: { type: String, maxlength: 200, required: true },
  },
  { versionKey: false },
);
issueSchema.index({ batch: 1, row: 1 });
export const HistoryIssue = mongoose.model('WhatsAppHistoryIssue', issueSchema);
