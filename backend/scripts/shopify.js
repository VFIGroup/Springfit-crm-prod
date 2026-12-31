/**
 * Shopify stores (online orders): setup and day-to-day tools. Stores, client ids and secrets are
 * set in .env (SHOPIFY_STORES, SHOPIFY_CLIENT_IDS, SHOPIFY_CLIENT_SECRETS).
 *
 *   npm run shopify -- check                 Can the CRM sign in to each store, with the right
 *                                            permissions? Which webhooks point here? Saves nothing.
 *   npm run shopify -- connect [--store x]   Add the order webhooks, and start the regular catch-up
 *   npm run shopify -- sync [--store x] [--since 2026-01-01] [--apply]
 *                                            Read past orders. Without --apply it only counts
 *                                            (new orders, buyers already customers, no phone).
 *   npm run shopify -- status                What has come in, and what is stuck (and why)
 *   npm run shopify -- retry                 Try failed webhook deliveries again
 *   npm run shopify -- import-products --brand amore --file products_export.csv [--apply]
 *                                            Products from a Shopify export file, for a store the CRM
 *                                            can't read (counts first; --apply saves them)
 *   npm run shopify -- products [--store x]  Read each store's products (needs read_products), used to
 *                                            group item codes by product (also done at each catch-up)
 */
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { config } from '#config/env.js';
import { Order } from '#modules/customer/order.model.js';
import { accessToken, shopifyGraphql, storeFor } from '#modules/integration/shopify/shopify.client.js';
import { deliveriesOn, probeDeliveries } from '#modules/integration/shopify/shopify.deliveries.js';
import { checkoutsOn, probeCheckouts } from '#modules/integration/storefront/checkout.service.js';
import { callbackUrl, installUrl } from '#modules/integration/shopify/shopify.oauth.js';
import { ShopifyEvent, ShopifySku, ShopifyStoreState } from '#modules/integration/shopify/shopify.models.js';
import { linkWaitingSkus } from '#modules/integration/shopify/shopify.orders.js';
import {
  productsFromExport,
  saveStoreProducts,
  syncCatalog,
  syncProducts,
} from '#modules/integration/shopify/shopify.products.js';
import { parseCsv } from '#utils/csv.js';
import {
  ensureSubscriptions,
  listSubscriptions,
  markConnected,
  syncStore,
  topicsFor,
} from '#modules/integration/shopify/shopify.sync.js';
import { drainShopifyEvents, retryFailedShopifyEvents } from '#modules/integration/shopify/shopify.worker.js';
import { fail, withDatabase } from './cli.js';
import { bad, formatDate, heading, info, ok } from './inbound-tools.js';

const USAGE =
  'npm run shopify -- <check | connect | sync | status | retry | products | import-products> [--brand x] [--file x.csv] [--store x.myshopify.com] [--since YYYY-MM-DD] [--apply]';
const NEEDED_SCOPES = ['read_orders', 'read_all_orders', 'read_customers'];

const { positionals, values: flags } = parseArgs({
  allowPositionals: true,
  options: {
    store: { type: 'string' },
    brand: { type: 'string' },
    file: { type: 'string' },
    since: { type: 'string' },
    apply: { type: 'boolean', default: false },
  },
});

function pickStores() {
  if (!config.shopify.enabled) {
    fail(
      'No Shopify stores are set up. Add SHOPIFY_STORES, SHOPIFY_CLIENT_IDS and SHOPIFY_CLIENT_SECRETS to .env.',
    );
    return [];
  }
  if (!flags.store) return config.shopify.stores;
  const store = storeFor(flags.store);
  if (!store) fail(`${flags.store} is not in SHOPIFY_STORES`);
  return store ? [store] : [];
}

const SAMPLE_ORDER = `{ orders(first: 1, sortKey: CREATED_AT, reverse: true) { nodes { name createdAt
  billingAddress { phone city } shippingAddress { phone } email } } }`;

async function check() {
  for (const store of pickStores()) {
    heading(`${store.domain} (${store.brand})`);
    let scopes;
    try {
      let linked;
      ({ scopes, linked } = await accessToken(store));
      ok(`Signed in with the app (${linked ? 'install link, renews itself' : 'client credentials'})`);
    } catch (error) {
      bad(error.message);
      info('Check the client id and secret, that the app is installed on this store, and that the');
      info('app and the store are in the same Dev Dashboard organization.');
      info('If the app had to be made in another organization, connect it by install link instead:');
      info(`  App URL: ${installUrl()}`);
      info(`  Allowed redirection URL: ${callbackUrl()}`);
      info("  Then open the app's custom install link and approve it.");
      continue;
    }
    const missing = NEEDED_SCOPES.filter((scope) => !scopes.includes(scope));
    if (missing.length)
      bad(`Missing permissions: ${missing.join(', ')} (add them to the app, release, reinstall)`);
    else ok(`Permissions: ${NEEDED_SCOPES.join(', ')}`);

    const { data, errors } = await shopifyGraphql(store, SAMPLE_ORDER, {}, { withErrors: true });
    const last = data?.orders?.nodes?.[0];
    if (errors.length) {
      bad('Shopify hides some order fields from the app:');
      for (const error of errors.slice(0, 3)) info(error.message.slice(0, 200));
      info('Turn on protected customer data (name, email, phone, address) in the app, then release again.');
    } else if (last) {
      const hasPhone = Boolean(last.billingAddress?.phone || last.shippingAddress?.phone);
      ok(
        `Latest order ${last.name} (${formatDate(last.createdAt)}): phone ${hasPhone ? 'readable' : 'not on this order'}`,
      );
    } else info('No orders yet.');

    // For shopping reminders (docs/whatsapp-automations.md): can checkouts be read, before switching on?
    try {
      const { link, checkout } = await probeCheckouts(store);
      const state = checkoutsOn(store) ? 'switched on' : 'not switched on (SHOPIFY_CHECKOUT_STORES)';
      ok(
        `Checkouts readable, ${state}${checkout ? `: the last one has ${checkout.hasPhone ? 'a phone of the buyer' : 'no sure phone of the buyer'}` : ': none in 90 days'}`,
      );
      if (!link)
        info(
          'Recovery links are refused: ask for all four protected customer fields (else cart links are used).',
        );
      else if (checkout && !checkout.hasLink)
        info('Its recovery link is not on this brand’s own site (WEBSITE_ORIGIN_BRANDS).');
    } catch (error) {
      info(`Checkouts can’t be read: ${error.message}`);
    }

    // For the “Order delivered” automation: does Shopify know when parcels arrive?
    try {
      const { shipped, delivered } = await probeDeliveries(store);
      const state = deliveriesOn(store) ? 'switched on' : 'not switched on (SHOPIFY_DELIVERY_STORES)';
      ok(`Deliveries readable, ${state}: ${delivered} of the last ${shipped} shipped orders are delivered`);
      if (shipped && !delivered)
        info('Shopify isn’t told about deliveries: “Order delivered” would stay silent.');
    } catch (error) {
      info(`Deliveries can’t be read: ${error.message}`);
    }

    const { ours, others } = await listSubscriptions(store);
    const missingTopics = topicsFor(store).filter((topic) => !ours.includes(topic));
    if (missingTopics.length) bad(`Webhooks to this CRM missing: ${missingTopics.join(', ')} (run connect)`);
    else ok(`Webhooks: ${ours.join(', ')} -> ${config.shopify.webhookUrl}`);
    if (others.length) info(`${others.length} other webhook(s) on this app point elsewhere`);
  }
}

async function connect() {
  for (const store of pickStores()) {
    heading(`${store.domain} (${store.brand})`);
    try {
      const created = await ensureSubscriptions(store);
      ok(created.length ? `Added webhooks: ${created.join(', ')}` : 'Webhooks already in place');
      await markConnected(store.domain);
      ok(
        `Connected: new and changed orders arrive live, plus a catch-up every ${config.shopify.syncIntervalMs / 60000} min`,
      );
      info('Past orders: npm run shopify -- sync (counts first), then sync --apply');
    } catch (error) {
      bad(error.message);
    }
  }
}

async function sync() {
  let since = null;
  if (flags.since) {
    since = new Date(`${flags.since}T00:00:00+05:30`);
    if (Number.isNaN(since.getTime())) return fail('--since must look like 2026-01-01');
  }
  for (const store of pickStores()) {
    heading(
      `${store.domain} (${store.brand}): orders ${since ? `changed since ${flags.since}` : 'all time'}${flags.apply ? '' : ' (counting only)'}`,
    );
    try {
      const totals = await syncStore(store, {
        since,
        apply: flags.apply,
        onProgress: (sofar) => info(`… ${sofar.orders} orders`),
      });
      if (flags.apply) {
        ok(
          `${totals.orders} orders read: ${totals.created} new, ${totals.updated} updated, ${totals.unchanged} unchanged`,
        );
        if (totals.failed)
          bad(`${totals.failed} refused and set aside (see status); each catch-up tries them again`);
      } else {
        ok(`${totals.orders} orders: ${totals.created} not in the CRM yet, ${totals.updated} already in`);
        info(
          `Buyers: ${totals.knownCustomers} already customers, ${totals.newCustomers} new, ${totals.noPhone} without a phone`,
        );
        info('Nothing was saved. Run again with --apply to bring them in.');
      }
    } catch (error) {
      bad(error.message);
    }
  }
  if (flags.apply) {
    await linkWaitingSkus();
    const waiting = await ShopifySku.countDocuments({ product: null, noWarranty: false });
    if (waiting) info(`${waiting} item code(s) wait for a product: Products -> Shopify items`);
  }
}

async function status() {
  for (const store of pickStores()) {
    heading(`${store.domain} (${store.brand})`);
    const state = await ShopifyStoreState.findOne({ store: store.domain }).lean();
    info(`Connected:     ${state?.lastSyncedAt ? 'yes' : 'no (run connect)'}`);
    info(`Last webhook:  ${formatDate(state?.lastWebhookAt)}`);
    info(
      `Last catch-up: ${formatDate(state?.lastSyncRunAt)}${state?.lastError ? `  ✖ ${state.lastError.message}` : ''}`,
    );
    info(`Orders:        ${await Order.countDocuments({ store: store.domain })}`);
    const counts = await ShopifyEvent.aggregate([
      { $match: { store: store.domain } },
      { $group: { _id: '$status', count: { $sum: 1 } } },
    ]);
    info(`Deliveries:    ${counts.map(({ _id, count }) => `${_id} ${count}`).join(', ') || 'none yet'}`);
    for (const order of state?.failedOrders ?? [])
      info(
        `  ✖ order ${order.number} set aside: ${order.message} (${order.attempts}×, last ${formatDate(order.lastAt)})`,
      );
    const failed = await ShopifyEvent.find({ store: store.domain, status: 'failed' })
      .sort({ updatedAt: -1 })
      .limit(5)
      .lean();
    for (const event of failed)
      info(`  ✖ ${event.topic} ${formatDate(event.updatedAt)}: ${event.error?.message}`);
  }
  info(
    `\nItem codes waiting for a product: ${await ShopifySku.countDocuments({ product: null, noWarranty: false })}`,
  );
}

async function retry() {
  const count = await retryFailedShopifyEvents();
  ok(`${count} failed deliveries queued again`);
  if (count) ok(`${await drainShopifyEvents()} processed`);
}

async function products() {
  for (const store of pickStores()) {
    heading(`${store.domain} (${store.brand})`);
    try {
      const result = await syncProducts(store);
      if (result.skipped)
        info('Not allowed to read products: add read_products to the app, release, approve in the store.');
      else {
        ok(`${result.products} products, ${result.variants} sizes read`);
        ok(`Catalog: ${result.added} product(s) added, ${result.linked} item code(s) linked`);
      }
    } catch (error) {
      bad(error.message);
    }
  }
}

async function importProducts() {
  const { brand, file } = flags;
  if (!brand || !file) return fail('Give --brand and --file');
  const products = productsFromExport(parseCsv(readFileSync(file, 'utf8')));
  const store = config.shopify.stores.find((item) => item.brand === brand)?.domain ?? `file:${brand}`;
  heading(`${brand}: ${products.length} products in the file`);
  for (const product of products) {
    const mrps = product.variants.map((variant) => variant.mrp).filter(Boolean);
    const range = mrps.length ? `MRP ₹${Math.min(...mrps)}–₹${Math.max(...mrps)}` : 'no MRP';
    info(`${product.status.padEnd(8)} ${product.title}: ${product.variants.length} sizes, ${range}`);
  }
  if (!flags.apply) return info('\nNothing was saved. Run again with --apply to add them to the catalog.');
  await saveStoreProducts(store, brand, products);
  const result = await syncCatalog(brand);
  ok(`Catalog: ${result.added} added, ${result.removed} removed, ${result.linked} item code(s) linked`);
}

const COMMANDS = {
  check,
  connect,
  sync,
  status,
  retry,
  products,
  'import-products': importProducts,
};
const command = COMMANDS[positionals[0]];
if (!command) fail(`Usage: ${USAGE}`);
else await withDatabase(command);
