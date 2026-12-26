/**
 * Shopify for staff: the item codes waiting for a product (Products -> Shopify items), orders that
 * came without a usable phone, and each store's status for Admin -> Integrations.
 */
import { config } from '#config/env.js';
import { Customer } from '#modules/customer/customer.model.js';
import { toOrderDTO } from '#modules/customer/order.service.js';
import { Order } from '#modules/customer/order.model.js';
import { Product } from '#modules/customer/product.model.js';
import { createProduct } from '#modules/customer/product.service.js';
import { ApiError } from '#utils/api-error.js';
import { escapeRegex } from '#utils/string.js';
import { ShopifyEvent, ShopifySku, ShopifyStoreState, SHOPIFY_EVENT_STATUSES } from './shopify.models.js';
import { applyResolvedSoon, ordersWaitingToApply, reapplySku, reconcileOrder } from './shopify.orders.js';
import { categoryOf } from './shopify.groups.js';
import { loadProductIndex, rowOf } from './shopify.products.js';

const STATE_FILTERS = {
  waiting: { product: null, noWarranty: false },
  linked: { product: { $ne: null } },
  no_warranty: { noWarranty: true },
};

function toSkuDTO(entry, product) {
  return {
    id: String(entry._id),
    brand: entry.brand,
    sku: entry.sku,
    title: entry.title,
    orders: entry.orders,
    lastSeenAt: entry.lastSeenAt,
    noWarranty: entry.noWarranty,
    auto: entry.auto,
    product: product
      ? {
          id: String(product._id),
          name: product.name,
          size: product.size ?? '',
          warrantyMonths: product.warrantyMonths,
        }
      : null,
  };
}

export async function listSkus(_actor, { state = 'waiting', brand, q }) {
  const filter = { ...STATE_FILTERS[state] };
  if (brand) filter.brand = brand;
  if (q) {
    const pattern = new RegExp(escapeRegex(q), 'i');
    filter.$or = [{ sku: pattern }, { title: pattern }];
  }
  const [entries, counts] = await Promise.all([
    ShopifySku.find(filter).sort({ orders: -1, lastSeenAt: -1 }).limit(500).lean(),
    Promise.all(
      Object.entries(STATE_FILTERS).map(async ([key, where]) => [
        key,
        await ShopifySku.countDocuments(where),
      ]),
    ),
  ]);
  const products = new Map(
    (await Product.find({ _id: { $in: entries.map((entry) => entry.product).filter(Boolean) } }).lean()).map(
      (product) => [String(product._id), product],
    ),
  );
  return {
    skus: entries.map((entry) => toSkuDTO(entry, entry.product ? products.get(String(entry.product)) : null)),
    counts: Object.fromEntries(counts),
  };
}

let waitingCache = { at: 0, count: 0 };

/** Catalog products still without a warranty term (Shopify products nobody has set yet). */
const productsWithoutTerm = () => Product.find({ warrantyMonths: null }).distinct('_id');

/**
 * How many products (all sizes together) wait for a warranty decision: the menu badge. Counted
 * from the codes, at most once a minute, as every signed-in page asks for it.
 */
export async function waitingProductCount() {
  if (Date.now() - waitingCache.at < 60 * 1000) return waitingCache.count;
  const noTerm = await productsWithoutTerm();
  const [entries, index] = await Promise.all([
    ShopifySku.find({ noWarranty: false, $or: [{ product: null }, { product: { $in: noTerm } }] })
      .select('brand sku skuKey title')
      .lean(),
    loadProductIndex(),
  ]);
  const count = new Set(entries.map((entry) => `${entry.brand}|${rowOf(index, entry).key}`)).size;
  waitingCache = { at: Date.now(), count };
  return count;
}
export const forgetWaitingCount = () => {
  waitingCache = { at: 0, count: 0 };
};

async function findSku(id) {
  const entry = await ShopifySku.findById(id);
  if (!entry) throw ApiError.notFound('Item code not found');
  return entry;
}

async function saveAndReapply(entry, actor) {
  forgetWaitingCount();
  entry.updatedBy = actor.id;
  await entry.save();
  const orders = await reapplySku(entry.brand, entry.skuKey);
  const product = entry.product ? await Product.findById(entry.product).lean() : null;
  return { sku: toSkuDTO(entry.toObject(), product), orders };
}

/** Link a code to a catalog product, or mark it "no warranty" (or undo that). */
export async function updateSku(actor, id, { productId, noWarranty }) {
  const entry = await findSku(id);
  if (productId !== undefined) {
    if (productId) {
      const product = await Product.findOne({ _id: productId, brand: entry.brand, active: true }).lean();
      if (!product)
        throw ApiError.badRequest(`Pick an active ${entry.brand} product`, { code: 'PRODUCT_NOT_FOUND' });
      entry.product = product._id;
      entry.noWarranty = false;
    } else {
      entry.product = null;
    }
    entry.auto = false;
  }
  if (noWarranty !== undefined) {
    entry.noWarranty = noWarranty;
    if (noWarranty) entry.product = null;
  }
  return saveAndReapply(entry, actor);
}

/** Add a catalog product from a code (name, size and warranty months given) and link it. */
export async function createProductForSku(actor, id, body) {
  const entry = await findSku(id);
  const product = await createProduct(actor, {
    ...body,
    brand: entry.brand,
    code: body.code ?? entry.sku ?? '',
  });
  entry.product = product.id;
  entry.noWarranty = false;
  entry.auto = false;
  return saveAndReapply(entry, actor);
}

// ---- Item codes grouped by product (every size of a product in one row) ----

const groupStateOf = (group) => (group.waiting ? 'waiting' : group.linked ? 'linked' : 'no_warranty');
// A Shopify product row takes the product's name; any other row its most used spelling.
const groupName = (group) =>
  group.row.shopify ? group.row.name : [...group.names].sort((a, b) => b[1] - a[1])[0][0];

/**
 * Item codes by product: a group is "waiting" while any of its codes waits, "linked" once they
 * all have a product or "no warranty" and at least one has a product. `applying` counts the
 * orders still being updated in the background after a link.
 */
export async function listGroups(_actor, { state = 'waiting', brand, q }) {
  const [entries, index, noTermIds] = await Promise.all([
    ShopifySku.find(brand ? { brand } : {})
      .select('brand sku skuKey title product noWarranty orders lastSeenAt')
      .lean(),
    loadProductIndex(brand ? [brand] : undefined),
    productsWithoutTerm(),
  ]);
  const noTerm = new Set(noTermIds.map(String));
  const groups = new Map();
  for (const entry of entries) {
    const row = rowOf(index, entry);
    const id = `${entry.brand}|${row.key}`;
    let group = groups.get(id);
    if (!group) {
      group = {
        id,
        brand: entry.brand,
        key: row.key,
        row,
        names: new Map(),
        codes: 0,
        waiting: 0,
        unlinked: 0,
        linked: 0,
      };
      Object.assign(group, {
        orders: 0,
        waitingOrders: 0,
        typed: 0,
        products: new Set(),
        sizes: [],
        lastSeenAt: null,
      });
      groups.set(id, group);
    }
    group.names.set(row.name, (group.names.get(row.name) ?? 0) + (entry.orders || 1));
    if (row.shopify && row.byName) group.typed += 1;
    group.codes += 1;
    group.orders += entry.orders;
    // Waiting: no product yet, or a product whose warranty term isn't set yet.
    if (entry.product) {
      group.products.add(String(entry.product));
      if (noTerm.has(String(entry.product))) {
        group.waiting += 1;
        group.waitingOrders += entry.orders;
      } else group.linked += 1;
    } else if (!entry.noWarranty) {
      group.waiting += 1;
      group.unlinked += 1;
      group.waitingOrders += entry.orders;
    }
    const size = entry.title.split(' · ').slice(1).join(' · ');
    if (size && group.sizes.length < 3) group.sizes.push(size);
    if (!group.lastSeenAt || entry.lastSeenAt > group.lastSeenAt) group.lastSeenAt = entry.lastSeenAt;
  }

  const all = [...groups.values()];
  const counts = { waiting: 0, linked: 0, no_warranty: 0 };
  for (const group of all) counts[groupStateOf(group)] += 1;
  const needle = q?.toLowerCase();
  const shown = all
    .filter((group) => groupStateOf(group) === state)
    .filter(
      (group) =>
        !needle ||
        [...group.names.keys(), group.row.name].some((name) => name.toLowerCase().includes(needle)),
    )
    .sort((a, b) => (state === 'waiting' ? b.waitingOrders - a.waitingOrders : b.orders - a.orders))
    .slice(0, 400);

  const productIds = [...new Set(shown.flatMap((group) => [...group.products]))];
  const products = new Map(
    (await Product.find({ _id: { $in: productIds } }).lean()).map((product) => [
      String(product._id),
      product,
    ]),
  );
  return {
    groups: shown.map((group) => ({
      id: group.id,
      brand: group.brand,
      key: group.key,
      name: groupName(group),
      category: group.row.shopify ? group.row.category : categoryOf(groupName(group)),
      shopify: group.row.shopify,
      typed: group.typed,
      codes: group.codes,
      waitingCodes: group.waiting,
      unlinkedCodes: group.unlinked,
      orders: group.orders,
      waitingOrders: group.waitingOrders,
      sizes: group.sizes,
      lastSeenAt: group.lastSeenAt,
      products: [...group.products]
        .map((productId) => products.get(productId))
        .filter(Boolean)
        .map((product) => ({
          id: String(product._id),
          name: product.name,
          warrantyMonths: product.warrantyMonths,
        })),
    })),
    counts,
    applying: await ordersWaitingToApply(),
  };
}

/**
 * Sets every waiting code in the chosen groups at once: linked to a product (an existing one, or
 * a new one made here with its warranty), or "no warranty". `undo_no_warranty` puts a group's
 * "no warranty" codes back in the waiting list. Codes already linked are never changed here.
 * The orders are updated in the background (applyResolvedSoon); the answer comes at once.
 */
export async function resolveGroups(actor, { brand, keys, action, productId, product }) {
  const wanted = new Set(keys);
  const undo = action === 'undo_no_warranty';
  // Codes without a product, or linked to a product with no term yet (a Shopify product): a row
  // can still be set to another product or "no warranty". Codes linked by hand stay as they are.
  const noTerm = await productsWithoutTerm();
  const waitingFilter = undo
    ? { brand, product: null, noWarranty: true }
    : { brand, noWarranty: false, $or: [{ product: null }, { product: { $in: noTerm } }] };
  const [entries, index] = await Promise.all([
    ShopifySku.find(waitingFilter).select('_id brand sku skuKey title').lean(),
    loadProductIndex([brand]),
  ]);
  const ids = entries.filter((entry) => wanted.has(rowOf(index, entry).key)).map((entry) => entry._id);
  if (ids.length === 0)
    throw ApiError.conflict('Nothing in these groups is waiting any more. Refresh the list.', {
      code: 'NOTHING_WAITING',
    });

  let linked = null;
  let set;
  if (action === 'product') {
    if (productId) {
      linked = await Product.findOne({ _id: productId, brand, active: true }).lean();
      if (!linked)
        throw ApiError.badRequest(`Pick an active ${brand} product`, { code: 'PRODUCT_NOT_FOUND' });
      linked = { id: String(linked._id), name: linked.name, warrantyMonths: linked.warrantyMonths };
    } else {
      const created = await createProduct(actor, { ...product, brand, code: '', size: '' });
      linked = { id: created.id, name: created.name, warrantyMonths: created.warrantyMonths };
    }
    set = { product: linked.id, noWarranty: false };
  } else {
    set = undo ? { noWarranty: false } : { noWarranty: true, product: null };
  }

  const result = await ShopifySku.updateMany(
    { _id: { $in: ids }, ...waitingFilter },
    { $set: { ...set, auto: false, updatedBy: actor.id } },
  );
  forgetWaitingCount();
  applyResolvedSoon();
  return { codes: result.modifiedCount, product: linked, applying: await ordersWaitingToApply() };
}

// ---- Orders without a usable phone ----

export async function ordersNeedingCustomer() {
  const orders = await Order.find({ flags: 'no_phone' }).sort({ placedAt: -1 }).limit(200).lean();
  return { orders: orders.map(toOrderDTO) };
}

export async function attachCustomer(actor, orderId, customerId) {
  const customer = await Customer.findById(customerId).select('_id').lean();
  if (!customer) throw ApiError.badRequest('Customer not found', { code: 'CUSTOMER_NOT_FOUND' });
  const order = await Order.findOneAndUpdate(
    { _id: orderId, customer: null },
    { $set: { customer: customer._id } },
    { returnDocument: 'after' },
  );
  if (!order) throw ApiError.conflict('This order already has a customer', { code: 'ORDER_HAS_CUSTOMER' });
  await Customer.updateOne(
    { _id: customer._id },
    { $addToSet: { brands: order.brand }, $set: { lastActivityAt: new Date() } },
  );
  const saved = await reconcileOrder(order._id);
  return { order: toOrderDTO(saved.toObject()) };
}

// ---- Store status (Admin -> Integrations) ----

export async function storeStatus() {
  const domains = config.shopify.stores.map((store) => store.domain);
  const [states, failed, waiting, orderCounts] = await Promise.all([
    ShopifyStoreState.find({ store: { $in: domains } }).lean(),
    ShopifyEvent.aggregate([
      { $match: { store: { $in: domains }, status: SHOPIFY_EVENT_STATUSES.FAILED } },
      { $group: { _id: '$store', count: { $sum: 1 } } },
    ]),
    waitingProductCount(),
    Order.aggregate([
      { $match: { store: { $in: domains } } },
      { $group: { _id: '$store', count: { $sum: 1 }, last: { $max: '$placedAt' } } },
    ]),
  ]);
  const byStore = (list) => new Map(list.map((item) => [item._id, item])); // aggregates: _id is the store
  const stateMap = new Map(states.map((state) => [state.store, state]));
  const failedMap = byStore(failed);
  const orderMap = byStore(orderCounts);
  return {
    enabled: config.shopify.enabled,
    webhookUrl: config.shopify.webhookUrl,
    waitingSkus: waiting,
    stores: config.shopify.stores.map(({ domain, brand }) => {
      const state = stateMap.get(domain);
      return {
        domain,
        brand,
        connected: Boolean(state?.lastSyncedAt),
        subscriptions: state?.subscriptions ?? [],
        lastWebhookAt: state?.lastWebhookAt ?? null,
        lastSyncRunAt: state?.lastSyncRunAt ?? null,
        lastError: state?.lastError ?? null,
        failedOrders: (state?.failedOrders ?? []).map(({ number, message, lastAt }) => ({
          number,
          message,
          lastAt,
        })),
        failedDeliveries: failedMap.get(domain)?.count ?? 0,
        orders: orderMap.get(domain)?.count ?? 0,
        lastOrderAt: orderMap.get(domain)?.last ?? null,
      };
    }),
  };
}
