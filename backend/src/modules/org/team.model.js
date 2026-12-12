import mongoose from 'mongoose';
import { LEAD_BRAND_KEYS, LEAD_TYPE_KEYS, LEAD_TYPES } from '#constants/leads.js';
import { toJSONOptions } from '#utils/mongoose.js';

/**
 * round_robin  equal turns
 * weighted     turns in proportion to each member's weight (1-5)
 * fewest_open  whoever has the fewest open leads
 */
export const TEAM_DISTRIBUTION_METHODS = Object.freeze(['round_robin', 'weighted', 'fewest_open']);

/** brand: an ordinary team. ivr_desk: the one team that handles IVR calls (see ivr/ivr-desk.js). */
export const TEAM_KINDS = Object.freeze({ BRAND: 'brand', IVR_DESK: 'ivr_desk' });

const teamSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 60 },
    // Optional. Fixed at creation: users and leads copy their team's region, so moving a team would
    // leave them inconsistent. Create a new team instead.
    region: { type: mongoose.Schema.Types.ObjectId, ref: 'Region', default: null },
    // The brand this team sells (e.g. the Springfit sales team). Optional.
    brand: { type: String, enum: [...LEAD_BRAND_KEYS, null], default: null },
    // Which of its brand's leads the team takes: Retail (the usual) or Hotel. A brand's Hotel team gets
    // its hotel leads; without one, hotel leads go to the brand's Retail team (distribution.service.js).
    leadType: { type: String, enum: LEAD_TYPE_KEYS, default: LEAD_TYPES.RETAIL },
    // The team takes part in automatic distribution of its brand's leads (when distribution is on).
    autoAssign: { type: Boolean, default: false },
    // How leads are shared between members (see round-robin.service.js).
    distributionMethod: { type: String, enum: TEAM_DISTRIBUTION_METHODS, default: 'round_robin' },
    isActive: { type: Boolean, default: true },
    kind: { type: String, enum: Object.values(TEAM_KINDS), default: TEAM_KINDS.BRAND },
    // IVR desk only: calls go only to members who have the CRM open.
    onlineOnly: { type: Boolean, default: true },
  },
  { timestamps: true, toJSON: toJSONOptions() },
);

// Teams without a region (region null) need unique names among themselves.
teamSchema.index({ region: 1, name: 1 }, { unique: true, collation: { locale: 'en', strength: 2 } });

// There is exactly one IVR desk.
teamSchema.index({ kind: 1 }, { unique: true, partialFilterExpression: { kind: TEAM_KINDS.IVR_DESK } });

export const Team = mongoose.model('Team', teamSchema);
