import mongoose from 'mongoose';
import { LEAD_BRAND_KEYS } from '#constants/leads.js';
import { DEALER_STATUSES, DEALER_TYPES, LOCATION_SOURCES, VISIT_FREQUENCIES } from '#constants/visits.js';
import { formatCode } from '#modules/system/counter.model.js';

const { ObjectId } = mongoose.Schema.Types;

/** GeoJSON point. Coordinates are [longitude, latitude] (GeoJSON order, not the usual lat/lng). */
const pointSchema = new mongoose.Schema(
  {
    type: { type: String, enum: ['Point'], default: 'Point' },
    coordinates: { type: [Number], required: true },
  },
  { _id: false },
);

/**
 * A dealer shop the field team visits: a partner, or an exclusive partner (sells only our brands).
 *
 * `assignedTo` lists the executives who visit it. `team` and `region` are copied from the first
 * of them (or from whoever added it), so scope filters work the same way as for leads:
 * own -> { assignedTo: me } (matches inside the array), team -> { team }, region -> { region }.
 */
const dealerSchema = new mongoose.Schema(
  {
    code: { type: String, required: true, unique: true, trim: true, maxlength: 40 },
    name: { type: String, required: true, trim: true, maxlength: 120 },
    type: { type: String, enum: Object.values(DEALER_TYPES), default: DEALER_TYPES.PARTNER },
    status: { type: String, enum: Object.values(DEALER_STATUSES), default: DEALER_STATUSES.ACTIVE },
    brands: { type: [{ type: String, enum: LEAD_BRAND_KEYS }], default: [] },
    // What kind of shop it is, from the brands' store lists: "MBO", "Lounge", "Studio",
    // "Distributor"… (free text; `type` above stays Partner / Exclusive). Empty when not known.
    storeKind: { type: String, trim: true, maxlength: 40, default: '' },
    // The store code each brand's store list gives this shop, so a later sync finds it again
    // even when its name is written differently.
    sheetCodes: {
      type: [
        new mongoose.Schema(
          {
            brand: { type: String, enum: LEAD_BRAND_KEYS, required: true },
            code: { type: String, trim: true, maxlength: 60, required: true },
          },
          { _id: false },
        ),
      ],
      default: [],
    },
    sheetSyncedAt: { type: Date, default: null },

    contactName: { type: String, trim: true, maxlength: 100, default: '' },
    // Business numbers of the shop (not customer data), stored as E.164.
    phone: { type: String, default: null },
    email: { type: String, trim: true, lowercase: true, maxlength: 120, default: '' },
    gstin: { type: String, trim: true, uppercase: true, maxlength: 15, default: '' },

    address: { type: String, trim: true, maxlength: 300, default: '' },
    area: { type: String, trim: true, maxlength: 80, default: '' },
    city: { type: String, trim: true, maxlength: 80, default: '' },
    state: { type: String, trim: true, maxlength: 80, default: '' },
    pincode: { type: String, trim: true, maxlength: 10, default: '' },

    location: { type: pointSchema, default: undefined },
    locationSource: { type: String, enum: Object.values(LOCATION_SOURCES), default: undefined },
    locationSetAt: { type: Date, default: null },
    locationSetBy: { type: ObjectId, ref: 'User', default: null },

    assignedTo: { type: [{ type: ObjectId, ref: 'User' }], default: [] },
    team: { type: ObjectId, ref: 'Team', default: null },
    region: { type: ObjectId, ref: 'Region', default: null },
    visitFrequency: { type: String, enum: VISIT_FREQUENCIES, default: 'weekly' },
    notes: { type: String, trim: true, maxlength: 1000, default: '' },
    // Other names this shop goes by in managers' travel plans, as "NAME|CITY" keys
    // ("SHIVA AGENCY|BENGALURU"), saved when someone picks this shop for that name.
    aliases: { type: [String], default: [] },
    photo: { type: ObjectId, ref: 'VisitPhoto', default: null },

    lastVisitAt: { type: Date, default: null },
    visitCount: { type: Number, default: 0 },
    createdBy: { type: ObjectId, ref: 'User', default: null },
  },
  { timestamps: true },
);

dealerSchema.index({ location: '2dsphere' });
dealerSchema.index({ assignedTo: 1, status: 1 });
dealerSchema.index({ team: 1, status: 1 });
dealerSchema.index({ region: 1, status: 1 });
dealerSchema.index({ name: 1 });

dealerSchema.virtual('lat').get(function lat() {
  return this.location?.coordinates?.[1] ?? null;
});
dealerSchema.virtual('lng').get(function lng() {
  return this.location?.coordinates?.[0] ?? null;
});

export const Dealer = mongoose.model('Dealer', dealerSchema);

/** { lat, lng } -> GeoJSON point, or undefined when either is missing. */
export function toPoint(lat, lng) {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return undefined;
  return { type: 'Point', coordinates: [lng, lat] };
}

/** GeoJSON point -> { lat, lng }, or null. */
export function fromPoint(point) {
  const [lng, lat] = point?.coordinates ?? [];
  return Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : null;
}

// The code counter moved to the system module; dealers still use the "dealer" sequence.
export { nextSequence } from '#modules/system/counter.model.js';

/** "D-0042" */
export const dealerCode = (number) => formatCode('D', number, 4);
