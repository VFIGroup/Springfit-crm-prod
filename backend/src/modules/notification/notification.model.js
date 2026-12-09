import mongoose from 'mongoose';

const { ObjectId } = mongoose.Schema.Types;

/** Add a type here (and a title in notification.service.js callers) to add a notification kind. */
export const NOTIFICATION_TYPES = Object.freeze({
  LEAD_ASSIGNED: 'lead_assigned',
  TRANSFER_REQUESTED: 'transfer_requested',
  TRANSFER_ACCEPTED: 'transfer_accepted',
  TRANSFER_DECLINED: 'transfer_declined',
  TRANSFER_CANCELLED: 'transfer_cancelled',
  TRANSFER_EXPIRED: 'transfer_expired',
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
