import mongoose from 'mongoose';
import { toJSONOptions } from '#utils/mongoose.js';

export const LEAD_ACTIVITY_TYPES = Object.freeze({
  // The lead arrived (first enquiry).
  RECEIVED: 'received',
  // The same person enquired again and was merged into this lead.
  RE_ENQUIRED: 're_enquired',
  ASSIGNED: 'assigned',
  NOTE: 'note',
  // A call was logged (and usually the status updated in the same step).
  CALL_LOGGED: 'call_logged',
  STATUS_CHANGED: 'status_changed',
});

/**
 * A lead's timeline. Append-only: entries are never edited or deleted.
 * Never put contact details (phone, email) in `data`; the timeline isn't encrypted.
 *
 * data by type:
 *   received / re_enquired  { source, campaignName?, formName?, interest? }
 *   assigned                { from: {user?, team?}, to: {user?, team?} }  (ids and names)
 *   note                    { text }
 *   call_logged             { attempt, outcome, note? }
 *   status_changed          { from, to, followUpAt?, junkReason?, junkNote? }
 */
const leadActivitySchema = new mongoose.Schema(
  {
    lead: { type: mongoose.Schema.Types.ObjectId, ref: 'Lead', required: true },
    type: { type: String, enum: Object.values(LEAD_ACTIVITY_TYPES), required: true },
    actor: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    data: { type: mongoose.Schema.Types.Mixed, default: {} },
  },
  { timestamps: { createdAt: true, updatedAt: false }, toJSON: toJSONOptions() },
);

leadActivitySchema.index({ lead: 1, createdAt: -1 });

export const LeadActivity = mongoose.model('LeadActivity', leadActivitySchema);
