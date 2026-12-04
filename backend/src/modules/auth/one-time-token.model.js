import mongoose from 'mongoose';

export const TOKEN_TYPES = Object.freeze({
  PASSWORD_RESET: 'password_reset',
});

/**
 * Single-use tokens sent by email (reset password).
 * Only the SHA-256 hash is stored; the raw token exists only in the email link.
 */
const oneTimeTokenSchema = new mongoose.Schema(
  {
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    type: { type: String, enum: Object.values(TOKEN_TYPES), required: true },
    tokenHash: { type: String, required: true, unique: true },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);

oneTimeTokenSchema.index({ user: 1, type: 1 });
// TTL index: MongoDB removes expired tokens automatically.
oneTimeTokenSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const OneTimeToken = mongoose.model('OneTimeToken', oneTimeTokenSchema);
