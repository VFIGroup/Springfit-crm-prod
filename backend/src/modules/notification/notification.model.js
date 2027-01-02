import mongoose from 'mongoose';

const { ObjectId } = mongoose.Schema.Types;

/** Add a type here (and a title in notification.service.js callers) to add a notification kind. */
export const NOTIFICATION_TYPES = Object.freeze({
  LEAD_ASSIGNED: 'lead_assigned',
  // A customer whose earlier lead was closed (Sale or Junk) came back, and the new lead went to its old owner.
  LEAD_RETURNED: 'lead_returned',
  // Someone enquired again on an open lead (merged into it).
  LEAD_RE_ENQUIRED: 'lead_re_enquired',
  // A new lead has the same email as an open one (another phone number): probably the same person.
  LEAD_POSSIBLE_DUPLICATE: 'lead_possible_duplicate',
  // Help page feedback: a new item (to the Developer, with an email), and an answer (to the sender).
  FEEDBACK_NEW: 'feedback_new',
  FEEDBACK_UPDATED: 'feedback_updated',
  TRANSFER_REQUESTED: 'transfer_requested',
  TRANSFER_ACCEPTED: 'transfer_accepted',
  TRANSFER_DECLINED: 'transfer_declined',
  TRANSFER_CANCELLED: 'transfer_cancelled',
  TRANSFER_EXPIRED: 'transfer_expired',
  VISIT_SCHEDULED: 'visit_scheduled',
  VISIT_CANCELLED: 'visit_cancelled',
  BEAT_PLAN_SUBMITTED: 'beat_plan_submitted',
  BEAT_PLAN_APPROVED: 'beat_plan_approved',
  BEAT_PLAN_REJECTED: 'beat_plan_rejected',
  TICKET_ASSIGNED: 'ticket_assigned',
  TICKET_ESCALATED: 'ticket_escalated',
  TICKET_REOPENED: 'ticket_reopened',
  TICKET_VISIT_ASSIGNED: 'ticket_visit_assigned',
  TICKET_VISIT_CHANGED: 'ticket_visit_changed',
  TICKET_VISIT_UPDATE: 'ticket_visit_update',
  TICKET_VISIT_REPORTED: 'ticket_visit_reported',
  TICKET_VISIT_MISSED: 'ticket_visit_missed',
  // The AI finished a call with one of this person's customers.
  AI_CALL_RESULT: 'ai_call_result',
  WHATSAPP_MESSAGE: 'whatsapp_message',
  WHATSAPP_AI_ALERT: 'whatsapp_ai_alert',
});

const KEEP_DAYS = 90;

/**
 * Something a person should know about. Never holds contact details (phone, email): only names
 * and ids, so the inbox is safe to show anywhere.
 */
const notificationSchema = new mongoose.Schema(
  {
    user: { type: ObjectId, ref: 'User', required: true },
    type: { type: String, enum: Object.values(NOTIFICATION_TYPES), required: true },
    title: { type: String, required: true, maxlength: 200 },
    body: { type: String, default: '', maxlength: 500 },
    // What it is about (any of these may be empty).
    lead: { type: ObjectId, ref: 'Lead', default: null },
    transfer: { type: ObjectId, ref: 'LeadTransfer', default: null },
    actor: { type: ObjectId, ref: 'User', default: null },
    // Extra details for the UI, e.g. { count, leadIds } for several leads assigned at once.
    data: { type: mongoose.Schema.Types.Mixed, default: {} },
    readAt: { type: Date, default: null },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);

notificationSchema.index({ user: 1, createdAt: -1 });
notificationSchema.index({ user: 1, readAt: 1 });
// Old notifications are deleted automatically.
notificationSchema.index({ createdAt: 1 }, { expireAfterSeconds: KEEP_DAYS * 24 * 60 * 60 });

export const Notification = mongoose.model('Notification', notificationSchema);
