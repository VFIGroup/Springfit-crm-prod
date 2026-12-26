/**
 * Keeps AudienceContact in step with the CRM: one contact per brand + phone number, built from the
 * person's leads, customer record, online store orders and WhatsApp chats for that brand.
 *
 *   syncPhones(hashes)  rebuilds the contacts for these phone hashes (every brand), from scratch
 *   catchUp()           syncs everything changed since the last run (leads, customers, orders and
 *                       chats are read by updatedAt + _id, so a bulk update with one timestamp is
 *                       never skipped or read forever)
 *   rebuildAll()        every phone in the CRM; also removes contacts whose lead was deleted or
 *                       merged away. Runs on the first start and then once a day.
 *   startAudienceSync() catch-up every minute (and recounts segments every 15 minutes)
 *
 * What the audience owns (tags, static segments, consent, suppression, imported details) is never
 * touched here. A contact that has a consent decision or a do-not-contact entry is never removed,
 * even when its lead is: if the person enquires again, their opt-out still applies.
 *
 * Mongoose sets updatedAt on save(), updateOne() and updateMany(). Code that writes leads through
 * the raw driver (Model.collection.*) skips it; the daily rebuild picks those changes up.
 */
import { parsePhoneNumberFromString } from 'libphonenumber-js/max';
import { logger } from '#config/logger.js';
import { LEAD_BRAND_KEYS, LEAD_STATUSES, isOnIvrDesk } from '#constants/leads.js';
import { Customer } from '#modules/customer/customer.model.js';
import { Order } from '#modules/customer/order.model.js';
import { Lead } from '#modules/lead/lead.model.js';
import { withJobLease } from '#modules/system/job-lease.model.js';
import { WhatsAppConversation } from '#modules/whatsapp/whatsapp.model.js';
import { nameKeysFor } from '#utils/contact.js';
import { decryptField } from '#utils/field-encryption.js';
import { maskE164 } from '#utils/phone.js';
import { AudienceContact, AudienceSyncState } from './audience.model.js';

const STATE_KEY = 'audience';
const BATCH = 500;
const PAGE = 2000;
// Per source and run: a burst of changes is worked off over several runs.
const MAX_CHANGES_PER_RUN = 20_000;
const RUN_EVERY_MS = 60_000;
const REBUILD_EVERY_MS = 24 * 60 * 60 * 1000;
const RECOUNT_EVERY_MS = 15 * 60 * 1000;
const PRODUCTS_KEPT = 30;

const LEAD_FIELDS = [
  'name phoneEnc phoneHash brand leadType interest city pincode source campaign.name receivedAt',
  'lastEnquiryAt assignedTo team region assignedAt handedOverAt whatsappAt status isOpen',
  'lastActivityAt lastCallAt sale.total sale.at sale.items.name customer createdAt',
].join(' ');

/** "  New   Delhi " -> "new delhi" (what text filters compare against). */
export const textKey = (value) =>
  String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();

/** A valid mobile number: WhatsApp needs one. */
export function isMobileNumber(e164) {
  const parsed = e164 ? parsePhoneNumberFromString(e164) : null;
  if (!parsed?.isValid()) return false;
  const type = parsed.getType();
  // Numbering plans without type data (rare) are given the benefit of the doubt.
  return type === undefined || type === 'MOBILE' || type === 'FIXED_LINE_OR_MOBILE';
}

const time = (value) => (value ? new Date(value).getTime() : null);
/**
 * City and state as one pair from the same place. Leads have a city but no state, so a state is
 * borrowed from the customer record or the import only when it is about the same city
 * (otherwise "Noida, Rajasthan" could appear).
 */
function placeOf(lead, customer, imported) {
  // "New Delhi" and "Delhi" count as the same place; "Noida" and "Jaipur" don't.
  const same = (a, b) => {
    const [x, y] = [textKey(a), textKey(b)];
    return Boolean(x && y) && (x.includes(y) || y.includes(x));
  };
  if (lead?.city) {
    const match = [customer, imported].find((source) => same(source?.city, lead.city));
    return { city: lead.city, state: match?.state || '' };
  }
  if (customer?.city || customer?.state) return { city: customer.city || '', state: customer.state || '' };
  return { city: imported?.city || '', state: imported?.state || '' };
}

function latest(...values) {
  const times = values.map(time).filter((value) => value !== null);
  return times.length ? new Date(Math.max(...times)) : null;
}
function earliest(...values) {
  const times = values.map(time).filter((value) => value !== null);
  return times.length ? new Date(Math.min(...times)) : null;
}

function decryptOrNull(stored) {
  if (!stored) return null;
  try {
    return decryptField(stored);
  } catch {
    return null;
  }
}

/** The lead worked now: an open one first, then the latest enquiry. */
function primaryLead(leads) {
  return [...leads].sort(
    (a, b) => Number(b.isOpen) - Number(a.isOpen) || time(b.lastEnquiryAt) - time(a.lastEnquiryAt),
  )[0];
}

function groupBy(list, keyOf) {
  const map = new Map();
  for (const item of list) {
    const key = keyOf(item);
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(item);
  }
  return map;
}

/** Contacts that must stay even without a lead, customer or chat (their opt-out has to hold). */
const mustKeep = (contact) =>
  (contact.consent?.status ?? 'unknown') !== 'unknown' ||
  Boolean(contact.consent?.at) ||
  Boolean(contact.suppression?.active);

/**
 * Everything derived from the CRM for one brand + phone, or null when the CRM no longer knows the
 * person (and nothing of the audience's own keeps them).
 */
function buildContact({ brand, hash, leads, customer, orders, chats, existing, now }) {
  const lead = leads.length ? primaryLead(leads) : null;
  const chat = chats.length
    ? [...chats].sort((a, b) => time(b.lastMessageAt) - time(a.lastMessageAt))[0]
    : null;
  const imported = existing?.imported ?? null;
  const origins = [];
  if (lead) origins.push('lead');
  if (customer) origins.push('customer');
  if (chat) origins.push('whatsapp');
  if (imported?.at) origins.push('import');
  if (existing?.origins?.includes('suppression')) origins.push('suppression');

  const fromCrm = Boolean(lead || customer || chat);
  if (!fromCrm && !imported?.at && !(existing && mustKeep(existing)) && !origins.includes('suppression')) {
    return null;
  }

  const e164 =
    decryptOrNull(lead?.phoneEnc) ??
    decryptOrNull(customer?.phoneEnc) ??
    decryptOrNull(chat?.phoneEnc) ??
    decryptOrNull(existing?.phoneEnc);

  // Purchases for this brand.
  const brandOrders = orders.filter((order) => order.brand === brand);
  const sales = leads.filter((item) => item.status === LEAD_STATUSES.SALE && item.sale?.total !== undefined);
  const purchases = [
    ...brandOrders.map((order) => ({
      at: order.placedAt,
      total: order.total ?? 0,
      titles: (order.items ?? []).map((item) => item.title).filter(Boolean),
    })),
    ...sales.map((item) => ({
      at: item.sale.at,
      total: item.sale.total ?? 0,
      titles: (item.sale.items ?? []).map((saleItem) => saleItem.name).filter(Boolean),
    })),
  ].sort((a, b) => time(b.at) - time(a.at));
  const lastPurchase = purchases[0] ?? null;
  const products = [...new Set(purchases.flatMap((purchase) => purchase.titles.map(textKey)))].slice(
    0,
    PRODUCTS_KEPT,
  );

  const name = lead?.name || customer?.name || imported?.name || chat?.profileName || '';
  const { city, state } = placeOf(lead, customer, imported);
  const waLastInboundAt = latest(...chats.map((item) => item.lastInboundAt));
  const waLastMessageAt = latest(...chats.map((item) => item.lastMessageAt));

  const set = {
    brand,
    phoneHash: hash,
    phoneMasked: e164 ? maskE164(e164) : (existing?.phoneMasked ?? 'Unknown'),
    phoneEnc: fromCrm ? null : (existing?.phoneEnc ?? null),
    whatsappCapable: e164 ? isMobileNumber(e164) : false,
    name,
    nameKeys: name ? nameKeysFor(name) : [],
    nameSort: textKey(name) || '~',
    origins,
    lead: lead?._id ?? null,
    leadCount: leads.length,
    customer: customer?._id ?? null,
    conversation: chat?._id ?? null,
    leadSource: lead?.source ?? null,
    leadStatus: lead?.status ?? null,
    leadType: lead?.leadType ?? null,
    campaignName: lead?.campaign?.name || null,
    campaignKey: lead?.campaign?.name ? textKey(lead.campaign.name) : null,
    interest: lead?.interest || null,
    interestKey: lead?.interest ? textKey(lead.interest) : null,
    leadCreatedAt: lead?.receivedAt ?? null,
    lastEnquiryAt: latest(...leads.map((item) => item.lastEnquiryAt)),
    assignedTo: lead?.assignedTo ?? null,
    team: lead?.team ?? null,
    region: lead?.region ?? null,
    ivrDesk: lead ? isOnIvrDesk(lead) : false,
    freshAt: lead ? latest(lead.lastEnquiryAt, lead.assignedAt, lead.handedOverAt, lead.whatsappAt) : null,
    city,
    cityKey: textKey(city),
    state,
    stateKey: textKey(state),
    pincode: lead?.pincode || customer?.pincode || '',
    orderCount: purchases.length,
    totalSpent: Math.round(purchases.reduce((sum, purchase) => sum + (purchase.total || 0), 0) * 100) / 100,
    lastPurchaseAt: lastPurchase?.at ?? null,
    lastPurchaseTotal: lastPurchase?.total ?? null,
    lastPurchaseTitle: lastPurchase?.titles[0] ?? null,
    purchasedProducts: products,
    waEngagement: waLastInboundAt ? 'inbound' : chat ? 'outbound_only' : 'none',
    waLastInboundAt,
    waLastMessageAt,
    lastInteractionAt: latest(
      ...leads.flatMap((item) => [item.lastActivityAt, item.lastCallAt, item.lastEnquiryAt]),
      waLastMessageAt,
      lastPurchase?.at,
    ),
    firstSeenAt:
      earliest(
        ...leads.map((item) => item.receivedAt),
        customer?.createdAt,
        ...chats.map((item) => item.createdAt),
        existing?.firstSeenAt,
        imported?.at,
      ) ?? now,
    syncedAt: now,
  };
  return set;
}

/**
 * Rebuilds the contacts of these phone numbers (all brands) from the CRM's records. A contact that
 * is already right isn't written again, so the daily rebuild is nearly all reads.
 * Returns { written, removed }.
 */
export async function syncPhones(hashList) {
  const hashes = [...new Set(hashList.filter(Boolean))];
  let written = 0;
  let removed = 0;
  for (let start = 0; start < hashes.length; start += BATCH) {
    const result = await syncBatch(hashes.slice(start, start + BATCH));
    written += result.written;
    removed += result.removed;
  }
  return { written, removed };
}

const comparable = (value) => JSON.stringify(value ?? null);

/** Does a stored contact differ from what the CRM says now? (`syncedAt` alone isn't a change.) */
const differs = (existing, set) =>
  Object.keys(set).some((key) => key !== 'syncedAt' && comparable(existing[key]) !== comparable(set[key]));

async function syncBatch(hashes) {
  const now = new Date();
  const [leads, customers, chats, contacts] = await Promise.all([
    Lead.find({ phoneHash: { $in: hashes } })
      .select(LEAD_FIELDS)
      .lean(),
    Customer.find({ phoneHash: { $in: hashes } })
      .select('name phoneEnc phoneHash city state pincode brands createdAt')
      .lean(),
    // Brand first, so the (brand, phoneHash, lastMessageAt) index is used.
    WhatsAppConversation.find({ brand: { $in: LEAD_BRAND_KEYS }, phoneHash: { $in: hashes } })
      .select('brand phoneHash phoneEnc profileName lastMessageAt lastInboundAt createdAt')
      .lean(),
    // The whole contact: only what really changed is written back (see `differs`).
    AudienceContact.find({ phoneHash: { $in: hashes } }).lean(),
  ]);
  const orders = customers.length
    ? await Order.find({ customer: { $in: customers.map((customer) => customer._id) }, cancelledAt: null })
        .select('customer brand total placedAt items.title')
        .lean()
    : [];

  const leadsByKey = groupBy(leads, (lead) => `${lead.brand}|${lead.phoneHash}`);
  const chatsByKey = groupBy(chats, (chat) => `${chat.brand}|${chat.phoneHash}`);
  const contactsByKey = new Map(
    contacts.map((contact) => [`${contact.brand}|${contact.phoneHash}`, contact]),
  );
  const customerByHash = new Map(customers.map((customer) => [customer.phoneHash, customer]));
  const ordersByCustomer = groupBy(orders, (order) => String(order.customer));

  const keys = new Set([...leadsByKey.keys(), ...chatsByKey.keys(), ...contactsByKey.keys()]);
  for (const customer of customers) {
    const brands = new Set(customer.brands ?? []);
    for (const order of ordersByCustomer.get(String(customer._id)) ?? []) brands.add(order.brand);
    for (const brand of brands) keys.add(`${brand}|${customer.phoneHash}`);
  }

  const writes = [];
  const removals = [];
  for (const key of keys) {
    const [brand, hash] = key.split('|');
    if (!LEAD_BRAND_KEYS.includes(brand)) continue;
    const keyLeads = leadsByKey.get(key) ?? [];
    const candidate = customerByHash.get(hash) ?? null;
    const customerOrders = candidate ? (ordersByCustomer.get(String(candidate._id)) ?? []) : [];
    // The customer belongs to this brand's contact when they bought (or are listed) for the brand,
    // or one of the brand's leads became them.
    const linked =
      candidate &&
      ((candidate.brands ?? []).includes(brand) ||
        customerOrders.some((order) => order.brand === brand) ||
        keyLeads.some((lead) => String(lead.customer) === String(candidate._id)));
    const existing = contactsByKey.get(key) ?? null;
    const set = buildContact({
      brand,
      hash,
      leads: keyLeads,
      customer: linked ? candidate : null,
      orders: linked ? customerOrders : [],
      chats: chatsByKey.get(key) ?? [],
      existing,
      now,
    });
    if (set) {
      if (existing && !differs(existing, set)) continue;
      writes.push({ updateOne: { filter: { brand, phoneHash: hash }, update: { $set: set }, upsert: true } });
    } else if (existing) {
      removals.push(existing._id);
    }
  }
  if (writes.length) await AudienceContact.bulkWrite(writes, { ordered: false });
  // Never one that opted out (or was put on the do-not-contact list) since it was read above.
  if (removals.length) {
    await AudienceContact.deleteMany({
      _id: { $in: removals },
      'consent.at': null,
      'suppression.active': { $ne: true },
    });
  }
  return { written: writes.length, removed: removals.length };
}

// ---- Change tracking ---------------------------------------------------------------------------

async function getState() {
  return AudienceSyncState.findOneAndUpdate(
    { key: STATE_KEY },
    { $setOnInsert: { key: STATE_KEY } },
    { upsert: true, returnDocument: 'after' },
  ).lean();
}

/** Documents changed after `cursor` ({ at, id }), oldest first, in pages; calls `onPage(docs)`. */
async function readChanges(Model, cursor, select, onPage) {
  let at = cursor?.at ? new Date(cursor.at) : null;
  let id = cursor?.id ?? null;
  let seen = 0;
  for (;;) {
    const filter = at
      ? { $or: [{ updatedAt: { $gt: at } }, { updatedAt: at, _id: { $gt: id } }] }
      : { updatedAt: { $exists: true } };
    const docs = await Model.find(filter).sort({ updatedAt: 1, _id: 1 }).limit(PAGE).select(select).lean();
    if (docs.length === 0) break;
    await onPage(docs);
    const last = docs.at(-1);
    at = last.updatedAt;
    id = last._id;
    seen += docs.length;
    if (docs.length < PAGE || seen >= MAX_CHANGES_PER_RUN) break;
  }
  return { at, id, seen };
}

/**
 * Syncs everything changed since the last run. Returns how many records changed per source.
 * Safe to call at any time (also right before a campaign audience is fixed).
 */
export async function catchUp() {
  const state = await getState();
  if (!state.builtAt) return rebuildAll();
  const cursors = state.cursors ?? {};
  const summary = {};
  const sources = [
    ['leads', Lead, 'phoneHash updatedAt', (docs) => docs.map((doc) => doc.phoneHash)],
    ['customers', Customer, 'phoneHash updatedAt', (docs) => docs.map((doc) => doc.phoneHash)],
    [
      'orders',
      Order,
      'customer updatedAt',
      async (docs) => {
        const ids = [
          ...new Set(
            docs
              .map((doc) => doc.customer)
              .filter(Boolean)
              .map(String),
          ),
        ];
        if (!ids.length) return [];
        const customers = await Customer.find({ _id: { $in: ids } })
          .select('phoneHash')
          .lean();
        return customers.map((customer) => customer.phoneHash);
      },
    ],
    ['chats', WhatsAppConversation, 'phoneHash updatedAt', (docs) => docs.map((doc) => doc.phoneHash)],
  ];
  const next = { ...cursors };
  for (const [source, Model, select, hashesOf] of sources) {
    const result = await readChanges(
      Model,
      cursors[source] ?? fallbackCursor(state),
      select,
      async (docs) => {
        await syncPhones(await hashesOf(docs));
      },
    );
    summary[source] = result.seen;
    if (result.at) next[source] = { at: result.at, id: result.id };
  }
  await AudienceSyncState.updateOne(
    { key: STATE_KEY },
    { $set: { cursors: next, lastRunAt: new Date(), lastError: null } },
  );
  return { mode: 'changes', ...summary };
}

const fallbackCursor = (state) => (state.builtAt ? { at: state.builtAt, id: null } : null);

async function forEachHash(Model, filter, onBatch) {
  let batch = new Set();
  let count = 0;
  const cursor = Model.find(filter).select('phoneHash').lean().cursor({ batchSize: 2000 });
  for await (const doc of cursor) {
    if (doc.phoneHash) batch.add(doc.phoneHash);
    if (batch.size >= BATCH * 4) {
      count += batch.size;
      await onBatch([...batch]);
      batch = new Set();
    }
  }
  if (batch.size) {
    count += batch.size;
    await onBatch([...batch]);
  }
  return count;
}

/** Every phone in the CRM, from scratch. */
export async function rebuildAll() {
  const started = new Date();
  const done = new Set();
  let written = 0;
  let removed = 0;
  const sync = async (hashes) => {
    const fresh = hashes.filter((hash) => !done.has(hash));
    for (const hash of fresh) done.add(hash);
    const result = await syncPhones(fresh);
    written += result.written;
    removed += result.removed;
  };
  await forEachHash(Lead, {}, sync);
  await forEachHash(Customer, {}, sync);
  await forEachHash(WhatsAppConversation, { brand: { $in: LEAD_BRAND_KEYS } }, sync);
  // Contacts no source mentions any more (a deleted or merged lead).
  await forEachHash(AudienceContact, {}, sync);
  // A change made while this ran has updatedAt >= started: the next catch-up reads it.
  const cursor = { at: started, id: null };
  await AudienceSyncState.updateOne(
    { key: STATE_KEY },
    {
      $set: {
        builtAt: started,
        lastRunAt: new Date(),
        lastError: null,
        cursors: { leads: cursor, customers: cursor, orders: cursor, chats: cursor },
      },
    },
    { upsert: true },
  );
  return { mode: 'rebuild', phones: done.size, written, removed };
}

/** When the audience was last brought up to date (for the page's "Updated … ago"). */
export async function syncStatus() {
  const state = await AudienceSyncState.findOne({ key: STATE_KEY }).lean();
  return {
    builtAt: state?.builtAt ?? null,
    lastRunAt: state?.lastRunAt ?? null,
    countedAt: state?.countedAt ?? null,
    lastError: state?.lastError ?? null,
  };
}

// ---- Background job ------------------------------------------------------------------------------

let timer = null;
let running = null;

/**
 * One run of the job: catch up (or rebuild once a day), then recount segments when due. Null when
 * another process is doing it.
 */
export async function runAudienceJob(options = {}) {
  if (running) return running;
  running = withJobLease('audience-sync', () => runJob(options))
    .then(({ ran, result }) => (ran ? result : null))
    .catch((error) => {
      logger.error({ err: error }, 'WhatsApp audience sync could not start');
      return null;
    })
    .finally(() => {
      running = null;
    });
  return running;
}

async function runJob({ recount, cleanUp }) {
  try {
    const state = await getState();
    const stale = !state.builtAt || Date.now() - new Date(state.builtAt).getTime() > REBUILD_EVERY_MS;
    const result = stale ? await rebuildAll() : await catchUp();
    const counted = state.countedAt ? Date.now() - new Date(state.countedAt).getTime() : Infinity;
    if (recount && counted > RECOUNT_EVERY_MS) {
      await recount();
      await cleanUp?.();
      await AudienceSyncState.updateOne({ key: STATE_KEY }, { $set: { countedAt: new Date() } });
    }
    return result;
  } catch (error) {
    logger.error({ err: error }, 'WhatsApp audience sync failed');
    await AudienceSyncState.updateOne(
      { key: STATE_KEY },
      { $set: { lastError: String(error.message).slice(0, 300) } },
    ).catch(() => {});
    return null;
  }
}

export function startAudienceSync({ recount, cleanUp } = {}) {
  if (timer) return;
  const tick = () => runAudienceJob({ recount, cleanUp });
  setTimeout(tick, 15_000).unref();
  timer = setInterval(tick, RUN_EVERY_MS);
  timer.unref();
}

export function stopAudienceSync() {
  if (timer) clearInterval(timer);
  timer = null;
}
