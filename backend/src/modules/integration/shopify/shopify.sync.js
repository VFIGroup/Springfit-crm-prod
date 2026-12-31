/**
 * Reading orders through the Shopify Admin API: the backfill (`npm run shopify -- sync`) and the
 * regular catch-up that picks up anything a webhook missed. Also keeps each store's webhook
 * subscriptions in place (Shopify deletes one after 8 failed deliveries in a row).
 */
import { config } from '#config/env.js';
import { logger } from '#config/logger.js';
import { Customer } from '#modules/customer/customer.model.js';
import { Order } from '#modules/customer/order.model.js';
import { phoneHashFor } from '#utils/contact.js';
import { catchUpCheckouts, checkoutsOn } from '../storefront/checkout.service.js';
import { shopifyGraphql, ShopifyError } from './shopify.client.js';
import { catchUpDeliveries, deliveriesOn } from './shopify.deliveries.js';
import { orderDataProblem } from './shopify.errors.js';
import { fromGraphql, fromGraphqlLine, ORDER_FIELDS } from './shopify.mapper.js';
import { ShopifyStoreState } from './shopify.models.js';
import { applyResolvedSoon, linkWaitingSkus, upsertOrder } from './shopify.orders.js';
import { syncAllProducts } from './shopify.products.js';

const MINUTE = 60 * 1000;
// Each page costs about 20 × (30 lines + a few) points: well under Shopify's 1,000 per query.
const PAGE_SIZE = 20;
const OVERLAP_MS = 15 * MINUTE;
const LEASE_MS = 30 * MINUTE;
// More refused orders than this is not a few odd orders but something wrong here: stop, so the
// catch-up reads them all again once it is fixed.
export const MAX_FAILED_ORDERS = 50;
export const WEBHOOK_TOPICS = Object.freeze(['ORDERS_CREATE', 'ORDERS_UPDATED']);
const CHECKOUT_WEBHOOK_TOPICS = Object.freeze(['CHECKOUTS_CREATE', 'CHECKOUTS_UPDATE']);
/** What a store should send us: orders, and checkouts when it is in SHOPIFY_CHECKOUT_STORES. */
export const topicsFor = (store) =>
  checkoutsOn(store) ? [...WEBHOOK_TOPICS, ...CHECKOUT_WEBHOOK_TOPICS] : WEBHOOK_TOPICS;

const ORDERS_QUERY = `query Orders($first: Int!, $after: String, $query: String) {
  orders(first: $first, after: $after, query: $query, sortKey: UPDATED_AT) {
    pageInfo { hasNextPage endCursor }
    nodes { ${ORDER_FIELDS} }
  }
}`;

const ORDER_QUERY = `query OneOrder($id: ID!) {
  order(id: $id) { ${ORDER_FIELDS} }
}`;

const MORE_LINES_QUERY = `query MoreLines($id: ID!, $after: String) {
  order(id: $id) {
    lineItems(first: 100, after: $after) {
      pageInfo { hasNextPage endCursor }
      nodes { id sku title name variantTitle quantity currentQuantity originalUnitPriceSet { shopMoney { amount } } }
    }
  }
}`;

/** An order node with all its lines, as shopify.orders.js wants it. */
async function readOrder(store, node) {
  const order = fromGraphql(node);
  let lines = node.lineItems?.pageInfo;
  while (lines?.hasNextPage) {
    const more = (await shopifyGraphql(store, MORE_LINES_QUERY, { id: node.id, after: lines.endCursor }))
      .order?.lineItems;
    order.items.push(...(more?.nodes ?? []).map(fromGraphqlLine));
    lines = more?.pageInfo;
  }
  return order;
}

/** Every order changed since `since` (all orders when null), page by page. */
async function* ordersSince(store, since) {
  const query = since ? `updated_at:>='${since.toISOString()}'` : null;
  let after = null;
  do {
    const data = await shopifyGraphql(store, ORDERS_QUERY, { first: PAGE_SIZE, after, query });
    const page = data.orders;
    for (const node of page.nodes) yield await readOrder(store, node);
    after = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null;
  } while (after);
}

// ---- Orders the CRM refused ----

const ensureState = (domain) =>
  ShopifyStoreState.updateOne({ store: domain }, { $setOnInsert: { store: domain } }, { upsert: true }).catch(
    (error) => {
      if (error?.code !== 11000) throw error; // made by another process at the same moment
    },
  );

const clearFailedOrder = (store, shopifyId) =>
  ShopifyStoreState.updateOne({ store: store.domain }, { $pull: { failedOrders: { shopifyId } } });

/** Remembers a refused order in the store's state; throws when there are too many. */
async function rememberFailedOrder(store, order, problem) {
  const { shopifyId } = order;
  const number = order.number || `id ${shopifyId}`;
  const { code, message } = problem;
  const now = new Date();
  await ensureState(store.domain);
  const known = await ShopifyStoreState.updateOne(
    { store: store.domain, 'failedOrders.shopifyId': shopifyId },
    {
      $set: {
        'failedOrders.$.number': number,
        'failedOrders.$.code': code,
        'failedOrders.$.message': message,
        'failedOrders.$.lastAt': now,
      },
      $inc: { 'failedOrders.$.attempts': 1 },
    },
  );
  if (known.matchedCount === 0) {
    const entry = { shopifyId, number, code, message, attempts: 1, firstAt: now, lastAt: now };
    // Only while there is room, so a full list never drops an order silently.
    const added = await ShopifyStoreState.updateOne(
      { store: store.domain, [`failedOrders.${MAX_FAILED_ORDERS - 1}`]: { $exists: false } },
      { $push: { failedOrders: entry } },
    );
    if (added.matchedCount === 0)
      throw new ShopifyError(
        'TOO_MANY_FAILED_ORDERS',
        `More than ${MAX_FAILED_ORDERS} orders were refused; the last one: ${message}`,
      );
  }
  logger.warn({ store: store.domain, order: number, code }, `Shopify order set aside: ${message}`);
}

/**
 * Applies one order. One the CRM refuses is set aside (outcome 'failed') instead of stopping the
 * orders after it. Shopify, network and database errors are thrown.
 */
async function applyOrder(store, order) {
  try {
    const { outcome } = await upsertOrder(store, order);
    return outcome;
  } catch (error) {
    const problem = orderDataProblem(error);
    if (!problem) throw error;
    await rememberFailedOrder(store, order, problem);
    return 'failed';
  }
}

/**
 * Reads the orders set aside again and applies the ones that now fit. A catch-up passes its own start
 * as `before`, so an order it refused a moment ago waits for the next run. Without `before` every
 * set-aside order is tried (no cut-off from the clock: one taken now could fall in the same
 * millisecond as the last refusal and skip it).
 */
export async function retryFailedOrders(store, before = null) {
  const state = await ShopifyStoreState.findOne({ store: store.domain }).select('failedOrders').lean();
  let recovered = 0;
  for (const { shopifyId, number, lastAt } of state?.failedOrders ?? []) {
    if (before && lastAt >= before) continue; // refused a moment ago, in this same run
    const { order: node } = await shopifyGraphql(store, ORDER_QUERY, {
      id: `gid://shopify/Order/${shopifyId}`,
    });
    if (!node) {
      logger.warn({ store: store.domain, order: number }, 'Shopify order set aside is gone from the store');
    } else {
      if ((await applyOrder(store, await readOrder(store, node))) === 'failed') continue;
      recovered += 1;
    }
    await clearFailedOrder(store, shopifyId);
  }
  return recovered;
}

/**
 * Reads the store's orders changed since `since` and applies them (apply: false only counts:
 * orders, already in the CRM, buyers already customers, buyers without a phone). `failed` counts
 * the orders the CRM refused; they are kept in the store's state and tried again.
 */
export async function syncStore(store, { since = null, apply = true, onProgress } = {}) {
  const totals = {
    orders: 0,
    created: 0,
    updated: 0,
    unchanged: 0,
    failed: 0,
    knownCustomers: 0,
    newCustomers: 0,
    noPhone: 0,
  };
  for await (const order of ordersSince(store, since)) {
    totals.orders += 1;
    if (apply) {
      const outcome = await applyOrder(store, order);
      totals[outcome === 'stale' ? 'unchanged' : outcome] += 1;
    } else {
      const known = await Order.exists({ store: store.domain, shopifyId: order.shopifyId });
      totals[known ? 'updated' : 'created'] += 1;
      if (!order.contact.phone) totals.noPhone += 1;
      else {
        const hash = phoneHashFor(order.contact.phone);
        const customer = await Customer.exists({ $or: [{ phoneHash: hash }, { altPhoneHash: hash }] });
        totals[customer ? 'knownCustomers' : 'newCustomers'] += 1;
      }
    }
    if (onProgress && totals.orders % 100 === 0) onProgress(totals);
  }
  return totals;
}

// ---- Webhook subscriptions ----

const SUBSCRIPTIONS_QUERY = `{
  webhookSubscriptions(first: 50) { nodes { id topic uri } }
}`;
const CREATE_SUBSCRIPTION = `mutation Create($topic: WebhookSubscriptionTopic!, $uri: String!) {
  webhookSubscriptionCreate(topic: $topic, webhookSubscription: { uri: $uri, format: JSON }) {
    webhookSubscription { id topic }
    userErrors { field message }
  }
}`;

/** The topics pointing at this CRM, and any that point elsewhere. */
export async function listSubscriptions(store) {
  const nodes = (await shopifyGraphql(store, SUBSCRIPTIONS_QUERY)).webhookSubscriptions?.nodes ?? [];
  const ours = nodes.filter((node) => node.uri === config.shopify.webhookUrl).map((node) => node.topic);
  return { ours, others: nodes.filter((node) => node.uri !== config.shopify.webhookUrl) };
}

/** Creates the webhooks that are missing. Returns the topics it created. */
export async function ensureSubscriptions(store) {
  const { ours } = await listSubscriptions(store);
  const created = [];
  for (const topic of topicsFor(store)) {
    if (ours.includes(topic)) continue;
    const result = (
      await shopifyGraphql(store, CREATE_SUBSCRIPTION, { topic, uri: config.shopify.webhookUrl })
    ).webhookSubscriptionCreate;
    const problem = result?.userErrors?.[0]?.message;
    if (problem && !/already|taken/i.test(problem)) throw new Error(`${store.domain}: ${topic}: ${problem}`);
    created.push(topic);
  }
  await ShopifyStoreState.updateOne(
    { store: store.domain },
    { $set: { subscriptions: [...new Set([...ours, ...created])] } },
    { upsert: true },
  );
  return created;
}

// ---- Catch-up (every SHOPIFY_SYNC_MINUTES) ----

/** Takes the store's lease (null when another server holds it). */
async function takeLease(domain, now) {
  await ShopifyStoreState.updateOne(
    { store: domain },
    { $setOnInsert: { store: domain } },
    { upsert: true },
  ).catch(() => {});
  return ShopifyStoreState.findOneAndUpdate(
    { store: domain, $or: [{ lockedUntil: null }, { lockedUntil: { $lte: now } }] },
    { $set: { lockedUntil: new Date(now.getTime() + LEASE_MS) } },
    { returnDocument: 'before' },
  ).lean();
}

/**
 * One catch-up for one store: orders changed since the last run (with a 15 minute overlap), and
 * the webhook subscriptions. Orders the CRM refuses are set aside and tried again next time; the
 * sync point only moves on when every other order was applied. A store that was never connected
 * (no lastSyncedAt) is skipped: its first sync is `npm run shopify -- connect`, then a check-first
 * backfill.
 */
export async function catchUpStore(store, now = new Date()) {
  const state = await takeLease(store.domain, now);
  if (!state) return { skipped: 'locked' };
  try {
    if (!state.lastSyncedAt) return { skipped: 'not_connected' };
    const created = await ensureSubscriptions(store);
    if (created.length > 0)
      logger.warn(
        { store: store.domain },
        `Shopify: webhook(s) ${created.join(', ')} were missing and were added again`,
      );
    const since = new Date(state.lastSyncedAt.getTime() - OVERLAP_MS);
    const startedAt = new Date();
    const totals = await syncStore(store, { since });
    totals.recovered = await retryFailedOrders(store, startedAt);
    if (checkoutsOn(store)) {
      // Reminders are an extra: a problem reading checkouts never holds up the orders.
      try {
        totals.checkouts = await catchUpCheckouts(store, since);
      } catch (error) {
        logger.error(
          { store: store.domain, code: error.code },
          `Shopify checkouts not read: ${error.message}`,
        );
      }
    }
    if (deliveriesOn(store)) {
      try {
        totals.delivered = await catchUpDeliveries(store, now);
      } catch (error) {
        logger.error(
          { store: store.domain, code: error.code },
          `Shopify deliveries not read: ${error.message}`,
        );
      }
    }
    await ShopifyStoreState.updateOne(
      { store: store.domain },
      { $set: { lastSyncedAt: now, lastSyncRunAt: new Date(), lastError: null } },
    );
    return totals;
  } catch (error) {
    await ShopifyStoreState.updateOne(
      { store: store.domain },
      {
        $set: {
          lastSyncRunAt: new Date(),
          lastError: {
            code: error.code ?? 'ERROR',
            message: String(error.message).slice(0, 300),
            at: new Date(),
          },
        },
      },
    );
    throw error;
  } finally {
    await ShopifyStoreState.updateOne({ store: store.domain }, { $set: { lockedUntil: null } });
  }
}

/** Marks the store connected: catch-ups start from now. */
export async function markConnected(domain, at = new Date()) {
  await ShopifyStoreState.updateOne({ store: domain }, { $setOnInsert: { store: domain } }, { upsert: true });
  await ShopifyStoreState.updateOne({ store: domain, lastSyncedAt: null }, { $set: { lastSyncedAt: at } });
}

let timer = null;

export async function catchUpAllStores() {
  for (const store of config.shopify.stores) {
    try {
      const result = await catchUpStore(store);
      if (result.orders > 0)
        logger.info(
          { store: store.domain },
          `Shopify catch-up: ${result.orders} order(s) checked, ${result.created} new${result.failed ? `, ${result.failed} set aside` : ''}`,
        );
    } catch (error) {
      logger.error(
        { store: store.domain, code: error.code },
        `Shopify catch-up failed: ${String(error.message).slice(0, 300)}`,
      );
    }
  }
  await syncAllProducts(config.shopify.stores);
  await linkWaitingSkus().catch((error) =>
    logger.error({ err: error }, 'Shopify: linking waiting items failed'),
  );
  await applyResolvedSoon();
}

export function startShopifySync() {
  if (!config.shopify.enabled) return false;
  const first = setTimeout(catchUpAllStores, 2 * MINUTE);
  first.unref();
  timer = setInterval(catchUpAllStores, config.shopify.syncIntervalMs);
  timer.unref();
  return true;
}

export function stopShopifySync() {
  clearInterval(timer);
  timer = null;
}
