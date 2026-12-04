import mongoose from 'mongoose';

/**
 * One document per logged-in device. Holds the hash of that device's current refresh token.
 * Deleting a session logs that device out; MongoDB deletes expired sessions automatically.
 */
const sessionSchema = new mongoose.Schema(
  {
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    tokenHash: { type: String, required: true },
    // "Keep me signed in": the cookie survives browser restarts and the session lasts longer.
    persistent: { type: Boolean, default: false },
    expiresAt: { type: Date, required: true },
    lastUsedAt: { type: Date, default: Date.now },
    ip: { type: String },
    userAgent: { type: String },
  },
  { timestamps: true },
);

// TTL index: MongoDB removes the document once `expiresAt` has passed.
sessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const Session = mongoose.model('Session', sessionSchema);
