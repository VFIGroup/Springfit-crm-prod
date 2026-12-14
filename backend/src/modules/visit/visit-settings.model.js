import mongoose from 'mongoose';
import { VISIT_SETTINGS_DEFAULTS } from '#constants/visits.js';

/** Field visit rules (one document), changed by Super Admins on the Visits page. */
const visitSettingsSchema = new mongoose.Schema(
  {
    key: { type: String, default: 'visits', unique: true },
    checkInRadiusM: { type: Number, min: 25, max: 5000, default: VISIT_SETTINGS_DEFAULTS.checkInRadiusM },
    shortVisitMinutes: { type: Number, min: 1, max: 120, default: VISIT_SETTINGS_DEFAULTS.shortVisitMinutes },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true },
);

export const VisitSettings = mongoose.model('VisitSettings', visitSettingsSchema);

export async function getVisitSettings() {
  const doc = await VisitSettings.findOne({ key: 'visits' }).lean();
  return {
    checkInRadiusM: doc?.checkInRadiusM ?? VISIT_SETTINGS_DEFAULTS.checkInRadiusM,
    shortVisitMinutes: doc?.shortVisitMinutes ?? VISIT_SETTINGS_DEFAULTS.shortVisitMinutes,
  };
}

export async function saveVisitSettings(actor, changes) {
  await VisitSettings.updateOne(
    { key: 'visits' },
    { $set: { ...changes, updatedBy: actor.id } },
    { upsert: true },
  );
  return getVisitSettings();
}
