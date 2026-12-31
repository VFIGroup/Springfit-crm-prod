/**
 * When a store's orders were delivered, for the “Order delivered” automation. Only for the stores in
 * SHOPIFY_DELIVERY_STORES.
 *
 * Shopify knows a delivery only when it follows the courier itself, a shipping app reports it, or
 * someone presses “Mark as delivered” on the order. The CRM asks at every catch-up about the orders that
 * are shipped and not delivered yet. That needs only read_orders; the fulfillment webhooks would need
 * read_fulfillments, which the apps don't have. An order webhook that already says “delivered” counts too.
 *
 * An order counts as delivered when it is completely fulfilled and every parcel arrived; the time is the
 * last parcel's. It is saved once and never moved.
 */
import { config } from '#config/env.js';
import { Order } from '#modules/customer/order.model.js';
import { shopifyGraphql } from './shopify.client.js';

const DAY = 24 * 60 * 60 * 1000;
// After this long an order is no longer asked about: nobody wants to hear about it now.
const ASK_FOR_MS = 60 * DAY;
const PAGE_SIZE = 50;
const FULFILLED = 'fulfilled';

const DELIVERIES_QUERY = `query Deliveries($ids: [ID!]!) {
  nodes(ids: $ids) {
    ... on Order {
      legacyResourceId displayFulfillmentStatus
      fulfillments(first: 50) { status deliveredAt }
    }
  }
}`;

export const deliveriesOn = (store) => config.shopify.deliveryStores.has(store.domain);
/** Does the CRM ask about this brand's deliveries? */
export const deliveriesFrom = (brand) =>
  config.shopify.stores.some((store) => store.brand === brand && deliveriesOn(store));

const is = (value, expected) => String(value ?? '').toLowerCase() === expected;

/** The last parcel's delivery, or null while one is still on its way. Cancelled parcels don't count. */
function lastDelivery(status, parcels) {
  const sent = parcels.filter((parcel) => is(parcel.status, 'success'));
  if (!is(status, FULFILLED) || sent.length === 0) return null;
  const times = sent.map((parcel) => (parcel.delivered ? new Date(parcel.at ?? NaN).getTime() : NaN));
  return times.every(Number.isFinite) ? new Date(Math.max(...times)) : null;
}

/** From an order webhook's body: it has each parcel's status, but no delivery time (its last change is used). */
export const deliveredByWebhook = (order) =>
  lastDelivery(
    order.fulfillment_status,
    (order.fulfillments ?? []).map((parcel) => ({
      status: parcel.status,
      delivered: is(parcel.shipment_status, 'delivered'),
      at: parcel.updated_at,
    })),
  );

const deliveredByApi = (order) =>
  lastDelivery(
    order.displayFulfillmentStatus,
    (order.fulfillments ?? []).map((parcel) => ({
      status: parcel.status,
      delivered: Boolean(parcel.deliveredAt),
      at: parcel.deliveredAt,
    })),
  );

/** Reads only: does Shopify know about deliveries? { shipped, delivered } of the last 50 shipped orders. */
export async function probeDeliveries(store) {
  const { orders } = await shopifyGraphql(
    store,
    `{ orders(first: 50, reverse: true, sortKey: CREATED_AT, query: "fulfillment_status:shipped") { nodes {
      displayFulfillmentStatus fulfillments(first: 50) { status deliveredAt } } } }`,
  );
  const nodes = orders?.nodes ?? [];
  return { shipped: nodes.length, delivered: nodes.filter((node) => deliveredByApi(node)).length };
}

/** Saves when an order was delivered, once. Returns whether this was news. */
export async function recordDelivery(orderId, deliveredAt, now = new Date()) {
  if (!orderId || !deliveredAt) return false;
  const { modifiedCount } = await Order.updateOne(
    { _id: orderId, deliveredAt: null },
    { $set: { deliveredAt: deliveredAt > now ? now : deliveredAt } },
  );
  return modifiedCount > 0;
}

/** Asks the store about its shipped orders. Returns how many turned out to be delivered. */
export async function catchUpDeliveries(store, now = new Date()) {
  const waiting = await Order.find({
    store: store.domain,
    placedAt: { $gte: new Date(now.getTime() - ASK_FOR_MS) },
    fulfillmentStatus: FULFILLED,
    cancelledAt: null,
    deliveredAt: null,
  })
    .sort({ placedAt: -1 })
    .select('shopifyId')
    .lean();
  const ids = new Map(waiting.map((order) => [order.shopifyId, order._id]));
  let delivered = 0;
  for (let from = 0; from < waiting.length; from += PAGE_SIZE) {
    const { nodes } = await shopifyGraphql(store, DELIVERIES_QUERY, {
      ids: waiting.slice(from, from + PAGE_SIZE).map((order) => `gid://shopify/Order/${order.shopifyId}`),
    });
    for (const node of (nodes ?? []).filter(Boolean)) {
      if (await recordDelivery(ids.get(String(node.legacyResourceId)), deliveredByApi(node), now))
        delivered += 1;
    }
  }
  return delivered;
}
