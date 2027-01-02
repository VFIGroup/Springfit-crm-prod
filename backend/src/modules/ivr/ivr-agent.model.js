import mongoose from 'mongoose';
import { toJSONOptions } from '#utils/mongoose.js';

const { ObjectId } = mongoose.Schema.Types;

export const AGENT_MATCHES = Object.freeze({ EMAIL: 'email', PHONE: 'phone', MANUAL: 'manual' });

/**
 * A MyOperator agent (someone who answers IVR calls), and the CRM person they are. An answered
 * call goes straight to that person as their lead.
 *
 * Found automatically by the agent's email or phone, or linked by hand on the IVR desk (MyOperator
 * names rarely match CRM names: "Khushnuma" vs "Khushnuma Springfit"). Calls stored before agents
 * were kept only carry a name, so those agents have no uuid until a new call fills it in.
 */
const ivrAgentSchema = new mongoose.Schema(
  {
    uuid: { type: String, trim: true, maxlength: 64, default: null },
    name: { type: String, trim: true, maxlength: 120, required: true },
    nameKey: { type: String, required: true }, // lower-case name, for calls that only carry a name
    email: { type: String, trim: true, lowercase: true, maxlength: 254, default: null },
    contact: { type: String, trim: true, maxlength: 32, default: null }, // the agent's own phone (staff)
    brands: { type: [String], default: [] },
    // The MyOperator accounts (company ids) the agent was seen in: calls from the CRM go through it.
    companyIds: { type: [{ type: String, maxlength: 40 }], default: [] },
    // The Bolna AI's own user in MyOperator: never a CRM person.
    isAi: { type: Boolean, default: false },
    answered: { type: Number, default: 0, min: 0 },
    lastSeenAt: { type: Date, default: null },
    user: { type: ObjectId, ref: 'User', default: null },
    matchedBy: { type: String, enum: [...Object.values(AGENT_MATCHES), null], default: null },
    linkedBy: { type: ObjectId, ref: 'User', default: null },
    linkedAt: { type: Date, default: null },
  },
  { timestamps: true, toJSON: toJSONOptions() },
);

ivrAgentSchema.index({ uuid: 1 }, { unique: true, partialFilterExpression: { uuid: { $type: 'string' } } });
ivrAgentSchema.index({ nameKey: 1 });

export const IvrAgent = mongoose.model('IvrAgent', ivrAgentSchema);
