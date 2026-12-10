import mongoose from 'mongoose';

const { ObjectId } = mongoose.Schema.Types;

/**
 * Leads given to someone outside office hours. Leads are assigned around the clock, but people are
 * only notified during office hours: night assignments are counted here, and when the office opens
 * each person gets one summary ("You got 7 new leads outside office hours"). One document per person.
 */
const heldNoticeSchema = new mongoose.Schema(
  {
    user: { type: ObjectId, ref: 'User', required: true },
    count: { type: Number, default: 0, min: 0 },
    // The first few leads, so a single lead can open straight from the notification.
    leadIds: { type: [ObjectId], default: [] },
    firstAt: { type: Date, default: Date.now },
  },
  { timestamps: true },
);

heldNoticeSchema.index({ user: 1 }, { unique: true });

export const HeldNotice = mongoose.model('HeldNotice', heldNoticeSchema);
