import mongoose from 'mongoose';
import { TRAVEL_PLAN_STATUSES } from '#constants/visits.js';

const { ObjectId } = mongoose.Schema.Types;

/**
 * One uploaded travel plan: a manager's Excel sheet of one executive's month, turned into visits.
 * Each visit it made points back here (`Visit.travelPlan`), so the upload can be withdrawn later
 * (its still-planned visits are cancelled). `assignedTo`, `team` and `region` work like on
 * visits, so the same scope rules decide who sees it.
 */
const travelPlanSchema = new mongoose.Schema(
  {
    assignedTo: { type: ObjectId, ref: 'User', required: true },
    team: { type: ObjectId, ref: 'Team', default: null },
    region: { type: ObjectId, ref: 'Region', default: null },
    fileName: { type: String, trim: true, maxlength: 200, default: '' },
    sheet: { type: String, trim: true, maxlength: 100, default: '' },
    from: { type: String, default: null }, // first visit day, "2026-12-15"
    to: { type: String, default: null }, // last visit day
    visitCount: { type: Number, default: 0 }, // visits created
    newShopCount: { type: Number, default: 0 }, // shops added because they weren't in the CRM
    skippedCount: { type: Number, default: 0 }, // past days, already scheduled, inactive shops
    status: {
      type: String,
      enum: Object.values(TRAVEL_PLAN_STATUSES),
      default: TRAVEL_PLAN_STATUSES.ACTIVE,
    },
    withdrawnAt: { type: Date, default: null },
    withdrawnBy: { type: ObjectId, ref: 'User', default: null },
    withdrawnVisits: { type: Number, default: 0 }, // planned visits cancelled by the withdrawal
    createdBy: { type: ObjectId, ref: 'User', default: null },
  },
  { timestamps: true },
);

travelPlanSchema.index({ createdAt: -1 });
travelPlanSchema.index({ assignedTo: 1, createdAt: -1 });
travelPlanSchema.index({ team: 1, createdAt: -1 });
travelPlanSchema.index({ region: 1, createdAt: -1 });

export const TravelPlan = mongoose.model('TravelPlan', travelPlanSchema);
