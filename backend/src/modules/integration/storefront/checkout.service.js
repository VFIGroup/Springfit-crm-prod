/**
 * Keeps the checkouts of the stores in SHOPIFY_CHECKOUT_STORES (for shopping reminders). They come
 * from the store itself: the checkouts/create and checkouts/update webhooks (signed, queued like
 * orders) and the catch-up. The same checkout can arrive any number of times, in any order.
 *
 * The phone number and name are the buyer's own, never the delivery person's (shopify.buyer.js). A
 * checkout without a sure number isn't kept: nobody may be messaged. Once one is given, the next
 * update brings the whole checkout again.
 */
import { config } from '#config/env.js';
import { logger } from '#config/logger.js';
import { phoneFields, phoneHashFor } from '#utils/contact.js';
import { blindIndex, encryptField } from '#utils/field-encryption.js';
import { shopifyGraphql } from '../shopify/shopify.client.js';
import { checkoutFields, checkoutFromGraphql } from '../shopify/shopify.mapper.js';
import { trustedLink } from './storefront.links.js';
import { CHECKOUT_KEEP_MS, ShopifyCheckout, StorefrontVisitor } from './storefront.models.js';

const DUPLICATE_KEY = 11000;

export const checkoutsOn = (store) => config.shopify.checkoutStores.has(store.domain);
export const checkoutTokenHash = (brand, token) => (token ? blindIndex(`checkout:${brand}:${token}`) : null);

/** What this server receives for a brand: { checkouts, website }. */
export function shoppingFeeds(brand) {
  return {
    checkouts: config.shopify.stores.some((store) => store.brand === brand && checkoutsOn(store)),
    website: [...config.storefront.trackingKeys.values()].includes(brand),
  };
}

const NOBODY = { phoneEnc: null, phoneHash: null, phoneMasked: null, name: '' };

/** The person to keep on a checkout: { phone fields, name }, or {} to leave them as they are. */
function personToKeep(known, buyer, same) {
  // The catch-up reads fewer fields than the webhook: the same version again teaches nothing new.
  if (same && known.phoneHash) return {};
  return buyer.phone ? { ...phoneFields(buyer.phone), name: buyer.name.slice(0, 120) } : NOBODY;
}

const TOKEN_REF = 'token:';

/**
 * The saved copy of this checkout, or null. Webhooks name a checkout by its token only and the Admin
 * API by its id only, so the two meet by the same person starting at the same second. When they don't
 * meet, the checkout is kept twice: still one reminder (one journey per person).
 */
async function findSaved(store, { shopifyId, buyer, startedAt }, tokenHash) {
  const byId = shopifyId && (await ShopifyCheckout.findOne({ store: store.domain, shopifyId }).lean());
  if (byId) return byId;
  const own = { brand: store.brand, store: store.domain };
  const byToken = tokenHash && (await ShopifyCheckout.findOne({ ...own, tokenHash }).lean());
  if (byToken || !buyer.phone) return byToken || null;
  return ShopifyCheckout.findOne({
    ...own,
    phoneHash: phoneHashFor(buyer.phone),
    startedAt,
    // Only a copy from the other source: two tokens, or two ids, are two checkouts.
    ...(tokenHash && { tokenHash: null }),
    ...(shopifyId && { shopifyId: { $regex: `^${TOKEN_REF}` } }),
  }).lean();
}

/** Saves one checkout (from checkoutFromWebhook or checkoutFromGraphql). Returns { outcome }. */
export async function saveCheckout(store, checkout, now = new Date()) {
  const tokenHash = checkoutTokenHash(store.brand, checkout.token);
  const shopifyId = checkout.shopifyId ?? (tokenHash && `${TOKEN_REF}${tokenHash}`);
  if (!shopifyId) return { outcome: 'no_reference' };
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const known = await findSaved(store, checkout, tokenHash);
    if (!known && !checkout.buyer.phone) return { outcome: checkout.buyer.issue };
    const completes = Boolean(checkout.completedAt && !known?.completedAt);
    const older = known && checkout.activityAt < known.activityAt;
    const same = known && checkout.activityAt.getTime() === known.activityAt.getTime();
    if (older && !completes) return { outcome: 'stale' };
    const link = trustedLink(store.brand, checkout.recoveryUrl);
    if (checkout.recoveryUrl && !link)
      logger.warn(
        { store: store.domain },
        'Checkout link left out: it is not on one of the brand’s own sites',
      );
    const person = older ? {} : personToKeep(known, checkout.buyer, Boolean(same));
    const set = {
      ...(completes && { completedAt: checkout.completedAt, closedAt: now }),
      ...(tokenHash && { tokenHash }),
      ...(link && { recoveryUrlEnc: encryptField(link) }),
      ...(!older && {
        brand: store.brand,
        activityAt: checkout.activityAt,
        items: checkout.items,
        total: checkout.total,
        currency: checkout.currency,
        ...(checkout.customerId && { customerId: checkout.customerId }),
        ...person,
        ...(!same && { seenAt: now, expiresAt: new Date(now.getTime() + CHECKOUT_KEEP_MS) }),
      }),
    };
    try {
      if (!known) {
        await ShopifyCheckout.create({
          store: store.domain,
          shopifyId,
          startedAt: checkout.startedAt,
          ...set,
        });
        return { outcome: completes ? 'completed' : 'created' };
      }
      // Only over the version just read: another delivery saved meanwhile means reading again.
      const saved = await ShopifyCheckout.updateOne(
        { _id: known._id, updatedAt: known.updatedAt },
        { $set: set },
      );
      if (!saved.matchedCount) continue;
      if (known.phoneHash && 'phoneHash' in person && person.phoneHash !== known.phoneHash)
        await forgetBrowsers(store.brand, known);
      return { outcome: completes ? 'completed' : same ? 'unchanged' : 'updated' };
    } catch (error) {
      if (error?.code !== DUPLICATE_KEY) throw error; // two deliveries of a new checkout at once
    }
  }
  throw new Error('A checkout kept changing while it was being saved');
}

/** The number wasn't the buyer's after all (or changed): browsers known by it are unknown again. */
const forgetBrowsers = (brand, { tokenHash, phoneHash }) =>
  tokenHash &&
  StorefrontVisitor.deleteMany({ brand, identifiedBy: 'checkout', identityRef: tokenHash, phoneHash });

/**
 * An order arrived: its checkout is finished and its buyer's cart is done with. Called for every
 * order delivery before the order itself is applied, so an order the CRM refuses still counts.
 */
export async function recordPurchase(store, { checkoutToken, phones = [], placedAt }, now = new Date()) {
  const tokenHash = checkoutTokenHash(store.brand, checkoutToken);
  if (tokenHash) {
    await ShopifyCheckout.updateMany(
      { brand: store.brand, tokenHash, completedAt: null },
      { $set: { completedAt: placedAt, closedAt: now } },
    );
  }
  const phoneHashes = phones.filter(Boolean).map(phoneHashFor);
  if (phoneHashes.length) {
    await StorefrontVisitor.updateMany(
      {
        brand: store.brand,
        phoneHash: { $in: phoneHashes },
        $or: [{ purchasedAt: null }, { purchasedAt: { $lt: placedAt } }],
      },
      { $set: { purchasedAt: placedAt } },
    );
  }
}

const query = (withLink) => `query Checkouts($first: Int!, $after: String, $query: String) {
  abandonedCheckouts(first: $first, after: $after, query: $query, sortKey: CREATED_AT) {
    pageInfo { hasNextPage endCursor }
    nodes { ${checkoutFields(withLink)} }
  }
}`;

/**
 * Read-only, for `npm run shopify -- check`: may the app read the store's checkouts, and their
 * recovery links? { link, checkout: { at, hasPhone, hasLink } | null }. Saves nothing.
 */
export async function probeCheckouts(store) {
  const since = new Date(Date.now() - CHECKOUT_KEEP_MS);
  const variables = { first: 1, after: null, query: `updated_at:>='${since.toISOString()}'` };
  let link = true;
  let page;
  try {
    page = (await shopifyGraphql(store, query(true), variables)).abandonedCheckouts;
  } catch (error) {
    if (error.code !== 'ACCESS_DENIED') throw error;
    link = false;
    page = (await shopifyGraphql(store, query(false), variables)).abandonedCheckouts;
  }
  const checkout = page.nodes[0] ? checkoutFromGraphql(page.nodes[0]) : null;
  return {
    link,
    checkout: checkout && {
      at: checkout.startedAt,
      hasPhone: Boolean(checkout.buyer.phone),
      hasLink: Boolean(trustedLink(store.brand, checkout.recoveryUrl)),
    },
  };
}

/**
 * Checkouts changed since `since`, through the Admin API: what a missed webhook would have brought.
 * An app without all four protected customer fields is refused the recovery link and gets nothing
 * at all (Shopify, from 1 January 2027), so it asks again without it.
 */
export async function catchUpCheckouts(store, since) {
  const totals = { checkouts: 0, saved: 0, link: true };
  const filter = `updated_at:>='${since.toISOString()}'`;
  let after = null;
  do {
    const variables = { first: 20, after, query: filter };
    let page;
    try {
      page = (await shopifyGraphql(store, query(totals.link), variables)).abandonedCheckouts;
    } catch (error) {
      if (error.code !== 'ACCESS_DENIED' || !totals.link) throw error;
      totals.link = false;
      page = (await shopifyGraphql(store, query(false), variables)).abandonedCheckouts;
    }
    for (const node of page.nodes) {
      totals.checkouts += 1;
      const { outcome } = await saveCheckout(store, checkoutFromGraphql(node));
      if (['created', 'updated', 'completed'].includes(outcome)) totals.saved += 1;
    }
    after = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null;
  } while (after);
  return totals;
}
