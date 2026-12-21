/**
 * Announcement emails the Developer sends to staff from Developer → Emails: an important update or
 * a rollout. Each one is kept with who it went to and how many got it.
 */
import mongoose from 'mongoose';

const { ObjectId } = mongoose.Schema.Types;

export const ANNOUNCEMENT_LIMITS = Object.freeze({
  subject: 150,
  body: 5000,
  buttonLabel: 40,
  buttonUrl: 500,
  roles: 30,
});

export const ANNOUNCEMENT_STATUSES = Object.freeze(['sending', 'sent', 'stopped']);

const announcementSchema = new mongoose.Schema(
  {
    subject: { type: String, required: true, trim: true, maxlength: ANNOUNCEMENT_LIMITS.subject },
    body: { type: String, required: true, trim: true, maxlength: ANNOUNCEMENT_LIMITS.body },
    buttonLabel: { type: String, trim: true, maxlength: ANNOUNCEMENT_LIMITS.buttonLabel, default: '' },
    buttonUrl: { type: String, trim: true, maxlength: ANNOUNCEMENT_LIMITS.buttonUrl, default: '' },
    // Empty = everyone.
    roles: [{ type: ObjectId, ref: 'Role' }],
    status: { type: String, enum: ANNOUNCEMENT_STATUSES, default: 'sending' },
    total: { type: Number, default: 0 },
    sent: { type: Number, default: 0 },
    failed: { type: Number, default: 0 },
    whatsNew: { type: ObjectId, ref: 'WhatsNew', default: null },
    sentBy: { type: ObjectId, ref: 'User', required: true },
    finishedAt: { type: Date, default: null },
  },
  { timestamps: true },
);
announcementSchema.index({ createdAt: -1 });

export const Announcement = mongoose.model('Announcement', announcementSchema);
