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
    kind: { type: String, enum: ['auto', 'suggest', 'test'], required: true },
    brand: { type: String, enum: LEAD_BRAND_KEYS, required: true },
    model: { type: String, required: true },
    provider: { type: String, required: true },
    conversation: { type: ObjectId, ref: 'WhatsAppConversation', default: null },
    lead: { type: ObjectId, ref: 'Lead', default: null },
    // Why it answered: right away (no person yet) or because nobody replied in time.
    trigger: { type: String, enum: ['first_reply', 'nobody_replied', 'staff', 'test', null], default: null },
    replied: { type: Boolean, default: false },
    message: { type: ObjectId, ref: 'WhatsAppMessage', default: null },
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
  },
  { timestamps: true },
);

aiRunSchema.index({ createdAt: -1 });
aiRunSchema.index({ model: 1, createdAt: -1 });
aiRunSchema.index({ conversation: 1, createdAt: -1 });

export const WhatsAppAiRun = mongoose.model('WhatsAppAiRun', aiRunSchema);
