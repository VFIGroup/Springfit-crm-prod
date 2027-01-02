import mongoose from 'mongoose';
import { LEAD_BRAND_KEYS } from '#constants/leads.js';
import { toJSONOptions } from '#utils/mongoose.js';

const { ObjectId } = mongoose.Schema.Types;

export const AI_CALL_STATES = Object.freeze({
  PLANNED: 'planned', // dry run: would have been called, nobody was
  PLACING: 'placing', // asking Bolna now
  UNCONFIRMED: 'unconfirmed', // Bolna didn't answer in time: it may or may not be calling
  ACTIVE: 'active', // Bolna has the call; no final result yet
  DONE: 'done',
});

export const AI_CALL_RESULTS = Object.freeze({
  ANSWERED: 'answered', // the customer and the AI spoke
  NOT_ANSWERED: 'not_answered', // nobody picked up, voicemail, or the customer never spoke
  BUSY: 'busy',
  FAILED: 'failed',
});

/**
 * A call handled by the Bolna AI: one it answered (incoming) or one it placed (outgoing). See
 * docs/ai-calls.md. Kept apart from IvrCall and OutboundCall, whose webhooks match calls by lead
 * and time and could otherwise fill in the wrong one.
 *
 * What was said (summary, answers, transcript, recording link) is encrypted: customers say names,
 * numbers and addresses. The caller's number is kept only as a hash and masked.
 */
const aiCallSchema = new mongoose.Schema(
  {
    direction: { type: String, enum: ['incoming', 'outgoing'], required: true },
    brand: { type: String, enum: LEAD_BRAND_KEYS, required: true },
    // Empty for an incoming call until it is matched to its customer.
    lead: { type: ObjectId, ref: 'Lead', default: null },
    // Incoming: MyOperator's record of the same call, and how the two were put together.
    ivrCall: { type: ObjectId, ref: 'IvrCall', default: null },
    // number: Bolna saw it. number_given: the caller said it. hand: a person decided.
    matchedBy: { type: String, enum: ['number', 'number_given', 'hand', null], default: null },

    executionId: { type: String, maxlength: 64, default: null }, // Bolna's id for the call
    agentId: { type: String, maxlength: 64, default: null },
    // Ours, sent to Bolna with an outgoing call, to find it again if its answer got lost.
    reference: { type: String, maxlength: 64, default: null },
    state: { type: String, enum: Object.values(AI_CALL_STATES), required: true },
    result: { type: String, enum: [...Object.values(AI_CALL_RESULTS), null], default: null },
    endReason: { type: String, maxlength: 120, default: null },
    // While set, no second outgoing call to this lead can start (unique).
    lock: { type: String, maxlength: 80, default: null },
    attempt: { type: Number, default: 1 },
    placedBy: { type: ObjectId, ref: 'User', default: null }, // null: placed by the rule

    // The customer's number: the one Bolna saw (incoming) or was given to dial (outgoing).
    callerHash: { type: String, default: null },
    callerMasked: { type: String, default: null },

    startedAt: { type: Date, required: true },
    endedAt: { type: Date, default: null },
    duration: { type: Number, default: null, min: 0 }, // conversation, seconds
    costCents: { type: Number, default: null, min: 0 }, // US cents, as Bolna bills it

    callbackRequested: { type: Boolean, default: false },
    // Did they ask not to be called? null: Bolna's result doesn't say, so the AI won't call them.
    doNotCall: { type: Boolean, default: null },
    detailsEnc: { type: String, default: null }, // { summary, answers: [{ label, value }], recordingUrl }
    transcriptEnc: { type: String, default: null }, // removed after TRANSCRIPT_DAYS
  },
  {
    timestamps: true,
    toJSON: toJSONOptions({ hide: ['detailsEnc', 'transcriptEnc', 'callerHash', 'lock'] }),
  },
);

const uniqueText = (field) => [
  { [field]: 1 },
  { unique: true, partialFilterExpression: { [field]: { $type: 'string' } } },
];
aiCallSchema.index(...uniqueText('executionId'));
aiCallSchema.index(...uniqueText('reference'));
aiCallSchema.index(...uniqueText('lock'));
aiCallSchema.index(
  { ivrCall: 1 },
  { unique: true, partialFilterExpression: { ivrCall: { $type: 'objectId' } } },
);
aiCallSchema.index({ lead: 1, startedAt: -1 });
aiCallSchema.index({ callerHash: 1 }, { partialFilterExpression: { callerHash: { $type: 'string' } } });
aiCallSchema.index({ state: 1, startedAt: -1 });
aiCallSchema.index({ brand: 1, direction: 1, startedAt: -1 });

export const AiCall = mongoose.model('AiCall', aiCallSchema);

/** Numbers the AI must never call again: they said so. For every brand; staff may still call. */
const optOutSchema = new mongoose.Schema(
  {
    phoneHash: { type: String, required: true, unique: true },
    aiCall: { type: ObjectId, ref: 'AiCall', default: null },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);

export const AiCallOptOut = mongoose.model('AiCallOptOut', optOutSchema);

const switchSchema = new mongoose.Schema(
  {
    // off | backup (when staff don't answer) | all. What this brand's MyOperator should be doing.
    incoming: { type: String, enum: ['off', 'backup', 'all'], default: 'off' },
    outgoing: { type: Boolean, default: false },
    // Leads received before this are never called by the rule.
    outgoingSince: { type: Date, default: null },
  },
  { _id: false },
);

const settingsSchema = new mongoose.Schema(
  {
    key: { type: String, required: true, unique: true },
    brands: { type: Map, of: switchSchema, default: () => ({}) },
    stopped: { type: Boolean, default: false }, // "Stop all AI calling"
    delayMinutes: { type: Number, default: 30 },
    startHour: { type: Number, default: 10 }, // IST
    endHour: { type: Number, default: 19 },
    maxPerDay: { type: Number, default: 20 },
    maxMinutesPerMonth: { type: Number, default: 500 },
    // Bolna's wallet, read by the worker.
    wallet: {
      type: new mongoose.Schema({ usd: Number, at: Date, error: String }, { _id: false }),
      default: null,
    },
  },
  { timestamps: true },
);

export const AiCallSettings = mongoose.model('AiCallSettings', settingsSchema);
