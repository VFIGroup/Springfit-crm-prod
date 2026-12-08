import mongoose from 'mongoose';

/**
 * The CRM's Google Ads connection (one document): the sign-in it reads leads with, and how far
 * the lead reader has got.
 *
 * `refreshTokenEnc` is the OAuth refresh token from `npm run google -- connect`, encrypted like
 * lead contact details (utils/field-encryption.js). It is never logged or sent anywhere but Google.
 */
const pendingSchema = new mongoose.Schema(
  {
    // Checked when Google sends the person back, so a code meant for another sign-in is refused.
    state: { type: String, required: true },
    // PKCE code verifier, encrypted.
    verifierEnc: { type: String, required: true },
    redirectUri: { type: String, required: true },
    expiresAt: { type: Date, required: true },
  },
  { _id: false },
);

const errorSchema = new mongoose.Schema(
  {
    code: { type: String },
    message: { type: String, maxlength: 500 },
    at: { type: Date },
  },
  { _id: false },
);

const googleAdsConnectionSchema = new mongoose.Schema(
  {
    key: { type: String, default: 'default', unique: true },
    refreshTokenEnc: { type: String, default: null },
    connectedAt: { type: Date, default: null },
    // A sign-in started by `connect` and not finished yet.
    pending: { type: pendingSchema, default: null },

    // Per Google Ads account: everything submitted before this time has been read.
    syncedUntil: { type: Map, of: Date, default: () => new Map() },
    // One reader at a time, even with several API instances.
    pollLockedUntil: { type: Date, default: null },
    lastPollAt: { type: Date, default: null },
    lastPollError: { type: errorSchema, default: null },
  },
  { timestamps: true },
);

export const GoogleAdsConnection = mongoose.model('GoogleAdsConnection', googleAdsConnectionSchema);

export const CONNECTION_KEY = 'default';
