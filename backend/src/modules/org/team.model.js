import mongoose from 'mongoose';
import { LEAD_BRAND_KEYS } from '#constants/leads.js';
import { toJSONOptions } from '#utils/mongoose.js';

/**
 * round_robin  equal turns
 * weighted     turns in proportion to each member's weight (1-5)
 * fewest_open  whoever has the fewest open leads
 */
export const TEAM_DISTRIBUTION_METHODS = Object.freeze(['round_robin', 'weighted', 'fewest_open']);

const teamSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 60 },
    // Optional. Fixed at creation: users and leads copy their team's region, so moving a team would
    // leave them inconsistent. Create a new team instead.
    region: { type: mongoose.Schema.Types.ObjectId, ref: 'Region', default: null },
    // The brand this team sells (e.g. the Springfit sales team). Optional.
    brand: { type: String, enum: [...LEAD_BRAND_KEYS, null], default: null },
    // The team takes part in automatic distribution of its brand's leads (when distribution is on).
    autoAssign: { type: Boolean, default: false },
    // How leads are shared between members (see round-robin.service.js).
    distributionMethod: { type: String, enum: TEAM_DISTRIBUTION_METHODS, default: 'round_robin' },
    isActive: { type: Boolean, default: true },
  },
  { timestamps: true, toJSON: toJSONOptions() },
);

// Teams without a region (region null) need unique names among themselves.
teamSchema.index({ region: 1, name: 1 }, { unique: true, collation: { locale: 'en', strength: 2 } });

export const Team = mongoose.model('Team', teamSchema);
