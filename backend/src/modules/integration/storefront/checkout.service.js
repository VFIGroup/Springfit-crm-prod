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
import { BUYER_ISSUES } from '../shopify/shopify.buyer.js';
import { cartTokenOf, checkoutFields, checkoutFromGraphql } from '../shopify/shopify.mapper.js';
import { trustedLink } from './storefront.links.js';
import { CHECKOUT_KEEP_MS, LISTED_LATE_MS, ShopifyCheckout, StorefrontVisitor } from './storefront.models.js';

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

const NOBODY = { phoneEnc: null, phoneHash: null, phoneMasked: null, name: '', byContact: false };

/** The person to keep on a checkout: { phone fields, name }, or {} to leave them as they are. */
function personToKeep(known, { buyer, byContact = false }, same) {
  if (same && known.phoneHash) return {};
  return buyer.phone ? { ...phoneFields(buyer.phone), name: buyer.name.slice(0, 120), byContact } : NOBODY;
}

const TOKEN_REF = 'token:';
const cartHashFor = (brand, token) => (token ? blindIndex(`cart:${brand}:${token}`) : null);

/** The products of a checkout, to see whether two copies hold the same. */
const contentsOf = (items) =>
  items
    .map((item) => `${item.variantId ?? item.title}:${item.quantity}`)
    .sort()
    .join('|');

/** Began after that purchase? Shopify's list may be late with the time, webhooks (with a token) aren't. */
const beganAfter = ({ startedAt }, boughtAt, tokenHash) =>
  Boolean(boughtAt) && startedAt.getTime() > boughtAt.getTime() + (tokenHash ? 0 : LISTED_LATE_MS);

/**
 * The saved copy of this checkout: { known, twins }. Webhooks name a checkout by its token, the Admin
 * API by its id, and both by the cart it came from. `twins` are other copies of it, from when the two
 * had nothing in common yet.
 */
async function findSaved(store, checkout, { tokenHash, cartHash }) {
  const { shopifyId, buyer, startedAt } = checkout;
  const own = { brand: store.brand, store: store.domain };
  const names = [
    shopifyId && { store: store.domain, shopifyId },
    tokenHash && { ...own, tokenHash },
    cartHash && { ...own, cartHash },
  ].filter(Boolean);
  const isNamed = (row) =>
    (shopifyId && row.shopifyId === shopifyId) || (tokenHash && row.tokenHash === tokenHash);
  const found = await ShopifyCheckout.find({ $or: names }).lean();
  // A cart used again after it was bought is a new checkout.
  const boughtAt = checkout.completedAt ?? found.find(isNamed)?.completedAt;
  const rows = found.filter(
    (row) =>
      isNamed(row) ||
      !(beganAfter(checkout, row.completedAt, tokenHash) || beganAfter(row, boughtAt, row.tokenHash)),
  );
  if (rows.length) {
    const rank = (row) => (tokenHash && row.tokenHash === tokenHash ? 2 : row.tokenHash ? 1 : 0);
    const [known, ...twins] = rows.sort((x, y) => rank(y) - rank(x));
    return { known, twins };
  }
  if (!buyer.phone) return { known: null, twins: [] };
  // Without a cart on one side (an app that may not read the link gets none): the other source's copy
  // of the same person, begun at the same second, or with the same products just before it was listed.
  const [from, to] = tokenHash
    ? [startedAt, new Date(startedAt.getTime() + LISTED_LATE_MS)]
    : [new Date(startedAt.getTime() - LISTED_LATE_MS), startedAt];
  const others = await ShopifyCheckout.find({
    ...own,
    phoneHash: phoneHashFor(buyer.phone),
    startedAt: { $gte: from, $lte: to },
    // Only a copy from the other source: two tokens, or two ids, are two checkouts.
    ...(tokenHash && { tokenHash: null }),
    ...(shopifyId && { shopifyId: { $regex: `^${TOKEN_REF}` } }),
    ...(cartHash && { cartHash: null }), // two carts are two checkouts
  }).lean();
  const apart = (row) => Math.abs(row.startedAt - startedAt);
  const [known = null] = others
    .filter((row) => apart(row) === 0 || contentsOf(row.items) === contentsOf(checkout.items))
    .sort((x, y) => apart(x) - apart(y));
  return { known, twins: [] };
}

/**
 * What to change on a saved checkout: { set, outcome }, or null when this version is older. Webhooks
 * know best who is buying and when; the list's times are late and it reads fewer fields.
 */
function changesFor(known, checkout, { tokenHash, now }) {
  const { buyer, activityAt } = checkout;
  const older = activityAt < known.activityAt;
  const same = activityAt.getTime() === known.activityAt.getTime();
  const contents = { items: checkout.items, total: checkout.total, currency: checkout.currency };
  const seen = { seenAt: now, expiresAt: new Date(now.getTime() + CHECKOUT_KEEP_MS) };

  if (known.tokenHash && !tokenHash) {
    // The list's copy of a checkout the webhooks brought: it never moves its times. It can't read the
    // contact: a number typed there goes only when the list shows that it's for someone else. A missing
    // number comes back only when it is the Shopify customer's own. A known one is never replaced.
    const unclear =
      !older &&
      !same &&
      known.phoneHash &&
      buyer.issue === BUYER_ISSUES.UNCLEAR &&
      (checkout.forSomeoneElse || !known.byContact);
    const found = !older && !known.phoneHash && checkout.customersOwn;
    const isNew = known.shopifyId.startsWith(TOKEN_REF);
    return {
      set: {
        ...(!older && checkout.items.length && contents),
        ...(unclear && NOBODY),
        ...(found && { ...personToKeep(known, checkout, same), ...seen }), // the quiet time starts now
      },
      outcome: isNew || unclear || found ? 'updated' : 'unchanged',
    };
  }
  if (tokenHash && !known.tokenHash) {
    // The first webhook of a checkout only the list had brought: from here on its times count.
    const nothingYet = older && buyer.issue === BUYER_ISSUES.NO_PHONE; // from before the number was typed
    return {
      set: {
        startedAt: checkout.startedAt,
        activityAt,
        ...contents,
        ...(nothingYet ? {} : personToKeep(known, checkout, same)),
        ...(!older && !same && seen),
      },
      outcome: 'updated',
    };
  }
  if (older) return null;
  return {
    set: { activityAt, ...contents, ...personToKeep(known, checkout, same), ...(!same && seen) },
    outcome: same ? 'unchanged' : 'updated',
  };
}

/** Saves one checkout (from checkoutFromWebhook or checkoutFromGraphql). Returns { outcome }. */
export async function saveCheckout(store, checkout, now = new Date()) {
  const tokenHash = checkoutTokenHash(store.brand, checkout.token);
  const cartHash = cartHashFor(store.brand, checkout.cartToken);
  const shopifyId = checkout.shopifyId ?? (tokenHash && `${TOKEN_REF}${tokenHash}`);
  if (!shopifyId) return { outcome: 'no_reference' };
  const link = trustedLink(store.brand, checkout.recoveryUrl);
  if (checkout.recoveryUrl && !link)
    logger.warn({ store: store.domain }, 'Checkout link left out: it is not on one of the brand’s own sites');
  const names = {
    ...(checkout.shopifyId && { shopifyId }),
    ...(tokenHash && { tokenHash }),
    ...(cartHash && { cartHash }),
    ...(link && { recoveryUrlEnc: encryptField(link) }),
  };
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const { known, twins } = await findSaved(store, checkout, { tokenHash, cartHash });
    if (!known && !checkout.buyer.phone) return { outcome: checkout.buyer.issue };
    const completedAt = checkout.completedAt ?? twins.find((row) => row.completedAt)?.completedAt;
    const completes = Boolean(completedAt && !known?.completedAt);
    const completion = completes ? { completedAt, closedAt: now } : {};
    const customer = checkout.customerId ? { customerId: checkout.customerId } : {};
    try {
      if (!known) {
        await ShopifyCheckout.create({
          store: store.domain,
          brand: store.brand,
          shopifyId,
          startedAt: checkout.startedAt,
          activityAt: checkout.activityAt,
          items: checkout.items,
          total: checkout.total,
          currency: checkout.currency,
          seenAt: now,
          expiresAt: new Date(now.getTime() + CHECKOUT_KEEP_MS),
          ...customer,
          ...personToKeep({}, checkout, false),
          ...names,
          ...completion,
        });
        return { outcome: completes ? 'completed' : 'created' };
      }
      const changes = changesFor(known, checkout, { tokenHash, now });
      if (!changes && !completes) return { outcome: 'stale' };
      const set = {
        ...names,
        ...completion,
        ...(changes && { brand: store.brand, ...customer, ...changes.set }),
      };
      // One of them is enough. Only the list's copies go: a webhook's has times of its own.
      if (twins.length)
        await ShopifyCheckout.deleteMany({ _id: { $in: twins.map((row) => row._id) }, tokenHash: null });
      if (twins.some((row) => row.tokenHash)) delete set.cartHash; // that one is the cart's
      // Only over the version just read: another delivery saved meanwhile means reading again.
      const saved = await ShopifyCheckout.updateOne(
        { _id: known._id, updatedAt: known.updatedAt },
        { $set: set },
      );
      if (!saved.matchedCount) continue;
      if (known.phoneHash && 'phoneHash' in set && set.phoneHash !== known.phoneHash)
        await forgetBrowsers(store.brand, known);
      return { outcome: completes ? 'completed' : changes.outcome };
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
export async function recordPurchase(
  store,
  { checkoutToken, cartToken, phones = [], placedAt },
  now = new Date(),
) {
  const tokenHash = checkoutTokenHash(store.brand, checkoutToken);
  const cartHash = cartHashFor(store.brand, cartTokenOf(cartToken));
  const copies = [
    tokenHash && { tokenHash },
    // Later changes of the order don't finish a new checkout from the same cart.
    cartHash && { cartHash, startedAt: { $lte: new Date(placedAt.getTime() + LISTED_LATE_MS) } },
  ].filter(Boolean);
  if (copies.length) {
    await ShopifyCheckout.updateMany(
      { brand: store.brand, completedAt: null, $or: copies },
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
