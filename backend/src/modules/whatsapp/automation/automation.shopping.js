/**
 * Shopping reminders: abandoned checkout, cart and browsing (docs/whatsapp-automations.md →
 * "Shopping reminders"). Reads what integration/storefront keeps and adds to the engine:
 *   - observeShopping: who went quiet long enough to remind, and who bought (their reminders stop);
 *   - the journey's subject, values and link, read fresh before every message;
 *   - shoppingStops: bought since, cart emptied, or a more useful reminder has taken over.
 *
 * One person gets one shopping journey at a time per brand. A checkout outranks a cart, a cart
 * outranks a look at a product: the higher one ends the lower ones, and a lower or equal one doesn't
 * start while another runs or within `shoppingGapHours` of its last message.
 */
import { logger } from '#config/logger.js';
import { Customer } from '#modules/customer/customer.model.js';
import { Order } from '#modules/customer/order.model.js';
import { cartLink, knownLines, productLink } from '#modules/integration/storefront/storefront.links.js';
import { samePerson } from '#modules/integration/shopify/shopify.buyer.js';
import {
  LISTED_LATE_MS,
  ShopifyCheckout,
  StorefrontVisitor,
} from '#modules/integration/storefront/storefront.models.js';
import { Lead } from '#modules/lead/lead.model.js';
import { istDay } from '#utils/days.js';
import { decryptField } from '#utils/field-encryption.js';
import {
  RUN_STATUSES,
  SEND_STATUSES,
  WhatsAppAutomation,
  WhatsAppAutomationRun,
  WhatsAppAutomationSend,
} from './automation.model.js';
import { brandEnabled, triggerEnabled } from './automation.settings.js';
import { triggerConfig } from './automation.triggers.js';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const MINUTE = 60_000;
const BATCH = 500;
const MAX_BATCHES = 20;
// A cart nobody touched for days is forgotten, even when its owner looks around again.
const CART_MAX_AGE_MS = 3 * DAY;

/** The higher, the closer to buying. */
const INTENT = Object.freeze({ abandoned_checkout: 3, cart_reminder: 2, browse_reminder: 1 });
export const SHOPPING_TRIGGERS = Object.freeze(Object.keys(INTENT));
const OPEN_RUNS = [RUN_STATUSES.WAITING, RUN_STATUSES.RUNNING];
const MESSAGED = [
  SEND_STATUSES.SENDING,
  SEND_STATUSES.SENT,
  SEND_STATUSES.DELIVERED,
  SEND_STATUSES.READ,
  SEND_STATUSES.UNCONFIRMED,
];

// ---- Did they buy? ----

/** Every number a customer of this phone is known by (a second number counts as the same person). */
async function customersOf(phoneHash) {
  return Customer.find({ $or: [{ phoneHash }, { altPhoneHash: phoneHash }] })
    .select('name phoneHash altPhoneHash phoneMasked lead city pincode')
    .lean();
}

/**
 * The shopper as a customer of ours: only with this as their main number and the same name. A second
 * number may be someone else's (a gift's delivery number), and so may a name.
 */
async function shopperCustomer({ phoneHash, name }) {
  const customers = await customersOf(phoneHash);
  return customers.find((item) => item.phoneHash === phoneHash && samePerson(item.name, name)) ?? null;
}

const titlesOf = (items) => (items ?? []).map((item) => item.title?.trim().toLowerCase()).filter(Boolean);

/**
 * Bought one of a checkout's products shortly before it is said to have begun. Shopify can list a
 * checkout after the order that made it pointless, open and from another cart. Other products don't
 * count here: that order has nothing to do with this checkout.
 */
async function boughtJustBefore(brand, phoneHash, customers, { startedAt, items }) {
  const titles = new Set(titlesOf(items));
  if (titles.size === 0) return false;
  const shortly = { $gte: new Date(startedAt.getTime() - LISTED_LATE_MS), $lt: startedAt };
  const [orders, finished] = await Promise.all([
    customers.length
      ? Order.find({ customer: { $in: customers.map((item) => item._id) }, brand, placedAt: shortly })
          .select('items.title')
          .lean()
      : [],
    ShopifyCheckout.find({ phoneHash, brand, completedAt: shortly }).select('items.title').lean(),
  ]);
  return [...orders, ...finished].some((bought) => titlesOf(bought.items).some((title) => titles.has(title)));
}

/**
 * Bought from the brand since `since`: a store order, a finished checkout, or a sale on their lead.
 * For a `checkout`, also one of its products shortly before it began.
 */
async function boughtSince(brand, phoneHash, since, checkout = null) {
  const customers = await customersOf(phoneHash);
  if (checkout && (await boughtJustBefore(brand, phoneHash, customers, checkout))) return true;
  const checks = await Promise.all([
    customers.length &&
      Order.exists({
        customer: { $in: customers.map((item) => item._id) },
        brand,
        placedAt: { $gte: since },
      }),
    ShopifyCheckout.exists({ phoneHash, brand, completedAt: { $gte: since } }),
    StorefrontVisitor.exists({ phoneHash, brand, purchasedAt: { $gte: since } }),
    Lead.exists({ phoneHash, brand, 'sale.at': { $gte: since } }),
  ]);
  return checks.some(Boolean);
}

/** Ends waiting shopping journeys of these numbers. Counts them on their automations. */
async function endJourneys(filter, reason, detail, now) {
  const runs = await WhatsAppAutomationRun.find({
    ...filter,
    trigger: { $in: filter.trigger?.$in ?? SHOPPING_TRIGGERS },
    status: RUN_STATUSES.WAITING,
  })
    .select('_id automation')
    .lean();
  let ended = 0;
  for (const run of runs) {
    const result = await WhatsAppAutomationRun.updateOne(
      { _id: run._id, status: RUN_STATUSES.WAITING },
      {
        $set: { status: RUN_STATUSES.CANCELLED, endReason: reason, endedAt: now, nextAt: null },
        $push: { journey: { at: now, type: 'end', outcome: 'cancelled', detail } },
      },
    );
    if (!result.modifiedCount) continue; // being worked on: it checks for itself before sending
    ended += 1;
    await WhatsAppAutomation.updateOne({ _id: run.automation }, { $inc: { 'stats.cancelled': 1 } });
  }
  return ended;
}

/** A purchase was seen: reminders about shopping from before it stop at once. */
export function endForPurchase({ brand, phoneHashes, at }, now = new Date()) {
  const hashes = phoneHashes.filter(Boolean);
  if (hashes.length === 0) return 0;
  return endJourneys(
    { brand, phoneHash: { $in: hashes }, 'event.data.startedAt': { $lte: at } },
    'purchased',
    'They bought.',
    now,
  );
}

// ---- Who to remind ----

const SOURCES = {
  abandoned_checkout: {
    find: (brand, seen) =>
      ShopifyCheckout.find({ brand, seenAt: seen, completedAt: null, phoneHash: { $ne: null } })
        .sort({ seenAt: 1, _id: 1 })
        .lean(),
    event: (checkout) => ({
      key: `checkout:${checkout._id}`,
      at: checkout.activityAt,
      checkout: checkout._id,
      data: { startedAt: checkout.startedAt },
    }),
    checkoutOf: (checkout) => checkout,
  },
  cart_reminder: {
    find: (brand, seen) =>
      StorefrontVisitor.find({ brand, lastSeenAt: seen, 'cart.lines.0': { $exists: true } })
        .sort({ lastSeenAt: 1, _id: 1 })
        .lean(),
    event: (visitor, now) =>
      now - visitor.cart.at > CART_MAX_AGE_MS || visitor.purchasedAt >= visitor.cart.startedAt
        ? null
        : {
            key: `visitor:${visitor._id}:cart:${visitor.cart.startedAt.toISOString()}`,
            at: visitor.cart.at,
            visitor: visitor._id,
            data: { startedAt: visitor.cart.startedAt },
          },
  },
  browse_reminder: {
    find: (brand, seen) =>
      StorefrontVisitor.find({ brand, 'browse.at': seen }).sort({ 'browse.at': 1, _id: 1 }).lean(),
    // One a day at most, whatever they look at.
    event: (visitor) => ({
      key: `visitor:${visitor._id}:browse:${istDay(visitor.browse.at)}`,
      at: visitor.browse.at,
      visitor: visitor._id,
      data: { startedAt: visitor.browse.at },
    }),
  },
};

/** Another shopping journey or message of this person that makes this one one too many. */
async function alreadyCovered({ automation, trigger, phoneHash, settings, now }) {
  const rivals = SHOPPING_TRIGGERS.filter((key) => INTENT[key] >= INTENT[trigger]);
  const dryRun = automation.mode !== 'live';
  const base = { brand: automation.brand, phoneHash, trigger: { $in: rivals }, dryRun };
  const [running, messaged] = await Promise.all([
    WhatsAppAutomationRun.exists({ ...base, status: { $in: OPEN_RUNS } }),
    WhatsAppAutomationSend.exists({
      ...base,
      status: { $in: dryRun ? [...MESSAGED, SEND_STATUSES.DRY_RUN] : MESSAGED },
      at: { $gte: new Date(now.getTime() - (settings.shoppingGapHours ?? 24) * HOUR) },
    }),
  ]);
  return Boolean(running || messaged);
}

/**
 * One round: people whose quiet time ran out in (from, to], for each active shopping automation,
 * and purchases seen in the same time. `enrol` is the observers' (one journey per event, ever).
 */
export async function observeShoppingWindow({ automations, enrol, settings, from, to, watchingSince, now }) {
  let events = 0;
  let started = 0;
  let ended = 0;
  const closed = await ShopifyCheckout.find({ closedAt: { $gt: from, $lte: to } })
    .select('brand phoneHash completedAt')
    .lean();
  for (const checkout of closed) {
    ended += await endForPurchase(
      { brand: checkout.brand, phoneHashes: [checkout.phoneHash], at: checkout.completedAt },
      now,
    );
  }
  const list = automations
    .filter((automation) => INTENT[automation.trigger.type])
    .sort((a, b) => INTENT[b.trigger.type] - INTENT[a.trigger.type]);
  for (const automation of list) {
    const trigger = automation.trigger.type;
    if (!brandEnabled(settings, automation.brand) || !triggerEnabled(settings, trigger)) continue;
    const delay = triggerConfig(trigger, automation.trigger.config).delayMinutes * MINUTE;
    const source = SOURCES[trigger];
    // Nothing from before it was switched on, or from before watching (re)started.
    const since = Math.max(
      new Date(automation.activatedAt ?? now).getTime() - MINUTE,
      watchingSince.getTime(),
    );
    let skip = 0;
    for (let batch = 0; batch < MAX_BATCHES; batch += 1) {
      const seen = { $gt: new Date(from.getTime() - delay), $lte: new Date(to.getTime() - delay) };
      const records = await source.find(automation.brand, seen).skip(skip).limit(BATCH);
      for (const record of records) {
        const event = source.event(record, now);
        if (!event || event.data.startedAt.getTime() < since) continue;
        events += 1;
        const { phoneHash } = record;
        if (await alreadyCovered({ automation, trigger, phoneHash, settings, now })) continue;
        const checkout = source.checkoutOf?.(record);
        if (await boughtSince(automation.brand, phoneHash, event.data.startedAt, checkout)) continue;
        const customer = await shopperCustomer(record);
        const made = await enrol(
          {
            ...event,
            trigger,
            // The age limit counts from when it was due by the store's clock, not from its arrival.
            dueAt: new Date(new Date(event.at).getTime() + delay),
            brand: automation.brand,
            subject: 'shopping',
            customer: customer?._id ?? null,
            phoneHash,
            phoneMasked: record.phoneMasked,
          },
          { settings, now },
        );
        started += made;
        if (!made) continue;
        const lower = SHOPPING_TRIGGERS.filter((key) => INTENT[key] < INTENT[trigger]);
        if (lower.length) {
          ended += await endJourneys(
            {
              brand: automation.brand,
              phoneHash,
              trigger: { $in: lower },
              dryRun: automation.mode !== 'live',
            },
            'superseded',
            'They got further: a newer reminder replaces this one.',
            now,
          );
        }
      }
      if (records.length < BATCH) break;
      skip += BATCH;
      if (batch === MAX_BATCHES - 1)
        logger.warn(
          { automationId: String(automation._id) },
          'Shopping reminders: too many at once, some left out',
        );
    }
  }
  return { events, started, ended };
}

// ---- The journey's subject ----

/** { kind: 'shopping', brand, record, lines, link, customer, lead… } or null when it's gone. */
export async function loadShoppingSubject(run) {
  const record =
    run.trigger === 'abandoned_checkout'
      ? await ShopifyCheckout.findById(run.checkout).lean()
      : await StorefrontVisitor.findById(run.visitor).lean();
  // Someone else signed in on that browser since: it is no longer this person's cart.
  if (!record || (run.phoneHash && record.phoneHash !== run.phoneHash)) return null;
  const { brand } = record;
  const customer = await shopperCustomer(record);
  let lines;
  let total;
  let link;
  if (run.trigger === 'abandoned_checkout') {
    lines = record.items;
    total = record.total;
    // Shopify leaves the recovery link out for apps without full customer access: a cart link with
    // the same products opens a new checkout instead.
    link = record.recoveryUrlEnc
      ? decryptField(record.recoveryUrlEnc)
      : cartLink(brand, record.items, { checkout: true });
  } else if (run.trigger === 'cart_reminder') {
    lines = await knownLines(brand, record.cart?.lines);
    total = lines.every((line) => line.price > 0)
      ? lines.reduce((sum, line) => sum + line.price * line.quantity, 0)
      : null;
    link = cartLink(brand, lines);
  } else {
    lines = await knownLines(brand, record.browse ? [record.browse.line] : []);
    total = lines[0]?.price ?? null;
    link = productLink(brand, lines[0]);
  }
  return { kind: 'shopping', brand, record, lines, total, link, customer };
}

export const shoppingRecipient = ({ brand, record, customer }) =>
  record.phoneEnc && record.phoneHash
    ? {
        brand,
        phoneHash: record.phoneHash,
        phoneEnc: record.phoneEnc,
        phoneMasked: record.phoneMasked,
        leadId: customer?.lead ?? null,
        customerId: customer?._id ?? null,
        name: customer?.name || record.name,
      }
    : null;

const rupees = (amount) =>
  Number.isFinite(amount) && amount > 0 ? `₹${Math.round(amount).toLocaleString('en-IN')}` : '';
const itemNames = (lines) =>
  lines.map((line) => `${line.title}${line.quantity > 1 ? ` x${line.quantity}` : ''}`);

/** The shop.* values (the customer's own are added by automation.context.js). */
export function shoppingValues({ lines, total, link }) {
  const names = itemNames(lines);
  return {
    'shop.product': lines[0]?.title ?? '',
    // Long carts stay readable: "A, B and 3 more".
    'shop.items':
      names.length > 3 ? `${names.slice(0, 2).join(', ')} and ${names.length - 2} more` : names.join(', '),
    'shop.price': rupees(lines[0]?.price),
    'shop.total': rupees(total),
    'shop.link': link ?? '',
  };
}

export async function shoppingConditions(subject, field) {
  if (field === 'customer.has_ordered') {
    const customers = await customersOf(subject.record.phoneHash);
    return {
      [field]: Boolean(
        customers.length &&
        (await Order.exists({
          customer: { $in: customers.map((item) => item._id) },
          brand: subject.brand,
          cancelledAt: null,
        })),
      ),
    };
  }
  return { 'shop.total': subject.total, 'shop.items': subject.lines.map((line) => line.title).join(', ') };
}

/** Why a reminder due now must not go out, or null: { reason, detail }. Read fresh every time. */
export async function shoppingStops(run, subject) {
  const { record, brand } = subject;
  const checkout = run.trigger === 'abandoned_checkout' ? record : null;
  const known = new Date(run.event?.data?.startedAt ?? run.event?.at ?? run.createdAt);
  // A webhook may have told since that the checkout began earlier than Shopify's list said.
  const startedAt = checkout && checkout.startedAt < known ? checkout.startedAt : known;
  if (record.completedAt || (await boughtSince(brand, record.phoneHash, startedAt, checkout)))
    return { reason: 'purchased', detail: 'They bought.' };
  if (run.trigger === 'cart_reminder') {
    if (!record.cart?.lines?.length || record.cart.startedAt.getTime() !== startedAt.getTime())
      return { reason: 'no_longer_applies', detail: 'They emptied the cart.' };
    if (subject.lines.length === 0)
      return { reason: 'no_longer_applies', detail: 'The store no longer sells what was in the cart.' };
  }
  if (run.trigger === 'browse_reminder' && subject.lines.length === 0)
    return { reason: 'no_longer_applies', detail: 'The store no longer sells the product.' };
  const higher = SHOPPING_TRIGGERS.filter((key) => INTENT[key] > INTENT[run.trigger]);
  if (
    run._id &&
    higher.length &&
    (await WhatsAppAutomationRun.exists({
      brand,
      phoneHash: record.phoneHash,
      trigger: { $in: higher },
      status: { $in: OPEN_RUNS },
      dryRun: run.dryRun,
    }))
  )
    return { reason: 'superseded', detail: 'They got further: a newer reminder replaces this one.' };
  return null;
}
