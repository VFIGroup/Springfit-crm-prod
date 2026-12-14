import mongoose from 'mongoose';
import { BEAT_PLAN_STATUSES, WEEKDAYS } from '#constants/visits.js';

const { ObjectId } = mongoose.Schema.Types;

/**
 * One executive's weekly route: which shops to visit on which weekday, in order.
 *
 * Life of a plan: draft -> pending (sent for approval) -> active, or rejected (sent back, can be
 * edited and sent again). Changing an active plan makes a new version (a draft copy); the old one
 * stays active until the new one is approved, then becomes "superseded".
 * At most one active plan and one draft-or-pending plan per executive (checked in the service).
 */
const stopSchema = new mongoose.Schema(
  {
    day: { type: String, enum: WEEKDAYS, required: true },
    dealer: { type: ObjectId, ref: 'Dealer', required: true },
  },
  { _id: false },
);

const beatPlanSchema = new mongoose.Schema(
  {
    assignedTo: { type: ObjectId, ref: 'User', required: true },
    team: { type: ObjectId, ref: 'Team', default: null },
    region: { type: ObjectId, ref: 'Region', default: null },
    status: { type: String, enum: Object.values(BEAT_PLAN_STATUSES), default: BEAT_PLAN_STATUSES.DRAFT },
    version: { type: Number, default: 1 },
    previous: { type: ObjectId, ref: 'BeatPlan', default: null },
    // Order within a day is the order in this array.
    stops: { type: [stopSchema], default: [] },
    note: { type: String, trim: true, maxlength: 500, default: '' },

    createdBy: { type: ObjectId, ref: 'User', default: null },
    submittedBy: { type: ObjectId, ref: 'User', default: null },
    submittedAt: { type: Date, default: null },
    reviewedBy: { type: ObjectId, ref: 'User', default: null },
    reviewedAt: { type: Date, default: null },
    reviewComment: { type: String, trim: true, maxlength: 500, default: '' },
    activatedAt: { type: Date, default: null },
    endedAt: { type: Date, default: null },
  },
  { timestamps: true },
);

beatPlanSchema.index({ assignedTo: 1, status: 1 });
beatPlanSchema.index({ team: 1, status: 1 });
beatPlanSchema.index({ region: 1, status: 1 });
beatPlanSchema.index({ status: 1, submittedAt: -1 });
// One active plan per executive.
beatPlanSchema.index(
  { assignedTo: 1 },
  { unique: true, partialFilterExpression: { status: BEAT_PLAN_STATUSES.ACTIVE }, name: 'one_active_plan' },
);

export const BeatPlan = mongoose.model('BeatPlan', beatPlanSchema);
