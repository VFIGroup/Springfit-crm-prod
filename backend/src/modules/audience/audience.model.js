/**
 * WhatsApp → Audience & Segments: the collections.
 *
 *   AudienceContact            one person per brand (brand + phone). Built from leads, customers,
 *                              orders and WhatsApp chats by audience.sync.js, plus what only the
 *                              audience owns: tags, static segment membership, consent, suppression
 *                              and imported marketing contacts. It is an index over the CRM's
 *                              records, not a copy: no lead or customer is duplicated, and the
 *                              phone number itself stays on the lead/customer (encrypted). Only an
 *                              imported or do-not-contact number that the CRM doesn't know yet
 *                              keeps its own encrypted copy (phoneEnc), until a lead or customer
 *                              for it exists.
 *   AudienceConsentEvent       append-only consent and suppression history (who, when, evidence)
 *   AudienceTag                brand-specific tags
 *   AudienceSegment            saved segments (static members or dynamic conditions)
 *   AudienceImport(+Row)       CSV / Excel imports, checked row by row before anything is saved
 *   AudienceSnapshot(+Recipient) the fixed audience of one campaign (immutable once made)
 *   AudienceSyncState          where the sync got to
 */
import mongoose from 'mongoose';
import { LEAD_BRAND_KEYS, LEAD_SOURCES, LEAD_STATUSES, LEAD_TYPE_KEYS } from '#constants/leads.js';
import {
  ALL_CONSENT_SOURCE_KEYS,
  CONSENT_STATUS_KEYS,
  CONSENT_STATUSES,
  CONTACT_ORIGIN_KEYS,
  SEGMENT_STATUSES,
  SEGMENT_TYPES,
  SUPPRESSION_REASON_KEYS,
  TAG_COLORS,
} from './audience.constants.js';

const { ObjectId, Mixed } = mongoose.Schema.Types;

/** Updates to these collections are refused (append-only / immutable). */
function refuseUpdates(schema, name) {
  const refuse = function refuse() {
    throw new Error(`${name} records can't be changed`);
  };
  for (const op of ['updateOne', 'updateMany', 'findOneAndUpdate', 'replaceOne', 'findOneAndReplace']) {
    schema.pre(op, refuse);
  }
}

const consentSchema = new mongoose.Schema(
  {
    status: { type: String, enum: CONSENT_STATUS_KEYS, default: CONSENT_STATUSES.UNKNOWN },
    source: { type: String, enum: [...ALL_CONSENT_SOURCE_KEYS, null], default: null },
    purpose: { type: String, trim: true, maxlength: 120, default: null },
    evidence: { type: String, trim: true, maxlength: 500, default: null },
    // Structured evidence of the latest decision (opt-ins always have it): the channel, the exact
    // wording and its version, and the id that proves it (WhatsApp message, Meta lead, form
    // submission, import row). `capturedAt` is when the person acted; `at` when it was recorded.
    channel: { type: String, default: null },
    wording: { type: ObjectId, ref: 'AudienceConsentWording', default: null },
    wordingVersion: { type: Number, default: null },
    reference: { type: String, maxlength: 300, default: null },
    capturedAt: { type: Date, default: null },
    at: { type: Date, default: null },
    by: { type: ObjectId, ref: 'User', default: null },
    // When they last opted out (kept after a re-subscribe, so the history is visible at a glance).
    optedOutAt: { type: Date, default: null },
    // Consent requests on WhatsApp: the last one sent, and the last "No" (both pause new requests).
    promptedAt: { type: Date, default: null },
    declinedAt: { type: Date, default: null },
  },
  { _id: false },
);

const suppressionSchema = new mongoose.Schema(
  {
    active: { type: Boolean, default: false },
    reason: { type: String, enum: [...SUPPRESSION_REASON_KEYS, null], default: null },
    note: { type: String, trim: true, maxlength: 300, default: null },
    at: { type: Date, default: null },
    by: { type: ObjectId, ref: 'User', default: null },
  },
  { _id: false },
);

const contactSchema = new mongoose.Schema(
  {
    brand: { type: String, enum: LEAD_BRAND_KEYS, required: true },
    phoneHash: { type: String, required: true },
    phoneMasked: { type: String, required: true },
    // Only for numbers no lead or customer holds (imports, do-not-contact entries). Cleared by the
    // sync once a lead or customer has the number.
    phoneEnc: { type: String, default: null },
    // A valid mobile number (WhatsApp needs one). Landlines and invalid numbers are never eligible.
    whatsappCapable: { type: Boolean, default: false },

    name: { type: String, trim: true, maxlength: 120, default: '' },
    nameKeys: { type: [String], default: [] },
    nameSort: { type: String, default: '' },

    origins: { type: [{ type: String, enum: CONTACT_ORIGIN_KEYS }], default: [] },
    // The person's latest lead for this brand (the one worked now), and how many they have had.
    lead: { type: ObjectId, ref: 'Lead', default: null },
    leadCount: { type: Number, default: 0 },
    customer: { type: ObjectId, ref: 'Customer', default: null },
    conversation: { type: ObjectId, ref: 'WhatsAppConversation', default: null },

    // From the latest lead: what the segment builder filters on.
    leadSource: { type: String, enum: [...Object.values(LEAD_SOURCES), null], default: null },
    leadStatus: { type: String, enum: [...Object.values(LEAD_STATUSES), null], default: null },
    leadType: { type: String, enum: [...LEAD_TYPE_KEYS, null], default: null },
    campaignName: { type: String, default: null },
    campaignKey: { type: String, default: null },
    interest: { type: String, default: null },
    interestKey: { type: String, default: null },
    leadCreatedAt: { type: Date, default: null },
    lastEnquiryAt: { type: Date, default: null },
    // Lead scope (who may see this contact): the latest lead's owner, team and region.
    assignedTo: { type: ObjectId, ref: 'User', default: null },
    team: { type: ObjectId, ref: 'Team', default: null },
    region: { type: ObjectId, ref: 'Region', default: null },
    // The latest lead is still on the IVR desk / when it last belonged to the "new start".
    ivrDesk: { type: Boolean, default: false },
    freshAt: { type: Date, default: null },

    city: { type: String, default: '' },
    cityKey: { type: String, default: '' },
    state: { type: String, default: '' },
    stateKey: { type: String, default: '' },
    pincode: { type: String, default: '' },

    // Purchases for this brand: online store orders (not cancelled) and sales recorded on leads.
    orderCount: { type: Number, default: 0 },
    totalSpent: { type: Number, default: 0 },
    lastPurchaseAt: { type: Date, default: null },
    lastPurchaseTotal: { type: Number, default: null },
    lastPurchaseTitle: { type: String, default: null },
    purchasedProducts: { type: [String], default: [] },

    // The brand's WhatsApp chat with them.
    waEngagement: { type: String, enum: ['none', 'inbound', 'outbound_only'], default: 'none' },
    waLastInboundAt: { type: Date, default: null },
    waLastMessageAt: { type: Date, default: null },

    lastInteractionAt: { type: Date, default: null },
    // When the CRM first knew them (first enquiry, customer record, import): the growth chart.
    firstSeenAt: { type: Date, required: true },

    // Owned by the audience module.
    tags: { type: [{ type: ObjectId, ref: 'AudienceTag' }], default: [] },
    staticSegments: { type: [{ type: ObjectId, ref: 'AudienceSegment' }], default: [] },
    imported: {
      type: new mongoose.Schema(
        {
          name: { type: String, trim: true, maxlength: 120, default: '' },
          city: { type: String, trim: true, maxlength: 80, default: '' },
          state: { type: String, trim: true, maxlength: 80, default: '' },
          at: { type: Date, default: null },
          import: { type: ObjectId, ref: 'AudienceImport', default: null },
          by: { type: ObjectId, ref: 'User', default: null },
        },
        { _id: false },
      ),
      default: null,
    },
    // Every import this person was in (campaigns can send to an import). `imported` is the latest.
    imports: { type: [{ type: ObjectId, ref: 'AudienceImport' }], default: [] },
    consent: { type: consentSchema, default: () => ({}) },
    suppression: { type: suppressionSchema, default: () => ({}) },
    syncedAt: { type: Date, default: null },
  },
  { timestamps: true },
);

contactSchema.index({ brand: 1, phoneHash: 1 }, { unique: true });
contactSchema.index({ phoneHash: 1 });
contactSchema.index({ brand: 1, lastInteractionAt: -1, _id: -1 });
contactSchema.index({ brand: 1, firstSeenAt: -1 });
contactSchema.index({ firstSeenAt: -1 });
contactSchema.index({ lastInteractionAt: -1, _id: -1 });
contactSchema.index({ brand: 1, 'consent.status': 1 });
contactSchema.index({ brand: 1, 'suppression.active': 1 });
contactSchema.index({ brand: 1, tags: 1 });
contactSchema.index({ staticSegments: 1 });
contactSchema.index({ imports: 1 });
contactSchema.index({ brand: 1, nameKeys: 1 });
contactSchema.index({ brand: 1, nameSort: 1 });
contactSchema.index({ assignedTo: 1, brand: 1 });
contactSchema.index({ team: 1, brand: 1 });
contactSchema.index({ region: 1, brand: 1 });
contactSchema.index({ lead: 1 });
contactSchema.index({ customer: 1 });

export const AudienceContact = mongoose.model('AudienceContact', contactSchema);

/** Consent and do-not-contact changes, one record each, never changed or removed. */
const consentEventSchema = new mongoose.Schema(
  {
    contact: { type: ObjectId, ref: 'AudienceContact', required: true },
    brand: { type: String, enum: LEAD_BRAND_KEYS, required: true },
    // consent: a change of status (or a repeat, kept as evidence). suppression: added / lifted.
    // prompt: a WhatsApp consent request sent, or answered "No" (the status doesn't change).
    kind: { type: String, enum: ['consent', 'suppression', 'prompt'], required: true },
    // consent: opted_in / opted_out / unknown. suppression: added / lifted. prompt: sent / declined.
    from: { type: String, default: null },
    to: { type: String, required: true },
    source: { type: String, default: null },
    purpose: { type: String, default: null },
    evidence: { type: String, default: null },
    reason: { type: String, default: null },
    note: { type: String, default: null },
    by: { type: ObjectId, ref: 'User', default: null },
    // e.g. an import id for an imported do-not-contact list.
    ref: { type: String, default: null },
    // Structured evidence (see consentSchema). `wordingText` is the exact text the person saw,
    // copied here so the record stands on its own even if the wording is retired.
    channel: { type: String, default: null },
    wording: { type: ObjectId, ref: 'AudienceConsentWording', default: null },
    wordingVersion: { type: Number, default: null },
    wordingText: { type: String, maxlength: 2000, default: null },
    reference: { type: String, maxlength: 300, default: null },
    capturedAt: { type: Date, default: null },
    // Why a consent signal changed nothing (e.g. an opt-in for someone who opted out).
    outcome: { type: String, default: null },
    // The WhatsApp message (or status) an automatic opt-out came from: each is handled once.
    waMessageId: { type: String, maxlength: 256, default: null },
    at: { type: Date, required: true },
  },
  { timestamps: false },
);
consentEventSchema.index({ contact: 1, at: -1 });
consentEventSchema.index(
  { waMessageId: 1 },
  { unique: true, partialFilterExpression: { waMessageId: { $gt: '' } } },
);
consentEventSchema.index({ brand: 1, at: -1 });
consentEventSchema.index({ at: -1 });
refuseUpdates(consentEventSchema, 'Consent history');
export const AudienceConsentEvent = mongoose.model('AudienceConsentEvent', consentEventSchema);

const tagSchema = new mongoose.Schema(
  {
    brand: { type: String, enum: LEAD_BRAND_KEYS, required: true },
    name: { type: String, required: true, trim: true, maxlength: 40 },
    nameKey: { type: String, required: true },
    color: { type: String, enum: TAG_COLORS, default: 'lavender' },
    description: { type: String, trim: true, maxlength: 200, default: '' },
    archived: { type: Boolean, default: false },
    archivedAt: { type: Date, default: null },
    createdBy: { type: ObjectId, ref: 'User', default: null },
  },
  { timestamps: true },
);
tagSchema.index({ brand: 1, nameKey: 1 }, { unique: true });
export const AudienceTag = mongoose.model('AudienceTag', tagSchema);

const segmentSchema = new mongoose.Schema(
  {
    brand: { type: String, enum: LEAD_BRAND_KEYS, required: true },
    name: { type: String, required: true, trim: true, maxlength: 80 },
    nameKey: { type: String, required: true },
    description: { type: String, trim: true, maxlength: 500, default: '' },
    type: { type: String, enum: Object.values(SEGMENT_TYPES), required: true },
    // Dynamic: the condition tree (segment.compiler.js). Static: null (members are on the contacts).
    conditions: { type: Mixed, default: null },
    status: { type: String, enum: Object.values(SEGMENT_STATUSES), default: SEGMENT_STATUSES.ACTIVE },
    // Counts across the whole brand (every scope), as of `calculatedAt`.
    counts: {
      type: new mongoose.Schema(
        {
          contacts: { type: Number, default: 0 },
          eligible: { type: Number, default: 0 },
          calculatedAt: { type: Date, default: null },
        },
        { _id: false },
      ),
      default: () => ({}),
    },
    createdBy: { type: ObjectId, ref: 'User', default: null },
    updatedBy: { type: ObjectId, ref: 'User', default: null },
    archivedAt: { type: Date, default: null },
    archivedBy: { type: ObjectId, ref: 'User', default: null },
    duplicatedFrom: { type: ObjectId, ref: 'AudienceSegment', default: null },
  },
  { timestamps: true },
);
// Names are unique within a brand among active segments (an archived one frees its name).
segmentSchema.index(
  { brand: 1, nameKey: 1 },
  { unique: true, partialFilterExpression: { status: SEGMENT_STATUSES.ACTIVE } },
);
segmentSchema.index({ brand: 1, status: 1, updatedAt: -1 });
segmentSchema.index({ status: 1, updatedAt: -1 });
export const AudienceSegment = mongoose.model('AudienceSegment', segmentSchema);

export const IMPORT_STATUSES = Object.freeze({
  CHECKING: 'checking',
  READY: 'ready',
  IMPORTING: 'importing',
  COMPLETED: 'completed',
  FAILED: 'failed',
  CANCELLED: 'cancelled',
});

const importSchema = new mongoose.Schema(
  {
    brand: { type: String, enum: LEAD_BRAND_KEYS, required: true },
    fileName: { type: String, trim: true, maxlength: 200, required: true },
    totalRows: { type: Number, default: 0 },
    defaultCountry: { type: String, default: 'IN' },
    // Columns the person mapped (field keys only, for the record).
    fields: { type: [String], default: [] },
    // Other columns of the file kept for campaign personalisation (names only; the values are on
    // the rows, encrypted, until columnsUntil).
    columns: { type: [String], default: [] },
    columnsUntil: { type: Date, default: null },
    options: {
      type: new mongoose.Schema(
        {
          tags: { type: [{ type: ObjectId, ref: 'AudienceTag' }], default: [] },
          segment: { type: ObjectId, ref: 'AudienceSegment', default: null },
          // 'none': consent untouched (everyone new is Unknown). 'opt_out': a do-not-contact list.
          consent: { type: String, enum: ['none', 'opt_out'], default: 'none' },
        },
        { _id: false },
      ),
      default: () => ({}),
    },
    status: { type: String, enum: Object.values(IMPORT_STATUSES), default: IMPORT_STATUSES.CHECKING },
    counts: {
      type: new mongoose.Schema(
        {
          received: { type: Number, default: 0 },
          valid: { type: Number, default: 0 },
          invalid: { type: Number, default: 0 },
          duplicate: { type: Number, default: 0 },
          existing: { type: Number, default: 0 },
          new: { type: Number, default: 0 },
          warnings: { type: Number, default: 0 },
          imported: { type: Number, default: 0 },
          failed: { type: Number, default: 0 },
        },
        { _id: false },
      ),
      default: () => ({}),
    },
    error: { type: String, default: null },
    createdBy: { type: ObjectId, ref: 'User', required: true },
    startedAt: { type: Date, default: null },
    completedAt: { type: Date, default: null },
  },
  { timestamps: true },
);
importSchema.index({ brand: 1, createdAt: -1 });
importSchema.index({ createdAt: -1 });
export const AudienceImport = mongoose.model('AudienceImport', importSchema);

/**
 * One row of an import, as checked. The number is kept encrypted only until the import is done
 * (or cancelled); after that only the row's outcome stays, for the error report.
 */
const importRowSchema = new mongoose.Schema(
  {
    import: { type: ObjectId, ref: 'AudienceImport', required: true },
    rowNumber: { type: Number, required: true },
    status: { type: String, enum: ['valid', 'invalid', 'duplicate'], required: true },
    match: { type: String, enum: ['new', 'contact', 'lead', 'customer', null], default: null },
    problems: { type: [String], default: [] },
    warnings: { type: [String], default: [] },
    phoneHash: { type: String, default: null },
    phoneMasked: { type: String, default: null },
    phoneEnc: { type: String, default: null },
    whatsappCapable: { type: Boolean, default: false },
    data: {
      type: new mongoose.Schema(
        {
          name: { type: String, default: '' },
          city: { type: String, default: '' },
          state: { type: String, default: '' },
          tagNames: { type: [String], default: [] },
        },
        { _id: false },
      ),
      default: null,
    },
    outcome: { type: String, enum: ['imported', 'failed', null], default: null },
    contact: { type: ObjectId, ref: 'AudienceContact', default: null },
    // The kept extra columns (encrypted JSON: { "Offer code": "X1" }), wiped after columnsUntil.
    columnsEnc: { type: String, default: null },
  },
  { timestamps: false },
);
importRowSchema.index({ import: 1, rowNumber: 1 }, { unique: true });
// A number appears once per file: the second time it's a duplicate.
importRowSchema.index(
  { import: 1, phoneHash: 1 },
  { unique: true, partialFilterExpression: { status: 'valid' } },
);
importRowSchema.index({ import: 1, status: 1, rowNumber: 1 });
importRowSchema.index({ import: 1, contact: 1 }, { partialFilterExpression: { outcome: 'imported' } });
export const AudienceImportRow = mongoose.model('AudienceImportRow', importRowSchema);

/**
 * The audience of one campaign, fixed when it was made: who matched, who was left out and why.
 * Never changed afterwards. Consent and do-not-contact are checked again before each send
 * (campaign-audience.service.js), so a person who opts out later is still skipped.
 */
const snapshotSchema = new mongoose.Schema(
  {
    brand: { type: String, enum: LEAD_BRAND_KEYS, required: true },
    segments: { type: [{ type: ObjectId, ref: 'AudienceSegment' }], default: [] },
    excludeSegments: { type: [{ type: ObjectId, ref: 'AudienceSegment' }], default: [] },
    imports: { type: [{ type: ObjectId, ref: 'AudienceImport' }], default: [] },
    // Everything chosen, as it was (segments with name, type and conditions; lead filters; how many
    // picked leads; imports), so the snapshot explains itself later.
    definition: { type: Mixed, required: true },
    // Set by the Campaigns module: its own id for the campaign (opaque here).
    campaignRef: { type: String, trim: true, maxlength: 100, default: null },
    counts: {
      type: new mongoose.Schema(
        {
          matched: { type: Number, default: 0 },
          duplicates: { type: Number, default: 0 },
          excludedBySegment: { type: Number, default: 0 },
          optedOut: { type: Number, default: 0 },
          noConsent: { type: Number, default: 0 },
          suppressed: { type: Number, default: 0 },
          notWhatsApp: { type: Number, default: 0 },
          // Picked leads the person may not see (or that no longer exist for this brand).
          notVisible: { type: Number, default: 0 },
          // Eligible people left out because the campaign's size limit was reached.
          overLimit: { type: Number, default: 0 },
          recipients: { type: Number, default: 0 },
        },
        { _id: false },
      ),
      required: true,
    },
    createdBy: { type: ObjectId, ref: 'User', required: true },
    createdAt: { type: Date, required: true },
  },
  { timestamps: false },
);
snapshotSchema.index({ brand: 1, createdAt: -1 });
snapshotSchema.index({ campaignRef: 1 }, { partialFilterExpression: { campaignRef: { $gt: '' } } });
refuseUpdates(snapshotSchema, 'Campaign audience');
export const AudienceSnapshot = mongoose.model('AudienceSnapshot', snapshotSchema);

const recipientSchema = new mongoose.Schema(
  {
    snapshot: { type: ObjectId, ref: 'AudienceSnapshot', required: true },
    position: { type: Number, required: true },
    contact: { type: ObjectId, ref: 'AudienceContact', required: true },
    lead: { type: ObjectId, ref: 'Lead', default: null },
    customer: { type: ObjectId, ref: 'Customer', default: null },
    phoneHash: { type: String, required: true },
    phoneMasked: { type: String, required: true },
  },
  { timestamps: false },
);
recipientSchema.index({ snapshot: 1, position: 1 }, { unique: true });
recipientSchema.index({ snapshot: 1, contact: 1 }, { unique: true });
refuseUpdates(recipientSchema, 'Campaign audience');
export const AudienceSnapshotRecipient = mongoose.model('AudienceSnapshotRecipient', recipientSchema);

const syncStateSchema = new mongoose.Schema(
  {
    key: { type: String, required: true, unique: true },
    // Last change already synced, per source: { leads: { at, id }, customers, orders, chats }
    // (updatedAt and _id of the last record read).
    cursors: { type: Mixed, default: () => ({}) },
    // Last full rebuild (also fixes contacts whose lead was deleted or merged away).
    builtAt: { type: Date, default: null },
    countedAt: { type: Date, default: null },
    lastRunAt: { type: Date, default: null },
    lastError: { type: String, default: null },
  },
  { timestamps: true },
);
export const AudienceSyncState = mongoose.model('AudienceSyncState', syncStateSchema);
