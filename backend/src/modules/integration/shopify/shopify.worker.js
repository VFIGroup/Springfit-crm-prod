/**
 * Applies queued Shopify webhook deliveries (shopify.models.js ShopifyEvent). Runs inside the API
 * process every 30 seconds, and straight away when a webhook arrives. Each delivery is claimed
 * atomically, so several server processes can run this side by side. Failures are retried with
 * back-off; the catch-up sync (shopify.sync.js) also picks up anything that never made it.
 */
import { config } from '#config/env.js';
import { logger } from '#config/logger.js';
import { decryptField } from '#utils/field-encryption.js';
import { ShopifyError, storeFor } from './shopify.client.js';
import { deliveriesOn, deliveredByWebhook, recordDelivery } from './shopify.deliveries.js';
import { orderDataProblem } from './shopify.errors.js';
import { checkoutsOn, recordPurchase, saveCheckout, shoppingFeeds } from '../storefront/checkout.service.js';
import { checkoutFromWebhook, fromWebhook } from './shopify.mapper.js';
import { ShopifyEvent, SHOPIFY_EVENT_STATUSES as STATUS } from './shopify.models.js';
import { upsertOrder } from './shopify.orders.js';

const MINUTE = 60 * 1000;
const RETRY_DELAYS_MS = [1, 5, 15, 60, 180, 720].map((minutes) => minutes * MINUTE);
const MAX_ATTEMPTS = RETRY_DELAYS_MS.length + 1;
const LOCK_MS = 5 * MINUTE;
const POLL_INTERVAL_MS = 30 * 1000;
const KEEP_FINISHED_MS = 30 * 24 * 60 * MINUTE;
// A checkout changes many times and the checkout itself is kept: its deliveries needn't be.
const KEEP_CHECKOUT_EVENTS_MS = 2 * 24 * 60 * MINUTE;

/** Topics whose body is an order. Anything else is stored as ignored. */
export const ORDER_TOPICS = new Set([
  'orders/create',
  'orders/updated',
  'orders/paid',
  'orders/cancelled',
  'orders/fulfilled',
  'orders/partially_fulfilled',
  'orders/edited',
]);

/** Topics whose body is a checkout (only for stores in SHOPIFY_CHECKOUT_STORES). */
export const CHECKOUT_TOPICS = new Set(['checkouts/create', 'checkouts/update']);

let timer = null;
let running = null;
let runAgain = false;
let stopping = false;

// Only stores this server has settings for: a server without them (the Mac's dev server shares
// the database) never takes deliveries meant for the live server.
function claimNext() {
  const now = new Date();
  return ShopifyEvent.findOneAndUpdate(
    {
      store: { $in: config.shopify.stores.map((store) => store.domain) },
      $or: [
        { status: STATUS.PENDING, nextAttemptAt: { $lte: now } },
        { status: STATUS.PROCESSING, lockedUntil: { $lte: now } },
      ],
    },
    {
      $set: { status: STATUS.PROCESSING, lockedUntil: new Date(now.getTime() + LOCK_MS) },
      $inc: { attempts: 1 },
    },
    { sort: { nextAttemptAt: 1 }, returnDocument: 'after' },
  );
}

async function handle(event) {
  const store = storeFor(event.store);
  if (!store)
    throw new ShopifyError('UNKNOWN_STORE', `${event.store} is no longer in SHOPIFY_STORES`, {
      retryable: false,
    });
  const isCheckout = CHECKOUT_TOPICS.has(event.topic) && checkoutsOn(store);
  if (!ORDER_TOPICS.has(event.topic) && !isCheckout)
    return { status: STATUS.IGNORED, outcome: 'topic_not_used' };
  if (!event.payloadEnc)
    throw new ShopifyError('NO_PAYLOAD', 'The delivery has no body', { retryable: false });
  let body;
  try {
    body = JSON.parse(decryptField(event.payloadEnc));
  } catch {
    throw new ShopifyError('BAD_PAYLOAD', 'The delivery body is not an order', { retryable: false });
  }
  if (isCheckout) {
    const { outcome } = await saveCheckout(store, checkoutFromWebhook(body));
    return { status: STATUS.DONE, outcome };
  }
  const normalized = fromWebhook(body);
  const feeds = shoppingFeeds(store.brand);
  if (feeds.checkouts || feeds.website) {
    // Before the order itself: whoever bought is not reminded, even if the order can't be applied.
    const { phone, altPhone } = normalized.contact;
    await recordPurchase(store, {
      checkoutToken: body.checkout_token,
      cartToken: body.cart_token,
      phones: [phone, altPhone],
      placedAt: normalized.placedAt,
    });
  }
  const { outcome, order: orderId } = await upsertOrder(store, normalized);
  if (deliveriesOn(store)) await recordDelivery(orderId, deliveredByWebhook(body));
  return { status: STATUS.DONE, outcome, order: orderId };
}

async function processOne(event) {
  try {
    const result = await handle(event);
    const now = new Date();
    await ShopifyEvent.updateOne(
      { _id: event._id, status: STATUS.PROCESSING },
      {
        $set: {
          status: result.status,
          outcome: result.outcome,
          order: result.order ?? null,
          payloadEnc: null, // applied: don't keep a second copy of the buyer's details
          error: null,
          lockedUntil: null,
          processedAt: now,
          expiresAt: new Date(
            now.getTime() + (CHECKOUT_TOPICS.has(event.topic) ? KEEP_CHECKOUT_EVENTS_MS : KEEP_FINISHED_MS),
          ),
        },
      },
    );
    logger.info(
      { store: event.store, topic: event.topic, outcome: result.outcome },
      'Shopify delivery applied',
    );
  } catch (error) {
    const giveUp = error.retryable === false || event.attempts >= MAX_ATTEMPTS;
    const code = typeof error.code === 'string' ? error.code : 'UNEXPECTED_ERROR';
    const message = orderDataProblem(error)?.message ?? String(error.message ?? error).slice(0, 500);
    await ShopifyEvent.updateOne(
      { _id: event._id, status: STATUS.PROCESSING },
      {
        $set: {
          status: giveUp ? STATUS.FAILED : STATUS.PENDING,
          nextAttemptAt: giveUp ? null : new Date(Date.now() + RETRY_DELAYS_MS[event.attempts - 1]),
          error: { code, message },
          lockedUntil: null,
          // Keep the body for `npm run shopify -- retry`, but not forever.
          ...(giveUp ? { expiresAt: new Date(Date.now() + KEEP_FINISHED_MS) } : {}),
        },
      },
    );
    const context = { store: event.store, topic: event.topic, attempts: event.attempts, code };
    if (!(error instanceof ShopifyError))
      logger.error({ ...context, err: error }, 'Shopify order: unexpected error');
    if (giveUp) logger.error(context, `Shopify order failed: ${message}`);
    else logger.warn(context, `Shopify order will be retried: ${message}`);
  }
}

export async function drainShopifyEvents() {
  let handled = 0;
  while (!stopping) {
    const event = await claimNext();
    if (!event) break;
    await processOne(event);
    handled += 1;
  }
  return handled;
}

/** Starts a run now, or right after the current one. Never rejects. */
export function processShopifyEventsSoon() {
  if (running) {
    runAgain = true;
    return running;
  }
  running = (async () => {
    try {
      do {
        runAgain = false;
        await drainShopifyEvents();
      } while (runAgain && !stopping);
    } catch (error) {
      logger.error({ err: error }, 'Shopify worker run failed; will try again on the next tick');
    } finally {
      running = null;
    }
  })();
  return running;
}

/** Starts the worker when this server has Shopify stores set up. Returns whether it did. */
export function startShopifyWorker() {
  if (!config.shopify.enabled) return false;
  stopping = false;
  timer = setInterval(processShopifyEventsSoon, POLL_INTERVAL_MS);
  timer.unref();
  processShopifyEventsSoon();
  return true;
}

export async function stopShopifyWorker() {
  stopping = true;
  clearInterval(timer);
  timer = null;
  await running;
}

/** Failed deliveries back in the queue (after fixing a setting). Returns how many. */
export async function retryFailedShopifyEvents() {
  const { modifiedCount } = await ShopifyEvent.updateMany(
    { status: STATUS.FAILED, payloadEnc: { $ne: null } },
    { $set: { status: STATUS.PENDING, nextAttemptAt: new Date(), attempts: 0, expiresAt: null } },
  );
  return modifiedCount;
}
