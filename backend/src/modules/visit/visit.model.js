import mongoose from 'mongoose';
import {
  INSPECTION_OUTCOME_KEYS,
  LOCATION_KEEP_DAYS,
  VISIT_KINDS,
  VISIT_PURPOSE_KEYS,
  VISIT_SOURCES,
  VISIT_STATUSES,
} from '#constants/visits.js';

const { ObjectId } = mongoose.Schema.Types;

const fixSchema = {
  at: { type: Date, default: null }, // server time
  deviceAt: { type: Date, default: null }, // the phone's clock, kept for comparison
  lat: { type: Number, default: null },
  lng: { type: Number, default: null },
  accuracyM: { type: Number, default: null },
};

/**
 * A store that isn't one of our dealers (yet), written as it was in a travel plan: the executive
 * goes there to pitch it. `key` is "NAME|CITY" (see travel-plan.parse.js) for spotting repeats.
 */
const storeSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 120 },
    city: { type: String, trim: true, maxlength: 80, default: '' },
    state: { type: String, trim: true, maxlength: 80, default: '' },
    key: { type: String, trim: true, maxlength: 300, default: '' },
  },
  { _id: false },
);

/**
 * One visit to one shop on one day. The shop is a dealer, or a store that isn't a dealer yet.
 * A ticket visit (`kind: 'ticket'`) goes to a customer's home instead, to check a ticket's issue:
 * the service team sends it from the ticket, and the executive reports in `inspection`.
 * planned -> in_progress (checked in with photo + GPS) -> completed (checked out).
 * A planned visit becomes "missed" after its day; one left open is closed at midnight.
 * `assignedTo`, `team` and `region` work like on leads, so the same scope filters apply.
 */
const visitSchema = new mongoose.Schema(
  {
    kind: { type: String, enum: Object.values(VISIT_KINDS), default: VISIT_KINDS.SHOP },
    ticket: { type: ObjectId, ref: 'Ticket', default: null }, // ticket visits only
    customer: { type: ObjectId, ref: 'Customer', default: null }, // ticket visits only
    assignedTo: { type: ObjectId, ref: 'User', required: true },
    team: { type: ObjectId, ref: 'Team', default: null },
    region: { type: ObjectId, ref: 'Region', default: null },
    dealer: { type: ObjectId, ref: 'Dealer', default: null },
    store: { type: storeSchema, default: null }, // only when `dealer` is null
    // IST calendar day, "2026-12-14". A string, so it never shifts with time zones.
    plannedDate: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ },
    source: { type: String, enum: Object.values(VISIT_SOURCES), default: VISIT_SOURCES.MANUAL },
    plan: { type: ObjectId, ref: 'BeatPlan', default: null },
    travelPlan: { type: ObjectId, ref: 'TravelPlan', default: null }, // the upload that made it
    order: { type: Number, default: 0 }, // position in the day's beat plan (or travel plan)
    purpose: { type: String, enum: VISIT_PURPOSE_KEYS, default: 'routine' },
    note: { type: String, trim: true, maxlength: 500, default: '' }, // instructions from whoever scheduled it
    status: { type: String, enum: Object.values(VISIT_STATUSES), default: VISIT_STATUSES.PLANNED },

    checkIn: {
      ...fixSchema,
      distanceM: { type: Number, default: null }, // from the shop's saved location
      far: { type: Boolean, default: false }, // further than the allowed radius
      photo: { type: ObjectId, ref: 'VisitPhoto', default: null },
      // The shop had no saved location, so this check-in set it.
      setShopLocation: { type: Boolean, default: false },
    },
    checkOut: {
      ...fixSchema,
      auto: { type: Boolean, default: false }, // closed at midnight, not by the executive
    },
    feedback: {
      said: { type: String, trim: true, maxlength: 1000, default: '' },
      needs: { type: String, trim: true, maxlength: 1000, default: '' },
      support: { type: String, trim: true, maxlength: 1000, default: '' },
      suggestions: { type: String, trim: true, maxlength: 1000, default: '' },
      updatedAt: { type: Date, default: null },
    },

    // Ticket visits: what the executive found (photos are ServiceFiles attached to the ticket).
    inspection: {
      outcome: { type: String, enum: [...INSPECTION_OUTCOME_KEYS, null], default: null },
      findings: { type: String, trim: true, maxlength: 2000, default: '' },
      files: [{ type: ObjectId, ref: 'ServiceFile' }],
      updatedAt: { type: Date, default: null },
      reportedAt: { type: Date, default: null },
    },

    cancelledReason: { type: String, trim: true, maxlength: 300, default: '' },
    cancelledBy: { type: ObjectId, ref: 'User', default: null },
    cancelledAt: { type: Date, default: null },
    createdBy: { type: ObjectId, ref: 'User', default: null },
  },
  { timestamps: true },
);

visitSchema.pre('validate', function requireShop() {
  if (this.kind === VISIT_KINDS.TICKET) {
    if (!this.ticket || !this.customer) this.invalidate('ticket', 'A ticket visit needs its ticket');
  } else if (!this.dealer && !this.store?.name) this.invalidate('dealer', 'A visit needs a shop');
});

visitSchema.index({ assignedTo: 1, plannedDate: 1, order: 1 });
visitSchema.index({ plannedDate: 1, status: 1 });
visitSchema.index({ team: 1, plannedDate: 1 });
visitSchema.index({ region: 1, plannedDate: 1 });
visitSchema.index({ dealer: 1, plannedDate: -1 });
// Activity logs: check-ins, newest first.
visitSchema.index({ 'checkIn.at': -1 });
visitSchema.index({ assignedTo: 1, 'checkIn.at': -1 });
visitSchema.index({ ticket: 1, status: 1 }, { partialFilterExpression: { ticket: { $type: 'objectId' } } });
visitSchema.index(
  { travelPlan: 1, status: 1 },
  { partialFilterExpression: { travelPlan: { $type: 'objectId' } } },
);
// A beat plan creates each (shop, day) visit once, however often generation runs.
visitSchema.index(
  { plan: 1, dealer: 1, plannedDate: 1 },
  { unique: true, partialFilterExpression: { source: VISIT_SOURCES.PLAN }, name: 'one_plan_visit_per_day' },
);

export const Visit = mongoose.model('Visit', visitSchema);

/**
 * One executive's working day: Start day -> End day, with the GPS trail in between.
 * Location is only recorded while a day is running.
 */
const workDaySchema = new mongoose.Schema(
  {
    user: { type: ObjectId, ref: 'User', required: true },
    team: { type: ObjectId, ref: 'Team', default: null },
    region: { type: ObjectId, ref: 'Region', default: null },
    day: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ },
    start: fixSchema,
    end: { ...fixSchema, auto: { type: Boolean, default: false } },
    // Kilometres along the GPS trail (rough: phones only report while the app is open).
    distanceKm: { type: Number, default: 0 },
    lastPing: {
      at: { type: Date, default: null },
      lat: { type: Number, default: null },
      lng: { type: Number, default: null },
      accuracyM: { type: Number, default: null },
    },
  },
  { timestamps: true },
);

workDaySchema.index({ user: 1, day: 1 }, { unique: true });
workDaySchema.index({ day: 1, team: 1 });
workDaySchema.index({ day: 1, region: 1 });

export const WorkDay = mongoose.model('WorkDay', workDaySchema);

/** A GPS point during a working day. Deleted automatically after LOCATION_KEEP_DAYS. */
const locationPingSchema = new mongoose.Schema({
  user: { type: ObjectId, ref: 'User', required: true },
  workDay: { type: ObjectId, ref: 'WorkDay', required: true },
  at: { type: Date, required: true },
  lat: { type: Number, required: true },
  lng: { type: Number, required: true },
  accuracyM: { type: Number, default: null },
});

locationPingSchema.index({ workDay: 1, at: 1 });
locationPingSchema.index({ at: 1 }, { expireAfterSeconds: LOCATION_KEEP_DAYS * 24 * 60 * 60 });

export const LocationPing = mongoose.model('LocationPing', locationPingSchema);

/**
 * A photo taken in the app (check-in at a shop, or of a new shop). The JPEG itself is a file in
 * the upload folder; this records who may see it.
 */
const visitPhotoSchema = new mongoose.Schema(
  {
    uploadedBy: { type: ObjectId, ref: 'User', required: true },
    assignedTo: { type: ObjectId, ref: 'User', required: true },
    team: { type: ObjectId, ref: 'Team', default: null },
    region: { type: ObjectId, ref: 'Region', default: null },
    file: { type: String, required: true }, // path inside the upload folder
    bytes: { type: Number, required: true },
    mime: { type: String, default: 'image/jpeg' },
    // What it ended up attached to (empty until used).
    visit: { type: ObjectId, ref: 'Visit', default: null },
    dealer: { type: ObjectId, ref: 'Dealer', default: null },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);

visitPhotoSchema.index({ uploadedBy: 1, createdAt: -1 });

export const VisitPhoto = mongoose.model('VisitPhoto', visitPhotoSchema);
