/**
 * Events from the shopping pixel on a brand's website (pixel-code.js): a product looked at, the cart
 * changed, a checkout started or finished.
 *
 * The call comes from a visitor's browser, so nothing in it is believed beyond what it can prove:
 *   - Who it is: only through a checkout token (long and random, and matched with a checkout the
 *     store sent us) or the signed-in customer's Shopify id (looked up in the store). A phone number
 *     or name in the request is never read. Anyone else is anonymous and nothing is stored.
 *   - What it is about: product ids only. Names, prices and links come from the store's own list.
 *   - When: this server's clock.
 * At worst a made-up event leads to a reminder about a real product to someone who agreed to
 * marketing, within the same limits as every automated message.
 */
import { z } from 'zod';
import { config } from '#config/env.js';
import { logger } from '#config/logger.js';
import { ApiError } from '#utils/api-error.js';
import { phoneFields } from '#utils/contact.js';
import { blindIndex } from '#utils/field-encryption.js';
import { normalizeCustomerPhone } from '#utils/phone.js';
import { shopifyGraphql } from '../shopify/shopify.client.js';
import { checkoutTokenHash } from './checkout.service.js';
import { ShopifyCheckout, StorefrontVisitor, VISITOR_KEEP_MS } from './storefront.models.js';

const MAX_LINES = 20;
const KEEP_EVENT_IDS = 30;

const digits = z.string().regex(/^\d{1,20}$/);
const line = z.object({
  p: digits.optional().catch(undefined),
  vr: digits.optional().catch(undefined),
  h: z
    .string()
    .max(255)
    .regex(/^[^\s/?#"'<>]+$/)
    .optional()
    .catch(undefined),
  q: z.coerce.number().int().min(0).max(99).catch(1),
});
const eventSchema = z.object({
  k: z.string().max(128),
  v: z.string().regex(/^[\w-]{8,100}$/),
  id: z.string().regex(/^[\w-]{6,100}$/),
  e: z.enum(['view', 'add', 'remove', 'cart', 'checkout', 'bought']),
  c: z
    .string()
    .regex(/^[\w-]{16,128}$/)
    .optional()
    .catch(undefined),
  u: digits.optional().catch(undefined),
  l: z.array(line).max(100).default([]).catch([]),
});

const toLine = ({ p, vr, h, q }) => ({
  productId: p ?? null,
  variantId: vr ?? null,
  handle: h ?? null,
  quantity: q,
});
const sameLine = (a, b) =>
  a.variantId || b.variantId
    ? a.variantId === b.variantId
    : a.productId === b.productId && a.handle === b.handle;

// ---- Who it is ----

const CUSTOMER = `query Customer($id: ID!) {
  customer(id: $id) { firstName lastName defaultPhoneNumber { phoneNumber } }
}`;
// Customers the store couldn't tell us about (asked again after a while), and a ceiling on questions.
const UNKNOWN_MS = 60 * 60_000;
const LOOKUPS_PER_MINUTE = 20;
const unknown = new Map();
const lookups = { minute: 0, count: 0 };
export function resetStorefrontLookups() {
  unknown.clear();
  Object.assign(lookups, { minute: 0, count: 0 });
}

const personOf = ({ phoneEnc, phoneHash, phoneMasked, name }) => ({ phoneEnc, phoneHash, phoneMasked, name });

async function customerFromStore(brand, customerId) {
  const key = `${brand}:${customerId}`;
  if (unknown.get(key) > Date.now()) return null;
  const minute = Math.floor(Date.now() / 60_000);
  if (lookups.minute !== minute) Object.assign(lookups, { minute, count: 0 });
  if ((lookups.count += 1) > LOOKUPS_PER_MINUTE) return null;
  for (const store of config.shopify.stores.filter((item) => item.brand === brand)) {
    try {
      const { customer } = await shopifyGraphql(store, CUSTOMER, {
        id: `gid://shopify/Customer/${customerId}`,
      });
      const phone = normalizeCustomerPhone(customer?.defaultPhoneNumber?.phoneNumber);
      if (phone) {
        const name = [customer.firstName, customer.lastName].filter(Boolean).join(' ').slice(0, 120);
        return { ...phoneFields(phone), name };
      }
    } catch (error) {
      logger.warn({ store: store.domain, code: error.code }, 'Shopping pixel: customer lookup failed');
    }
  }
  if (unknown.size > 5_000) unknown.clear();
  unknown.set(key, Date.now() + UNKNOWN_MS);
  return null;
}

/** The person behind a signed-in customer id or a checkout token, or null (anonymous). */
async function identify(brand, { customerId, tokenHash }) {
  if (customerId) {
    const checkout = await ShopifyCheckout.findOne({ brand, customerId, phoneHash: { $ne: null } })
      .sort({ activityAt: -1 })
      .lean();
    const person = checkout ? personOf(checkout) : await customerFromStore(brand, customerId);
    if (person)
      return {
        ...person,
        identifiedBy: 'customer',
        identityRef: blindIndex(`customer:${brand}:${customerId}`),
      };
  }
  if (tokenHash) {
    const checkout = await ShopifyCheckout.findOne({ brand, tokenHash, phoneHash: { $ne: null } }).lean();
    if (checkout) return { ...personOf(checkout), identifiedBy: 'checkout', identityRef: tokenHash };
  }
  return null;
}

// ---- What happened ----

function applyEvent(visitor, event, now) {
  const lines = event.l.map(toLine).filter((item) => item.productId || item.handle);
  const cart = visitor.cart?.lines ?? [];
  // A cart that was bought is over: what is added next is a new one.
  const open = cart.length > 0 && !(visitor.purchasedAt >= visitor.cart.startedAt);
  const cartOf = (next) =>
    next.length
      ? { lines: next.slice(0, MAX_LINES), startedAt: open ? visitor.cart.startedAt : now, at: now }
      : null;
  switch (event.e) {
    case 'view':
      return lines[0] ? { browse: { line: lines[0], at: now } } : {};
    case 'add': {
      if (!lines[0]) return {};
      const current = open ? cart : [];
      const known = current.find((item) => sameLine(item, lines[0]));
      // Shopify doesn't say whether the quantity is what was added or the new total; the smaller
      // reading is used, and the next look at the cart brings the real one.
      const next = known
        ? current.map((item) =>
            item === known ? { ...item, quantity: Math.max(item.quantity, lines[0].quantity) } : item,
          )
        : [...current, { ...lines[0], quantity: Math.max(1, lines[0].quantity) }];
      return { cart: cartOf(next) };
    }
    case 'remove': {
      if (!lines[0] || !open) return {};
      const next = cart
        .map((item) =>
          sameLine(item, lines[0])
            ? { ...item, quantity: item.quantity - Math.max(1, lines[0].quantity) }
            : item,
        )
        .filter((item) => item.quantity > 0);
      return { cart: cartOf(next) };
    }
    case 'cart':
      return { cart: cartOf(lines.filter((item) => item.quantity > 0)) };
    case 'bought':
      return { purchasedAt: now, cart: null, browse: null };
    default:
      return {};
  }
}

/**
 * One event. Returns { outcome }: 'saved', 'anonymous' (nothing stored), or 'repeated'. Throws an
 * ApiError for a body that isn't from our pixel.
 */
export async function recordStorefrontEvent(rawBody, now = new Date()) {
  let body;
  try {
    body = JSON.parse(rawBody);
  } catch {
    throw ApiError.badRequest('Request body is not valid JSON', { code: 'INVALID_JSON' });
  }
  const parsed = eventSchema.safeParse(body);
  if (!parsed.success) throw ApiError.badRequest('Not a valid event', { code: 'INVALID_EVENT' });
  const event = parsed.data;
  const brand = config.storefront.trackingKeys.get(event.k);
  if (!brand) throw ApiError.forbidden('Unknown website key', { code: 'UNKNOWN_WEBSITE' });

  if (!event.c && !event.u) return { outcome: 'anonymous', brand };
  const tokenHash = checkoutTokenHash(brand, event.c);
  const refs = [event.u && blindIndex(`customer:${brand}:${event.u}`), tokenHash].filter(Boolean);
  const visitorHash = blindIndex(`visitor:${brand}:${event.v}`);

  for (let attempt = 0; attempt < 5; attempt += 1) {
    const known = await StorefrontVisitor.findOne({ visitorHash }).lean();
    if (known?.eventIds.includes(event.id)) return { outcome: 'repeated', brand };
    // Known by the strongest thing sent: nothing to look up again.
    const person =
      known?.identityRef === refs[0] ? null : await identify(brand, { customerId: event.u, tokenHash });
    if (!person && !(known && refs.includes(known.identityRef))) return { outcome: 'anonymous', brand };
    // Someone else is using this browser now: what the last person did isn't theirs.
    const changed = Boolean(known && person && person.phoneHash !== known.phoneHash);
    const before = known && !changed ? known : { cart: null, browse: null, purchasedAt: null };
    const set = {
      ...(person ?? {}),
      ...(changed && { cart: null, browse: null, purchasedAt: null }),
      ...applyEvent(before, event, now),
      eventIds: [...(known?.eventIds ?? []), event.id].slice(-KEEP_EVENT_IDS),
      lastSeenAt: now,
      expiresAt: new Date(now.getTime() + VISITOR_KEEP_MS),
    };
    try {
      if (!known) {
        await StorefrontVisitor.create({ brand, visitorHash, ...set });
        return { outcome: 'saved', brand };
      }
      const saved = await StorefrontVisitor.updateOne(
        { _id: known._id, revision: known.revision },
        { $set: set, $inc: { revision: 1 } },
      );
      if (saved.matchedCount) return { outcome: 'saved', brand };
    } catch (error) {
      if (error?.code !== 11000) throw error; // two first events at once: read the other one
    }
  }
  throw new ApiError(503, 'Busy, try again', { code: 'BUSY' });
}
