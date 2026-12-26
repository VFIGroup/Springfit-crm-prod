/**
 * Performance check for WhatsApp marketing (audience and a campaign) on synthetic data, in a
 * throwaway in-memory MongoDB with a fake Meta: nothing leaves this computer.
 * It never connects to a real database: MONGODB_URI is ignored and overwritten.
 *
 *   node scripts/whatsapp-perf.js              100,000 leads, a campaign to 10,000 (default)
 *   node scripts/whatsapp-perf.js 250000 5000  any numbers
 *
 * Seeds leads (5 brands, cities, statuses, sources, campaigns, owners), customers with orders and
 * WhatsApp chats, all with made-up numbers; then times the full build, an incremental catch-up,
 * the dashboard, the contacts list, segment counts and previews, and a campaign snapshot. Then a
 * campaign through the API: build, approve, send as fast as it can (counting the database operations
 * each message needs), its delivery webhooks, and what every new collection takes in storage.
 */
import { createHmac } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { MongoMemoryServer } from 'mongodb-memory-server';

const LEADS = Number(process.argv[2] ?? 100_000);
const RECIPIENTS = Number(process.argv[3] ?? 10_000);
const APP_SECRET = 'perf-only-app-secret';
const NUMBER = '1110001110001';
const ACCOUNT = '1770007770007';
const mongod = await MongoMemoryServer.create();
Object.assign(process.env, {
  NODE_ENV: 'test',
  MONGODB_URI: mongod.getUri(),
  JWT_ACCESS_SECRET: 'perf-only-secret-that-is-long-enough-1234567890',
  LEAD_DATA_KEY: Buffer.alloc(32, 9).toString('base64'),
  LOG_LEVEL: 'error',
  META_APP_SECRET: APP_SECRET,
  META_VERIFY_TOKEN: 'perf-meta-verify-token-123',
  WHATSAPP_VERIFY_TOKEN: 'perf-whatsapp-verify-123',
  WHATSAPP_ACCESS_TOKEN: 'perf-main-token-000000',
  WHATSAPP_NUMBER_BRANDS: `${NUMBER}=springfit`,
  WHATSAPP_WABA_ID: '9990009990009',
  WHATSAPP_SENDING_MODES: 'springfit=independent',
  WHATSAPP_OUTBOUND_NUMBERS: `springfit=${NUMBER}`,
  WHATSAPP_MESSAGING_ACCOUNTS: `springfit=${ACCOUNT}`,
  WHATSAPP_BRAND_TOKENS: 'springfit=perf-springfit-token-0000',
  WHATSAPP_BRAND_APP_SECRETS: `springfit=${APP_SECRET}`,
  WHATSAPP_CAMPAIGNS_MODE: 'live', // to the fake Meta below
});

const { connectDatabase, disconnectDatabase } = await import('#config/database.js');
const { Lead } = await import('#modules/lead/lead.model.js');
const { Customer } = await import('#modules/customer/customer.model.js');
const { Order } = await import('#modules/customer/order.model.js');
const { User } = await import('#modules/user/user.model.js');
const { WhatsAppConversation } = await import('#modules/whatsapp/whatsapp.model.js');
const models = await import('#modules/audience/audience.model.js');
const sync = await import('#modules/audience/audience.sync.js');
const segments = await import('#modules/audience/segment.service.js');
const audience = await import('#modules/audience/audience.service.js');
const campaign = await import('#modules/audience/campaign-audience.service.js');
const { phoneFields, nameKeysFor } = await import('#utils/contact.js');

await connectDatabase(mongod.getUri());
await Promise.all(
  [Lead, Customer, Order, User, WhatsAppConversation, ...Object.values(models).filter((m) => m?.init)].map(
    (m) => m.init(),
  ),
);

const BRANDS = ['springfit', 'serta', 'simmons', 'amore', 'durfi'];
const CITIES = [
  'Delhi',
  'Noida',
  'Gurugram',
  'Mumbai',
  'Pune',
  'Bengaluru',
  'Chennai',
  'Kolkata',
  'Jaipur',
  'Lucknow',
  'Indore',
  'Kochi',
];
const STATUSES = ['new', 'follow_up', 'contacted', 'future', 're_enquired', 'sale', 'junk'];
const SOURCES = ['meta', 'google', 'website', 'whatsapp', 'manual'];
const INTEREST = ['Ortho mattress', 'Latex king size', 'Pillow', 'Spring queen', 'Memory foam', ''];
const DAY = 86_400_000;
const now = Date.now();
let seed = 42;
const random = () => {
  seed = (seed * 1103515245 + 12345) % 2 ** 31;
  return seed / 2 ** 31;
};
const pick = (list) => list[Math.floor(random() * list.length)];
// Made-up mobiles: 9 then 9 digits from a counter (valid Indian mobile ranges).
const phoneOf = (n) => `+919${String(100000000 + n).slice(-9)}`;

const ms = (start) => `${Math.round(performance.now() - start)} ms`;
const results = [];
async function time(label, fn) {
  const start = performance.now();
  const value = await fn();
  const took = Math.round(performance.now() - start);
  results.push({ label, ms: took });
  console.log(`${label.padEnd(58)} ${String(took).padStart(7)} ms`);
  return value;
}

console.log(`Seeding ${LEADS.toLocaleString('en-IN')} leads in an in-memory database…`);
const start = performance.now();
const mongoose = (await import('mongoose')).default;
const ownerInsert = await User.collection.insertMany(
  Array.from({ length: 60 }, (_, i) => ({
    name: `Exec ${i}`,
    email: `exec${i}@demo.test`,
    password: 'x'.repeat(60),
    role: new mongoose.Types.ObjectId(),
    isActive: true,
  })),
);
const owners = Object.values(ownerInsert.insertedIds).map((_id) => ({ _id }));
const ownerIds = owners.map((owner) => owner._id);
const BATCH = 5000;
for (let offset = 0; offset < LEADS; offset += BATCH) {
  const docs = [];
  for (let i = offset; i < Math.min(LEADS, offset + BATCH); i += 1) {
    // ~8% of people have a second lead (another brand or an older closed one).
    const person = i % 13 === 0 && i > 0 ? i - 1 : i;
    const status = pick(STATUSES);
    const receivedAt = new Date(now - Math.floor(random() * 400) * DAY);
    const name = `Person ${person}`;
    docs.push({
      name,
      nameKeys: nameKeysFor(name),
      ...phoneFields(phoneOf(person)),
      brand:
        i % 13 === 0 && i > 0 ? BRANDS[(BRANDS.indexOf(BRANDS[person % 5]) + 1) % 5] : BRANDS[person % 5],
      source: pick(SOURCES),
      leadType: random() < 0.05 ? 'hotel' : 'retail',
      interest: pick(INTEREST),
      city: pick(CITIES),
      campaign: { name: `Campaign ${Math.floor(random() * 40)}` },
      receivedAt,
      lastEnquiryAt: receivedAt,
      status,
      isOpen: !['sale', 'junk'].includes(status),
      assignedTo: ownerIds.length && random() < 0.8 ? pick(ownerIds) : null,
      lastActivityAt: new Date(receivedAt.getTime() + Math.floor(random() * 30) * DAY),
      sale:
        status === 'sale'
          ? {
              items: [{ name: pick(INTEREST) || 'Mattress', unitPrice: 20000 }],
              total: 15000 + Math.floor(random() * 40000),
              at: receivedAt,
            }
          : null,
    });
  }
  await Lead.collection
    .insertMany(
      docs.map((doc) => ({ ...doc, createdAt: doc.receivedAt, updatedAt: doc.receivedAt })),
      { ordered: false },
    )
    .catch(() => {});
}
const customers = Math.round(LEADS * 0.2);
const customerDocs = [];
for (let i = 0; i < customers; i += 1) {
  const person = i * 5;
  customerDocs.push({
    code: `C${i}`,
    name: `Person ${person}`,
    nameKeys: nameKeysFor(`Person ${person}`),
    ...phoneFields(phoneOf(person)),
    brands: [BRANDS[person % 5]],
    city: pick(CITIES),
    state: pick(['Delhi', 'Maharashtra', 'Karnataka', 'Tamil Nadu', 'Kerala']),
    createdAt: new Date(now - 200 * DAY),
    updatedAt: new Date(now - 200 * DAY),
  });
}
const insertedCustomers = await Customer.collection.insertMany(customerDocs, { ordered: false });
const customerIds = Object.values(insertedCustomers.insertedIds);
const orders = [];
for (let i = 0; i < customerIds.length * 1.5; i += 1) {
  const index = Math.floor(random() * customerIds.length);
  const placedAt = new Date(now - Math.floor(random() * 300) * DAY);
  orders.push({
    store: 'demo.myshopify.com',
    brand: BRANDS[(index * 5) % 5],
    shopifyId: String(i),
    number: `#${i}`,
    customer: customerIds[index],
    placedAt,
    placedDay: placedAt.toISOString().slice(0, 10),
    shopifyUpdatedAt: placedAt,
    total: 5000 + Math.floor(random() * 60000),
    cancelledAt: random() < 0.05 ? placedAt : null,
    items: [
      {
        lineId: String(i),
        skuKey: 't:x',
        title: pick(['Ortho Plus', 'Cloud Pillow', 'Latex Luxe', 'Spring Classic']),
        quantity: 1,
      },
    ],
    createdAt: placedAt,
    updatedAt: placedAt,
  });
}
for (let offset = 0; offset < orders.length; offset += BATCH)
  await Order.collection.insertMany(orders.slice(offset, offset + BATCH));
const chats = [];
for (let i = 0; i < LEADS * 0.15; i += 1) {
  const person = Math.floor(random() * LEADS);
  const at = new Date(now - Math.floor(random() * 90) * DAY);
  chats.push({
    phoneNumberId: '100',
    brand: BRANDS[person % 5],
    ...phoneFields(phoneOf(person)),
    lastMessageAt: at,
    lastInboundAt: random() < 0.7 ? at : null,
    createdAt: at,
    updatedAt: at,
  });
}
for (let offset = 0; offset < chats.length; offset += BATCH) {
  await WhatsAppConversation.collection
    .insertMany(chats.slice(offset, offset + BATCH), { ordered: false })
    .catch(() => {});
}
console.log(
  `Seeded in ${ms(start)}: ${await Lead.estimatedDocumentCount()} leads, ${customers} customers, ${orders.length} orders, ${await WhatsAppConversation.estimatedDocumentCount()} chats\n`,
);

await time('Full build (rebuildAll)', () => sync.rebuildAll());
const contactCount = await models.AudienceContact.estimatedDocumentCount();
console.log(`  → ${contactCount.toLocaleString('en-IN')} audience contacts`);

// Opt in ~40% (as if they had agreed), opt out ~3%, suppress ~1%.
await time('Seed consent: 40% opted in, 1% out, 1% do-not-contact', async () => {
  // By the last digit of the made-up name: 0–3 opted in (40%), …99 opted out, …98 suppressed.
  await models.AudienceContact.updateMany(
    { nameSort: { $regex: /[0-3]$/ } },
    { $set: { 'consent.status': 'opted_in', 'consent.at': new Date() } },
  );
  await models.AudienceContact.updateMany(
    { nameSort: { $regex: /99$/ } },
    { $set: { 'consent.status': 'opted_out', 'consent.at': new Date() } },
  );
  await models.AudienceContact.updateMany(
    { nameSort: { $regex: /98$/ } },
    { $set: { 'suppression.active': true } },
  );
});

const actor = {
  id: String(ownerIds[0] ?? '000000000000000000000000'),
  scope: 'all',
  permissions: new Set(['audience.view', 'lead.old.view', 'ivr.desk.manage']),
};
const ownActor = { ...actor, scope: 'own' };

await time('Incremental catch-up after 2,000 lead changes', async () => {
  const ids = (await Lead.find().select('_id').limit(2000).lean()).map((doc) => doc._id);
  await Lead.updateMany({ _id: { $in: ids } }, { $set: { status: 'contacted' } });
  return sync.catchUp();
});
await time('Overview (all brands)', () => audience.overview(actor, {}));
await time('Overview (one brand)', () => audience.overview(actor, { brand: 'springfit' }));
await time('Contacts list, page 1 (all, by last interaction)', () =>
  audience.listContacts(actor, { page: 1, limit: 25, sort: 'lastInteraction', dir: 'desc' }),
);
await time('Contacts list, page 200 (brand)', () =>
  audience.listContacts(actor, {
    brand: 'serta',
    page: 200,
    limit: 25,
    sort: 'lastInteraction',
    dir: 'desc',
  }),
);
await time('Contacts list, eligible only, sorted by name', () =>
  audience.listContacts(actor, {
    brand: 'durfi',
    eligibility: 'eligible',
    page: 1,
    limit: 25,
    sort: 'name',
    dir: 'asc',
  }),
);
await time('Contacts list, name search "person 12"', () =>
  audience.listContacts(actor, { q: 'person 12', page: 1, limit: 25 }),
);
await time('Contacts list, own scope', () => audience.listContacts(ownActor, { page: 1, limit: 25 }));

const rule = (field, operator, value) => ({ type: 'rule', field, operator, value });
const group = (op, ...children) => ({ type: 'group', op, children });
const trees = {
  'simple: city in 3': group('and', rule('city', 'in', ['delhi', 'noida', 'gurugram'])),
  'AND of 4 (status, source, days, consent)': group(
    'and',
    rule('leadStatus', 'in', ['follow_up', 'contacted']),
    rule('leadSource', 'equals', 'meta'),
    rule('daysSinceInteraction', 'lt', 180),
    rule('consentStatus', 'equals', 'opted_in'),
  ),
  'OR + nested AND (8 rules, text contains)': group(
    'or',
    group('and', rule('interest', 'contains', 'latex'), rule('totalSpent', 'gt', 20000)),
    group('and', rule('campaign', 'contains', 'campaign 1'), rule('leadCreatedAt', 'in_last_days', 90)),
    group(
      'and',
      rule('hasPurchased', 'equals', true),
      rule('purchasedProduct', 'contains', 'pillow'),
      rule('waEngagement', 'equals', 'inbound'),
      rule('orderCount', 'between', [1, 3]),
    ),
  ),
};
let saved;
for (const [label, conditions] of Object.entries(trees)) {
  const preview = await time(`Segment preview (count + eligible + page): ${label}`, () =>
    segments.previewSegment(actor, { brand: 'springfit', type: 'dynamic', conditions, page: 1, limit: 10 }),
  );
  console.log(`  → ${preview.counts.contacts} match, ${preview.counts.eligible} eligible`);
  saved = await models.AudienceSegment.create({
    brand: 'springfit',
    name: label,
    nameKey: label,
    type: 'dynamic',
    conditions: (await import('#modules/audience/segment.compiler.js')).normalizeConditions(conditions),
  });
}
await time('Recount every segment', () => segments.recountAllSegments());
const all = await models.AudienceSegment.create({
  brand: 'springfit',
  name: 'Everyone',
  nameKey: 'everyone',
  type: 'dynamic',
  conditions: group('and'),
});
const audienceBody = {
  brand: 'springfit',
  segmentIds: [String(all._id), String(saved._id)],
  excludeSegmentIds: [],
};
await time('Campaign preview (2 segments, dedupe + exclusions)', () =>
  campaign.previewAudience(actor, audienceBody),
);
const snapshot = await time('Campaign snapshot (whole brand, opted in)', () =>
  campaign.createSnapshot(actor, audienceBody, {}),
);
console.log(`  → ${snapshot.snapshot.counts.recipients.toLocaleString('en-IN')} recipients`);
await time('Snapshot recheck summary (all recipients)', () =>
  campaign.recheckSummary(actor, snapshot.snapshot.id),
);
await time('Sender: iterate 5,000 sendable recipients (with phones)', async () => {
  let n = 0;
  for await (const item of campaign.sendableRecipients(snapshot.snapshot.id, { batchSize: 500 })) {
    if (item.phone) n += 1;
    if (n >= 5000) break;
  }
  return n;
});
const bigStatic = await models.AudienceSegment.create({
  brand: 'serta',
  name: 'Big static',
  nameKey: 'big static',
  type: 'static',
});
await time('Static segment: add every Serta contact (updateMany)', () =>
  segments
    .changeMembers(actor, bigStatic, { action: 'add', filter: {} }, {})
    .catch((error) => console.log(error.message)),
);

// ---- A campaign through the API ----

const realFetch = globalThis.fetch;
const json = (body) =>
  new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
let sent = 0;
globalThis.fetch = async (input, init = {}) => {
  const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
  if (url.hostname === '127.0.0.1') return realFetch(input, init);
  if (url.hostname !== 'graph.facebook.com') throw new Error(`Refused: ${url.hostname}`);
  if (url.pathname.endsWith('/messages')) return json({ messages: [{ id: `wamid.perf.${(sent += 1)}` }] });
  if (url.pathname.endsWith('/message_templates')) {
    return json({
      data: [
        {
          id: '501',
          name: 'perf_offer',
          language: 'en',
          category: 'MARKETING',
          status: 'APPROVED',
          components: [
            {
              type: 'BODY',
              text: 'Hi {{1}}, there is an offer for you this week. Reply STOP to opt out.',
              example: { body_text: [['Asha']] },
            },
          ],
        },
      ],
    });
  }
  return json({ health_status: { can_send_message: 'AVAILABLE', entities: [] }, id: NUMBER });
};

const { createApp } = await import('../src/app.js');
const { ensureDefaultRoles } = await import('#modules/role/role.service.js');
const { Role } = await import('#modules/role/role.model.js');
const { syncBrandTemplates } = await import('#modules/whatsapp/template-library.js');
const { runCampaignEngineOnce } = await import('#modules/whatsapp/campaign/campaign.engine.js');
await ensureDefaultRoles();
await syncBrandTemplates('springfit');
const listener = await new Promise((resolve) => {
  const server = createApp().listen(0, '127.0.0.1', () => resolve(server));
});
const base = `http://127.0.0.1:${listener.address().port}/api/v1`;
const role = await Role.findOne({ slug: 'super-admin' });
async function person(email) {
  await User.create({ name: 'Perf Person', email, password: 'Perf-Only-Pass-1', role: role._id });
  const call = async (method, path, body, token) => {
    const res = await realFetch(`${base}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) },
      body: body && JSON.stringify(body),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${data.message}`);
    return data.data;
  };
  const { accessToken } = await call('POST', '/auth/login', { email, password: 'Perf-Only-Pass-1' });
  return (method, path, body) => call(method, path, body, accessToken);
}
const builder = await person('builder@demo.test');
const approver = await person('approver@demo.test');
// Everyone asked for gets the message: a static segment of that many opted-in people.
const chosen = await models.AudienceContact.find({ brand: 'springfit', whatsappCapable: true })
  .select('_id')
  .limit(RECIPIENTS)
  .lean();
const list = await models.AudienceSegment.create({
  brand: 'springfit',
  name: 'Perf list',
  nameKey: 'perf list',
  type: 'static',
});
await models.AudienceContact.updateMany(
  { _id: { $in: chosen.map((doc) => doc._id) } },
  {
    $set: { 'consent.status': 'opted_in', 'consent.at': new Date(), 'suppression.active': false },
    $addToSet: { staticSegments: list._id },
  },
);

const db = mongoose.connection.db;
const operations = async () => {
  const { opcounters } = await db.admin().serverStatus();
  return ['insert', 'query', 'update', 'delete', 'getmore', 'command'].reduce(
    (sum, key) => sum + Number(opcounters[key]),
    0,
  );
};
const cpu = () => Object.values(process.cpuUsage()).reduce((a, b) => a + b, 0) / 1e6;
async function phase(label, count, fn) {
  const before = { ops: await operations(), cpu: cpu(), at: performance.now() };
  const value = await time(label, fn);
  const seconds = (performance.now() - before.at) / 1000;
  const ops = (await operations()) - before.ops;
  console.log(
    `  → ${Math.round(count / seconds)}/s, ${(ops / count).toFixed(1)} database operations each, ` +
      `${Math.round((cpu() - before.cpu) * 1000) / count} ms of CPU each, rss ${Math.round(process.memoryUsage().rss / 1e6)} MB`,
  );
  return value;
}

await builder('PATCH', '/whatsapp/campaigns/settings', {
  rates: { MARKETING: { inr: 1, note: 'made up' } },
  messagesPerSecond: 1000,
  batchSize: 100,
});
const { campaign: draft } = await builder('POST', '/whatsapp/campaigns', {
  name: 'Perf campaign',
  brand: 'springfit',
  purpose: 'marketing',
});
const { templates } = await builder('GET', '/whatsapp/campaigns/templates?brand=springfit&purpose=marketing');
await builder('PATCH', `/whatsapp/campaigns/${draft.id}`, {
  templateId: templates[0].id,
  selection: { segmentIds: [String(list._id)] },
});
await builder('PATCH', `/whatsapp/campaigns/${draft.id}`, {
  mappings: [{ part: 'body', key: '1', source: 'first_name', fallback: 'there' }],
});
await phase(`Campaign: count ${RECIPIENTS} recipients`, RECIPIENTS, () =>
  builder('POST', `/whatsapp/campaigns/${draft.id}/audience/preview`),
);
const { campaign: submitted } = await phase('Campaign: freeze the send list', RECIPIENTS, () =>
  builder('POST', `/whatsapp/campaigns/${draft.id}/submit`),
);
await approver('POST', `/whatsapp/campaigns/${draft.id}/approval`, { decision: 'approve' });
await approver('POST', `/whatsapp/campaigns/${draft.id}/launch`, {
  confirm: true,
  expectedRecipients: submitted.audience.recipients,
});
await phase('Campaign: send (fake Meta, no rate limit)', RECIPIENTS, () =>
  runCampaignEngineOnce({ sliceMs: 600_000 }),
);
const post = (id, status) => {
  const body = JSON.stringify({
    object: 'whatsapp_business_account',
    entry: [
      {
        changes: [
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              metadata: { phone_number_id: NUMBER },
              statuses: [
                {
                  id,
                  status,
                  timestamp: String(Math.floor(Date.now() / 1000)),
                  ...(status !== 'read' && { pricing: { billable: true, category: 'marketing' } }),
                },
              ],
            },
          },
        ],
      },
    ],
  });
  const signature = createHmac('sha256', APP_SECRET).update(body).digest('hex');
  return realFetch(`${base}/webhooks/whatsapp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Hub-Signature-256': `sha256=${signature}` },
    body,
  });
};
const reports = Math.min(RECIPIENTS, 3000);
await phase(`Delivery reports: ${reports} delivered + read, one webhook each`, reports * 2, async () => {
  let next = 0;
  const worker = async () => {
    for (;;) {
      const i = (next += 1);
      if (i > reports * 2) return;
      const id = `wamid.perf.${i <= reports ? i : i - reports}`;
      const res = await post(id, i <= reports ? 'delivered' : 'read');
      if (res.status !== 200) throw new Error(`webhook: ${res.status}`);
    }
  };
  await Promise.all(Array.from({ length: 10 }, worker));
});
const { campaign: finished } = await time('Campaign page (stats and funnel)', () =>
  builder('GET', `/whatsapp/campaigns/${draft.id}`),
);
const { stats } = finished;
console.log(
  `  → ${finished.status}: ${stats.sent} sent, ${stats.delivered} delivered, ${stats.read} read, ${sent} calls to Meta`,
);

// ---- Storage ----

await db.admin().command({ fsync: 1 });
const kb = (bytes) => Math.round(bytes / 1024);
const storage = [];
for (const { name } of await db.listCollections().toArray()) {
  const [{ storageStats }] = await db
    .collection(name)
    .aggregate([{ $collStats: { storageStats: {} } }])
    .toArray();
  if (!storageStats.count) continue;
  storage.push({
    collection: name,
    documents: storageStats.count,
    'data KB': kb(storageStats.size),
    'on disk KB': kb(storageStats.storageSize),
    'indexes KB': kb(storageStats.totalIndexSize),
    'bytes each (disk + indexes)': Math.round(
      (storageStats.storageSize + storageStats.totalIndexSize) / storageStats.count,
    ),
  });
}
console.table(storage.sort((a, b) => b['on disk KB'] - a['on disk KB']));

const memory = process.memoryUsage();
console.log(
  `\nNode heap used: ${Math.round(memory.heapUsed / 1e6)} MB (rss ${Math.round(memory.rss / 1e6)} MB)`,
);
listener.close();
await disconnectDatabase();
await mongod.stop();
console.log(JSON.stringify({ leads: LEADS, contacts: contactCount, results }, null, 2));
process.exit(0);
