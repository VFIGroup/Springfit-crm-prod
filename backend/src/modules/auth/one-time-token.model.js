import mongoose from 'mongoose';

export const TOKEN_TYPES = Object.freeze({
  PASSWORD_RESET: 'password_reset',
  // 6-digit code emailed when someone changes their password (if turned on).
  PASSWORD_CHANGE_CODE: 'password_change_code',
  // 6-digit code emailed to sign in without a password.
  LOGIN_CODE: 'login_code',
  // 6-digit code emailed to choose a new password ("Forgot password").
  PASSWORD_RESET_CODE: 'password_reset_code',
});

/**
 * Single-use tokens sent by email: reset links, and short codes for signing in or changing a password.
 * Only the SHA-256 hash is stored; the raw token exists only in the email. Codes are hashed
 * together with the user id (two people can get the same 6 digits) and allow a few attempts.
 */
const oneTimeTokenSchema = new mongoose.Schema(
  {
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    type: { type: String, enum: Object.values(TOKEN_TYPES), required: true },
    tokenHash: { type: String, required: true, unique: true },
    expiresAt: { type: Date, required: true },
    attempts: { type: Number, default: 0 }, // wrong guesses at a code
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);

oneTimeTokenSchema.index({ user: 1, type: 1 });
// TTL index: MongoDB removes expired tokens automatically.
oneTimeTokenSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const OneTimeToken = mongoose.model('OneTimeToken', oneTimeTokenSchema);
