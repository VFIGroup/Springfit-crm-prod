import mongoose from 'mongoose';
import { LEAD_BRAND_KEYS } from '#constants/leads.js';
import { toJSONOptions } from '#utils/mongoose.js';

/**
 * A Facebook page connected through Facebook Login (Developer → Integrations), for pages that can't
 * be given to the System User (e.g. owned by a business portfolio we can't access).
 *
 * `tokenEnc` is the page access token, encrypted like lead contact details
 * (utils/field-encryption.js). It is never logged, never sent to the browser, and only ever
 * sent to Meta. Pages listed in META_PAGE_BRANDS keep using the System User and never get one
 * of these.
 */
export const META_PAGE_STATUSES = Object.freeze({
  /** Leads are read with this page's token. */
  ACTIVE: 'active',
  /** Meta rejected the token (expired, password changed, access removed): sign in again. */
  NEEDS_RECONNECT: 'needs_reconnect',
  /**
   * The token works, but Meta refuses to hand out the leads: usually the page owner's
   * Leads Access settings (Business Settings → Integrations → Leads access) don't allow this
   * app or person. Only the page owner can fix it.
   */
  LEADS_ACCESS_BLOCKED: 'leads_access_blocked',
});

export const META_IMPORT_STATUSES = Object.freeze({
  RUNNING: 'running',
  DONE: 'done',
  FAILED: 'failed',
});

const problemSchema = new mongoose.Schema(
  {
    // Ours (META_TOKEN_INVALID, META_LEADS_ACCESS_BLOCKED…) plus Meta's own error code.
    code: { type: String },
    graphCode: { type: Number, default: null },
    graphSubcode: { type: Number, default: null },
    message: { type: String, maxlength: 500 },
    at: { type: Date },
  },
  { _id: false },
);

const checkSchema = new mongoose.Schema(
  {
    at: { type: Date },
    // The app receives this page's `leadgen` webhooks.
    subscribed: { type: Boolean, default: false },
    formsReadable: { type: Boolean, default: false },
    // null: there was no lead to try.
    leadsReadable: { type: Boolean, default: null },
    formCount: { type: Number, default: null },
    // Meta was unreachable or throttling during the check (not a problem with the page).
    error: { type: String, maxlength: 300, default: null },
  },
  { _id: false },
);

const importSchema = new mongoose.Schema(
  {
    status: { type: String, enum: Object.values(META_IMPORT_STATUSES) },
    since: { type: Date },
    until: { type: Date },
    startedAt: { type: Date },
    finishedAt: { type: Date, default: null },
    // Lease: an import whose process died is considered stopped after this.
    lockedUntil: { type: Date, default: null },
    counts: { type: mongoose.Schema.Types.Mixed, default: {} },
    error: { type: String, maxlength: 500, default: null },
    startedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { _id: false },
);

const metaPageConnectionSchema = new mongoose.Schema(
  {
    pageId: { type: String, required: true, match: /^\d{1,32}$/ },
    pageName: { type: String, maxlength: 200 },
    brand: { type: String, enum: LEAD_BRAND_KEYS, required: true },

    tokenEnc: { type: String, required: true, select: false },
    // The Facebook account whose access the token comes from (name and app-scoped id only).
    facebookUser: {
      id: { type: String },
      name: { type: String, maxlength: 200 },
    },
    // The page roles ("tasks") that account had when it connected, e.g. MANAGE_LEADS.
    tasks: { type: [String], default: [] },

    status: {
      type: String,
      enum: Object.values(META_PAGE_STATUSES),
      default: META_PAGE_STATUSES.ACTIVE,
    },
    problem: { type: problemSchema, default: null },

    connectedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    connectedAt: { type: Date, required: true },
    lastLeadAt: { type: Date, default: null },
    lastCheck: { type: checkSchema, default: null },
    lastImport: { type: importSchema, default: null },
  },
  { timestamps: true, toJSON: toJSONOptions({ hide: ['tokenEnc'] }) },
);

metaPageConnectionSchema.index({ pageId: 1 }, { unique: true });

export const MetaPageConnection = mongoose.model('MetaPageConnection', metaPageConnectionSchema);
