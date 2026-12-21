import mongoose from 'mongoose';

/**
 * Sign-in security switches (one document). Super Admins change them in
 * Developer → Integrations → Email, because they depend on email working.
 */
const securitySettingsSchema = new mongoose.Schema(
  {
    key: { type: String, default: 'security', unique: true },
    // Ask for a 6-digit code sent by email before a password change goes through.
    passwordChangeCode: { type: Boolean, default: false },
    // "Sign in with an email code" on the login screen (only offered while email works).
    emailSignIn: { type: Boolean, default: true },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true },
);

export const SecuritySettings = mongoose.model('SecuritySettings', securitySettingsSchema);

/** The current settings (defaults when nothing has been saved yet). */
export async function getSecuritySettings() {
  const doc = await SecuritySettings.findOne({ key: 'security' }).lean();
  return { passwordChangeCode: Boolean(doc?.passwordChangeCode), emailSignIn: doc?.emailSignIn !== false };
}
