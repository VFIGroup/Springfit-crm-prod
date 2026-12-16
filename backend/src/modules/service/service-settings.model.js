import mongoose from 'mongoose';
import { SERVICE_BRAND_KEYS, SERVICE_SETTINGS_DEFAULTS, TICKET_CATEGORY_KEYS } from '#constants/service.js';

const { ObjectId, Mixed } = mongoose.Schema.Types;

/**
 * Service rules (one document), changed by Service Managers. Anything missing falls back to
 * SERVICE_SETTINGS_DEFAULTS, so a new setting needs no data change.
 *
 *  slaHours     { category: hours } time to resolve a ticket (calendar hours, paused while waiting)
 *  brandTeams   { brand: teamId } the team whose queue gets the brand's new tickets
 *  careLines    { brand: { phone, email } } shown to customers in emails (company numbers only)
 */
const serviceSettingsSchema = new mongoose.Schema(
  {
    key: { type: String, default: 'service', unique: true },
    slaHours: { type: Mixed, default: undefined },
    firstResponseHours: { type: Number, min: 1, max: 72 },
    reopenWindowDays: { type: Number, min: 1, max: 60 },
    claimTargetDays: { type: Number, min: 1, max: 90 },
    approvalReminderHours: { type: Number, min: 2, max: 168 },
    customerEmails: { type: Boolean },
    brandTeams: { type: Mixed, default: undefined },
    careLines: { type: Mixed, default: undefined },
    // Factories a ticket's product can come from.
    factories: { type: [String], default: undefined },
    updatedBy: { type: ObjectId, ref: 'User', default: null },
  },
  { timestamps: true },
);

export const ServiceSettings = mongoose.model('ServiceSettings', serviceSettingsSchema);

const pick = (object, allowed) =>
  Object.fromEntries(Object.entries(object ?? {}).filter(([key]) => allowed.includes(key)));

/** The settings with defaults filled in. */
export async function getServiceSettings() {
  const doc = await ServiceSettings.findOne({ key: 'service' }).lean();
  const d = SERVICE_SETTINGS_DEFAULTS;
  return {
    slaHours: { ...d.slaHours, ...pick(doc?.slaHours, TICKET_CATEGORY_KEYS) },
    firstResponseHours: doc?.firstResponseHours ?? d.firstResponseHours,
    reopenWindowDays: doc?.reopenWindowDays ?? d.reopenWindowDays,
    claimTargetDays: doc?.claimTargetDays ?? d.claimTargetDays,
    approvalReminderHours: doc?.approvalReminderHours ?? d.approvalReminderHours,
    customerEmails: doc?.customerEmails ?? d.customerEmails,
    brandTeams: pick(doc?.brandTeams, SERVICE_BRAND_KEYS),
    careLines: pick(doc?.careLines, SERVICE_BRAND_KEYS),
    factories: doc?.factories?.length ? doc.factories : [...d.factories],
    updatedAt: doc?.updatedAt ?? null,
  };
}

/** Saves the given settings (already validated) and returns them all. */
export async function saveServiceSettings(actor, changes) {
  const set = { updatedBy: actor.id };
  for (const [key, value] of Object.entries(changes)) {
    if (value === undefined) continue;
    if (['slaHours', 'brandTeams', 'careLines'].includes(key)) {
      // Merge per brand / category, so one change doesn't wipe the others.
      for (const [inner, innerValue] of Object.entries(value)) set[`${key}.${inner}`] = innerValue;
    } else {
      set[key] = value;
    }
  }
  await ServiceSettings.updateOne({ key: 'service' }, { $set: set }, { upsert: true });
  return getServiceSettings();
}
