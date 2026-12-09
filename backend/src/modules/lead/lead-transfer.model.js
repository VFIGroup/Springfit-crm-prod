import mongoose from 'mongoose';

const { ObjectId } = mongoose.Schema.Types;

export const TRANSFER_STATUSES = Object.freeze({
  PENDING: 'pending',
  ACCEPTED: 'accepted',
  DECLINED: 'declined',
  CANCELLED: 'cancelled',
  EXPIRED: 'expired',
});

/** Why a request was cancelled. */
export const TRANSFER_CANCEL_REASONS = Object.freeze({
  SENDER: 'sender', // the sender withdrew it
  REASSIGNED: 'reassigned', // a manager gave the lead to someone else
  CLOSED: 'closed', // the lead was closed (Sale / Junk)
  LEAD_CHANGED: 'lead_changed', // found moved or closed when the target tried to accept
});

/** Unanswered requests expire after this long. */
export const TRANSFER_EXPIRY_MS = 48 * 60 * 60 * 1000;

/**
 * A lead owner asking a teammate to take over a lead. Nothing moves until the teammate accepts.
 * At most one pending request per lead.
 */
const leadTransferSchema = new mongoose.Schema(
  {
    lead: { type: ObjectId, ref: 'Lead', required: true },
    from: { type: ObjectId, ref: 'User', required: true },
    to: { type: ObjectId, ref: 'User', required: true },
    team: { type: ObjectId, ref: 'Team', required: true },
    note: { type: String, trim: true, maxlength: 300, default: '' },
    status: { type: String, enum: Object.values(TRANSFER_STATUSES), default: TRANSFER_STATUSES.PENDING },
    cancelReason: { type: String, enum: [...Object.values(TRANSFER_CANCEL_REASONS), null], default: null },
    expiresAt: { type: Date, required: true },
    respondedAt: { type: Date, default: null },
  },
  { timestamps: true },
);

leadTransferSchema.index(
  { lead: 1 },
  { unique: true, partialFilterExpression: { status: TRANSFER_STATUSES.PENDING } },
);
leadTransferSchema.index({ to: 1, status: 1, createdAt: -1 });
leadTransferSchema.index({ from: 1, status: 1, createdAt: -1 });
leadTransferSchema.index({ status: 1, expiresAt: 1 });

export const LeadTransfer = mongoose.model('LeadTransfer', leadTransferSchema);
