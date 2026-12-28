/**
 * Applies an online store order to the CRM. Webhooks and the catch-up sync both end here, so the
 * same order can arrive any number of times, in any order, and the result is the same:
 *
 *   1. The buyer becomes a customer, found by phone (empty fields filled, nothing replaced).
 *   2. The order is saved (no contact details on it).
 *   3. Each item whose product is known becomes one warranty per unit once the order is paid or
 *      shipped; unknown items wait in the SKU map (Products -> Shopify items).
 *   4. A cancelled or refunded order cancels its warranties, unless a ticket or claim uses one:
 *      then the order is flagged for a person to check.
 */
import { logger } from '#config/logger.js';
import { UNNAMED_CUSTOMER, WARRANTY_STATUSES } from '#constants/service.js';
import { Customer } from '#modules/customer/customer.model.js';
import { createCustomerRecord, fillBlanksUpdate } from '#modules/customer/customer.service.js';
import { nameKey } from '#modules/customer/import.parse.js';
import { Order } from '#modules/customer/order.model.js';
import { Product } from '#modules/customer/product.model.js';
import { productMatcher } from '#modules/customer/product.service.js';
import { Warranty } from '#modules/customer/warranty.model.js';
import { saveWarranty } from '#modules/customer/warranty.service.js';
import { recordServiceEvent } from '#modules/service/service-event.model.js';
import { Ticket } from '#modules/service/ticket.model.js';
import { phoneHashFor } from '#utils/contact.js';
import { istDay } from '#utils/days.js';
import { escapeRegex } from '#utils/string.js';
import { samePerson } from './shopify.buyer.js';
import { ShopifySku } from './shopify.models.js';

const DUPLICATE_KEY = 11000;
const PAID = new Set(['paid', 'partially_refunded']);
const SHIPPED = new Set(['fulfilled', 'partial', 'partially_fulfilled']);
const VOIDED = new Set(['refunded', 'voided', 'expired']);

/** How an item is matched in the SKU map: its SKU, or its title and variant when it has none. */
export function skuKeyFor({ sku, title, variant }) {
  const code = nameKey(sku);
  return code || `t:${nameKey([title, variant].filter(Boolean).join(' '))}`.slice(0, 300);
}

/** Warranties are registered once the order is paid or shipped, and not cancelled or refunded. */
export function warrantiesDue(order) {
  if (order.cancelledAt || VOIDED.has(order.financialStatus)) return false;
  return PAID.has(order.financialStatus) || SHIPPED.has(order.fulfillmentStatus);
}

const findByPhone = (e164) => {
  const hash = phoneHashFor(e164);
  return Customer.findOne({ $or: [{ phoneHash: hash }, { altPhoneHash: hash }] }).lean();
};

/** The order's customer: the one it already has, or found (or created) by the buyer's phone. */
async function customerFor(store, normalized, currentId) {
  const { contact, number } = normalized;
  let customer = currentId ? await Customer.findById(currentId).lean() : null;
  if (!customer && contact.phone) {
    customer =
      (await findByPhone(contact.phone)) ?? (contact.altPhone ? await findByPhone(contact.altPhone) : null);
  }
  if (customer) {
    await Customer.updateOne({ _id: customer._id }, fillBlanksUpdate(customer, contact, store.brand));
    return customer;
  }
  if (!contact.phone) return null;
  try {
    const created = await createCustomerRecord(
      null,
      { ...contact, name: contact.name || UNNAMED_CUSTOMER, brands: [store.brand] },
      { source: 'shopify' },
    );
    await recordServiceEvent({
      customer: created._id,
      type: 'customer_created',
      actor: null,
      data: { via: 'shopify', order: number },
    });
    return created.toObject();
  } catch (error) {
    // Created a moment ago by another delivery of the same order.
    if (error?.code === 'CUSTOMER_EXISTS') return findByPhone(contact.phone);
    throw error;
  }
}

/**
 * The SKU map entries for these items (made on first sight), each with its product. A new code
 * is linked to a catalog product by itself when the SKU or name matches one (`auto`).
 */
async function skuInfo(brand, items, { seen = false } = {}) {
  const firstByKey = new Map();
  for (const item of items) if (!firstByKey.has(item.skuKey)) firstByKey.set(item.skuKey, item);
  const now = new Date();
  for (const item of firstByKey.values()) {
    await ShopifySku.updateOne(
      { brand, skuKey: item.skuKey },
      {
        $setOnInsert: { sku: item.sku, title: [item.title, item.variant].filter(Boolean).join(' · ') },
        ...(seen ? { $set: { lastSeenAt: now }, $inc: { orders: 1 } } : {}),
      },
      { upsert: true },
    ).catch((error) => {
      if (error?.code !== DUPLICATE_KEY) throw error;
    });
  }

  const entries = await ShopifySku.find({ brand, skuKey: { $in: [...firstByKey.keys()] } }).lean();
  let matcher = null;
  for (const entry of entries) {
    if (entry.product || entry.noWarranty) continue;
    const item = firstByKey.get(entry.skuKey);
    matcher ??= await productMatcher();
    let product = matcher.find(brand, { code: item.sku, name: item.title, size: item.variant });
    if (!product) {
      // Through the store's Shopify product (imported lazily: that module uses this one).
      const { catalogProductFor } = await import('./shopify.products.js');
      product = await catalogProductFor({ ...entry, brand });
    }
    if (product) {
      await ShopifySku.updateOne(
        { _id: entry._id, product: null },
        { $set: { product: product._id, auto: true } },
      );
      entry.product = product._id;
    }
  }
  const productIds = entries.map((entry) => entry.product).filter(Boolean);
  const products = new Map(
    (await Product.find({ _id: { $in: productIds } }).lean()).map((product) => [
      String(product._id),
      product,
    ]),
  );
  return new Map(
    entries.map((entry) => [
      entry.skuKey,
      {
        noWarranty: entry.noWarranty,
        product: entry.product ? (products.get(String(entry.product)) ?? null) : null,
      },
    ]),
  );
}

/** The product as sold on this line: its size and MRP when the catalog knows the size's code. */
const snapshotOf = (product, item) => {
  const size = item.skuKey ? product.sizes?.find((entry) => entry.skuKey === item.skuKey) : null;
  return {
    name: product.name,
    code: size?.sku || product.code || item.sku || '',
    category: product.category,
    size: size?.size || product.size || item.variant || '',
    warrantyMonths: product.warrantyMonths,
    fullCoverMonths: product.fullCoverMonths ?? product.warrantyMonths,
    mrp: size?.mrp ?? product.mrp ?? null,
  };
};

const inUse = async (warranty) =>
  Boolean(warranty.openClaim) || Boolean(await Ticket.exists({ warranty: warranty._id }));

/**
 * Brings an order's items and warranties in line with its current state. Safe to run again and
 * again (each unit's warranty has a fixed key). Returns the saved order.
 */
export async function reconcileOrder(orderId) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await reconcileOnce(orderId);
    } catch (error) {
      // A webhook and the catch-up worked on the same order at the same moment: look again.
      if (error?.name !== 'VersionError' || attempt >= 3) throw error;
    }
  }
}

async function reconcileOnce(orderId) {
  const order = await Order.findById(orderId);
  if (!order) return null;
  const skus = await skuInfo(order.brand, order.items);
  const due = warrantiesDue(order);
  const flags = new Set(order.customer ? [] : ['no_phone']);

  for (const item of order.items) {
    const info = skus.get(item.skuKey);
    const product = info?.product ?? null;
    let wanted = 0;
    if (order.cancelledAt || VOIDED.has(order.financialStatus) || item.quantity === 0)
      item.state = 'cancelled';
    else if (info?.noWarranty) item.state = 'no_warranty';
    else if (!product) item.state = 'pending';
    else if (!product.warrantyMonths) item.state = 'no_term';
    else if (!due) item.state = 'unpaid';
    else if (!order.customer) item.state = 'no_customer';
    else {
      item.state = 'warranty';
      wanted = item.quantity;
    }
    if (product) item.product = product._id;

    const prefix = `shopify:${order.store}:${order.shopifyId}:${item.lineId}:`;
    const existing = await Warranty.find({ importKey: { $regex: `^${escapeRegex(prefix)}` } })
      .select('code importKey status openClaim customer')
      .lean();
    const byUnit = new Map(
      existing.map((warranty) => [Number(warranty.importKey.slice(prefix.length)), warranty]),
    );

    for (let unit = 0; unit < wanted; unit += 1) {
      if (byUnit.has(unit)) continue;
      try {
        const warranty = await saveWarranty(null, {
          customer: order.customer,
          brand: order.brand,
          product: product._id,
          productSnapshot: snapshotOf(product, item),
          serialNo: '',
          invoiceNo: order.number,
          purchaseDay: order.placedDay,
          startDay: order.placedDay,
          purchasedFrom: 'Online store',
          price: item.unitPrice,
          registeredVia: 'shopify',
          importKey: `${prefix}${unit}`,
        });
        byUnit.set(unit, warranty);
        await recordServiceEvent({
          customer: order.customer,
          warranty: warranty._id,
          type: 'warranty_registered',
          actor: null,
          data: { code: warranty.code, product: product.name, via: 'shopify', order: order.number },
        });
      } catch (error) {
        if (error?.code !== DUPLICATE_KEY) throw error;
        const again = await Warranty.findOne({ importKey: `${prefix}${unit}` })
          .select('_id')
          .lean();
        if (again) byUnit.set(unit, again);
      }
    }

    // Units no longer wanted (cancelled, refunded, quantity lowered) lose their warranty.
    for (const [unit, warranty] of byUnit) {
      if (unit < wanted || warranty.status !== WARRANTY_STATUSES.ACTIVE) continue;
      if (await inUse(warranty)) {
        flags.add('check_warranty');
        continue;
      }
      const done = await Warranty.updateOne(
        { _id: warranty._id, status: WARRANTY_STATUSES.ACTIVE },
        {
          $set: {
            status: WARRANTY_STATUSES.CANCELLED,
            statusNote: `Order ${order.number} was cancelled or refunded in the online store`,
            statusAt: new Date(),
            serialKey: null,
          },
        },
      );
      if (done.modifiedCount > 0) {
        await recordServiceEvent({
          customer: warranty.customer,
          warranty: warranty._id,
          type: 'warranty_cancelled',
          actor: null,
          data: { code: warranty.code, via: 'shopify', order: order.number },
        });
      }
    }
    item.warranties = [...byUnit.keys()].sort((a, b) => a - b).map((unit) => byUnit.get(unit)._id);
  }

  order.flags = [...flags];
  order.reconcilePending = false;
  await order.save();
  return order;
}

const STATUS_FIELDS = ['financialStatus', 'fulfillmentStatus'];

/**
 * Saves one order (from a webhook or the sync) and reconciles it.
 * @returns {{ outcome: 'created' | 'updated' | 'stale', order: ObjectId }}
 */
export async function upsertOrder(store, normalized) {
  const filter = { store: store.domain, shopifyId: normalized.shopifyId };
  const before = await Order.findOne(filter).lean();
  if (before && before.shopifyUpdatedAt >= normalized.updatedAt) {
    // Saved earlier, but its warranties were interrupted: finish them now.
    if (before.reconcilePending) await reconcileOrder(before._id);
    return { outcome: 'stale', order: before._id };
  }

  const customer = await customerFor(store, normalized, before?.customer);
  const previous = new Map((before?.items ?? []).map((item) => [item.lineId, item]));
  const items = normalized.items.map((item) => {
    const old = previous.get(item.lineId);
    return {
      ...item,
      skuKey: skuKeyFor(item),
      product: old?.product ?? null,
      state: old?.state ?? 'pending',
      warranties: old?.warranties ?? [],
    };
  });
  // Shopify may drop a line from an edited order: keep its warranties so they can be cancelled.
  for (const [lineId, old] of previous) {
    if (!items.some((item) => item.lineId === lineId)) items.push({ ...old, quantity: 0 });
  }
  await skuInfo(store.brand, items, { seen: !before });

  const fields = {
    brand: store.brand,
    number: normalized.number,
    customer: customer?._id ?? null,
    buyer: {
      phoneHash: normalized.buyer.phone ? phoneHashFor(normalized.buyer.phone) : null,
      named: customer?.name !== UNNAMED_CUSTOMER && samePerson(customer?.name, normalized.buyer.name),
      issue: normalized.buyer.issue,
    },
    placedAt: normalized.placedAt,
    placedDay: istDay(normalized.placedAt),
    shopifyUpdatedAt: normalized.updatedAt,
    financialStatus: normalized.financialStatus,
    fulfillmentStatus: normalized.fulfillmentStatus,
    cancelledAt: normalized.cancelledAt,
    total: normalized.total,
    currency: normalized.currency,
    items,
    reconcilePending: true,
  };

  let saved;
  try {
    // Only replaces an older version: a newer one saved meanwhile makes this a duplicate insert.
    saved = await Order.findOneAndUpdate(
      { ...filter, shopifyUpdatedAt: { $lt: normalized.updatedAt } },
      { $set: fields },
      { upsert: true, returnDocument: 'after', runValidators: true },
    );
  } catch (error) {
    if (error?.code !== DUPLICATE_KEY) throw error;
    const current = await Order.findOne(filter).select('_id').lean();
    return { outcome: 'stale', order: current?._id ?? null };
  }

  await reconcileOrder(saved._id);

  if (saved.customer) {
    const cancelledNow = Boolean(normalized.cancelledAt) && !before?.cancelledAt;
    const changed = before && (STATUS_FIELDS.some((field) => before[field] !== saved[field]) || cancelledNow);
    if (!before || String(before.customer ?? '') !== String(saved.customer)) {
      await recordServiceEvent({
        customer: saved.customer,
        type: 'order_received',
        actor: null,
        data: {
          number: saved.number,
          brand: saved.brand,
          total: saved.total,
          items: saved.items
            .slice(0, 10)
            .map((item) => `${item.title}${item.quantity > 1 ? ` × ${item.quantity}` : ''}`),
        },
      });
    } else if (changed) {
      await recordServiceEvent({
        customer: saved.customer,
        type: 'order_updated',
        actor: null,
        data: {
          number: saved.number,
          financialStatus: saved.financialStatus,
          fulfillmentStatus: saved.fulfillmentStatus,
          cancelled: Boolean(saved.cancelledAt),
        },
      });
    }
  }
  return { outcome: before ? 'updated' : 'created', order: saved._id };
}

/**
 * Re-applies every order with this code after its SKU map entry changed (linked to a product, or
 * marked "no warranty"). Returns how many orders were looked at.
 */
export async function reapplySku(brand, skuKey) {
  let count = 0;
  const cursor = Order.find({ brand, 'items.skuKey': skuKey }).select('_id').lean().cursor();
  for await (const order of cursor) {
    await reconcileOrder(order._id);
    count += 1;
  }
  return count;
}

/**
 * Codes still waiting for a product: link the ones the catalog now knows (a product added under
 * Products since), and apply their orders. Run after each catch-up.
 */
export async function linkWaitingSkus() {
  const waiting = await ShopifySku.find({ product: null, noWarranty: false }).lean();
  if (waiting.length === 0) return 0;
  const matcher = await productMatcher();
  let linked = 0;
  for (const entry of waiting) {
    const order = await Order.findOne({ brand: entry.brand, 'items.skuKey': entry.skuKey })
      .select('items')
      .lean();
    const item = order?.items.find((candidate) => candidate.skuKey === entry.skuKey);
    const product = item
      ? matcher.find(entry.brand, { code: item.sku, name: item.title, size: item.variant })
      : null;
    if (!product) continue;
    const won = await ShopifySku.updateOne(
      { _id: entry._id, product: null },
      { $set: { product: product._id, auto: true } },
    );
    if (won.modifiedCount > 0) {
      linked += 1;
      await reapplySku(entry.brand, entry.skuKey);
    }
  }
  if (linked > 0) logger.info(`Shopify: ${linked} item code(s) linked to catalog products`);
  return linked;
}

// ---- Items whose code was linked: apply them in the background ----

/**
 * Orders with an item still waiting (no product, or a product without a term) on a code that now
 * has a product with a term, or "no warranty".
 */
async function resolvedItemsFilter() {
  const withTerm = await Product.find({ warrantyMonths: { $ne: null } }).distinct('_id');
  const resolved = await ShopifySku.find({ $or: [{ product: { $in: withTerm } }, { noWarranty: true }] })
    .select('brand skuKey')
    .lean();
  if (resolved.length === 0) return null;
  const byBrand = new Map();
  for (const { brand, skuKey } of resolved) byBrand.set(brand, [...(byBrand.get(brand) ?? []), skuKey]);
  return {
    $or: [...byBrand].map(([brand, skuKeys]) => ({
      brand,
      items: { $elemMatch: { state: { $in: ['pending', 'no_term'] }, skuKey: { $in: skuKeys } } },
    })),
  };
}

/** How many orders still wait to be updated after codes were linked (the "working…" note). */
export async function ordersWaitingToApply() {
  const filter = await resolvedItemsFilter();
  return filter ? Order.countDocuments(filter) : 0;
}

/** Updates every order waiting on a linked code: its items get their warranties (or "no warranty"). */
export async function applyResolvedItems() {
  const filter = await resolvedItemsFilter();
  if (!filter) return 0;
  const ids = await Order.distinct('_id', filter);
  for (const id of ids) await reconcileOrder(id);
  if (ids.length > 0) logger.info(`Shopify: ${ids.length} order(s) updated after item codes were linked`);
  return ids.length;
}

let applying = null;
let applyAgain = false;

/**
 * Runs applyResolvedItems in the background, one run at a time; a call during a run makes it go
 * round once more. Linking a product with a thousand orders answers at once and this does the rest.
 * A restart in the middle is picked up by the next catch-up.
 */
export function applyResolvedSoon() {
  if (applying) {
    applyAgain = true;
    return applying;
  }
  applying = (async () => {
    try {
      do {
        applyAgain = false;
        await applyResolvedItems();
      } while (applyAgain);
    } catch (error) {
      logger.error({ err: error }, 'Shopify: updating orders for linked item codes failed');
    } finally {
      applying = null;
    }
  })();
  return applying;
}
