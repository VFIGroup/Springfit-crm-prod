/**
 * What the CRM knows about shopping that hasn't become an order yet (docs/whatsapp-automations.md →
 * "Shopping reminders"). Only for the stores and websites switched on in the server settings.
 *
 *   ShopifyCheckout     a checkout someone started and gave a phone number in. Comes from the store
 *                       itself (signed webhooks, or the Admin API).
 *   StorefrontVisitor   a browser of someone we already know (their checkout, or their signed-in
 *                       customer account), with the last product they looked at and their cart.
 *                       People we don't know are never stored: their events are dropped.
 *
 * Phones are kept like everywhere else (encrypted, blind index, masked). A checkout's recovery link
 * opens that person's checkout, so it is encrypted too, and its token is only kept as a hash.
 * Everything here expires by itself.
 */
import mongoose from 'mongoose';
import { LEAD_BRAND_KEYS } from '#constants/leads.js';

const DAY = 86_400_000;
export const CHECKOUT_KEEP_MS = 90 * DAY;
export const VISITOR_KEEP_MS = 60 * DAY;
/**
 * How long after a checkout began Shopify's list may say it did. Seen on Springfit's store: up to 55
 * minutes, so a checkout can look younger than the order that finished it.
 */
export const LISTED_LATE_MS = 60 * 60_000;

const person = {
  phoneEnc: { type: String, default: null },
  phoneHash: { type: String, default: null },
  phoneMasked: { type: String, default: null },
  name: { type: String, maxlength: 120, default: '' },
};

const checkoutSchema = new mongoose.Schema(
  {
    store: { type: String, required: true },
    brand: { type: String, enum: LEAD_BRAND_KEYS, required: true },
    shopifyId: { type: String, required: true }, // the Admin API's id, or "token:<hash>" from a webhook
    tokenHash: { type: String, default: null }, // only webhooks bring it: null means the list's copy only
    cartHash: { type: String, default: null }, // the cart it came from: the same in every copy, and in its order
    customerId: { type: String, default: null }, // Shopify's id of a signed-in or returning buyer
    ...person,
    byContact: { type: Boolean, default: false }, // the number is what they typed as their contact
    items: {
      type: [
        new mongoose.Schema(
          {
            productId: String,
            variantId: String,
            title: String,
            variant: String,
            quantity: Number,
            price: Number,
          },
          { _id: false },
        ),
      ],
      default: [],
    },
    total: { type: Number, default: 0 },
    currency: { type: String, default: 'INR' },
    recoveryUrlEnc: { type: String, default: null },
    startedAt: { type: Date, required: true },
    activityAt: { type: Date, required: true }, // Shopify's "updated at"
    completedAt: { type: Date, default: null },
    // When this server learnt of the last activity, and of the purchase (what the observer reads).
    seenAt: { type: Date, required: true },
    closedAt: { type: Date, default: null },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: true },
);
checkoutSchema.index({ store: 1, shopifyId: 1 }, { unique: true });
checkoutSchema.index({ brand: 1, tokenHash: 1 });
// One open checkout per cart, also when a webhook and the catch-up save it at the same moment.
checkoutSchema.index(
  { store: 1, cartHash: 1 },
  { unique: true, partialFilterExpression: { cartHash: { $type: 'string' }, completedAt: null } },
);
checkoutSchema.index({ brand: 1, seenAt: 1 });
checkoutSchema.index({ phoneHash: 1, brand: 1 });
checkoutSchema.index(
  { customerId: 1, brand: 1 },
  { partialFilterExpression: { customerId: { $type: 'string' } } },
);
checkoutSchema.index({ closedAt: 1 }, { partialFilterExpression: { closedAt: { $type: 'date' } } });
checkoutSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const ShopifyCheckout = mongoose.model('ShopifyCheckout', checkoutSchema);

const lineSchema = new mongoose.Schema(
  { productId: String, variantId: String, handle: String, quantity: Number },
  { _id: false },
);

const visitorSchema = new mongoose.Schema(
  {
    brand: { type: String, enum: LEAD_BRAND_KEYS, required: true },
    visitorHash: { type: String, required: true, unique: true }, // brand + the browser's own id
    ...person,
    identifiedBy: { type: String, enum: ['checkout', 'customer'], required: true },
    identityRef: { type: String, required: true }, // hash of the checkout or customer it was known by
    browse: {
      type: new mongoose.Schema({ line: lineSchema, at: Date }, { _id: false }),
      default: null,
    },
    cart: {
      type: new mongoose.Schema({ lines: [lineSchema], startedAt: Date, at: Date }, { _id: false }),
      default: null,
    },
    lastSeenAt: { type: Date, required: true },
    purchasedAt: { type: Date, default: null },
    eventIds: { type: [String], default: [] }, // the last few, so a repeated event counts once
    revision: { type: Number, default: 0 },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: true },
);
visitorSchema.index({ brand: 1, lastSeenAt: 1 });
visitorSchema.index({ phoneHash: 1, brand: 1 });
visitorSchema.index({ purchasedAt: 1 }, { partialFilterExpression: { purchasedAt: { $type: 'date' } } });
visitorSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const StorefrontVisitor = mongoose.model('StorefrontVisitor', visitorSchema);
