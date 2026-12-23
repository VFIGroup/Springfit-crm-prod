import mongoose from 'mongoose';
import { AI_LIMITS, AI_MODE_INFO, AI_MODEL_KEYS, DEFAULT_AI_MODEL } from '#constants/ai.js';
import { LEAD_BRAND_KEYS } from '#constants/leads.js';

const { ObjectId } = mongoose.Schema.Types;
const MODES = AI_MODE_INFO.map((mode) => mode.key);

const brandSettingsSchema = new mongoose.Schema(
  {
    brand: { type: String, enum: LEAD_BRAND_KEYS, required: true },
    mode: { type: String, enum: MODES, default: 'off' },
    // A different model for this brand (to compare models side by side); null = the default.
    model: { type: String, enum: [...AI_MODEL_KEYS, null], default: null },
    // What the assistant should know: offers, delivery, warranty, store timings, rules.
    knowledge: { type: String, maxlength: AI_LIMITS.knowledge, default: '' },
    // When this brand was last switched on: older customer messages never get an AI reply.
    enabledAt: { type: Date, default: null },
  },
  { _id: false },
);

/**
 * The WhatsApp AI assistant's settings: one document. Edited in WhatsApp → AI assistant by
 * people with whatsapp.manage. API keys are NOT here (server .env only).
 */
const aiSettingsSchema = new mongoose.Schema(
  {
    key: { type: String, default: 'main', unique: true },
    model: { type: String, enum: AI_MODEL_KEYS, default: DEFAULT_AI_MODEL },
    // How it talks: tone, language, what never to say. Applies to every brand.
    instructions: { type: String, maxlength: AI_LIMITS.instructions, default: '' },
    brands: { type: [brandSettingsSchema], default: [] },
    // After a person has replied, the assistant answers a new customer message only if nobody has
    // within this many minutes (and tells the lead's owner).
    humanWaitMinutes: { type: Number, min: 1, max: 1440, default: AI_LIMITS.defaultHumanWaitMinutes },
    // Most automatic replies per chat per day (cost and loop guard).
    maxRepliesPerDay: { type: Number, min: 1, max: 100, default: AI_LIMITS.defaultMaxRepliesPerDay },
    // Developers and Super Admins get an email when a provider's estimated credit falls to this
    // (USD), and again at a third of it and when it's gone.
    lowBalanceUsd: { type: Number, min: 0.5, max: 100000, default: AI_LIMITS.defaultLowBalanceUsd },
    // Orbi, the helper in the corner of every page: on for everyone, and questions per person per day.
    orbiEnabled: { type: Boolean, default: true },
    orbiDailyLimit: { type: Number, min: 1, max: 2000, default: AI_LIMITS.defaultOrbiDailyLimit },
    // Roles that don't get Orbi (switched off by a Developer). New roles get it.
    orbiOffRoles: { type: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Role' }], default: [] },
    // The last low-credit warning sent for each provider, so each level is emailed once and then
    // once a day (ai.credit.js).
    creditAlerts: {
      type: Map,
      of: new mongoose.Schema(
        { level: { type: String, enum: ['low', 'critical', 'empty'] }, sentAt: { type: Date } },
        { _id: false },
      ),
      default: () => new Map(),
    },
    updatedBy: { type: ObjectId, ref: 'User', default: null },
  },
  { timestamps: true },
);

export const WhatsAppAiSettings = mongoose.model('WhatsAppAiSettings', aiSettingsSchema);

/**
 * One time the assistant ran: which model, tokens, cost, what it did. The AI assistant page
 * compares models from these (with staff's thumbs up / down on the messages).
 */
const aiRunSchema = new mongoose.Schema(
  {
    // orbi: a question to Orbi, the CRM helper (modules/orbi). Only its cost is kept: no text.
    // summary: the one-line summary shown when someone takes a chat over from the AI.
    kind: { type: String, enum: ['auto', 'suggest', 'test', 'orbi', 'summary'], required: true },
    brand: {
      type: String,
      enum: [...LEAD_BRAND_KEYS, null],
      default: null,
      required() {
        return this.kind !== 'orbi';
      },
    },
    model: { type: String, required: true },
    provider: { type: String, required: true },
    conversation: { type: ObjectId, ref: 'WhatsAppConversation', default: null },
    lead: { type: ObjectId, ref: 'Lead', default: null },
    // Why it answered: right away (no person yet) or because nobody replied in time.
    trigger: { type: String, enum: ['first_reply', 'nobody_replied', 'staff', 'test', null], default: null },
    // It wrote a reply (Auto-reply: generated; whether it went out is in `send`).
    replied: { type: Boolean, default: false },
    // The message it sent, or the failed attempt kept on the chat.
    message: { type: ObjectId, ref: 'WhatsAppMessage', default: null },
    // Auto-reply: what happened to the reply it wrote. accepted (Meta took it; delivered and read
    // come from the message's ticks), failed (Meta refused it), unknown (no answer from Meta),
    // blocked (never sent: sending off, number not verified, AI not activated, taken over…).
    // Runs from before this field have none: they are counted only from what they recorded.
    send: {
      type: new mongoose.Schema(
        {
          outcome: { type: String, enum: ['accepted', 'failed', 'unknown', 'blocked'] },
          reason: { type: String, maxlength: 40, default: null },
          kind: { type: String, maxlength: 20, default: null },
          code: { type: Number, default: null },
          subcode: { type: Number, default: null },
          fbtraceId: { type: String, maxlength: 64, default: null },
          at: { type: Date, default: null },
        },
        { _id: false },
      ),
      default: null,
    },
    // Tools it used and alerts it raised: [{ name, ok, note }].
    actions: {
      type: [{ _id: false, name: String, ok: Boolean, note: { type: String, maxlength: 300 } }],
      default: [],
    },
    handedOver: { type: Boolean, default: false },
    usage: {
      type: new mongoose.Schema(
        {
          input: { type: Number, default: 0 },
          cachedInput: { type: Number, default: 0 },
          cacheWrite: { type: Number, default: 0 },
          output: { type: Number, default: 0 },
          calls: { type: Number, default: 0 },
        },
        { _id: false },
      ),
      default: () => ({}),
    },
    costUsd: { type: Number, default: 0 },
    durationMs: { type: Number, default: 0 },
    error: { type: String, maxlength: 500, default: null },
    by: { type: ObjectId, ref: 'User', default: null },
    // A question to the Help page's bot (Orbi in help mode): whether it sent them to a person, and
    // their 👍 / 👎. Still no text: a question is only kept if they send it (HelpQuestion).
    helpBot: {
      type: new mongoose.Schema(
        {
          needPerson: { type: Boolean, default: false },
          rating: { type: String, enum: ['up', 'down', null], default: null },
        },
        { _id: false },
      ),
      default: undefined,
    },
  },
  { timestamps: true },
);

aiRunSchema.index({ createdAt: -1 });
aiRunSchema.index({ model: 1, createdAt: -1 });
aiRunSchema.index({ conversation: 1, createdAt: -1 });
aiRunSchema.index({ provider: 1, createdAt: -1 });
aiRunSchema.index({ by: 1, kind: 1, createdAt: -1 });

export const WhatsAppAiRun = mongoose.model('WhatsAppAiRun', aiRunSchema);

/**
 * Credit bought from an AI provider, recorded by hand (providers don't let an app read a prepaid
 * balance). The balance shown is an estimate: the last "sync" (the figure the provider's console
 * showed at that moment) plus later top-ups, minus the cost of the runs recorded since.
 */
const aiCreditSchema = new mongoose.Schema(
  {
    provider: { type: String, enum: ['anthropic', 'openai'], required: true },
    // topup: credit added. sync: "the console shows this much right now" (resets the estimate).
    type: { type: String, enum: ['topup', 'sync'], required: true },
    amountUsd: { type: Number, min: 0, max: 1_000_000, required: true },
    // When the credit was added, or the console figure was read.
    at: { type: Date, default: Date.now },
    note: { type: String, maxlength: 200, default: '' },
    by: { type: ObjectId, ref: 'User', default: null },
  },
  { timestamps: true },
);

aiCreditSchema.index({ provider: 1, at: -1 });

export const WhatsAppAiCredit = mongoose.model('WhatsAppAiCredit', aiCreditSchema);
