/**
 * WhatsApp campaigns (broadcasts). See docs/whatsapp-campaigns.md.
 *
 *   WhatsAppCampaign           one broadcast: brand, template, personalisation, audience summary,
 *                              approval, schedule, cost, the sending profile it was launched on.
 *   WhatsAppCampaignRecipient  the execution record of one person in one campaign: the frozen
 *                              send list the engine works through (restart-safe, idempotent).
 *                              It is NOT an audience or contact database: audiences, contacts,
 *                              consent and suppression belong to the Audience module, reached
 *                              through campaign/providers/audience.js. It names each person by their
 *                              audience contact; the phone number is looked up when sending.
 *   WhatsAppSendSlot           one per sending number: when its next campaign message may go, so
 *                              the rate limit holds across campaigns and across processes.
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
 *   sending    claimed by the engine; with `sendingAt` the call to Meta is (or was) under way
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
  invalid_phone: 'Not a WhatsApp mobile number',
  duplicate: 'In the audience more than once',
  excluded_segment: 'In an excluded segment',
  opted_out: 'Opted out',
  blocked: 'On the do-not-contact list',
  no_consent: 'No WhatsApp consent recorded',
  not_visible: 'Outside your lead access',
  missing_variable: 'Personalisation value missing',
  invalid_variable: 'Personalisation value not allowed by WhatsApp',
  read_only_chat: 'Chat handled by another app',
  removed: 'No longer in the audience',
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
  'state',
  'executive',
  'static',
  'column',
]);

const templateSnapshotSchema = new mongoose.Schema(
  {
    id: { type: String, maxlength: 64, required: true },
    metaId: { type: String, maxlength: 32, default: null },
    accountId: { type: String, maxlength: 32, default: null },
    name: { type: String, maxlength: 512, required: true },
    language: { type: String, maxlength: 15, required: true },
    category: { type: String, maxlength: 30, required: true },
    parameterFormat: { type: String, maxlength: 20, default: null },
    // Meta's own parts of the template, as approved: the message is built from these.
    components: { type: mongoose.Schema.Types.Mixed, default: [] },
    header: {
      type: new mongoose.Schema(
        {
          format: { type: String, maxlength: 20, required: true },
          text: { type: String, maxlength: 200, default: null },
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
            // text, url (a link's ending) or coupon
            kind: { type: String, maxlength: 20, default: 'text' },
            label: { type: String, maxlength: 300, default: null },
            example: { type: String, maxlength: 2000, default: null },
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
    // Photo, video or document header: one of the brand's header files (WhatsApp → Templates).
    headerMedia: {
      type: new mongoose.Schema(
        {
          mediaId: { type: ObjectId, ref: 'WhatsAppTemplateMedia', required: true },
          kind: { type: String, maxlength: 20, required: true },
          filename: { type: String, maxlength: 200, default: null },
        },
        { _id: false },
      ),
      default: null,
    },

    audience: {
      // What was chosen (sources and filters), as given to the Audience module. No phones.
      selection: { type: mongoose.Schema.Types.Mixed, default: null },
      // The Audience module's snapshot the send list was built from (immutable).
      snapshot: { type: ObjectId, ref: 'AudienceSnapshot', default: null },
      // Counts from the last preview or freeze: { total, eligible, excluded: { reason: n },
      // markets: { India: n, … } } (rate card markets; `unknown` when the country can't be told).
      summary: { type: mongoose.Schema.Types.Mixed, default: null },
      // When the send list (recipients) was built, by whom, and its size.
      frozenAt: { type: Date, default: null },
      frozenBy: { type: ObjectId, ref: 'User', default: null },
      frozenVersion: { type: Number, default: null },
      // Set while the list is being built (one submit at a time).
      freezingAt: { type: Date, default: null },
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
      // The rate for India at launch, and every market's (pricing.service.js estimateAudience):
      // [{ market, count, inr, source, note, updatedAt }]. Never changed by a later rate change.
      rate: { type: Number, default: null },
      rateNote: { type: String, maxlength: 200, default: null },
      rateUpdatedAt: { type: Date, default: null },
      rateSource: { type: String, maxlength: 20, default: null },
      rates: { type: mongoose.Schema.Types.Mixed, default: null },
      // Null when anyone on the list has no rate (`unpriced` people): never a sum that leaves them out.
      estimate: { type: Number, default: null },
      unpriced: { type: Number, default: 0 },
      budgetCap: { type: Number, min: 0, default: null },
      // Messages the budget is committed to: sent, unknown, and the one going out now. Raised before
      // each send (only while it fits the cap), lowered when Meta refuses the message.
      reserved: { type: Number, min: 0, default: 0 },
      // The same in rupees, each message at its own recipient's rate: this is what the cap limits.
      reservedInr: { type: Number, default: 0 },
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
      owner: { type: String, maxlength: 160, default: null },
      until: { type: Date, default: null },
    },
    // Failures in a row (any kind); too many pauses the campaign.
    failureStreak: { type: Number, default: 0 },

    createdBy: { type: ObjectId, ref: 'User', required: true },
    updatedBy: { type: ObjectId, ref: 'User', default: null },
  },
  // minimize off: `leadFilters: {}` (every lead of the brand) must be saved, not dropped as empty.
  { timestamps: true, minimize: false },
);

campaignSchema.index({ brand: 1, createdAt: -1 });
campaignSchema.index({ status: 1, 'schedule.at': 1 });
campaignSchema.index({ status: 1, 'lock.until': 1 });

export const WhatsAppCampaign = mongoose.model('WhatsAppCampaign', campaignSchema);

const recipientSchema = new mongoose.Schema(
  {
    campaign: { type: ObjectId, ref: 'WhatsAppCampaign', required: true },
    brand: { type: String, enum: LEAD_BRAND_KEYS, required: true },
    // The Audience module's contact, and what identifies them here. The number itself isn't kept.
    contact: { type: ObjectId, ref: 'AudienceContact', required: true },
    phoneHash: { type: String, required: true },
    phoneMasked: { type: String, required: true },
    // The rate card's market of the number, and the rate per message (set at launch, and again for
    // those still waiting when the campaign is resumed). null: no rate is known.
    market: { type: String, maxlength: 60, default: null },
    rate: { type: Number, default: null },
    // The CRM lead, when the person is one.
    lead: { type: ObjectId, ref: 'Lead', default: null },
    // Where their consent came from, when the list was fixed.
    consent: { type: String, maxlength: 40, default: null },
    // The personalisation values (encrypted JSON: { "body.1": "Asha", … }).
    valuesEnc: { type: String, required: true },

    status: { type: String, enum: RECIPIENT_STATUS_KEYS, default: RECIPIENT_STATUSES.PENDING },
    attempts: { type: Number, default: 0 },
    nextAttemptAt: { type: Date, default: null },
    // The engine's claim: one attempt id per try, so a stale worker can't overwrite a result.
    attemptId: { type: String, maxlength: 64, default: null },
    claimedAt: { type: Date, default: null },
    // Set right before the call to Meta. Claimed without it, nothing went out.
    sendingAt: { type: Date, default: null },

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
// ($gt '' and not $type string: MongoDB only uses a partial index for lookups it can prove match.)
recipientSchema.index({ attemptId: 1 }, { partialFilterExpression: { attemptId: { $gt: '' } } });
recipientSchema.index({ waMessageId: 1 }, { partialFilterExpression: { waMessageId: { $gt: '' } } });

export const WhatsAppCampaignRecipient = mongoose.model('WhatsAppCampaignRecipient', recipientSchema);

/** When each sending number may send its next campaign message (campaign.engine.js). */
const sendSlotSchema = new mongoose.Schema(
  {
    // The phone number id.
    _id: { type: String, maxlength: 32 },
    nextAt: { type: Date, default: null },
    // The last slot given out, and the database's clock when it was (waits don't depend on this
    // server's clock).
    grantedAt: { type: Date, default: null },
    askedAt: { type: Date, default: null },
  },
  { timestamps: false, versionKey: false },
);
export const WhatsAppSendSlot = mongoose.model('WhatsAppSendSlot', sendSlotSchema);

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
