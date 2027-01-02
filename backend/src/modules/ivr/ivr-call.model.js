import mongoose from 'mongoose';
import { LEAD_BRAND_KEYS } from '#constants/leads.js';
import { toJSONOptions } from '#utils/mongoose.js';

const { ObjectId } = mongoose.Schema.Types;

export const IVR_CALL_STATUSES = Object.freeze({
  ANSWERED: 'answered',
  MISSED: 'missed',
  VOICEMAIL: 'voicemail',
});

/**
 * One phone call to a brand's IVR (MyOperator), so each caller's full call history is kept,
 * not only their first call. The caller's number is NOT stored here: it lives (encrypted) on
 * the lead the call belongs to.
 */
const ivrCallSchema = new mongoose.Schema(
  {
    lead: { type: ObjectId, ref: 'Lead', required: true },
    brand: { type: String, enum: LEAD_BRAND_KEYS, required: true },
    // MyOperator's call id ("myoperator:<id>"), so a webhook delivered twice is stored once.
    // Calls recovered from older leads (before calls were kept) use "backfill:<lead>:<n>".
    callId: { type: String, required: true },
    status: { type: String, enum: [...Object.values(IVR_CALL_STATUSES), null], default: null },
    startedAt: { type: Date, required: true },
    endedAt: { type: Date, default: null },
    duration: { type: Number, default: null, min: 0 }, // talk time, seconds
    answeredBy: { type: String, trim: true, maxlength: 120, default: null },
    // The MyOperator agent who answered (see ivr-agent.model.js), linked to a CRM person there.
    agent: { type: ObjectId, ref: 'IvrAgent', default: null },
    // Answered by the Bolna AI, not by a person (docs/ai-calls.md).
    byAi: { type: Boolean },
    // Every agent the call rang, in order: { name, result } (answered, not_answered, busy…).
    agentsTried: {
      type: [{ _id: false, name: { type: String, maxlength: 120 }, result: { type: String, maxlength: 40 } }],
      default: [],
    },
    department: { type: String, trim: true, maxlength: 120, default: null },
    calledNumber: { type: String, trim: true, maxlength: 32, default: null }, // the brand's number
    location: { type: String, trim: true, maxlength: 100, default: null },
    notes: { type: [{ type: String, maxlength: 500 }], default: [] },
    // MyOperator's file name for the call's recording (answered calls and voicemail). The audio
    // stays at MyOperator and is fetched when someone plays it (ivr-recording.js).
    recordingFile: { type: String, maxlength: 255, default: null },
    // Only first-call details survive for leads from before call history (no talk time / agents).
    backfilled: { type: Boolean, default: false },
  },
  { timestamps: true, toJSON: toJSONOptions() },
);

ivrCallSchema.index({ callId: 1 }, { unique: true });
ivrCallSchema.index({ lead: 1, startedAt: -1 });
ivrCallSchema.index({ startedAt: -1 });
ivrCallSchema.index({ agent: 1, status: 1, startedAt: -1 });

export const IvrCall = mongoose.model('IvrCall', ivrCallSchema);
