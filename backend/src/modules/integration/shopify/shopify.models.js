import mongoose from 'mongoose';
import { SERVICE_BRAND_KEYS } from '#constants/service.js';

const { ObjectId } = mongoose.Schema.Types;

// ---- Webhook queue --------------------------------------------------------------------------

export const SHOPIFY_EVENT_STATUSES = Object.freeze({
  PENDING: 'pending',
  PROCESSING: 'processing',
  DONE: 'done',
  IGNORED: 'ignored',
  FAILED: 'failed',
});

/**
 * One webhook delivery from a store, waiting to be applied. The webhook only saves this and
 * answers (Shopify allows 5 seconds); shopify.worker.js applies it. The order JSON holds the
 * buyer's contact details, so it is kept encrypted (`payloadEnc`) and cleared once applied.
 * `webhookId` is Shopify's X-Shopify-Webhook-Id: a retried delivery is saved only once.
 */
const shopifyEventSchema = new mongoose.Schema(
  {
    store: { type: String, required: true },
    topic: { type: String, required: true },
    webhookId: { type: String, required: true, unique: true },
    payloadEnc: { type: String, default: null },
    status: {
      type: String,
      enum: Object.values(SHOPIFY_EVENT_STATUSES),
      default: SHOPIFY_EVENT_STATUSES.PENDING,
    },
    attempts: { type: Number, default: 0 },
    nextAttemptAt: { type: Date, default: () => new Date() },
    lockedUntil: { type: Date, default: null },
    error: { type: new mongoose.Schema({ code: String, message: String }, { _id: false }), default: null },
    order: { type: ObjectId, ref: 'Order', default: null },
    outcome: { type: String, default: null },
    processedAt: { type: Date, default: null },
    expiresAt: { type: Date, default: null },
  },
  { timestamps: true },
);

shopifyEventSchema.index({ status: 1, nextAttemptAt: 1 });
shopifyEventSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const ShopifyEvent = mongoose.model('ShopifyEvent', shopifyEventSchema);

// ---- SKU map --------------------------------------------------------------------------------

/**
 * Every item code seen in a brand's orders, and what it means: a catalog product (items become
 * warranties), "no warranty" (cushions, gift cards…), or neither yet (waiting under Products ->
 * Shopify items). `auto` marks a link the CRM made itself by SKU or name.
 */
const shopifySkuSchema = new mongoose.Schema(
  {
    brand: { type: String, enum: SERVICE_BRAND_KEYS, required: true },
    skuKey: { type: String, required: true },
    sku: { type: String, default: '' },
    title: { type: String, default: '' },
    product: { type: ObjectId, ref: 'Product', default: null },
    noWarranty: { type: Boolean, default: false },
    auto: { type: Boolean, default: false },
    orders: { type: Number, default: 0 },
    lastSeenAt: { type: Date, default: Date.now },
    updatedBy: { type: ObjectId, ref: 'User', default: null },
  },
  { timestamps: true },
);

shopifySkuSchema.index({ brand: 1, skuKey: 1 }, { unique: true });
shopifySkuSchema.index({ product: 1, noWarranty: 1, lastSeenAt: -1 });

export const ShopifySku = mongoose.model('ShopifySku', shopifySkuSchema);

// ---- Products from Shopify ----

/**
 * A store's products as Shopify lists them, with the codes (SKUs) of their sizes, refreshed with
 * each catch-up when the app may read products. Used to group item codes by product, and for the
 * product names and links of shopping reminders.
 */
const shopifyProductSchema = new mongoose.Schema(
  {
    store: { type: String, required: true },
    brand: { type: String, enum: SERVICE_BRAND_KEYS, required: true },
    shopifyId: { type: String, required: true },
    title: { type: String, default: '' },
    handle: { type: String, default: '' }, // its address on the website: /products/<handle>
    productType: { type: String, default: '' },
    status: { type: String, default: '' }, // active, draft, archived
    skuKeys: { type: [String], default: [] },
    // Each size: its code, name ("King / 6 inch"), selling price and MRP ("compare at" price).
    variants: {
      type: [
        new mongoose.Schema(
          { skuKey: String, sku: String, size: String, price: Number, mrp: Number, variantId: String },
          { _id: false },
        ),
      ],
      default: [],
    },
    seenAt: { type: Date, default: Date.now },
  },
  { timestamps: true },
);

shopifyProductSchema.index({ store: 1, shopifyId: 1 }, { unique: true });
shopifyProductSchema.index({ brand: 1 });

export const ShopifyProduct = mongoose.model('ShopifyProduct', shopifyProductSchema);

// ---- Store state ----------------------------------------------------------------------------

/**
 * Per store: when orders last came in and were last checked, and a lease so only one server
 * runs the catch-up for a store at a time (the Mac's dev server shares the database).
 */
const shopifyStoreStateSchema = new mongoose.Schema(
  {
    store: { type: String, required: true, unique: true },
    lastSyncedAt: { type: Date, default: null }, // catch-up covered changes up to here
    lastSyncRunAt: { type: Date, default: null },
    lastWebhookAt: { type: Date, default: null },
    productsSyncedAt: { type: Date, default: null }, // last read of the store's products
    lastError: {
      type: new mongoose.Schema({ code: String, message: String, at: Date }, { _id: false }),
      default: null,
    },
    // Orders the CRM refused (shopify.errors.js): tried again at each catch-up until they fit or
    // are gone from the store. Order number and field names only, no buyer details.
    failedOrders: {
      type: [
        new mongoose.Schema(
          {
            shopifyId: String,
            number: String,
            code: String,
            message: String,
            attempts: Number,
            firstAt: Date,
            lastAt: Date,
          },
          { _id: false },
        ),
      ],
      default: [],
    },
    subscriptions: { type: [String], default: [] }, // topics seen at the last check
    lockedUntil: { type: Date, default: null },
    // A store connected by an install link (its app is in another Dev Dashboard organization, so
    // the client credentials grant can't be used): the access token and the token that renews
    // it, both encrypted. Null for every other store.
    oauth: {
      type: new mongoose.Schema(
        {
          accessEnc: String,
          accessExpiresAt: Date, // null: the token doesn't expire
          refreshEnc: String,
          refreshExpiresAt: Date,
          scopes: [String],
          installedAt: Date,
        },
        { _id: false },
      ),
      default: null,
    },
    // The one-time value of an install in progress (hashed), checked when Shopify sends the
    // browser back.
    installState: { type: String, default: null },
    installStateExpiresAt: { type: Date, default: null },
  },
  { timestamps: true },
);

export const ShopifyStoreState = mongoose.model('ShopifyStoreState', shopifyStoreStateSchema);
