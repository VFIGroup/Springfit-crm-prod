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
import { reapplySku, reconcileOrder } from './shopify.orders.js';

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

/** How many codes wait for a product (the menu badge). */
export const waitingSkuCount = () => ShopifySku.countDocuments(STATE_FILTERS.waiting);

async function findSku(id) {
  const entry = await ShopifySku.findById(id);
  if (!entry) throw ApiError.notFound('Item code not found');
  return entry;
}

async function saveAndReapply(entry, actor) {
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
    waitingSkuCount(),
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
        failedDeliveries: failedMap.get(domain)?.count ?? 0,
        orders: orderMap.get(domain)?.count ?? 0,
        lastOrderAt: orderMap.get(domain)?.last ?? null,
      };
    }),
  };
}
