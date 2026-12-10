import mongoose from 'mongoose';

const { ObjectId } = mongoose.Schema.Types;

export const DISTRIBUTION_OUTCOMES = Object.freeze({ ASSIGNED: 'assigned', QUEUED: 'queued' });

/**
 * Why a waiting lead couldn't be placed:
 *   no_team      no active team with auto-assign for the lead's brand
 *   no_members   the team has nobody in its rotation
 *   nobody_online  people are in the rotation, but none has the CRM open (when "online only" is on)
 *   all_at_cap   everyone in the rotation has reached the open-lead limit
 */
export const QUEUE_REASONS = Object.freeze(['no_team', 'no_members', 'nobody_online', 'all_at_cap']);

const RETENTION_DAYS = 30;

/** One automatic distribution decision: the live view's history, the activity log and today's stats. */
const distributionEventSchema = new mongoose.Schema(
  {
    lead: { type: ObjectId, ref: 'Lead', required: true },
    brand: { type: String, required: true },
    source: { type: String, default: null },
    team: { type: ObjectId, ref: 'Team', default: null },
    assignee: { type: ObjectId, ref: 'User', default: null },
    outcome: { type: String, enum: Object.values(DISTRIBUTION_OUTCOMES), required: true },
    reason: { type: String, enum: [...QUEUE_REASONS, null], default: null },
    method: { type: String, default: null },
    // Time from the enquiry to the assignment.
    waitedMs: { type: Number, default: null },
    at: { type: Date, default: Date.now },
  },
  { versionKey: false },
);

distributionEventSchema.index({ outcome: 1, at: -1 });
distributionEventSchema.index({ at: 1 }, { expireAfterSeconds: RETENTION_DAYS * 24 * 60 * 60 });

export const DistributionEvent = mongoose.model('DistributionEvent', distributionEventSchema);
