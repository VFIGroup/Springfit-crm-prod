import mongoose from 'mongoose';
import { LEAD_BRAND_KEYS } from '#constants/leads.js';
import { toJSONOptions } from '#utils/mongoose.js';

const teamSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 60 },
    // Optional. Fixed at creation: users and leads copy their team's region, so moving a team would
    // leave them inconsistent. Create a new team instead.
    region: { type: mongoose.Schema.Types.ObjectId, ref: 'Region', default: null },
    // The brand this team sells (e.g. the Springfit sales team). Optional.
    brand: { type: String, enum: [...LEAD_BRAND_KEYS, null], default: null },
    // New leads for the team's brand go to its members in turn (round robin).
    autoAssign: { type: Boolean, default: false },
    isActive: { type: Boolean, default: true },
  },
  { timestamps: true, toJSON: toJSONOptions() },
);

// Teams without a region (region null) need unique names among themselves.
teamSchema.index({ region: 1, name: 1 }, { unique: true, collation: { locale: 'en', strength: 2 } });

export const Team = mongoose.model('Team', teamSchema);
