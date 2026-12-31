/**
 * WhatsApp automations (docs/whatsapp-automations.md): the automation itself, one journey (run)
 * per person and trigger event, one record per message a journey sends or skips, what the
 * observers have already seen, and the settings (switches, limits, ConvertWay overlap).
 *
 * Nothing here holds a phone number in clear: journeys keep the number's blind index (phoneHash)
 * for frequency limits and consent, and the number is read from the lead or customer at send time.
 */
import mongoose from 'mongoose';
import { LEAD_BRAND_KEYS } from '#constants/leads.js';
import { TRIGGER_KEYS } from './automation.triggers.js';

const { ObjectId, Mixed } = mongoose.Schema.Types;

export const AUTOMATION_STATUSES = Object.freeze({
  DRAFT: 'draft',
  PENDING_APPROVAL: 'pending_approval',
  APPROVED: 'approved',
  ACTIVE: 'active',
  PAUSED: 'paused',
  ARCHIVED: 'archived',
});
export const AUTOMATION_STATUS_KEYS = Object.freeze(Object.values(AUTOMATION_STATUSES));

export const AUTOMATION_MODES = Object.freeze({ DRY_RUN: 'dry_run', LIVE: 'live' });

export const RUN_STATUSES = Object.freeze({
  WAITING: 'waiting',
  RUNNING: 'running',
  COMPLETED: 'completed',
  CANCELLED: 'cancelled',
  FAILED: 'failed',
});
export const RUN_STATUS_KEYS = Object.freeze(Object.values(RUN_STATUSES));

export const SEND_STATUSES = Object.freeze({
  SENDING: 'sending', // claimed; Meta is being called (or the server died while it was)
  RETRY_WAIT: 'retry_wait', // Meta refused it for a confirmed temporary reason; tried again later
  SENT: 'sent',
  DELIVERED: 'delivered',
  READ: 'read',
  FAILED: 'failed',
  UNCONFIRMED: 'unconfirmed', // no answer: may have been sent, so never sent again
  SKIPPED: 'skipped', // checked and not sent (consent, quiet limits, missing value…)
  DRY_RUN: 'dry_run', // everything but the call to Meta
});
export const SEND_STATUS_KEYS = Object.freeze(Object.values(SEND_STATUSES));

/** Why a message wasn't sent, or a journey stopped. Labels in the UI. */
export const SKIP_REASONS = Object.freeze({
  no_consent: 'No valid marketing consent',
  opted_out: 'Opted out of marketing',
  suppressed: 'On the do-not-contact list',
  not_whatsapp: 'Not a WhatsApp number',
  no_phone: 'No usable phone number',
  no_buyer_phone: 'No valid phone number of the buyer on the order',
  buyer_unclear: 'Not clear whose phone number is on the order',
  buyer_not_on_customer: 'The buyer’s number isn’t saved on the customer',
  frequency: 'Frequency limit reached',
  cooldown: 'Already messaged by this automation recently',
  missing_value: 'A template value is missing',
  nothing_to_suggest: 'Already bought everything we would suggest',
  template_unavailable: 'Template not approved or not sendable',
  category_not_allowed: 'Template category not allowed for this trigger',
  read_only_chat: 'Another app (ConvertWay) owns this chat',
  too_late: 'Too late to send (the moment passed)',
  no_longer_applies: 'No longer applies',
  purchased: 'They bought',
  superseded: 'A newer reminder replaced it',
  brand_off: 'Brand switched off for automations',
  trigger_off: 'Trigger switched off',
  not_independent: 'Brand has no independent Messaging account',
  sending_blocked: 'WhatsApp sending blocked for this brand',
  automation_changed: 'The automation was changed',
  stopped_by_staff: 'Stopped by staff',
  unconfirmed: 'No answer from WhatsApp (may have been sent)',
  failed: 'WhatsApp refused it',
});

const personSchema = new mongoose.Schema(
  { id: { type: ObjectId, ref: 'User' }, name: String },
  { _id: false },
);

const historySchema = new mongoose.Schema(
  {
    at: { type: Date, default: Date.now },
    by: { type: personSchema, default: null },
    action: { type: String, required: true },
    note: { type: String, maxlength: 500, default: null },
    version: { type: Number, default: null },
  },
  { _id: false },
);

/**
 * `steps` is a tree (validated by automation.steps.js, never trusted as stored):
 *   [{ id, type: 'send', send: { templateId, name, language, category, mapping: { [slot]:
 *        { source?, text?, fallback? } }, mediaId? } },
 *    { id, type: 'wait', wait: { amount, unit: 'minutes' | 'hours' | 'days' } },
 *    { id, type: 'condition', condition: { field, op, value }, yes: [...], no: [...] },
 *    { id, type: 'end' }]
 * Steps run top to bottom; a condition runs its Yes or No list, then carries on after it.
 */
const automationSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 120 },
    description: { type: String, trim: true, maxlength: 1000, default: '' },
    brand: { type: String, enum: LEAD_BRAND_KEYS, required: true },
    trigger: {
      type: new mongoose.Schema(
        { type: { type: String, enum: TRIGGER_KEYS, required: true }, config: { type: Mixed, default: {} } },
        { _id: false },
      ),
      required: true,
    },
    steps: { type: Mixed, default: [] },
    // India time. Messages due inside quiet hours wait until they end.
    quietHours: {
      type: new mongoose.Schema(
        {
          enabled: { type: Boolean, default: true },
          start: { type: String, default: '21:00' },
          end: { type: String, default: '09:00' },
        },
        { _id: false },
      ),
      default: () => ({}),
    },
    // Per person: at most one message from this automation every `cooldownHours`.
    frequency: {
      type: new mongoose.Schema({ cooldownHours: { type: Number, default: 24 } }, { _id: false }),
      default: () => ({}),
    },
    status: { type: String, enum: AUTOMATION_STATUS_KEYS, default: AUTOMATION_STATUSES.DRAFT },
    // Set when switched on: dry_run never calls Meta. live also needs the server and switches.
    mode: { type: String, enum: [...Object.values(AUTOMATION_MODES), null], default: null },
    // Goes up with every change to what it does (trigger, steps, limits). Journeys belong to one.
    version: { type: Number, default: 1 },
    approval: {
      type: new mongoose.Schema(
        {
          state: { type: String, enum: ['none', 'pending', 'approved', 'rejected'], default: 'none' },
          version: { type: Number, default: null },
          requestedBy: { type: personSchema, default: null },
          requestedAt: { type: Date, default: null },
          decidedBy: { type: personSchema, default: null },
          decidedAt: { type: Date, default: null },
          note: { type: String, maxlength: 500, default: null },
        },
        { _id: false },
      ),
      default: () => ({}),
    },
    activatedAt: { type: Date, default: null },
    activatedBy: { type: personSchema, default: null },
    pausedAt: { type: Date, default: null },
    // Why it paused: a person, or the engine (template withdrawn, sending blocked…).
    pauseReason: { type: String, maxlength: 300, default: null },
    archivedAt: { type: Date, default: null },
    history: { type: [historySchema], default: [] },
    createdBy: { type: personSchema, default: null },
    updatedBy: { type: personSchema, default: null },
    // Running totals, so the dashboard needn't count journeys (delivery is counted from sends).
    stats: {
      type: new mongoose.Schema(
        {
          enrolled: { type: Number, default: 0 },
          completed: { type: Number, default: 0 },
          cancelled: { type: Number, default: 0 },
          failed: { type: Number, default: 0 },
          sent: { type: Number, default: 0 },
          skipped: { type: Number, default: 0 },
          lastTriggeredAt: { type: Date, default: null },
        },
        { _id: false },
      ),
      default: () => ({}),
    },
  },
  { timestamps: true },
);

automationSchema.index({ brand: 1, status: 1, updatedAt: -1 });
automationSchema.index({ status: 1, 'trigger.type': 1, brand: 1 });

export const WhatsAppAutomation = mongoose.model('WhatsAppAutomation', automationSchema);

const journeyEntrySchema = new mongoose.Schema(
  {
    at: { type: Date, default: Date.now },
    stepId: { type: String, default: null },
    type: { type: String, required: true }, // enrolled, wait, condition, send, skip, end, …
    outcome: { type: String, default: null },
    detail: { type: String, maxlength: 300, default: null },
  },
  { _id: false },
);

/**
 * One person's journey through one automation, started by one event. `dedupeKey`
 * (automation + event) is unique: a replayed webhook, the Shopify catch-up seeing the same change,
 * or two servers observing at once all start it once.
 */
const runSchema = new mongoose.Schema(
  {
    automation: { type: ObjectId, ref: 'WhatsAppAutomation', required: true },
    version: { type: Number, required: true },
    brand: { type: String, enum: LEAD_BRAND_KEYS, required: true },
    trigger: { type: String, enum: TRIGGER_KEYS, required: true },
    dedupeKey: { type: String, required: true, unique: true },
    event: {
      type: new mongoose.Schema(
        { key: String, at: Date, data: { type: Mixed, default: {} } },
        { _id: false },
      ),
      required: true,
    },
    subject: { type: String, enum: ['lead', 'order', 'shopping'], required: true },
    lead: { type: ObjectId, ref: 'Lead', default: null },
    customer: { type: ObjectId, ref: 'Customer', default: null },
    order: { type: ObjectId, ref: 'Order', default: null },
    // Shopping journeys: the checkout, or the visitor whose cart or product view it is.
    checkout: { type: ObjectId, ref: 'ShopifyCheckout', default: null },
    visitor: { type: ObjectId, ref: 'StorefrontVisitor', default: null },
    phoneHash: { type: String, default: null },
    // Masked, for lists (never the number).
    phoneMasked: { type: String, default: null },
    status: { type: String, enum: RUN_STATUS_KEYS, default: RUN_STATUSES.WAITING },
    stepId: { type: String, default: null },
    // A wait step that has started: when it ends the journey moves past it.
    waitingOn: { type: String, default: null },
    // Where the current send step's moment was (for "too late" and quiet hours).
    dueAt: { type: Date, default: null },
    nextAt: { type: Date, default: null },
    attempts: { type: Number, default: 0 },
    lock: {
      type: new mongoose.Schema({ owner: String, until: Date }, { _id: false }),
      default: null,
    },
    journey: { type: [journeyEntrySchema], default: [] },
    endedAt: { type: Date, default: null },
    endReason: { type: String, default: null },
    dryRun: { type: Boolean, default: false },
  },
  { timestamps: true },
);

runSchema.index({ status: 1, nextAt: 1 });
runSchema.index({ automation: 1, createdAt: -1 });
runSchema.index({ automation: 1, status: 1 });
runSchema.index({ lead: 1, status: 1 }, { partialFilterExpression: { lead: { $type: 'objectId' } } });
runSchema.index({ order: 1, status: 1 }, { partialFilterExpression: { order: { $type: 'objectId' } } });
// Shopping journeys of one person (one at a time, ended by a purchase).
runSchema.index({ phoneHash: 1, brand: 1, status: 1 }, { partialFilterExpression: { subject: 'shopping' } });
runSchema.index({ 'lock.until': 1 }, { partialFilterExpression: { status: 'running' } });

export const WhatsAppAutomationRun = mongoose.model('WhatsAppAutomationRun', runSchema);

/**
 * One message a journey sent, tried or skipped. `sendKey` (journey + step) is unique and claimed
 * before Meta is called: a step is sent at most once, whatever crashes or replays.
 */
const sendSchema = new mongoose.Schema(
  {
    automation: { type: ObjectId, ref: 'WhatsAppAutomation', required: true },
    run: { type: ObjectId, ref: 'WhatsAppAutomationRun', required: true },
    brand: { type: String, enum: LEAD_BRAND_KEYS, required: true },
    trigger: { type: String, enum: TRIGGER_KEYS, required: true },
    stepId: { type: String, required: true },
    sendKey: { type: String, required: true, unique: true },
    status: { type: String, enum: SEND_STATUS_KEYS, required: true },
    skipReason: { type: String, default: null },
    template: {
      type: new mongoose.Schema(
        { id: String, name: String, language: String, category: String },
        { _id: false },
      ),
      default: null,
    },
    lead: { type: ObjectId, ref: 'Lead', default: null },
    customer: { type: ObjectId, ref: 'Customer', default: null },
    order: { type: ObjectId, ref: 'Order', default: null },
    phoneHash: { type: String, default: null },
    phoneNumberId: { type: String, default: null },
    messagingAccountId: { type: String, default: null },
    waMessageId: { type: String, default: null },
    attempts: { type: Number, default: 0 },
    error: {
      type: new mongoose.Schema(
        { code: Number, subcode: Number, kind: String, title: String },
        { _id: false },
      ),
      default: null,
    },
    // The estimate and the price it was sent at (pricing.service.js priceRecord).
    estimate: { type: Number, default: null },
    rate: { type: Number, default: null },
    rateSource: { type: String, default: null },
    market: { type: String, default: null },
    // From Meta's status webhooks: what it says it charges for.
    billable: { type: Boolean, default: null },
    pricingCategory: { type: String, default: null },
    pricingType: { type: String, default: null },
    // The rendered message (dry runs and previews only), encrypted: it can hold a name.
    previewEnc: { type: String, default: null },
    dryRun: { type: Boolean, default: false },
    at: { type: Date, default: Date.now },
    sentAt: { type: Date, default: null },
    deliveredAt: { type: Date, default: null },
    readAt: { type: Date, default: null },
    failedAt: { type: Date, default: null },
  },
  { timestamps: true },
);

sendSchema.index({ automation: 1, at: -1 });
sendSchema.index({ brand: 1, at: -1 });
sendSchema.index({ phoneHash: 1, brand: 1, at: -1 });
sendSchema.index({ run: 1 });
sendSchema.index(
  { waMessageId: 1 },
  { unique: true, partialFilterExpression: { waMessageId: { $type: 'string' } } },
);
sendSchema.index({ status: 1, updatedAt: 1 });

export const WhatsAppAutomationSend = mongoose.model('WhatsAppAutomationSend', sendSchema);

/**
 * What the order observer last saw of an order (to tell a change from a replay), and when it first
 * saw it. Orders it first met already old never start a journey (no historical enrolment).
 */
const orderStateSchema = new mongoose.Schema(
  {
    order: { type: ObjectId, ref: 'Order', required: true, unique: true },
    financialStatus: { type: String, default: null },
    fulfillmentStatus: { type: String, default: null },
    cancelled: { type: Boolean, default: false },
    delivered: { type: Boolean, default: false },
    firstSeenAt: { type: Date, default: Date.now },
  },
  { timestamps: true },
);

export const WhatsAppAutomationOrderState = mongoose.model('WhatsAppAutomationOrderState', orderStateSchema);

/** Where each observer has read up to. `startedAt`: when it first ran (nothing older is "new"). */
const cursorSchema = new mongoose.Schema(
  {
    key: { type: String, required: true, unique: true },
    at: { type: Date, default: null },
    lastId: { type: ObjectId, default: null },
    startedAt: { type: Date, default: null },
    // When it last looked. After a long gap (switched off, or down) it starts watching afresh.
    watchedAt: { type: Date, default: null },
    lock: {
      type: new mongoose.Schema({ owner: String, until: Date }, { _id: false }),
      default: null,
    },
  },
  { timestamps: true },
);

export const WhatsAppAutomationCursor = mongoose.model('WhatsAppAutomationCursor', cursorSchema);

/**
 * Settings (one document). Everything starts off:
 *   brands.<brand>.enabled    the brand's automations may enrol and send
 *   triggers.<trigger>.enabled that trigger may enrol and send (for every brand)
 *   convertway               per brand and trigger, someone confirmed ConvertWay doesn't send the
 *                            same automated message (needed before switching one on for real)
 */
const switchSchema = new mongoose.Schema(
  {
    enabled: { type: Boolean, default: false },
    note: { type: String, maxlength: 300, default: null },
    by: { type: personSchema, default: null },
    at: { type: Date, default: null },
  },
  { _id: false },
);

const settingsSchema = new mongoose.Schema(
  {
    key: { type: String, default: 'default', unique: true },
    brands: { type: Map, of: switchSchema, default: () => new Map() },
    triggers: { type: Map, of: switchSchema, default: () => new Map() },
    convertway: {
      type: [
        new mongoose.Schema(
          {
            brand: { type: String, enum: LEAD_BRAND_KEYS, required: true },
            trigger: { type: String, enum: TRIGGER_KEYS, required: true },
            note: { type: String, maxlength: 300, required: true },
            by: { type: personSchema, default: null },
            at: { type: Date, default: Date.now },
          },
          { _id: false },
        ),
      ],
      default: [],
    },
    // Per person and brand, across all automations.
    maxPerContactPerDay: { type: Number, default: 2, min: 1, max: 20 },
    maxPerContactPerWeek: { type: Number, default: 5, min: 1, max: 50 },
    // After a shopping reminder, no other one of the same or lower kind for this long (per person
    // and brand, whichever automation sent it).
    shoppingGapHours: { type: Number, default: 24, min: 1, max: 336 },
    // Real messages in any 24 hours, every brand and automation together: the most a mistake can cost.
    maxPerDay: { type: Number, default: 500, min: 1, max: 100_000 },
    // Throughput of this server, all automations together.
    messagesPerMinute: { type: Number, default: 60, min: 1, max: 1200 },
    // Tries for a refusal Meta marks as temporary (rate limits).
    maxAttempts: { type: Number, default: 3, min: 1, max: 6 },
    // An order change older than this when first seen never starts a journey (catch-up, replays).
    freshnessHours: { type: Number, default: 48, min: 1, max: 168 },
    // A message due longer ago than this (paused automation, blocked number) is skipped.
    maxLateHours: { type: Number, default: 24, min: 1, max: 168 },
    // The person who last changed an automation can't approve it.
    separateApprover: { type: Boolean, default: true },
    updatedBy: { type: personSchema, default: null },
  },
  { timestamps: true },
);

export const WhatsAppAutomationSettings = mongoose.model('WhatsAppAutomationSettings', settingsSchema);
