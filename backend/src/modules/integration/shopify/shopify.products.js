/**
 * Each store's products from Shopify (needs `read_products`), used to group item codes by the
 * product they really are (Products -> Shopify items -> By product):
 *
 *   1. A code whose SKU is one of a Shopify product's variants belongs to that product.
 *   2. A code without one (a custom size typed by hand, or an old code) joins a product when its
 *      name, without the size, is that product's name: the same words, allowing a typo
 *      ("Orginal"), a short form ("Ortho" for "Orthopedic") or missing words that fit only one
 *      product ("Advance Protector" -> "Advanced Mattress Protector").
 *   3. Anything less certain keeps its own row: a wrong guess would give a wrong warranty.
 *
 * Products are grouped by name, so a draft and a live copy of the same product make one row.
 * A store without `read_products` keeps the name-only grouping (shopify.groups.js).
 *
 * Each such product is also a catalog product (Products -> Catalog, `source: 'shopify'`), made
 * without a warranty term; its codes are linked to it, and its orders get their warranties once
 * someone sets the term. Gift cards are left out (they wait for "No warranty").
 */
import { logger } from '#config/logger.js';
import { Product } from '#modules/customer/product.model.js';
import { escapeRegex } from '#utils/string.js';
import { shopifyGraphql } from './shopify.client.js';
import { categoryOf, groupKeyOf, productNameOf } from './shopify.groups.js';
import { ShopifyProduct, ShopifySku, ShopifyStoreState } from './shopify.models.js';
import { applyResolvedSoon, skuKeyFor } from './shopify.orders.js';

const PRODUCTS = `query($after: String) { products(first: 100, after: $after) {
  pageInfo { hasNextPage endCursor } nodes { id title productType status } } }`;
const VARIANTS = `query($after: String) { productVariants(first: 250, after: $after) {
  pageInfo { hasNextPage endCursor } nodes { sku product { id } } } }`;

async function readAll(store, query, field) {
  const nodes = [];
  let after = null;
  do {
    const data = await shopifyGraphql(store, query, { after });
    nodes.push(...data[field].nodes);
    after = data[field].pageInfo.hasNextPage ? data[field].pageInfo.endCursor : null;
  } while (after);
  return nodes;
}

/**
 * Saves the store's current products and their variant codes. Returns the count, or
 * `{ skipped: true }` when the app may not read products (no `read_products`).
 */
export async function syncProducts(store) {
  let products;
  let variants;
  try {
    products = await readAll(store, PRODUCTS, 'products');
    variants = await readAll(store, VARIANTS, 'productVariants');
  } catch (error) {
    if (error.code === 'ACCESS_DENIED') return { skipped: true };
    throw error;
  }
  const skuKeys = new Map();
  for (const variant of variants) {
    if (!variant.sku || !variant.product) continue;
    const list = skuKeys.get(variant.product.id) ?? [];
    list.push(skuKeyFor({ sku: variant.sku }));
    skuKeys.set(variant.product.id, list);
  }
  const now = new Date();
  for (const product of products) {
    await ShopifyProduct.updateOne(
      { store: store.domain, shopifyId: product.id },
      {
        $set: {
          brand: store.brand,
          title: product.title,
          productType: product.productType ?? '',
          status: String(product.status ?? '').toLowerCase(),
          skuKeys: [...new Set(skuKeys.get(product.id) ?? [])],
          seenAt: now,
        },
      },
      { upsert: true },
    );
  }
  // Products deleted in Shopify since the last full read.
  await ShopifyProduct.deleteMany({ store: store.domain, seenAt: { $lt: now } });
  await ShopifyStoreState.updateOne(
    { store: store.domain },
    { $set: { productsSyncedAt: now } },
    { upsert: true },
  );
  forgetCatalogIndex();
  const catalog = await syncCatalog(store.brand);
  return { products: products.length, variants: variants.length, ...catalog };
}

/**
 * Makes a catalog product for each of the brand's Shopify products (one per name), and links the
 * brand's waiting codes to them. A product already in the catalog under the same name is used
 * (and remembered) instead of a new one. Names and terms set by staff are never overwritten.
 */
export async function syncCatalog(brand) {
  const index = await loadProductIndex([brand]);
  const rows = [...(index.rows.get(brand)?.values() ?? [])].filter((row) => !row.giftCard);
  let added = 0;
  for (const row of rows) {
    if (await Product.exists({ brand, shopifyKey: row.key })) continue;
    const sameName = await Product.findOneAndUpdate(
      { brand, shopifyKey: null, name: new RegExp(`^${escapeRegex(row.name)}$`, 'i') },
      { $set: { shopifyKey: row.key } },
    );
    if (sameName) continue;
    try {
      await Product.create({
        brand,
        name: row.name,
        category: row.category,
        source: 'shopify',
        shopifyKey: row.key,
        warrantyMonths: null,
        fullCoverMonths: null,
      });
      added += 1;
    } catch (error) {
      if (error?.code !== 11000) throw error; // another run made it first
    }
  }
  const linked = await linkShopifyCodes(brand, index);
  if (added || linked)
    logger.info(`Shopify ${brand}: ${added} product(s) added to the catalog, ${linked} code(s) linked`);
  if (linked) applyResolvedSoon();
  return { added, linked };
}

/** Links the brand's waiting codes that belong to a Shopify product to its catalog product. */
async function linkShopifyCodes(brand, index) {
  const products = new Map(
    (
      await Product.find({ brand, shopifyKey: { $ne: null } })
        .select('_id shopifyKey')
        .lean()
    ).map((product) => [product.shopifyKey, product._id]),
  );
  const waiting = await ShopifySku.find({ brand, product: null, noWarranty: false })
    .select('_id brand sku skuKey title')
    .lean();
  let linked = 0;
  for (const entry of waiting) {
    const row = rowOf(index, entry);
    const productId = row.shopify && !row.giftCard ? products.get(row.key) : null;
    if (!productId) continue;
    const done = await ShopifySku.updateOne(
      { _id: entry._id, product: null, noWarranty: false },
      { $set: { product: productId, auto: true } },
    );
    linked += done.modifiedCount;
  }
  return linked;
}

let catalogIndex = { at: 0, index: null, products: null };
const forgetCatalogIndex = () => {
  catalogIndex = { at: 0, index: null, products: null };
};

/**
 * The catalog product a new code belongs to through its Shopify product (used when an order
 * brings a code not seen before), or null. The index is kept for five minutes.
 */
export async function catalogProductFor(entry) {
  if (!catalogIndex.index || Date.now() - catalogIndex.at > 5 * 60 * 1000) {
    const [index, products] = await Promise.all([
      loadProductIndex(),
      Product.find({ shopifyKey: { $ne: null } }).lean(),
    ]);
    catalogIndex = {
      at: Date.now(),
      index,
      products: new Map(products.map((product) => [`${product.brand}|${product.shopifyKey}`, product])),
    };
  }
  const row = rowOf(catalogIndex.index, entry);
  if (!row.shopify || row.giftCard) return null;
  return catalogIndex.products.get(`${entry.brand}|${row.key}`) ?? null;
}

/** Refreshes products for every connected store; a store without the permission is skipped. */
export async function syncAllProducts(stores) {
  for (const store of stores) {
    const state = await ShopifyStoreState.findOne({ store: store.domain }).select('lastSyncedAt').lean();
    if (!state?.lastSyncedAt) continue;
    try {
      await syncProducts(store);
    } catch (error) {
      logger.warn(
        { store: store.domain, code: error.code },
        `Shopify products not refreshed: ${String(error.message).slice(0, 200)}`,
      );
    }
  }
}

// ---- Matching names to products ----

/** Damerau-style distance, stopping early above 1 (only "one typo" matters here). */
function withinOneEdit(a, b) {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i += 1;
  if (i === a.length || i === b.length) return true; // one extra letter at the end
  const swapped = a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2);
  return (
    swapped ||
    a.slice(i + 1) === b.slice(i + 1) || // one letter changed
    a.slice(i + 1) === b.slice(i) || // a has one extra letter
    a.slice(i) === b.slice(i + 1) // b has one extra letter
  );
}

/** "ortho" and "orthopedic", "orginal" and "original" are the same word here. */
export function sameWord(a, b) {
  if (a === b) return true;
  if (a.length >= 5 && b.length >= 5 && withinOneEdit(a, b)) return true;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  return short.length >= 5 && long.startsWith(short);
}

/** Every word of `words` has its own match among `target` (so no word counts twice). */
function covers(target, words) {
  const free = [...target];
  for (const word of words) {
    const at = free.findIndex((candidate) => sameWord(candidate, word));
    if (at === -1) return false;
    free.splice(at, 1);
  }
  return true;
}

/**
 * Everything needed to put a code in its product's row, for the brands whose products are known.
 * `rows` maps a brand to its products by name key; `bySku` maps "brand|skuKey" to a name key.
 */
export async function loadProductIndex(brands) {
  const filter = brands ? { brand: { $in: brands } } : {};
  return buildProductIndex(
    await ShopifyProduct.find(filter).select('brand title productType status skuKeys').lean(),
  );
}

/** The index from a list of products (`brand, title, productType, status, skuKeys`). */
export function buildProductIndex(products) {
  const rows = new Map();
  const bySku = new Map();
  for (const product of products) {
    const key = groupKeyOf(product.title);
    if (!key) continue;
    const brandRows = rows.get(product.brand) ?? new Map();
    rows.set(product.brand, brandRows);
    const row = brandRows.get(key);
    // A live product names the row over a draft copy.
    if (!row || (row.status !== 'active' && product.status === 'active')) {
      brandRows.set(key, {
        key,
        name: productNameOf(product.title) || product.title,
        category: categoryOf(`${product.productType} ${product.title}`),
        giftCard: /gift\s*card/i.test(`${product.productType} ${product.title}`),
        status: product.status,
        words: key.split(' '),
      });
    }
    for (const skuKey of product.skuKeys) bySku.set(`${product.brand}|${skuKey}`, key);
  }
  return { rows, bySku, cache: new Map() };
}

/** The product row a name belongs to, or null when no single product fits for sure. */
function productForName(index, brand, nameKey) {
  const brandRows = index.rows.get(brand);
  if (!brandRows || !nameKey) return null;
  const cacheKey = `${brand}|${nameKey}`;
  if (index.cache.has(cacheKey)) return index.cache.get(cacheKey);
  const words = nameKey.split(' ');
  let found = brandRows.get(nameKey) ?? null;
  if (!found) {
    const all = [...brandRows.values()];
    const same = all.filter((row) => row.words.length === words.length && covers(row.words, words));
    const wider = words.length >= 2 ? all.filter((row) => covers(row.words, words)) : [];
    if (same.length === 1) found = same[0];
    else if (same.length === 0 && wider.length === 1) found = wider[0];
  }
  index.cache.set(cacheKey, found);
  return found;
}

/**
 * The row of an item code: `{ key, name, category, shopify }`. `shopify` says the row is a
 * Shopify product; `byName` that this code joined it by its name rather than by its SKU.
 */
export function rowOf(index, entry) {
  const nameKey = groupKeyOf(entry.title);
  const brandRows = index?.rows.get(entry.brand);
  if (brandRows) {
    const skuRow = brandRows.get(index.bySku.get(`${entry.brand}|${entry.skuKey}`));
    if (skuRow) return { ...skuRow, shopify: true, byName: false };
    const named = productForName(index, entry.brand, nameKey);
    if (named) return { ...named, shopify: true, byName: true };
  }
  const key = nameKey || `code:${entry.sku || entry.skuKey}`;
  const name = productNameOf(entry.title) || entry.sku;
  return { key, name, category: categoryOf(name), shopify: false, byName: true };
}
