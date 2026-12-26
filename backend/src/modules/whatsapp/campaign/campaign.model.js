/**
 * WhatsApp campaigns (broadcasts). See docs/whatsapp-campaigns.md.
 *
 *   WhatsAppCampaign           one broadcast: brand, template, personalisation, audience summary,
 *                              approval, schedule, cost, the sending profile it was launched on.
 *   WhatsAppCampaignRecipient  the execution record of one person in one campaign: the frozen
 *                              send list the engine works through (restart-safe, idempotent).
 *                              It is NOT an audience or contact database: audiences, contacts,
 *                              consent and suppression belong to the Audience module, reached
 *                              through campaign/providers/audience.js.
 *   WhatsAppCampaignSettings   one document: configurable rates (never hard-coded Meta prices),
 *                              throughput, approval rule.
 */
import mongoose from 'mongoose';
import { LEAD_BRAND_KEYS } from '#constants/leads.js';

const { ObjectId } = mongoose.Schema.Types;

export const CAMPAIGN_STATUSES = Object.freeze({
  DRAFT: 'draft',
  SCHEDULED: 'scheduled',
  RUNNING: 'running',
  PAUSED: 'paused',
  COMPLETED: 'completed',
  CANCELLED: 'cancelled',
  FAILED: 'failed',
});
export const CAMPAIGN_STATUS_KEYS = Object.freeze(Object.values(CAMPAIGN_STATUSES));
/** Campaigns the engine may still send for. */
export const ACTIVE_CAMPAIGN_STATUSES = Object.freeze([CAMPAIGN_STATUSES.RUNNING]);

export const CAMPAIGN_PURPOSES = Object.freeze({ MARKETING: 'marketing', UTILITY: 'utility' });
export const CAMPAIGN_PURPOSE_KEYS = Object.freeze(Object.values(CAMPAIGN_PURPOSES));

export const APPROVAL_STATUSES = Object.freeze({
  NONE: 'none',
  PENDING: 'pending',
  APPROVED: 'approved',
  REJECTED: 'rejected',
});

/**
 * One recipient's state.
 *   pending    waiting to be sent (also a confirmed transient failure waiting for its retry)
 *   sending    claimed by the engine; the call to Meta is (or was) under way
 *   sent       Meta accepted it (has a wamid)
 *   delivered, read: from the status webhook (only move forward)
 *   failed     Meta refused it or reported it failed; never retried
 *   unknown    ambiguous: no answer from Meta (timeout) or the worker stopped mid-send. Never
 *              retried automatically (it may have been sent); a status webhook carrying its
 *              callback id reconciles it.
 *   skipped    not sent: no longer eligible at send time (opted out, consent gone, read-only chat)
 *   cancelled  the campaign was cancelled before it was sent
 */
export const RECIPIENT_STATUSES = Object.freeze({
  PENDING: 'pending',
  SENDING: 'sending',
  SENT: 'sent',
  DELIVERED: 'delivered',
  READ: 'read',
  FAILED: 'failed',
  UNKNOWN: 'unknown',
  SKIPPED: 'skipped',
  CANCELLED: 'cancelled',
});
export const RECIPIENT_STATUS_KEYS = Object.freeze(Object.values(RECIPIENT_STATUSES));
/** Accepted by Meta (counted as "sent"). */
export const ACCEPTED_STATUSES = Object.freeze(['sent', 'delivered', 'read']);
/** Ticks only move forward: a status may replace only lower ones. */
export const RECIPIENT_RANK = Object.freeze({ unknown: 0, sending: 0, sent: 1, delivered: 2, read: 3 });

/** Why a person isn't in the send list, or wasn't sent to (the Audience contract's reasons + ours). */
export const EXCLUSION_REASONS = Object.freeze({
  invalid_phone: 'Phone number not valid',
  duplicate: 'Duplicate number',
  opted_out: 'Opted out',
  blocked: 'Blocked',
  no_consent: 'No WhatsApp consent recorded',
  marketing_stopped: 'Stopped marketing messages on WhatsApp',
  wrong_brand: 'Belongs to another brand',
  not_visible: 'Outside your lead access',
  missing_variable: 'Personalisation value missing',
  read_only_chat: 'Chat handled by another app',
  import_expired: 'Imported file expired',
  over_limit: 'Over the campaign size limit',
  other: 'Not eligible',
});
export const EXCLUSION_REASON_KEYS = Object.freeze(Object.keys(EXCLUSION_REASONS));

/** Where a template variable's value comes from (campaign.variables.js). */
export const VARIABLE_SOURCES = Object.freeze([
  'customer_name',
  'first_name',
  'product',
  'city',
  'executive',
  'static',
  'column',
]);

const templateSnapshotSchema = new mongoose.Schema(
  {
    id: { type: String, maxlength: 64, required: true },
    provider: { type: String, maxlength: 20, required: true },
    accountId: { type: String, maxlength: 32, default: null },
    name: { type: String, maxlength: 512, required: true },
    language: { type: String, maxlength: 15, required: true },
    category: { type: String, maxlength: 30, required: true },
    parameterFormat: { type: String, maxlength: 20, default: null },
    header: {
      type: new mongoose.Schema(
        {
          format: { type: String, maxlength: 20, required: true },
          text: { type: String, maxlength: 200, default: null },
          example: { type: String, maxlength: 2000, default: null },
        },
        { _id: false },
      ),
      default: null,
    },
    body: { type: String, maxlength: 2000, required: true },
    footer: { type: String, maxlength: 200, default: null },
    buttons: {
      type: [
        new mongoose.Schema(
          {
            type: { type: String, maxlength: 30, required: true },
            text: { type: String, maxlength: 200, default: null },
            url: { type: String, maxlength: 2000, default: null },
            phone: { type: String, maxlength: 40, default: null },
            dynamic: { type: Boolean, default: false },
          },
          { _id: false },
        ),
      ],
      default: [],
    },
    variables: {
      type: [
        new mongoose.Schema(
          {
            part: { type: String, maxlength: 20, required: true },
            key: { type: String, maxlength: 60, required: true },
            example: { type: String, maxlength: 1000, default: null },
          },
          { _id: false },
        ),
      ],
      default: [],
    },
  },
  { _id: false },
);

const mappingSchema = new mongoose.Schema(
  {
    part: { type: String, maxlength: 20, required: true },
    key: { type: String, maxlength: 60, required: true },
    source: { type: String, enum: VARIABLE_SOURCES, required: true },
    // A typed value (source "static") or an imported column's name (source "column").
    value: { type: String, maxlength: 1000, default: null },
    column: { type: String, maxlength: 100, default: null },
    // Used when a recipient has no value. Without one, that recipient is left out.
    fallback: { type: String, maxlength: 1000, default: null },
  },
  { _id: false },
);

const actorStamp = {
  by: { type: ObjectId, ref: 'User', default: null },
  at: { type: Date, default: null },
};

const campaignSchema = new mongoose.Schema(
  {
    name: { type: String, trim: true, maxlength: 120, required: true },
    description: { type: String, trim: true, maxlength: 1000, default: '' },
    brand: { type: String, enum: LEAD_BRAND_KEYS, required: true },
    purpose: { type: String, enum: CAMPAIGN_PURPOSE_KEYS, required: true },
    status: { type: String, enum: CAMPAIGN_STATUS_KEYS, default: CAMPAIGN_STATUSES.DRAFT },
    // Every edit raises the version; an approval is for one version only.
    version: { type: Number, default: 1 },
    // How far the wizard has got (for "continue editing").
    step: { type: Number, min: 1, max: 5, default: 1 },

    template: { type: templateSnapshotSchema, default: null },
    mappings: { type: [mappingSchema], default: [] },
    // Photo, video or document header: one https link for every recipient.
    headerMedia: {
      type: new mongoose.Schema(
        {
          link: { type: String, maxlength: 2000, required: true },
          filename: { type: String, maxlength: 200, default: null },
        },
        { _id: false },
      ),
      default: null,
    },

    audience: {
      // What was chosen (sources and filters), as given to the Audience provider. No phones.
      selection: { type: mongoose.Schema.Types.Mixed, default: null },
      provider: { type: String, maxlength: 20, default: null },
      // Counts from the last preview or freeze: { total, eligible, excluded: { reason: n } }.
      summary: { type: mongoose.Schema.Types.Mixed, default: null },
      // When the send list (recipients) was built, by whom, and its size.
      frozenAt: { type: Date, default: null },
      frozenBy: { type: ObjectId, ref: 'User', default: null },
      frozenVersion: { type: Number, default: null },
      recipients: { type: Number, default: 0 },
      // Columns of imported files (for personalisation); never their values.
      columns: { type: [String], default: [] },
    },

    approval: {
      status: { type: String, enum: Object.values(APPROVAL_STATUSES), default: APPROVAL_STATUSES.NONE },
      version: { type: Number, default: null },
      requestedBy: { type: ObjectId, ref: 'User', default: null },
      requestedAt: { type: Date, default: null },
      decidedBy: { type: ObjectId, ref: 'User', default: null },
      decidedAt: { type: Date, default: null },
      note: { type: String, maxlength: 500, default: null },
    },

    schedule: {
      mode: { type: String, enum: ['now', 'later'], default: 'now' },
      at: { type: Date, default: null },
      timezone: { type: String, maxlength: 60, default: 'Asia/Kolkata' },
    },

    cost: {
      currency: { type: String, default: 'INR' },
      // The configured rate for the template's category at the last estimate / launch (snapshot).
      rate: { type: Number, default: null },
      rateNote: { type: String, maxlength: 200, default: null },
      rateUpdatedAt: { type: Date, default: null },
      estimate: { type: Number, default: null },
      budgetCap: { type: Number, min: 0, default: null },
      // Launched knowing no estimate could be made.
      acknowledgedUnknown: { type: Boolean, default: false },
    },

    // The sending profile at launch. The engine stops if it changes.
    sending: {
      mode: { type: String, default: null },
      phoneNumberId: { type: String, maxlength: 32, default: null },
      messagingAccountId: { type: String, maxlength: 32, default: null },
      templateAccountId: { type: String, maxlength: 32, default: null },
      fingerprint: { type: String, maxlength: 64, default: null },
    },
    // Launched while the server was in dry_run: nothing reached Meta.
    dryRun: { type: Boolean, default: false },

    launched: actorStamp,
    startedAt: { type: Date, default: null },
    completedAt: { type: Date, default: null },
    paused: {
      ...actorStamp,
      // Why it stopped: a person, or the engine (budget_reached, sending_blocked, template_problem…).
      reason: { type: String, maxlength: 40, default: null },
      message: { type: String, maxlength: 400, default: null },
    },
    cancelled: actorStamp,
    failure: {
      reason: { type: String, maxlength: 40, default: null },
      message: { type: String, maxlength: 400, default: null },
      at: { type: Date, default: null },
    },

    // The engine's exclusive lease on this campaign (one worker sends for it at a time).
    lock: {
      owner: { type: String, maxlength: 80, default: null },
      until: { type: Date, default: null },
    },
    // Failures in a row (any kind); too many pauses the campaign.
    failureStreak: { type: Number, default: 0 },

    createdBy: { type: ObjectId, ref: 'User', required: true },
    updatedBy: { type: ObjectId, ref: 'User', default: null },
  },
  { timestamps: true },
);

campaignSchema.index({ brand: 1, createdAt: -1 });
campaignSchema.index({ status: 1, 'schedule.at': 1 });
campaignSchema.index({ status: 1, 'lock.until': 1 });

export const WhatsAppCampaign = mongoose.model('WhatsAppCampaign', campaignSchema);

const recipientSchema = new mongoose.Schema(
  {
    campaign: { type: ObjectId, ref: 'WhatsAppCampaign', required: true },
    brand: { type: String, enum: LEAD_BRAND_KEYS, required: true },
    phoneHash: { type: String, required: true },
    phoneEnc: { type: String, required: true },
    phoneMasked: { type: String, required: true },
    // The CRM lead (when the person is one) and the Audience module's contact id (when given).
    lead: { type: ObjectId, ref: 'Lead', default: null },
    contactRef: { type: String, maxlength: 64, default: null },
    // Which audience source they came from, and the consent the Audience module reported.
    origin: { type: String, maxlength: 20, default: null },
    consent: { type: String, maxlength: 40, default: null },
    // The personalisation values (encrypted JSON: { "body.1": "Asha", … }).
    valuesEnc: { type: String, required: true },

    status: { type: String, enum: RECIPIENT_STATUS_KEYS, default: RECIPIENT_STATUSES.PENDING },
    attempts: { type: Number, default: 0 },
    nextAttemptAt: { type: Date, default: null },
    // The engine's claim: one attempt id per try, so a stale worker can't overwrite a result.
    attemptId: { type: String, maxlength: 64, default: null },
    claimedAt: { type: Date, default: null },

    waMessageId: { type: String, maxlength: 256, default: null },
    sentAt: { type: Date, default: null },
    deliveredAt: { type: Date, default: null },
    readAt: { type: Date, default: null },
    failedAt: { type: Date, default: null },
    error: {
      type: new mongoose.Schema(
        {
          code: { type: Number, default: null },
          subcode: { type: Number, default: null },
          kind: { type: String, maxlength: 30, default: null },
          title: { type: String, maxlength: 300, default: null },
          fbtraceId: { type: String, maxlength: 100, default: null },
        },
        { _id: false },
      ),
      default: null,
    },
    skipReason: { type: String, enum: [...EXCLUSION_REASON_KEYS, null], default: null },
    // From Meta's status webhook (pricing): what it says it charges for.
    billable: { type: Boolean, default: null },
    pricingCategory: { type: String, maxlength: 30, default: null },
    pricingType: { type: String, maxlength: 40, default: null },
  },
  { timestamps: true },
);

// The duplicate-send guard: one row per number per campaign, whatever the audience gave.
recipientSchema.index({ campaign: 1, phoneHash: 1 }, { unique: true });
recipientSchema.index({ campaign: 1, status: 1, nextAttemptAt: 1 });
recipientSchema.index({ waMessageId: 1 }, { sparse: true });
recipientSchema.index({ lead: 1 }, { sparse: true });

export const WhatsAppCampaignRecipient = mongoose.model('WhatsAppCampaignRecipient', recipientSchema);

const rateSchema = new mongoose.Schema(
  {
    // INR per message, before tax, as the business has checked it on Meta's rate card.
    inr: { type: Number, min: 0, max: 100, default: null },
    note: { type: String, maxlength: 200, default: null },
    updatedAt: { type: Date, default: null },
    updatedBy: { type: ObjectId, ref: 'User', default: null },
  },
  { _id: false },
);

const settingsSchema = new mongoose.Schema(
  {
    key: { type: String, default: 'default', unique: true },
    rates: {
      MARKETING: { type: rateSchema, default: () => ({}) },
      UTILITY: { type: rateSchema, default: () => ({}) },
      AUTHENTICATION: { type: rateSchema, default: () => ({}) },
    },
    // Messages per batch and per second for one number (Meta allows more; start low).
    batchSize: { type: Number, min: 1, max: 500, default: 25 },
    messagesPerSecond: { type: Number, min: 0.1, max: 1000, default: 5 },
    // Tries for a confirmed transient failure (rate limit, Meta unavailable) before giving up.
    maxAttempts: { type: Number, min: 1, max: 10, default: 3 },
    // Failures in a row that pause a campaign.
    failureStreakLimit: { type: Number, min: 5, max: 10_000, default: 50 },
    maxRecipients: { type: Number, min: 1, max: 200_000, default: 50_000 },
    // Four-eyes: the approver can't be the person who built or last changed the campaign.
    separateApprover: { type: Boolean, default: true },
    updatedBy: { type: ObjectId, ref: 'User', default: null },
  },
  { timestamps: true },
);

export const WhatsAppCampaignSettings = mongoose.model('WhatsAppCampaignSettings', settingsSchema);
