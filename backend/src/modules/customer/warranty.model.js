import mongoose from 'mongoose';
import {
  PRODUCT_CATEGORY_KEYS,
  SERVICE_BRAND_KEYS,
  VOID_REASON_KEYS,
  WARRANTY_CHANNEL_KEYS,
  WARRANTY_STATUSES,
} from '#constants/service.js';

const { ObjectId } = mongoose.Schema.Types;

/**
 * One product a customer bought, and its cover. Days are IST "YYYY-MM-DD" strings; `endDay` is
 * the last day covered (utils/days.js termEndDay). "Expired" and "Expiring soon" are worked out
 * from endDay when read (warranty.service.js warrantyState), never stored.
 *
 * Serial numbers are unique per brand while the warranty counts (serialKey). Cancelling a
 * warranty entered by mistake clears serialKey, so the serial can be used again; a void
 * warranty keeps it, so the same product can't be registered again after misuse.
 */
const snapshotSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 120 },
    code: { type: String, default: '' },
    category: { type: String, enum: PRODUCT_CATEGORY_KEYS, default: 'other' },
    size: { type: String, default: '' },
    warrantyMonths: { type: Number, required: true },
    fullCoverMonths: { type: Number, required: true },
    mrp: { type: Number, default: null },
  },
  { _id: false },
);

const warrantySchema = new mongoose.Schema(
  {
    code: { type: String, required: true, unique: true },
    customer: { type: ObjectId, ref: 'Customer', required: true },
    brand: { type: String, enum: SERVICE_BRAND_KEYS, required: true },
    product: { type: ObjectId, ref: 'Product', default: null },
    productSnapshot: { type: snapshotSchema, required: true },

    serialNo: { type: String, trim: true, maxlength: 60, default: '' },
    serialKey: { type: String, default: null },
    invoiceNo: { type: String, trim: true, maxlength: 60, default: '' },
    purchaseDay: { type: String, required: true },
    startDay: { type: String, required: true },
    endDay: { type: String, required: true },
    fullCoverEndDay: { type: String, required: true },

    dealer: { type: ObjectId, ref: 'Dealer', default: null },
    purchasedFrom: { type: String, trim: true, maxlength: 120, default: '' },
    price: { type: Number, min: 0, default: null },
    invoiceFile: { type: ObjectId, ref: 'ServiceFile', default: null },

    status: { type: String, enum: Object.values(WARRANTY_STATUSES), default: WARRANTY_STATUSES.ACTIVE },
    statusNote: { type: String, trim: true, maxlength: 500, default: '' },
    statusAt: { type: Date, default: null },
    statusBy: { type: ObjectId, ref: 'User', default: null },
    voidReasons: { type: [{ type: String, enum: VOID_REASON_KEYS }], default: [] },
    replaces: { type: ObjectId, ref: 'Warranty', default: null },
    replacedBy: { type: ObjectId, ref: 'Warranty', default: null },
    // An open claim on this warranty: while it is set, the warranty can't be edited.
    openClaim: { type: ObjectId, ref: 'WarrantyClaim', default: null },

    registeredVia: { type: String, enum: WARRANTY_CHANNEL_KEYS, default: 'manual' },
    // Same purchase imported twice is recognised by this key (customer, brand, product, day, invoice).
    importKey: { type: String, default: null },
    importBatch: { type: ObjectId, ref: 'CustomerImport', default: null },
    notes: { type: String, trim: true, maxlength: 1000, default: '' },
    createdBy: { type: ObjectId, ref: 'User', default: null },
  },
  { timestamps: true },
);

warrantySchema.index(
  { brand: 1, serialKey: 1 },
  { unique: true, partialFilterExpression: { serialKey: { $type: 'string' } } },
);
warrantySchema.index(
  { importKey: 1 },
  { unique: true, partialFilterExpression: { importKey: { $type: 'string' } } },
);
warrantySchema.index({ customer: 1, purchaseDay: -1 });
warrantySchema.index({ status: 1, endDay: 1 });
warrantySchema.index({ brand: 1, createdAt: -1 });
warrantySchema.index({ product: 1 });
warrantySchema.index({ dealer: 1 });
warrantySchema.index({ createdAt: -1 });

export const Warranty = mongoose.model('Warranty', warrantySchema);

/** "ab-12 34/x" -> "AB1234X": how serials are compared. */
export const serialKeyFor = (serial) =>
  String(serial ?? '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '') || null;
