import mongoose from 'mongoose';
import { toJSONOptions } from '#utils/mongoose.js';

const teamSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 60 },
    // Fixed at creation: users and leads copy their team's region, so moving a team would leave
    // them inconsistent. Create a new team instead.
    region: { type: mongoose.Schema.Types.ObjectId, ref: 'Region', required: true },
    isActive: { type: Boolean, default: true },
  },
  { timestamps: true, toJSON: toJSONOptions() },
);

teamSchema.index({ region: 1, name: 1 }, { unique: true, collation: { locale: 'en', strength: 2 } });

export const Team = mongoose.model('Team', teamSchema);
