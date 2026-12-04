import mongoose from 'mongoose';
import { toJSONOptions } from '#utils/mongoose.js';

const regionSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 60 },
    // Deactivate instead of deleting: users and leads keep pointing at it.
    isActive: { type: Boolean, default: true },
  },
  { timestamps: true, toJSON: toJSONOptions() },
);

regionSchema.index({ name: 1 }, { unique: true, collation: { locale: 'en', strength: 2 } });

export const Region = mongoose.model('Region', regionSchema);
