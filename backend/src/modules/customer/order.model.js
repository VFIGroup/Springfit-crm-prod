import mongoose from 'mongoose';
import { ORDER_FLAG_KEYS, ORDER_ITEM_STATE_KEYS, SERVICE_BRAND_KEYS } from '#constants/service.js';

const { ObjectId } = mongoose.Schema.Types;

/**
 * An online store order (Shopify), kept so a customer's purchases show on their page and each
 * item can become a warranty. Written only by integration/shopify/shopify.orders.js.
 *
 * It holds no contact details: the buyer's phone, email and address go (encrypted) on the
 * Customer. `customer` is null while the order has no usable phone number (flag `no_phone`).
 * `buyer` only tells which of the customer's numbers is the buyer's, for messages (order-phone.js).
 */
const itemSchema = new mongoose.Schema(
  {
    lineId: { type: String, required: true },
    sku: { type: String, trim: true, maxlength: 80, default: '' },
    // How the item is matched to the SKU map (shopify-sku.model.js): the SKU, or "t:<title>".
    skuKey: { type: String, required: true },
    title: { type: String, trim: true, maxlength: 250, default: '' },
    variant: { type: String, trim: true, maxlength: 120, default: '' },
    quantity: { type: Number, min: 0, default: 1 },
    unitPrice: { type: Number, min: 0, default: null },
    product: { type: ObjectId, ref: 'Product', default: null },
    state: { type: String, enum: ORDER_ITEM_STATE_KEYS, default: 'pending' },
    warranties: { type: [{ type: ObjectId, ref: 'Warranty' }], default: [] },
  },
  { _id: false },
);

const orderSchema = new mongoose.Schema(
  {
    store: { type: String, required: true }, // "my-store.myshopify.com"
    brand: { type: String, enum: SERVICE_BRAND_KEYS, required: true },
    shopifyId: { type: String, required: true },
    number: { type: String, required: true }, // "#1234", as the store shows it
    customer: { type: ObjectId, ref: 'Customer', default: null },
    // Who bought (integration/shopify/shopify.buyer.js). Missing on orders last changed before this was kept.
    buyer: {
      phoneHash: { type: String, default: null }, // keyed hash of the buyer's own number
      named: { type: Boolean, default: false }, // the customer's name is the buyer's
      issue: { type: String, default: null }, // why nobody can be messaged
    },
    placedAt: { type: Date, required: true },
    placedDay: { type: String, required: true }, // IST "YYYY-MM-DD"
    // Shopify's updated_at of the version saved here: older deliveries are ignored.
    shopifyUpdatedAt: { type: Date, required: true },
    financialStatus: { type: String, default: 'pending' },
    fulfillmentStatus: { type: String, default: 'unfulfilled' },
    cancelledAt: { type: Date, default: null },
    // When its last parcel was delivered, for the stores in SHOPIFY_DELIVERY_STORES (shopify.deliveries.js).
    deliveredAt: { type: Date, default: null },
    total: { type: Number, min: 0, default: 0 },
    currency: { type: String, default: 'INR' },
    items: { type: [itemSchema], default: [] },
    flags: { type: [{ type: String, enum: ORDER_FLAG_KEYS }], default: [] },
    // Saved, but its items and warranties are not brought in line yet. Still true later means that
    // step failed: the next time the same order arrives, it is done again.
    reconcilePending: { type: Boolean, default: false },
  },
  { timestamps: true },
);

orderSchema.index({ store: 1, shopifyId: 1 }, { unique: true });
orderSchema.index({ customer: 1, placedAt: -1 });
orderSchema.index({ brand: 1, 'items.skuKey': 1, 'items.state': 1 });
orderSchema.index({ flags: 1, placedAt: -1 });
orderSchema.index({ placedAt: -1 });
// WhatsApp → Audience sync: orders changed since the last sync (purchase counts and totals).
orderSchema.index({ updatedAt: 1, _id: 1 });

export const Order = mongoose.model('Order', orderSchema);
