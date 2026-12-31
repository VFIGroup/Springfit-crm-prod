/**
 * Turning what happens in the CRM into automation journeys.
 *
 * Observers read records the CRM already writes, in order, from a stored cursor, so a restart picks
 * up where it stopped and nothing in the Shopify, lead or WhatsApp modules had to change:
 *   orders    Order by updatedAt (both the Shopify webhook and the catch-up save there), compared
 *             with what was last seen of each order (WhatsAppAutomationOrderState)
 *   leads     the lead timeline (LeadActivity, append-only): received, status changed (+ follow-up)
 *   messages  incoming WhatsApp messages (stored once per WhatsApp message id)
 *   shopping  checkouts, carts and product views nobody came back to (automation.shopping.js)
 *   inactive  a sweep for open leads nobody has worked on for a while
 *   win-back  a sweep for customers whose last order is a set number of days ago
 *
 * No duplicates, whatever happens: a journey's dedupeKey (automation + event) is unique, so a
 * replayed Shopify webhook, the catch-up seeing a change the webhook already brought, or two servers
 * observing at once start it once. A replay that changes nothing makes no event at all.
 *
 * No history: an order first seen when it is already old, a change older than freshnessHours, or
 * anything from before an automation was switched on never starts a journey.
 */
import mongoose from 'mongoose';
import { logger } from '#config/logger.js';
import { isOptOutText } from '#modules/audience/opt-out.keywords.js';
import { Customer } from '#modules/customer/customer.model.js';
import { Order } from '#modules/customer/order.model.js';
import { orderPhone } from '#modules/customer/order-phone.js';
import { LEAD_ACTIVITY_TYPES, LeadActivity } from '#modules/lead/lead-activity.model.js';
import { Lead } from '#modules/lead/lead.model.js';
import { decryptField } from '#utils/field-encryption.js';
import { WhatsAppConversation, WhatsAppMessage } from '../whatsapp.model.js';
import {
  AUTOMATION_STATUSES,
  RUN_STATUSES,
  WhatsAppAutomation,
  WhatsAppAutomationCursor,
  WhatsAppAutomationOrderState,
  WhatsAppAutomationRun,
} from './automation.model.js';
import { orderedAgain } from './automation.context.js';
import { brandEnabled, triggerEnabled } from './automation.settings.js';
import { endForPurchase, observeShoppingWindow, SHOPPING_TRIGGERS } from './automation.shopping.js';
import { compile } from './automation.steps.js';
import {
  isAvailable,
  PAID_STATUSES,
  REFUND_STATUSES,
  SHIPPED_STATUSES,
  triggerConfig,
  triggerInfo,
} from './automation.triggers.js';

const { ObjectId } = mongoose.Types;
const BATCH = 500;
const MAX_PER_SWEEP = 200;
// Records written in the last few seconds may still be committing: read up to a little ago.
// (Tests set it to a negative value to read the current second at once.)
export const observerOptions = { lagMs: 5_000 };
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
// An automation switched on at 10:00 still takes an order placed at 09:59.
const ACTIVATION_GRACE_MS = 60_000;
// A restart picks up what happened meanwhile. After a longer gap (WHATSAPP_AUTOMATIONS_MODE was off,
// or the server was down) watching starts afresh: nobody gets a pile of old messages at once.
const MAX_GAP_MS = 2 * HOUR;

/** The events an order change makes: [{ trigger, key, at, data }]. Pure, for tests. */
export function orderEvents(previous, order, { watchingSince }) {
  const at = order.shopifyUpdatedAt ?? order.updatedAt;
  const events = [];
  const id = String(order._id);
  const paid = PAID_STATUSES.includes(order.financialStatus);
  const refunded = REFUND_STATUSES.includes(order.financialStatus);
  const shipped = SHIPPED_STATUSES.includes(order.fulfillmentStatus);
  const cancelled = Boolean(order.cancelledAt);
  const data = { placedAt: order.placedAt, number: order.number };
  // Dated by the delivery itself, so one marked long afterwards is too old to message about.
  const delivery = { trigger: 'order_delivered', key: `order:${id}:delivered`, at: order.deliveredAt, data };
  if (!previous) {
    // First time the observer meets this order. Only one placed since it started watching is new;
    // an older order is taken as it is now, without events (it may be years old), except for a
    // delivery made since: that is news whenever the order was placed.
    if (!(order.placedAt >= watchingSince)) return order.deliveredAt >= watchingSince ? [delivery] : [];
    events.push({ trigger: 'order_created', key: `order:${id}:created`, at: order.placedAt, data });
    if (paid) events.push({ trigger: 'order_paid', key: `order:${id}:paid`, at, data });
    if (shipped) events.push({ trigger: 'order_shipped', key: `order:${id}:shipped`, at, data });
    if (cancelled) events.push({ trigger: 'order_cancelled', key: `order:${id}:cancelled`, at, data });
    if (refunded) events.push({ trigger: 'order_refunded', key: `order:${id}:refunded`, at, data });
    if (order.deliveredAt) events.push(delivery);
    return events;
  }
  if (
    paid &&
    !PAID_STATUSES.includes(previous.financialStatus) &&
    !REFUND_STATUSES.includes(previous.financialStatus)
  ) {
    events.push({ trigger: 'order_paid', key: `order:${id}:paid`, at, data });
  }
  if (refunded && !REFUND_STATUSES.includes(previous.financialStatus)) {
    events.push({ trigger: 'order_refunded', key: `order:${id}:refunded`, at, data });
  }
  if (shipped && !SHIPPED_STATUSES.includes(previous.fulfillmentStatus)) {
    events.push({ trigger: 'order_shipped', key: `order:${id}:shipped`, at, data });
  }
  if (cancelled && !previous.cancelled)
    events.push({ trigger: 'order_cancelled', key: `order:${id}:cancelled`, at, data });
  if (order.deliveredAt && !previous.delivered) events.push(delivery);
  return events;
}

// Some events also start a delayed journey: feedback after shipping, a nudge after a paid order.
const ALSO = { order_shipped: ['post_purchase_feedback'], order_paid: ['repeat_purchase'] };

/** The active automations, briefly cached (read every observation). */
let activeCache = null;
export async function activeAutomations({ fresh = false } = {}) {
  if (!fresh && activeCache && Date.now() - activeCache.at < 3_000) return activeCache.list;
  const list = await WhatsAppAutomation.find({ status: AUTOMATION_STATUSES.ACTIVE }).lean();
  activeCache = { at: Date.now(), list };
  return list;
}
export function forgetActiveAutomations() {
  activeCache = null;
}

/** Unique per automation and event: whatever sees the event again finds its journey already there. */
const dedupeKeyOf = (automation, trigger, event) => `${automation._id}:${trigger}:${event.key}`;

/** When the journey's first step is due, or null when the moment has passed. */
function startAt(automation, trigger, event, now) {
  const config = triggerConfig(trigger, automation.trigger.config);
  if (trigger === 'post_purchase_feedback' || trigger === 'repeat_purchase') {
    return new Date(new Date(event.at).getTime() + config.delayDays * DAY);
  }
  if (trigger === 'lead_follow_up') {
    const due = new Date(new Date(event.data.followUpAt).getTime() - config.minutesBefore * 60_000);
    // A follow-up within the next few minutes is too close for a useful reminder.
    return new Date(event.data.followUpAt).getTime() <= now.getTime() + 5 * 60_000 ? null : due;
  }
  return now;
}

function keywordMatch(automation, text) {
  const { keywords, match } = triggerConfig('whatsapp_keyword', automation.trigger.config);
  const said = String(text ?? '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
  if (!said || keywords.length === 0) return null;
  return keywords.find((word) => (match === 'exact' ? said === word : said.includes(word))) ?? null;
}

/**
 * Starts journeys for one event in every active automation it concerns. Returns how many started.
 * event: { trigger, key, at, brand, subject: 'order'|'lead', order?, lead?, data, text? }
 * (shopping events also bring `dueAt`: when their quiet time ran out)
 */
export async function enrol(event, { settings, now = new Date() }) {
  const triggers = [event.trigger, ...(ALSO[event.trigger] ?? [])];
  const automations = (await activeAutomations()).filter(
    (automation) => automation.brand === event.brand && triggers.includes(automation.trigger.type),
  );
  if (automations.length === 0) return 0;
  let started = 0;
  for (const automation of automations) {
    const trigger = automation.trigger.type;
    if (!isAvailable(trigger)) continue; // never simulated
    if (!brandEnabled(settings, automation.brand) || !triggerEnabled(settings, trigger)) continue;
    const activated = new Date(automation.activatedAt ?? now).getTime() - ACTIVATION_GRACE_MS;
    const eventAt = new Date(event.at).getTime();
    if (!(eventAt >= activated)) continue;
    if (
      trigger !== 'lead_inactive' &&
      now.getTime() - new Date(event.dueAt ?? event.at).getTime() > settings.freshnessHours * HOUR
    )
      continue;
    if (trigger === 'order_created' && !(new Date(event.data?.placedAt).getTime() >= activated)) continue;
    let data = event.data ?? {};
    if (trigger === 'whatsapp_keyword') {
      const keyword = keywordMatch(automation, event.text);
      if (!keyword) continue;
      data = { keyword };
    }
    if (trigger === 'lead_status_changed') {
      const { toStatuses = [] } = triggerConfig(trigger, automation.trigger.config);
      if (toStatuses.length && !toStatuses.includes(data.to)) continue;
    }
    const nextAt = startAt(automation, trigger, event, now);
    if (!nextAt) continue;
    const { first } = compile(automation.steps ?? []);
    if (!first) continue;
    try {
      await WhatsAppAutomationRun.create({
        automation: automation._id,
        version: automation.version,
        brand: automation.brand,
        trigger,
        dedupeKey: dedupeKeyOf(automation, trigger, event),
        event: { key: event.key, at: event.at, data },
        subject: event.subject,
        lead: event.lead ?? null,
        customer: event.customer ?? null,
        order: event.order ?? null,
        checkout: event.checkout ?? null,
        visitor: event.visitor ?? null,
        phoneHash: event.phoneHash ?? null,
        phoneMasked: event.phoneMasked ?? null,
        status: RUN_STATUSES.WAITING,
        stepId: first,
        nextAt,
        dueAt: nextAt,
        dryRun: automation.mode !== 'live',
        journey: [
          { at: now, type: 'enrolled', outcome: trigger, detail: triggerInfo(trigger)?.label ?? null },
        ],
      });
      started += 1;
      await WhatsAppAutomation.updateOne(
        { _id: automation._id },
        { $inc: { 'stats.enrolled': 1 }, $set: { 'stats.lastTriggeredAt': now } },
      );
    } catch (error) {
      if (error?.code !== 11000) throw error; // already started (replay, catch-up, another server)
    }
  }
  return started;
}

// ---- Cursors ----

/**
 * Takes the observer's cursor for a while (one server observes at a time; another that tries
 * meanwhile skips this round). Returns the cursor, or null when another server holds it.
 */
async function claimCursor(key, owner, now) {
  await WhatsAppAutomationCursor.updateOne({ key }, { $setOnInsert: { key } }, { upsert: true });
  return WhatsAppAutomationCursor.findOneAndUpdate(
    { key, $or: [{ lock: null }, { 'lock.until': { $lt: now } }, { 'lock.owner': owner }] },
    { $set: { lock: { owner, until: new Date(now.getTime() + 60_000) } } },
    { returnDocument: 'after', lean: true },
  );
}
const releaseCursor = (key, set, now) =>
  WhatsAppAutomationCursor.updateOne({ key }, { $set: { ...set, watchedAt: now, lock: null } });
/** Never ran, or not for a long time: this round only notes "from now on". */
const startsAfresh = (cursor, now) =>
  !cursor.startedAt || (cursor.watchedAt && now - cursor.watchedAt > MAX_GAP_MS);

/** Orders changed since the cursor. */
export async function observeOrders({ settings, owner, now = new Date() }) {
  const cursor = await claimCursor('orders', owner, now);
  if (!cursor) return { events: 0, started: 0 };
  const upTo = new Date(now.getTime() - observerOptions.lagMs);
  if (startsAfresh(cursor, now)) {
    // Start watching from now. Nothing that happened before is "new".
    await releaseCursor('orders', { startedAt: now, at: now, lastId: null }, now);
    return { events: 0, started: 0 };
  }
  // Without a last id yet, orders saved in the very moment watching started count too (a replay of
  // one already seen makes no event: its state is compared).
  const filter = cursor.lastId
    ? { $or: [{ updatedAt: { $gt: cursor.at } }, { updatedAt: cursor.at, _id: { $gt: cursor.lastId } }] }
    : { updatedAt: { $gte: cursor.at } };
  const orders = await Order.find({ ...filter, updatedAt: { ...(filter.updatedAt ?? {}), $lte: upTo } })
    .sort({ updatedAt: 1, _id: 1 })
    .limit(BATCH)
    .select(
      'brand number customer buyer placedAt shopifyUpdatedAt updatedAt financialStatus fulfillmentStatus cancelledAt deliveredAt',
    )
    .lean();
  let events = 0;
  let started = 0;
  if (orders.length) {
    const states = new Map(
      (
        await WhatsAppAutomationOrderState.find({ order: { $in: orders.map((order) => order._id) } }).lean()
      ).map((state) => [String(state.order), state]),
    );
    const customers = new Map(
      (
        await Customer.find({ _id: { $in: orders.map((order) => order.customer).filter(Boolean) } })
          .select('phoneHash phoneEnc phoneMasked altPhoneHash altPhoneEnc altPhoneMasked')
          .lean()
      ).map((customer) => [String(customer._id), customer]),
    );
    for (const order of orders) {
      // A state from before watching (re)started says nothing about what changed since.
      const state = states.get(String(order._id));
      const previous = state && state.updatedAt >= cursor.startedAt ? state : null;
      const list = orderEvents(previous, order, { watchingSince: cursor.startedAt });
      await WhatsAppAutomationOrderState.updateOne(
        { order: order._id },
        {
          $set: {
            financialStatus: order.financialStatus,
            fulfillmentStatus: order.fulfillmentStatus,
            cancelled: Boolean(order.cancelledAt),
            delivered: Boolean(order.deliveredAt),
          },
          $setOnInsert: { firstSeenAt: now },
        },
        { upsert: true },
      );
      const customer = order.customer ? customers.get(String(order.customer)) : null;
      if (customer && !previous) {
        const phoneHashes = [customer.phoneHash, customer.altPhoneHash];
        await endForPurchase({ brand: order.brand, phoneHashes, at: order.placedAt }, now);
      }
      const phone = orderPhone(order, customer);
      for (const event of list) {
        events += 1;
        // Without a sure number the journey still starts, so the skipped message and its reason show.
        started += await enrol(
          {
            ...event,
            brand: order.brand,
            subject: 'order',
            order: order._id,
            customer: customer?._id ?? null,
            phoneHash: phone.phoneHash ?? null,
            phoneMasked: phone.phoneMasked ?? null,
          },
          { settings, now },
        );
      }
    }
  }
  const last = orders.at(-1);
  await releaseCursor('orders', last ? { at: last.updatedAt, lastId: last._id } : {}, now);
  return { events, started, read: orders.length };
}

const idAt = (date) => ObjectId.createFromTime(Math.floor(date.getTime() / 1000));

/** Lead timeline entries since the cursor (by id: entries are only ever added). */
export async function observeLeads({ settings, owner, now = new Date() }) {
  const cursor = await claimCursor('leads', owner, now);
  if (!cursor) return { events: 0, started: 0 };
  const upTo = idAt(new Date(now.getTime() - observerOptions.lagMs));
  if (startsAfresh(cursor, now)) {
    await releaseCursor('leads', { startedAt: now, lastId: idAt(now) }, now);
    return { events: 0, started: 0 };
  }
  const activities = await LeadActivity.find({
    _id: { $gt: cursor.lastId, $lte: upTo },
    type: { $in: [LEAD_ACTIVITY_TYPES.RECEIVED, LEAD_ACTIVITY_TYPES.STATUS_CHANGED] },
  })
    .sort({ _id: 1 })
    .limit(BATCH)
    .lean();
  let events = 0;
  let started = 0;
  if (activities.length) {
    const leads = new Map(
      (
        await Lead.find({ _id: { $in: activities.map((activity) => activity.lead) } })
          .select('brand isHistory createdAt phoneHash phoneMasked nextFollowUpAt')
          .lean()
      ).map((lead) => [String(lead._id), lead]),
    );
    for (const activity of activities) {
      const lead = leads.get(String(activity.lead));
      if (!lead || lead.isHistory) continue;
      const base = {
        brand: lead.brand,
        subject: 'lead',
        lead: lead._id,
        phoneHash: lead.phoneHash,
        phoneMasked: lead.phoneMasked,
      };
      const list = [];
      if (activity.type === LEAD_ACTIVITY_TYPES.RECEIVED) {
        // The entry is dated when the person enquired; the lead is new when it was created here.
        if (lead.createdAt >= cursor.startedAt) {
          list.push({
            trigger: 'lead_created',
            key: `lead:${lead._id}:created`,
            at: lead.createdAt,
            data: {},
          });
        }
      } else {
        const at = activity._id.getTimestamp();
        if (activity.data?.to) {
          list.push({
            trigger: 'lead_status_changed',
            key: `activity:${activity._id}`,
            at,
            data: { from: activity.data.from ?? null, to: activity.data.to },
          });
        }
        if (activity.data?.followUpAt) {
          const followUpAt = new Date(activity.data.followUpAt);
          if (!Number.isNaN(followUpAt.getTime()) && followUpAt > now) {
            list.push({
              trigger: 'lead_follow_up',
              key: `lead:${lead._id}:followup:${followUpAt.toISOString()}`,
              at,
              data: { followUpAt },
            });
          }
        }
      }
      for (const event of list) {
        events += 1;
        started += await enrol({ ...base, ...event }, { settings, now });
      }
    }
  }
  const last = activities.at(-1);
  await releaseCursor('leads', last ? { lastId: last._id } : {}, now);
  return { events, started, read: activities.length };
}

function messageText(message) {
  if (!message.contentEnc) return '';
  try {
    return String(JSON.parse(decryptField(message.contentEnc))?.text ?? '');
  } catch {
    return '';
  }
}

/** Incoming WhatsApp messages since the cursor (keyword triggers). */
export async function observeMessages({ settings, owner, now = new Date() }) {
  const cursor = await claimCursor('messages', owner, now);
  if (!cursor) return { events: 0, started: 0 };
  const upTo = idAt(new Date(now.getTime() - observerOptions.lagMs));
  if (startsAfresh(cursor, now)) {
    await releaseCursor('messages', { startedAt: now, lastId: idAt(now) }, now);
    return { events: 0, started: 0 };
  }
  const keywordAutomations = (await activeAutomations()).filter(
    (automation) => automation.trigger.type === 'whatsapp_keyword',
  );
  const messages = await WhatsAppMessage.find({ _id: { $gt: cursor.lastId, $lte: upTo }, direction: 'in' })
    .sort({ _id: 1 })
    .limit(BATCH)
    .select('conversation waMessageId contentEnc type at')
    .lean();
  let events = 0;
  let started = 0;
  if (messages.length && keywordAutomations.length) {
    const chats = new Map(
      (
        await WhatsAppConversation.find({ _id: { $in: messages.map((message) => message.conversation) } })
          .select('brand lead phoneHash standby')
          .lean()
      ).map((chat) => [String(chat._id), chat]),
    );
    const brands = new Set(keywordAutomations.map((automation) => automation.brand));
    for (const message of messages) {
      const chat = chats.get(String(message.conversation));
      if (!chat?.lead || !brands.has(chat.brand)) continue;
      const text = messageText(message);
      if (!text || isOptOutText(text)) continue; // a stop request is the Audience module's, never a keyword
      const lead = await Lead.findById(chat.lead).select('phoneMasked isHistory').lean();
      if (!lead || lead.isHistory) continue;
      events += 1;
      started += await enrol(
        {
          trigger: 'whatsapp_keyword',
          key: `message:${message.waMessageId ?? message._id}`,
          at: message.at ?? message._id.getTimestamp(),
          brand: chat.brand,
          subject: 'lead',
          lead: chat.lead,
          phoneHash: chat.phoneHash,
          phoneMasked: lead.phoneMasked,
          data: {},
          text,
        },
        { settings, now },
      );
    }
  }
  const last = messages.at(-1);
  await releaseCursor('messages', last ? { lastId: last._id } : {}, now);
  return { events, started, read: messages.length };
}

/**
 * Open leads that went quiet: for each active "inactive lead" automation, leads whose last activity
 * is between `inactiveDays` and `inactiveDays + 30` days ago, and crossed that line after the
 * automation was switched on (switching one on never sweeps up years of old leads). At most 200 new
 * journeys per automation per sweep; leads that already have theirs are passed over, so the next sweep
 * goes on with the others.
 */
export async function sweepInactiveLeads({ settings, now = new Date() }) {
  let started = 0;
  const automations = (await activeAutomations()).filter(
    (automation) => automation.trigger.type === 'lead_inactive',
  );
  for (const automation of automations) {
    if (!brandEnabled(settings, automation.brand) || !triggerEnabled(settings, 'lead_inactive')) continue;
    const { inactiveDays } = triggerConfig('lead_inactive', automation.trigger.config);
    const newest = new Date(now.getTime() - inactiveDays * DAY);
    const activatedLine = new Date(new Date(automation.activatedAt).getTime() - inactiveDays * DAY);
    const oldest = new Date(Math.max(now.getTime() - (inactiveDays + 30) * DAY, activatedLine.getTime()));
    if (oldest >= newest) continue;
    const range = { $gte: oldest, $lte: newest };
    const leads = Lead.find({
      brand: automation.brand,
      isOpen: true,
      isHistory: false,
      $or: [{ lastActivityAt: range }, { lastActivityAt: null, receivedAt: range }],
    })
      .select('phoneHash phoneMasked lastActivityAt statusChangedAt receivedAt')
      .sort({ lastActivityAt: 1 })
      .lean()
      .cursor({ batchSize: BATCH });
    let mine = 0;
    let batch = [];
    /** Starts the batch's leads that have no journey for this quiet spell yet. */
    const startBatch = async () => {
      const events = batch.map((lead) => {
        const anchor = lead.lastActivityAt ?? lead.statusChangedAt ?? lead.receivedAt;
        return {
          trigger: 'lead_inactive',
          key: `lead:${lead._id}:inactive:${new Date(anchor).toISOString()}`,
          at: new Date(new Date(anchor).getTime() + inactiveDays * DAY),
          brand: automation.brand,
          subject: 'lead',
          lead: lead._id,
          phoneHash: lead.phoneHash,
          phoneMasked: lead.phoneMasked,
          data: { anchor },
        };
      });
      batch = [];
      const keyOf = (event) => dedupeKeyOf(automation, 'lead_inactive', event);
      const have = new Set(
        await WhatsAppAutomationRun.distinct('dedupeKey', { dedupeKey: { $in: events.map(keyOf) } }),
      );
      for (const event of events) {
        if (mine >= MAX_PER_SWEEP) return;
        if (!have.has(keyOf(event))) mine += await enrol(event, { settings, now });
      }
    };
    for await (const lead of leads) {
      batch.push(lead);
      if (batch.length < BATCH) continue;
      await startBatch();
      if (mine >= MAX_PER_SWEEP) break;
    }
    if (batch.length && mine < MAX_PER_SWEEP) await startBatch();
    started += mine;
  }
  return { started };
}

/**
 * Customers who haven't come back: for each active win-back automation, those whose last order from the
 * brand was paid and is `inactiveDays` old. The line has to be crossed after the automation was switched
 * on, and at most `freshnessHours` ago: switching one on never sweeps up everybody who bought years ago.
 * One journey per last order, ever; at most 200 new ones per automation per sweep.
 */
export async function sweepWinBack({ settings, now = new Date() }) {
  let started = 0;
  const automations = (await activeAutomations()).filter(
    (automation) => automation.trigger.type === 'win_back',
  );
  for (const automation of automations) {
    if (!brandEnabled(settings, automation.brand) || !triggerEnabled(settings, 'win_back')) continue;
    const quietMs = triggerConfig('win_back', automation.trigger.config).inactiveDays * DAY;
    const line = now.getTime() - quietMs;
    const switchedOn = new Date(automation.activatedAt ?? now).getTime() - ACTIVATION_GRACE_MS;
    const oldest = Math.max(line - settings.freshnessHours * HOUR, switchedOn - quietMs);
    if (oldest >= line) continue;
    const orders = await Order.find({
      brand: automation.brand,
      placedAt: { $gte: new Date(oldest), $lte: new Date(line) },
      cancelledAt: null,
      financialStatus: { $in: PAID_STATUSES },
      customer: { $ne: null },
    })
      .select('brand number customer buyer placedAt')
      .sort({ placedAt: 1, _id: 1 })
      .lean();
    const eventFor = (order) => ({
      trigger: 'win_back',
      key: `order:${order._id}:winback`,
      at: new Date(order.placedAt.getTime() + quietMs),
      brand: automation.brand,
      subject: 'order',
      order: order._id,
      data: { placedAt: order.placedAt, number: order.number },
    });
    const have = new Set(
      await WhatsAppAutomationRun.distinct('dedupeKey', {
        dedupeKey: { $in: orders.map((order) => dedupeKeyOf(automation, 'win_back', eventFor(order))) },
      }),
    );
    let mine = 0;
    for (const order of orders) {
      if (mine >= MAX_PER_SWEEP) break;
      const event = eventFor(order);
      if (have.has(dedupeKeyOf(automation, 'win_back', event))) continue;
      const customer = await Customer.findById(order.customer)
        .select('phoneHash phoneEnc phoneMasked altPhoneHash altPhoneEnc altPhoneMasked')
        .lean();
      if (!customer || (await orderedAgain({ kind: 'order', order, customer }))) continue;
      const phone = orderPhone(order, customer);
      mine += await enrol(
        {
          ...event,
          customer: customer._id,
          phoneHash: phone.phoneHash ?? null,
          phoneMasked: phone.phoneMasked ?? null,
        },
        { settings, now },
      );
    }
    started += mine;
  }
  return { started };
}

/**
 * Shopping that went quiet since the last look (automation.shopping.js). Always moves on, also while
 * no shopping automation is on, so switching one on never looks back.
 */
export async function observeShopping({ settings, owner, now = new Date() }) {
  const cursor = await claimCursor('shopping', owner, now);
  if (!cursor) return { events: 0, started: 0 };
  if (startsAfresh(cursor, now)) {
    await releaseCursor('shopping', { startedAt: now, at: now }, now);
    return { events: 0, started: 0 };
  }
  const to = new Date(now.getTime() - observerOptions.lagMs);
  const automations = (await activeAutomations()).filter((automation) =>
    SHOPPING_TRIGGERS.includes(automation.trigger.type),
  );
  const result = await observeShoppingWindow({
    automations,
    enrol,
    settings,
    from: cursor.at,
    to,
    watchingSince: cursor.startedAt,
    now,
  });
  await releaseCursor('shopping', { at: new Date(Math.min(to.getTime(), now.getTime())) }, now);
  return result;
}

export async function observeAll({ settings, owner, now = new Date() }) {
  const result = {};
  for (const [name, fn] of [
    ['orders', observeOrders],
    ['leads', observeLeads],
    ['messages', observeMessages],
    ['shopping', observeShopping],
  ]) {
    try {
      result[name] = await fn({ settings, owner, now });
    } catch (error) {
      logger.error({ err: error, observer: name }, 'Automation observer failed');
    }
  }
  return result;
}
