/**
 * The fresh start: from one moment on, people without `lead.old.view` (sales staff) only see leads
 * that belong to the new start. Admin, Super Admin and Developer still see everything. Started from
 * Developer → Fresh start (`lead.fresh_start`). See docs/leads.md ("Fresh start").
 *
 * A lead belongs to the new start when, on or after that moment, the person enquired (a new lead,
 * or a repeat enquiry merged into an old one), wrote on WhatsApp, or the lead was given to someone
 * (assigned, transferred, handed over by the IVR desk). So an old customer who comes back shows up
 * again for their owner, and an admin can bring an old lead back by assigning it.
 *
 * Old leads are never changed or deleted. Automatic distribution and the IVR desk's rotation skip
 * them, open-lead limits don't count them, and follow-up reminders leave them out.
 *
 * The moment is kept in memory (it is read on every lead query): loaded at start, every 30 s, and
 * right after it changes.
 */
import mongoose from 'mongoose';
import { logger } from '#config/logger.js';
import { PERMISSIONS } from '#constants/permissions.js';

const SETTINGS_KEY = 'leads';

const leadSettingsSchema = new mongoose.Schema(
  {
    key: { type: String, required: true, unique: true },
    freshStartAt: { type: Date, default: null },
    freshStartBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    // How many leads were set aside at that moment (for the Developer page).
    freshStartHidden: { type: Number, default: 0 },
  },
  { timestamps: true },
);

export const LeadSettings = mongoose.model('LeadSettings', leadSettingsSchema);

let cached = null;

/** The fresh start moment, or null (everyone sees every lead). */
export const freshStartAt = () => cached;

export async function refreshFreshStart() {
  try {
    const settings = await LeadSettings.findOne({ key: SETTINGS_KEY }).select('freshStartAt').lean();
    cached = settings?.freshStartAt ?? null;
  } catch (error) {
    logger.error({ err: error }, 'Could not read the lead fresh start');
  }
  return cached;
}

/** Leads that belong to the new start (see the top of this file). */
export function freshCondition(since) {
  return {
    $or: [
      { lastEnquiryAt: { $gte: since } },
      { assignedAt: { $gte: since } },
      { handedOverAt: { $gte: since } },
      { whatsappAt: { $gte: since } },
    ],
  };
}

/** The leads everyone can work with now: after the fresh start, only new-start leads (else no limit). */
export function workingLeadsCondition() {
  const since = freshStartAt();
  return since ? freshCondition(since) : null;
}

/** For this person's lead queries: the fresh start limit, or null when they see old leads too. */
export function freshStartLimitFor(actor) {
  const since = freshStartAt();
  if (!since || actor?.permissions?.has?.(PERMISSIONS.LEAD_OLD_VIEW)) return null;
  return freshCondition(since);
}
