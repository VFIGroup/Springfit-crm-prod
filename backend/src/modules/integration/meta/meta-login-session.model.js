import mongoose from 'mongoose';

/**
 * One Facebook Login attempt by an admin (Developer → Integrations → Connect a page).
 *
 * 1. "Connect" creates it with the hash of a random `state` and sends the admin to Facebook.
 * 2. Facebook sends the admin back with a code; the API checks the state (same admin, not
 *    expired, used once), swaps the code for page tokens and keeps them here, encrypted.
 * 3. The admin ticks the pages to connect; those tokens move to MetaPageConnection and this
 *    record is deleted. Unused records expire after 10 minutes.
 *
 * Only the state's hash is stored, and the page tokens never leave the server.
 */
const pageSchema = new mongoose.Schema(
  {
    pageId: { type: String, required: true },
    name: { type: String, maxlength: 200 },
    tasks: { type: [String], default: [] },
    tokenEnc: { type: String, default: null },
  },
  { _id: false },
);

const metaLoginSessionSchema = new mongoose.Schema(
  {
    stateHash: { type: String, required: true },
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    // Set once Facebook has sent the admin back and the code was swapped.
    completedAt: { type: Date, default: null },
    facebookUser: {
      id: { type: String },
      name: { type: String, maxlength: 200 },
    },
    pages: { type: [pageSchema], default: [] },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: true },
);

metaLoginSessionSchema.index({ stateHash: 1 }, { unique: true });
metaLoginSessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const MetaLoginSession = mongoose.model('MetaLoginSession', metaLoginSessionSchema);
