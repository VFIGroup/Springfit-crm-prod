import mongoose from 'mongoose';

export const NOBODY_AVAILABLE_OPTIONS = Object.freeze(['central_queue', 'team_queue']);

/**
 * The one settings document for automatic lead distribution (key: 'global').
 * Off by default: nothing is shared out until a Super Admin switches it on with a start date.
 */
const distributionSettingsSchema = new mongoose.Schema(
  {
    key: { type: String, default: 'global', unique: true },
    enabled: { type: Boolean, default: false },
    // Only leads that enquired on or after this moment are distributed (older leads never are).
    startFrom: { type: Date, default: null },
    // Leads arriving outside these hours wait and are shared out when the next shift starts (IST).
    officeHours: {
      enabled: { type: Boolean, default: true },
      days: { type: [Number], default: [1, 2, 3, 4, 5, 6] }, // 0 = Sunday
      start: { type: String, default: '10:00' },
      end: { type: String, default: '19:00' },
    },
    // Practice mode while switched off: the router works out who would get each new lead and shows
    // it live, without assigning anything.
    dryRun: { type: Boolean, default: false },
    // Only give leads to people who have the CRM open right now (see notification/presence.js).
    onlineOnly: { type: Boolean, default: true },
    // Skip people who already have this many open leads (null = no limit).
    maxOpenPerPerson: { type: Number, default: null },
    // When a brand's team has nobody available: leave the lead in the central queue, or put it in
    // the team's queue (visible to the team's lead).
    whenNobodyAvailable: { type: String, enum: NOBODY_AVAILABLE_OPTIONS, default: 'central_queue' },
    enabledAt: { type: Date, default: null },
    enabledBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true },
);

export const DistributionSettings = mongoose.model('DistributionSettings', distributionSettingsSchema);
