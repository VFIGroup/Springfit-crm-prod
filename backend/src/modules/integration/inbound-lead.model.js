import mongoose from 'mongoose';
import { LEAD_LIMITS, LEAD_SOURCES } from '#constants/leads.js';

const { ObjectId, Mixed } = mongoose.Schema.Types;

export const INBOUND_LEAD_STATUSES = Object.freeze({
  /** Waiting to be processed (first time, or a retry after `nextAttemptAt`). */
  PENDING: 'pending',
  /** A worker is on it right now (until `lockedUntil`, after which another worker may take it). */
  PROCESSING: 'processing',
  /** Turned into a lead (created, or merged into an existing one). */
  DONE: 'done',
  /** Deliberately not turned into a lead (test leads, dashboard samples); see `note`. */
  IGNORED: 'ignored',
  /** Gave up: bad data, or retries ran out. `npm run meta -- retry` (or google) tries again. */
  FAILED: 'failed',
});

const errorSchema = new mongoose.Schema(
  {
    code: { type: String },
    message: { type: String, maxlength: 500 },
  },
  { _id: false },
);

/**
 * A lead notification from an outside source, waiting to become a CRM lead.
 *
 * Webhooks only store one of these and answer straight away; the inbound lead worker then
 * fetches the details and calls ingestLead(). So a slow or failing source API never loses a
 * lead: the notification stays here and is retried with back-off.
 *
 * `payload` holds the source's ids (Meta: page, form, ad; Google: brand, form, campaign). It must
 * never hold contact details. Sources whose webhook carries the person's answers (Google) keep
 * them in `dataEnc`, encrypted like lead contact details, and only until the lead is in the CRM.
 */
const inboundLeadSchema = new mongoose.Schema(
  {
    source: { type: String, enum: Object.values(LEAD_SOURCES), required: true },
    // The source's own id for this lead (Meta: leadgen_id).
    externalId: { type: String, required: true, maxlength: LEAD_LIMITS.sourceRef },
    payload: { type: Mixed, default: {} },
    // Encrypted (utils/field-encryption.js) JSON of the lead's answers, for sources that send them
    // with the webhook. Cleared once the lead is processed.
    dataEnc: { type: String, default: null },

    status: {
      type: String,
      enum: Object.values(INBOUND_LEAD_STATUSES),
      default: INBOUND_LEAD_STATUSES.PENDING,
    },
    attempts: { type: Number, default: 0 },
    nextAttemptAt: { type: Date, default: () => new Date() },
    lockedUntil: { type: Date, default: null },
    error: { type: errorSchema, default: null },

    lead: { type: ObjectId, ref: 'Lead', default: null },
    // ingestLead() outcome: created, merged or duplicate_ignored.
    outcome: { type: String, default: null },
    // Why it was ignored.
    note: { type: String, default: null },
    processedAt: { type: Date, default: null },
    // Finished records are deleted after a while; failed ones stay until handled.
    expiresAt: { type: Date, default: null },
  },
  { timestamps: true },
);

// A notification delivered twice (Meta retries) is stored once.
inboundLeadSchema.index({ source: 1, externalId: 1 }, { unique: true });
// The worker's "what is due?" query.
inboundLeadSchema.index({ status: 1, nextAttemptAt: 1 });
inboundLeadSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const InboundLead = mongoose.model('InboundLead', inboundLeadSchema);
