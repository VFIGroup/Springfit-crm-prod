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
  // Transfer requests between teammates (see lead-transfer.service.js).
  TRANSFER_REQUESTED: 'transfer_requested',
  TRANSFERRED: 'transferred',
  TRANSFER_DECLINED: 'transfer_declined',
  TRANSFER_CANCELLED: 'transfer_cancelled',
  TRANSFER_EXPIRED: 'transfer_expired',
  // The IVR desk sent the lead to sales (a brand team's rotation or a named person).
  HANDED_OVER: 'handed_over',
  // Another lead for the same person was merged into this one (lead-merge.service.js).
  MERGED: 'merged',
  // The Bolna AI answered this person's call, or called them (modules/ai-call).
  AI_CALL: 'ai_call',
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
 *   assigned                also { via: 'round_robin' } when the rotation picked the person
 *   transfer_*              { from: {id, name}, to: {id, name}, note?, reason? }
 *   assigned                via: 'returning_customer' | 'same_email' (went to the person who dealt
 *                           with them) | 'owner_left' (back to the queue: the owner was deactivated)
 *   ai_call                 { direction, result, callback?, doNotCall? }  (never what was said)
 *   merged                  { other: { name, source, status, receivedAt, enquiryCount } }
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
// A person's own work (their profile page).
leadActivitySchema.index({ actor: 1, createdAt: -1 });
// Activity logs: everyone's work, newest first.
leadActivitySchema.index({ createdAt: -1 });

export const LeadActivity = mongoose.model('LeadActivity', leadActivitySchema);
