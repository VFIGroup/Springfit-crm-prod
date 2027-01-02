import mongoose from 'mongoose';
import { LEAD_BRAND_KEYS } from '#constants/leads.js';
import { toJSONOptions } from '#utils/mongoose.js';

const { ObjectId } = mongoose.Schema.Types;

export const OUTBOUND_CALL_STATUSES = Object.freeze({
  DIALING: 'dialing', // asked MyOperator; waiting for the call to end
  ANSWERED: 'answered', // the customer picked up (talk time and recording follow)
  NOT_ANSWERED: 'not_answered', // the customer didn't pick up
  BUSY: 'busy',
  AGENT_MISSED: 'agent_missed', // our person didn't pick up their own phone
  FAILED: 'failed', // MyOperator refused the call, or it never connected
});

/**
 * A call to a customer from the CRM (click to call through MyOperator), or one our people made
 * from the MyOperator app. Kept apart from IvrCall (calls INTO the IVR) so the IVR desk, missed-call
 * lists and lead call counts are untouched. See docs/calls.md.
 *
 * The customer's number is NOT stored here: it lives (encrypted) on the lead.
 */
const outboundCallSchema = new mongoose.Schema(
  {
    lead: { type: ObjectId, ref: 'Lead', required: true },
    brand: { type: String, enum: LEAD_BRAND_KEYS, required: true },
    // Who called: the CRM person (null for calls made in the MyOperator app by someone not linked).
    placedBy: { type: ObjectId, ref: 'User', default: null },
    agent: { type: ObjectId, ref: 'IvrAgent', default: null },
    agentName: { type: String, trim: true, maxlength: 120, default: null },
    via: { type: String, enum: ['crm', 'myoperator_app'], default: 'crm' },
    companyId: { type: String, maxlength: 40, default: null },
    // Ours, sent to MyOperator as reference_id, so its webhook finds this call.
    reference: { type: String, maxlength: 64, default: null },
    // MyOperator's call id, once its webhook arrives ("myoperator:<id>").
    callId: { type: String, maxlength: 120, default: null },
    status: {
      type: String,
      enum: Object.values(OUTBOUND_CALL_STATUSES),
      default: OUTBOUND_CALL_STATUSES.DIALING,
    },
    startedAt: { type: Date, required: true },
    endedAt: { type: Date, default: null },
    duration: { type: Number, default: null, min: 0 }, // talk time, seconds
    // MyOperator's recording file name; the audio stays there (ivr-recording.js).
    recordingFile: { type: String, maxlength: 255, default: null },
    error: { type: String, maxlength: 300, default: null },
  },
  { timestamps: true, toJSON: toJSONOptions() },
);

outboundCallSchema.index(
  { reference: 1 },
  { unique: true, partialFilterExpression: { reference: { $type: 'string' } } },
);
outboundCallSchema.index(
  { callId: 1 },
  { unique: true, partialFilterExpression: { callId: { $type: 'string' } } },
);
outboundCallSchema.index({ lead: 1, startedAt: -1 });
outboundCallSchema.index({ placedBy: 1, startedAt: -1 });
outboundCallSchema.index({ status: 1, startedAt: -1 });

export const OutboundCall = mongoose.model('OutboundCall', outboundCallSchema);
