import mongoose from 'mongoose';
import { MAX_WARRANTY_MONTHS, PRODUCT_CATEGORY_KEYS, SERVICE_BRAND_KEYS } from '#constants/service.js';

/**
 * What we sell, with its warranty term. Products copied from a brand's Shopify store
 * (`source: 'shopify'`, `shopifyKey`: the product's name key) start without a term
 * (`warrantyMonths: null`): their orders wait until someone sets it. A warranty copies the term when it is registered
 * (Warranty.productSnapshot), so changing a product later never changes existing warranties.
 *
 * `fullCoverMonths`: the months in which a defect gets a free replacement. After that, and
 * until `warrantyMonths`, a replacement is pro-rata. Defaults to the whole term.
 */
// One size of a product as the brand's online store sells it (a Shopify variant).
const productSizeSchema = new mongoose.Schema(
  {
    sku: { type: String, default: '' },
    skuKey: { type: String, default: '' }, // lower case, for matching order items
    size: { type: String, default: '' }, // "King / 6 inch"
    mrp: { type: Number, default: null }, // Shopify's "compare at" price
    price: { type: Number, default: null }, // selling price
  },
  { _id: false },
);

const productSchema = new mongoose.Schema(
  {
    brand: { type: String, enum: SERVICE_BRAND_KEYS, required: true },
    code: { type: String, trim: true, maxlength: 40, default: '' }, // SKU, as the brand writes it
    codeKey: { type: String, default: null }, // lower case, for matching; null when there's no code
    name: { type: String, required: true, trim: true, maxlength: 120 },
    category: { type: String, enum: PRODUCT_CATEGORY_KEYS, default: 'mattress' },
    size: { type: String, trim: true, maxlength: 40, default: '' },
    warrantyMonths: { type: Number, default: null, min: 1, max: MAX_WARRANTY_MONTHS },
    fullCoverMonths: { type: Number, default: null, min: 1, max: MAX_WARRANTY_MONTHS },
    mrp: { type: Number, min: 0, default: null },
    active: { type: Boolean, default: true },
    // Other names this product goes by in imported files (lower case), saved when someone maps
    // a name to it, so the next file with that name matches by itself.
    aliases: { type: [String], default: [] },
    source: { type: String, enum: ['manual', 'shopify'], default: 'manual' },
    shopifyKey: { type: String, default: null }, // the Shopify product's name key (shopify.groups.js)
    shopifyStatus: { type: String, default: null }, // active, draft or archived in the store
    sizes: { type: [productSizeSchema], default: [] }, // from the store; replaced at each refresh
  },
  { timestamps: true },
);

productSchema.index(
  { brand: 1, codeKey: 1 },
  { unique: true, partialFilterExpression: { codeKey: { $type: 'string' } } },
);
productSchema.index({ brand: 1, name: 1 });
productSchema.index(
  { brand: 1, shopifyKey: 1 },
  { unique: true, partialFilterExpression: { shopifyKey: { $type: 'string' } } },
);
productSchema.index({ aliases: 1 });

export const Product = mongoose.model('Product', productSchema);
