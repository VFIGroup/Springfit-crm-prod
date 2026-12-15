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
import { shopifyGraphql } from './shopify.client.js';
import { fromGraphql, fromGraphqlLine, ORDER_FIELDS } from './shopify.mapper.js';
import { ShopifyStoreState } from './shopify.models.js';
import { applyResolvedSoon, linkWaitingSkus, upsertOrder } from './shopify.orders.js';
import { syncAllProducts } from './shopify.products.js';

const MINUTE = 60 * 1000;
// Each page costs about 20 × (30 lines + a few) points: well under Shopify's 1,000 per query.
const PAGE_SIZE = 20;
const OVERLAP_MS = 15 * MINUTE;
const LEASE_MS = 30 * MINUTE;
export const WEBHOOK_TOPICS = Object.freeze(['ORDERS_CREATE', 'ORDERS_UPDATED']);

const ORDERS_QUERY = `query Orders($first: Int!, $after: String, $query: String) {
  orders(first: $first, after: $after, query: $query, sortKey: UPDATED_AT) {
    pageInfo { hasNextPage endCursor }
    nodes { ${ORDER_FIELDS} }
  }
}`;

const MORE_LINES_QUERY = `query MoreLines($id: ID!, $after: String) {
  order(id: $id) {
    lineItems(first: 100, after: $after) {
      pageInfo { hasNextPage endCursor }
      nodes { id sku title name variantTitle quantity currentQuantity originalUnitPriceSet { shopMoney { amount } } }
    }
  }
}`;

/** Every order changed since `since` (all orders when null), page by page. */
async function* ordersSince(store, since) {
  const query = since ? `updated_at:>='${since.toISOString()}'` : null;
  let after = null;
  do {
    const data = await shopifyGraphql(store, ORDERS_QUERY, { first: PAGE_SIZE, after, query });
    const page = data.orders;
    for (const node of page.nodes) {
      const order = fromGraphql(node);
      let lines = node.lineItems?.pageInfo;
      while (lines?.hasNextPage) {
        const more = (await shopifyGraphql(store, MORE_LINES_QUERY, { id: node.id, after: lines.endCursor }))
          .order?.lineItems;
        order.items.push(...(more?.nodes ?? []).map(fromGraphqlLine));
        lines = more?.pageInfo;
      }
      yield order;
    }
    after = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null;
  } while (after);
}

/**
 * Reads the store's orders changed since `since` and applies them (apply: false only counts:
 * orders, already in the CRM, buyers already customers, buyers without a phone).
 */
export async function syncStore(store, { since = null, apply = true, onProgress } = {}) {
  const totals = {
    orders: 0,
    created: 0,
    updated: 0,
    unchanged: 0,
    knownCustomers: 0,
    newCustomers: 0,
    noPhone: 0,
  };
  for await (const order of ordersSince(store, since)) {
    totals.orders += 1;
    if (apply) {
      const { outcome } = await upsertOrder(store, order);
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

/** The order topics pointing at this CRM, and any that point elsewhere. */
export async function listSubscriptions(store) {
  const nodes = (await shopifyGraphql(store, SUBSCRIPTIONS_QUERY)).webhookSubscriptions?.nodes ?? [];
  const ours = nodes.filter((node) => node.uri === config.shopify.webhookUrl).map((node) => node.topic);
  return { ours, others: nodes.filter((node) => node.uri !== config.shopify.webhookUrl) };
}

/** Creates the order webhooks that are missing. Returns the topics it created. */
export async function ensureSubscriptions(store) {
  const { ours } = await listSubscriptions(store);
  const created = [];
  for (const topic of WEBHOOK_TOPICS) {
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
 * the webhook subscriptions. A store that was never connected (no lastSyncedAt) is skipped: its
 * first sync is `npm run shopify -- connect`, then a check-first backfill.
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
    const totals = await syncStore(store, { since });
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
          `Shopify catch-up: ${result.orders} order(s) checked, ${result.created} new`,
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
