/**
 * Shopping reminders (integration/storefront, whatsapp/automation/automation.shopping.js): checkouts
 * from signed Shopify webhooks and the catch-up, the website pixel (its code runs here against a
 * fake Shopify page), who can be known and who can't, and the three triggers end to end: timing,
 * sequences, links, consent, one reminder at a time, and stopping at a purchase.
 * Shopify and Meta are faked (no network); every id, name, number and secret is made up.
 */
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { after, before, beforeEach, describe, it, mock } from 'node:test';
import vm from 'node:vm';
import request from 'supertest';
import { API, startTestServer } from './helpers.js';

const APP_SECRET = 'test-main-app-secret';
const TOKEN = 'brand-portfolio-token-000000';
const STORE = 'durfi-demo.myshopify.com';
const SERTA_STORE = 'serta-demo.myshopify.com';
const STORE_SECRET = 'demo_secret_for_tests_only_1234567890';
const SITE_KEY = 'demo-site-key-durfi-000000000000000001';
const SPRINGFIT = '1110001110001';
const DURFI = '2220002220002';
const SERTA = '4440004440004';
const DURFI_ACCOUNT = '7770007770007';
const SERTA_ACCOUNT = '7770007770008';
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

let server;
let config;
let models;
let engine;
let observers;
let runner;
let worker;
let sync;
let checkouts;
let storefront;
let links;
let phoneFields;
let syncPhones;
let refreshBrandTemplates;
let buildPixelCode;
let cleared;
let admin;
let builder;
let approver;
let viewer;
let TPL;

// ---- Fake Meta and Shopify ----

let graphCalls = [];
let shopifyCalls = [];
let shopify;
let outCounter = 0;
const json = (status, body) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const realFetch = globalThis.fetch;

const tpl = (id, name, category, text, examples, url) => ({
  id,
  name,
  language: 'en',
  category,
  status: 'APPROVED',
  components: [
    { type: 'BODY', text, example: { body_text: [examples] } },
    ...(url
      ? [{ type: 'BUTTONS', buttons: [{ type: 'URL', text: 'Go back', url, example: [`${url}x`] }] }]
      : []),
  ],
});
const SITE = 'https://www.durfi.test/{{1}}';
const TEMPLATES = {
  [DURFI_ACCOUNT]: [
    tpl(
      '501',
      'checkout_left',
      'MARKETING',
      'Hi {{1}}, your {{2}} ({{3}}) is waiting.',
      ['A', 'B', 'C'],
      SITE,
    ),
    tpl('502', 'last_call', 'MARKETING', 'Hi {{1}}, still thinking about it?', ['A'], SITE),
    tpl('503', 'elsewhere', 'MARKETING', 'Hi {{1}}, come back.', ['A'], 'https://other.test/{{1}}'),
    tpl('504', 'order_note', 'UTILITY', 'Hi {{1}}.', ['A']),
  ],
  [SERTA_ACCOUNT]: [tpl('601', 'checkout_left', 'MARKETING', 'Hi {{1}}.', ['A'])],
};

async function fakeFetch(input, init = {}) {
  const url = new URL(input);
  if (url.hostname === '127.0.0.1') return realFetch(input, init);
  if (url.hostname === 'shopify.test') {
    if (url.pathname.endsWith('/access_token'))
      return json(200, { access_token: 'demo-token', scope: 'read_orders', expires_in: 86399 });
    const { query, variables } = JSON.parse(init.body);
    shopifyCalls.push({ query, variables });
    return json(200, shopify(query, variables));
  }
  if (url.hostname !== 'graph.facebook.com') throw new Error(`Unexpected host ${url.hostname}`);
  const [, , id, edge] = url.pathname.split('/');
  const body = typeof init.body === 'string' ? JSON.parse(init.body) : null;
  graphCalls.push({ id, edge, body });
  if (edge === 'messages')
    return json(200, { messaging_product: 'whatsapp', messages: [{ id: `wamid.shop.${++outCounter}` }] });
  if (edge === 'message_templates') return json(200, { data: TEMPLATES[id] ?? [] });
  return json(200, { health_status: { can_send_message: 'AVAILABLE', entities: [] }, id });
}
const sends = () => graphCalls.filter((call) => call.edge === 'messages' && call.body?.type === 'template');
const buttonOf = (call) =>
  call.body.template.components.find((part) => part.sub_type === 'url')?.parameters[0].text;
const bodyOf = (call) =>
  call.body.template.components.find((part) => part.type === 'body').parameters.map((item) => item.text);

// ---- Data ----

let ids = 9000;
let phones = 0;
const nextPhone = () => `+9198444${String(10000 + ++phones).padStart(5, '0')}`;
const tokenFor = (id) => `demotoken${String(id).padStart(12, '0')}abcdef`;
/** The cart's token: in the recovery link, the webhook and the order alike. */
const cartFor = (id) => `democart${String(id).padStart(12, '0')}Zz`;

function checkoutBody({
  id = ++ids,
  phone = nextPhone(),
  minutesAgo = 0,
  updatedAgo = minutesAgo,
  completedAt = null,
  name = 'Asha Verma',
  customerId = null,
  url,
  total = '14999.00',
} = {}) {
  const at = (minutes) => new Date(Date.now() - minutes * MINUTE).toISOString();
  return {
    id,
    token: tokenFor(id),
    cart_token: cartFor(id),
    email: 'buyer@example.com',
    phone: null,
    buyer_accepts_marketing: true,
    created_at: at(minutesAgo),
    updated_at: at(updatedAgo),
    completed_at: completedAt,
    currency: 'INR',
    total_price: total,
    abandoned_checkout_url:
      url === undefined
        ? `https://durfi.test/9/checkouts/ac/${cartFor(id)}/recover?key=demo${id}&locale=en`
        : url,
    billing_address: { name, phone, city: 'Pune' },
    shipping_address: { name, phone, city: 'Pune' },
    customer: {
      id: customerId,
      first_name: name.split(' ')[0],
      last_name: name.split(' ').slice(1).join(' '),
    },
    line_items: [
      {
        product_id: 11,
        variant_id: 111,
        title: 'Durfi Ortho',
        variant_title: 'Queen',
        quantity: 1,
        price: total,
      },
    ],
  };
}

/** Finds a delivered checkout: by its token, as the CRM does. */
const savedAs = (body, brand = 'durfi') => ({
  brand,
  tokenHash: checkouts.checkoutTokenHash(brand, body.token),
});

let deliveries = 0;
async function deliver(topic, body, { shop = STORE, secret = STORE_SECRET, oldVersion = false } = {}) {
  // Since API 2026-04 Shopify sends a checkout without its id: only the token names it.
  const hidden = topic.startsWith('checkouts/') && !oldVersion ? { id: undefined } : {};
  const raw = JSON.stringify({ ...body, ...hidden });
  const res = await request(server.app)
    .post(`${API}/webhooks/shopify`)
    .set('Content-Type', 'application/json')
    .set('X-Shopify-Shop-Domain', shop)
    .set('X-Shopify-Topic', topic)
    .set('X-Shopify-Webhook-Id', `demo-delivery-${++deliveries}`)
    .set('X-Shopify-Hmac-Sha256', createHmac('sha256', secret).update(raw).digest('base64'))
    .send(raw);
  await worker.processShopifyEventsSoon();
  return res;
}
const orderBody = ({
  phone,
  checkoutToken = null,
  cartToken = null,
  title = 'Durfi Ortho',
  placedAt = new Date(),
  id = ++ids,
}) => ({
  id,
  name: `#D${id}`,
  created_at: placedAt.toISOString(),
  processed_at: placedAt.toISOString(),
  updated_at: new Date().toISOString(),
  financial_status: 'pending',
  current_total_price: '14999.00',
  currency: 'INR',
  checkout_token: checkoutToken,
  cart_token: cartToken,
  billing_address: { name: 'Asha Verma', phone, city: 'Pune' },
  line_items: [{ id: id * 10, sku: 'DUR-Q', title, quantity: 1, price: '14999.00' }],
});

let eventCounter = 0;
const pixel = (event) =>
  request(server.app)
    .post(`${API}/webhooks/storefront`)
    .set('Content-Type', 'text/plain')
    .send(
      JSON.stringify({ k: SITE_KEY, v: 'browser-aaaaaaaa', id: `event-${++eventCounter}`, l: [], ...event }),
    );
const ORTHO = { p: '11', vr: '111', h: 'durfi-ortho', q: 1 };
const PILLOW = { p: '12', vr: '121', h: 'cloud-pillow', q: 2 };

async function optIn(phone, brand = 'durfi', status = 'opted_in') {
  const { phoneHash } = phoneFields(phone);
  const lead = await models.Lead.create({
    name: 'Consent Holder',
    nameKeys: ['consent holder'],
    ...phoneFields(phone),
    brand,
    source: 'website',
    status: 'new',
    receivedAt: new Date(),
    lastEnquiryAt: new Date(),
  });
  await syncPhones([phoneHash]);
  await models.AudienceContact.updateOne(
    { brand, phoneHash },
    {
      $set: {
        consent: { status, source: 'whatsapp_button', reference: 'test', at: new Date(), evidence: 'Test' },
      },
    },
  );
  return { lead, phoneHash };
}

/** Someone known on a browser: their checkout there, long enough ago not to matter by itself. */
async function knownVisitor({ phone = nextPhone(), browser = 'browser-aaaaaaaa', consent = true } = {}) {
  const body = checkoutBody({ phone });
  await deliver('checkouts/create', body);
  await models.ShopifyCheckout.updateOne(savedAs(body), {
    $set: { startedAt: new Date(Date.now() - 90 * HOUR), seenAt: new Date(Date.now() - 90 * HOUR) },
  });
  if (consent) await optIn(phone);
  return { phone, browser, token: body.token, phoneHash: phoneFields(phone).phoneHash };
}

const link = { source: 'shop.link' };
const NAME = { source: 'lead.first_name', fallback: 'there' };
const CHECKOUT_MAP = {
  'body:1': NAME,
  'body:2': { source: 'shop.items' },
  'body:3': { source: 'shop.total' },
};
const send = (id, name, mapping) => ({ id, type: 'send', send: { templateId: TPL[name], mapping } });

async function patchSettings(body) {
  const res = await admin.api.patch('/whatsapp/automations/settings', body);
  assert.equal(res.status, 200, JSON.stringify(res.body));
}

async function activate({ trigger, steps, mode = 'live', config: triggerConfig = {}, cooldownHours = 0 }) {
  const created = await builder.api.post('/whatsapp/automations', {
    name: `Durfi ${trigger}`,
    brand: 'durfi',
    trigger: { type: trigger, config: triggerConfig },
    steps: steps ?? [send('s1', 'checkout_left', CHECKOUT_MAP)],
    quietHours: { enabled: false, start: '21:00', end: '09:00' },
    frequency: { cooldownHours },
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const { id } = created.body.data;
  assert.equal((await builder.api.post(`/whatsapp/automations/${id}/submit`, {})).status, 200);
  const approval = await approver.api.post(`/whatsapp/automations/${id}/approval`, { decision: 'approve' });
  assert.equal(approval.status, 200);
  await patchSettings({
    brands: { durfi: { enabled: true } },
    triggers: { [trigger]: { enabled: true } },
    convertway: { add: [{ brand: 'durfi', trigger, note: 'Checked: its flow is off' }] },
  });
  const on = await admin.api.post(`/whatsapp/automations/${id}/activate`, { mode, confirm: true });
  assert.equal(on.status, 200, JSON.stringify(on.body));
  return id;
}

/** Makes the past few hours count as watched, with everything already switched on. */
async function watchedSince(hours = 5) {
  const at = new Date(Date.now() - hours * HOUR);
  await models.WhatsAppAutomationCursor.updateOne(
    { key: 'shopping' },
    { $set: { startedAt: at, at, watchedAt: new Date() } },
  );
  await models.WhatsAppAutomation.updateMany({}, { $set: { activatedAt: at } });
  observers.forgetActiveAutomations();
}
/** Moves what a browser did, or a checkout, into the past. */
async function visitorIdle(minutes, browser = 'browser-aaaaaaaa') {
  const at = new Date(Date.now() - minutes * MINUTE);
  const { blindIndex } = await import('#utils/field-encryption.js');
  const visitorHash = blindIndex(`visitor:durfi:${browser}`);
  const visitor = await models.StorefrontVisitor.findOne({ visitorHash }).lean();
  await models.StorefrontVisitor.updateOne(
    { visitorHash },
    {
      $set: {
        lastSeenAt: at,
        ...(visitor.cart && { 'cart.at': at, 'cart.startedAt': at }),
        ...(visitor.browse && { 'browse.at': at }),
      },
    },
  );
}
async function abandonedCheckout({ minutes = 45, consent = true, ...options } = {}) {
  const phone = options.phone ?? nextPhone();
  const body = checkoutBody({ minutesAgo: minutes, ...options, phone });
  await deliver('checkouts/create', body);
  await models.ShopifyCheckout.updateOne(savedAs(body), {
    $set: { seenAt: new Date(Date.now() - minutes * MINUTE) },
  });
  if (consent) await optIn(phone);
  return { phone, body, phoneHash: phoneFields(phone).phoneHash };
}
const tick = () => engine.tick({ force: true });
const runs = (filter = {}) => models.WhatsAppAutomationRun.find(filter).sort({ _id: 1 }).lean();

before(async () => {
  server = await startTestServer({
    env: {
      META_APP_SECRET: APP_SECRET,
      META_VERIFY_TOKEN: 'meta-verify-token-1234567890',
      WHATSAPP_VERIFY_TOKEN: 'whatsapp-verify-token-123456',
      WHATSAPP_ACCESS_TOKEN: 'main-system-user-token-000000',
      WHATSAPP_NUMBER_BRANDS: `${SPRINGFIT}=springfit,${DURFI}=durfi,${SERTA}=serta`,
      WHATSAPP_WABA_ID: '9990009990009',
      WHATSAPP_BRAND_TOKENS: `durfi=${TOKEN},serta=${TOKEN}`,
      WHATSAPP_BRAND_APP_SECRETS: `durfi=${APP_SECRET},serta=${APP_SECRET}`,
      WHATSAPP_SENDING_MODES: 'durfi=independent,serta=independent',
      WHATSAPP_OUTBOUND_NUMBERS: `durfi=${DURFI},serta=${SERTA}`,
      WHATSAPP_MESSAGING_ACCOUNTS: `durfi=${DURFI_ACCOUNT},serta=${SERTA_ACCOUNT}`,
      WHATSAPP_AUTOMATIONS_MODE: 'live',
      SHOPIFY_STORES: `${STORE}=durfi,${SERTA_STORE}=serta`,
      SHOPIFY_CLIENT_IDS: `${STORE}=democlientid00000001,${SERTA_STORE}=democlientid00000002`,
      SHOPIFY_CLIENT_SECRETS: `${STORE}=${STORE_SECRET},${SERTA_STORE}=${STORE_SECRET}`,
      SHOPIFY_CHECKOUT_STORES: STORE,
      SHOPIFY_API_ORIGIN: 'http://shopify.test',
      STOREFRONT_TRACKING_KEYS: `durfi=${SITE_KEY}`,
      WEBSITE_ORIGIN_BRANDS: 'durfi.test=durfi,serta.test=serta',
    },
  });
  ({ config } = await import('#config/env.js'));
  const modules = await Promise.all([
    import('#modules/lead/lead.model.js'),
    import('#modules/customer/customer.model.js'),
    import('#modules/customer/order.model.js'),
    import('#modules/whatsapp/whatsapp.model.js'),
    import('#modules/audience/audience.model.js'),
    import('#modules/whatsapp/automation/automation.model.js'),
    import('#modules/whatsapp/template.model.js'),
    import('#modules/integration/shopify/shopify.models.js'),
    import('#modules/integration/storefront/storefront.models.js'),
  ]);
  models = Object.assign({}, server.models, ...modules);
  engine = await import('#modules/whatsapp/automation/automation.engine.js');
  observers = await import('#modules/whatsapp/automation/automation.observers.js');
  runner = await import('#modules/whatsapp/automation/automation.runner.js');
  worker = await import('#modules/integration/shopify/shopify.worker.js');
  sync = await import('#modules/integration/shopify/shopify.sync.js');
  checkouts = await import('#modules/integration/storefront/checkout.service.js');
  storefront = await import('#modules/integration/storefront/storefront.service.js');
  links = await import('#modules/integration/storefront/storefront.links.js');
  ({ buildPixelCode } = await import('#modules/integration/storefront/pixel-code.js'));
  ({ phoneFields } = await import('#utils/contact.js'));
  ({ syncPhones } = await import('#modules/audience/audience.sync.js'));
  ({ refreshBrandTemplates } = await import('#modules/whatsapp/template-library.js'));
  observers.observerOptions.lagMs = -2_000;
  cleared = modules.flatMap((module) => Object.values(module).filter((item) => item?.modelName));
  await Promise.all(cleared.map((model) => model.init()));
  mock.method(globalThis, 'fetch', fakeFetch);
  const role = (slug, permissions) =>
    models.Role.create({ slug, name: slug, description: 'Test', scope: 'all', permissions });
  await role('shop-builder', ['automation.view', 'automation.create', 'lead.view', 'customer.view']);
  await role('shop-approver', ['automation.view', 'automation.approve']);
  await role('shop-viewer', ['automation.view']);
  admin = await server.signedIn({ role: 'super-admin', name: 'Admin' });
  builder = await server.signedIn({ role: 'shop-builder', name: 'Bina Builder' });
  approver = await server.signedIn({ role: 'shop-approver', name: 'Arjun Approver' });
  viewer = await server.signedIn({ role: 'shop-viewer', name: 'Vik Viewer' });
});

beforeEach(async () => {
  shopify = () => ({ data: {} });
  storefront.resetStorefrontLookups();
  await Promise.all(cleared.map((model) => model.collection.deleteMany({})));
  (await import('#modules/whatsapp/automation/automation.settings.js')).resetAutomationSettingsCache();
  observers.forgetActiveAutomations();
  engine.resetEngineClock();
  runner.resetSendSlots();
  await Promise.all([refreshBrandTemplates('durfi'), refreshBrandTemplates('serta')]);
  TPL = Object.fromEntries(
    (await models.WhatsAppTemplate.find({ brand: 'durfi' }).lean()).map((row) => [row.name, String(row._id)]),
  );
  const product = (n, title, handle, price, status = 'active') => ({
    store: STORE,
    brand: 'durfi',
    shopifyId: `gid://shopify/Product/${n}`,
    title,
    handle,
    status,
    variants: [{ variantId: `${n}1`, size: 'Queen', price }],
  });
  await models.ShopifyProduct.create([
    product(11, 'Durfi Ortho', 'durfi-ortho', 14999),
    product(12, 'Cloud Pillow', 'cloud-pillow', 999),
    product(13, 'Old Topper', 'old-topper', 500, 'archived'),
  ]);
  graphCalls = [];
  shopifyCalls = [];
  await tick(); // starts watching from now
});

after(async () => {
  await server?.stop();
});

describe('Checkouts from Shopify', () => {
  it('keeps a signed checkout with a phone, encrypted, once whatever the order of deliveries', async () => {
    const phone = nextPhone();
    const body = checkoutBody({ phone, minutesAgo: 10 });
    assert.equal((await deliver('checkouts/create', body, { secret: 'wrong-secret-000000000' })).status, 401);
    assert.equal(await models.ShopifyCheckout.countDocuments(), 0);
    await deliver('checkouts/create', { ...body, billing_address: null, shipping_address: null });
    assert.equal(await models.ShopifyCheckout.countDocuments(), 0, 'nobody to message without a phone');

    const newer = { ...body, updated_at: new Date().toISOString(), total_price: '20000.00' };
    await deliver('checkouts/update', newer);
    await deliver('checkouts/create', body); // the older one, late
    await deliver('checkouts/update', newer);
    const [saved, ...more] = await models.ShopifyCheckout.find().lean();
    assert.equal(more.length, 0);
    assert.equal(saved.total, 20000);
    assert.equal(saved.items[0].title, 'Durfi Ortho');
    const stored = JSON.stringify(saved);
    for (const secret of [phone, phone.slice(3), body.token, `demo${body.id}`, 'buyer@example.com'])
      assert.ok(!stored.includes(secret), `${secret} is not stored in clear`);
    const events = await models.ShopifyEvent.find().lean();
    assert.ok(events.every((event) => event.payloadEnc === null));
    // Nobody becomes a customer, lead or marketing contact by starting a checkout.
    assert.equal(await models.Customer.countDocuments(), 0);
    assert.equal(await models.AudienceContact.countDocuments(), 0);
  });

  it('keeps the checkouts of different people apart, though Shopify sends no id for them', async () => {
    const [first, second] = [
      checkoutBody({ minutesAgo: 9 }),
      checkoutBody({ minutesAgo: 5, name: 'Ravi Rao' }),
    ];
    await deliver('checkouts/create', first);
    await deliver('checkouts/create', second);
    await deliver('checkouts/update', {
      ...first,
      updated_at: new Date().toISOString(),
      total_price: '500.00',
    });
    const rows = await models.ShopifyCheckout.find().sort({ startedAt: 1 }).lean();
    assert.equal(rows.length, 2);
    assert.deepEqual(
      rows.map((row) => [row.phoneHash, row.name, row.total]),
      [
        [phoneFields(first.billing_address.phone).phoneHash, 'Asha Verma', 500],
        [phoneFields(second.billing_address.phone).phoneHash, 'Ravi Rao', 14999],
      ],
    );
    // Buying one leaves the other open.
    await deliver('orders/create', orderBody({ phone: nextPhone(), checkoutToken: first.token }));
    assert.ok((await models.ShopifyCheckout.findOne(savedAs(first)).lean()).completedAt);
    assert.equal((await models.ShopifyCheckout.findOne(savedAs(second)).lean()).completedAt, null);
  });

  it('keeps a checkout once when two deliveries of it arrive together, or an older version sends the id', async () => {
    const body = checkoutBody({ minutesAgo: 5 });
    const { checkoutFromWebhook } = await import('../src/modules/integration/shopify/shopify.mapper.js');
    const sent = { ...body, id: undefined };
    const store = config.shopify.stores[0];
    await Promise.all([1, 2, 3].map(() => checkouts.saveCheckout(store, checkoutFromWebhook(sent))));
    assert.equal(await models.ShopifyCheckout.countDocuments(), 1);
    await deliver(
      'checkouts/update',
      { ...body, updated_at: new Date().toISOString() },
      { oldVersion: true },
    );
    assert.equal(await models.ShopifyCheckout.countDocuments(), 1);
  });

  it('drops a checkout with neither id nor token', async () => {
    await deliver('checkouts/create', { ...checkoutBody(), token: null });
    assert.equal(await models.ShopifyCheckout.countDocuments(), 0);
    assert.equal((await models.ShopifyEvent.findOne().lean()).outcome, 'no_reference');
  });

  it('knows the catch-up’s copy of a delivered checkout, whichever came first', async () => {
    const { checkoutFromGraphql } = await import('../src/modules/integration/shopify/shopify.mapper.js');
    const store = config.shopify.stores[0];
    // Shopify's times have no milliseconds, and the API's checkout has an id but no token.
    const seconds = (value) => value.replace(/\.\d+Z$/, 'Z');
    const make = (id) => {
      const body = checkoutBody({ id, minutesAgo: 30 });
      Object.assign(body, { created_at: seconds(body.created_at), updated_at: seconds(body.updated_at) });
      const [firstName, lastName] = body.billing_address.name.split(' ');
      const node = {
        id: `gid://shopify/AbandonedCheckout/${id}`,
        createdAt: body.created_at,
        updatedAt: body.updated_at,
        completedAt: null,
        customer: { id: 'gid://shopify/Customer/5', firstName, lastName },
        billingAddress: { name: body.billing_address.name, phone: body.billing_address.phone },
        shippingAddress: { name: body.billing_address.name, phone: body.billing_address.phone },
        lineItems: { nodes: [] },
      };
      return { body, node };
    };
    const hook = make(501);
    await deliver('checkouts/create', hook.body);
    await checkouts.saveCheckout(store, checkoutFromGraphql(hook.node));
    await checkouts.saveCheckout(store, checkoutFromGraphql(hook.node));
    assert.equal(await models.ShopifyCheckout.countDocuments(), 1);

    const api = make(502);
    await checkouts.saveCheckout(store, checkoutFromGraphql(api.node));
    await deliver('checkouts/update', api.body);
    await checkouts.saveCheckout(store, checkoutFromGraphql(api.node));
    assert.equal(await models.ShopifyCheckout.countDocuments(), 2);
    assert.equal((await models.ShopifyCheckout.findOne(savedAs(api.body)).lean()).shopifyId, '502');

    // A second checkout of the same person at another time stays a checkout of its own.
    const again = make(503);
    Object.assign(again.body.billing_address, hook.body.billing_address);
    Object.assign(again.body.shipping_address, hook.body.shipping_address);
    again.body.created_at = seconds(new Date(Date.now() - 2 * MINUTE).toISOString());
    await deliver('checkouts/create', again.body);
    assert.equal(await models.ShopifyCheckout.countDocuments(), 3);
  });

  it('ignores checkouts of stores that aren’t switched on, and links to other websites', async () => {
    await deliver('checkouts/create', checkoutBody(), { shop: SERTA_STORE });
    assert.equal(await models.ShopifyCheckout.countDocuments(), 0);
    assert.equal((await models.ShopifyEvent.findOne().lean()).outcome, 'topic_not_used');
    await deliver('checkouts/create', checkoutBody({ url: 'https://durfi.test.evil.test/recover?key=1' }));
    assert.equal((await models.ShopifyCheckout.findOne().lean()).recoveryUrlEnc, null);
  });

  it('closes a checkout when it completes, or when its order arrives', async () => {
    const first = checkoutBody({ minutesAgo: 20 });
    await deliver('checkouts/create', first);
    await deliver('checkouts/update', { ...first, completed_at: new Date().toISOString() });
    const second = checkoutBody({ minutesAgo: 20 });
    await deliver('checkouts/create', second);
    // Paid with another number: the checkout's token still ties them together.
    await deliver('orders/create', orderBody({ phone: nextPhone(), checkoutToken: second.token }));
    const rows = await models.ShopifyCheckout.find().lean();
    assert.equal(rows.length, 2);
    assert.ok(rows.every((row) => row.completedAt && row.closedAt));
  });

  it('asks Shopify for checkout webhooks only for stores that are switched on', async () => {
    const created = [];
    shopify = (query, variables) => {
      if (query.includes('webhookSubscriptionCreate')) {
        created.push(variables.topic);
        return { data: { webhookSubscriptionCreate: { userErrors: [] } } };
      }
      return { data: { webhookSubscriptions: { nodes: [] } } };
    };
    const [durfi, serta] = config.shopify.stores;
    await sync.ensureSubscriptions(durfi);
    assert.deepEqual(created, ['ORDERS_CREATE', 'ORDERS_UPDATED', 'CHECKOUTS_CREATE', 'CHECKOUTS_UPDATE']);
    created.length = 0;
    await sync.ensureSubscriptions(serta);
    assert.deepEqual(created, ['ORDERS_CREATE', 'ORDERS_UPDATED']);
  });

  it('catches up through the API, also when the recovery link is refused', async () => {
    const phone = nextPhone();
    shopify = (query) => {
      if (query.includes('abandonedCheckoutUrl'))
        return { errors: [{ message: 'Access denied', extensions: { code: 'ACCESS_DENIED' } }], data: null };
      return {
        data: {
          abandonedCheckouts: {
            pageInfo: { hasNextPage: false },
            nodes: [
              {
                id: 'gid://shopify/AbandonedCheckout/77',
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString(),
                completedAt: null,
                totalPriceSet: { shopMoney: { amount: '999.0', currencyCode: 'INR' } },
                customer: {
                  id: 'gid://shopify/Customer/5',
                  firstName: 'Asha',
                  defaultPhoneNumber: { phoneNumber: phone },
                },
                lineItems: {
                  nodes: [
                    {
                      title: 'Cloud Pillow',
                      quantity: 1,
                      product: { id: 'gid://shopify/Product/12' },
                      variant: { id: 'gid://shopify/ProductVariant/121' },
                    },
                  ],
                },
              },
            ],
          },
        },
      };
    };
    const totals = await checkouts.catchUpCheckouts(config.shopify.stores[0], new Date(Date.now() - HOUR));
    assert.deepEqual(totals, { checkouts: 1, saved: 1, link: false });
    const saved = await models.ShopifyCheckout.findOne().lean();
    assert.equal(saved.shopifyId, '77');
    assert.equal(saved.customerId, '5');
    assert.equal(saved.phoneHash, phoneFields(phone).phoneHash);
    assert.equal(saved.items[0].variantId, '121');

    // The check command reads the same way and saves nothing.
    const probe = await checkouts.probeCheckouts(config.shopify.stores[0]);
    assert.equal(probe.link, false);
    assert.equal(probe.checkout.hasPhone, true);
    assert.equal(probe.checkout.hasLink, false);
    assert.equal(await models.ShopifyCheckout.countDocuments(), 1);
  });
});

/**
 * The Admin API's copy of a checkout, as Springfit's store gave them on 2026-12-28: an id but no token,
 * the cart's token in the link, and a start time up to an hour after the real one.
 */
async function listed(
  body,
  { minutesAgo, completedAt = null, link: withLink = true, items, ...change } = {},
) {
  const { checkoutFromGraphql } = await import('#modules/integration/shopify/shopify.mapper.js');
  const at = new Date(Date.now() - minutesAgo * MINUTE).toISOString().replace(/\.\d+Z$/, 'Z');
  const [firstName, lastName] = body.billing_address.name.split(' ');
  const line = body.line_items[0];
  const node = {
    id: `gid://shopify/AbandonedCheckout/${body.id}`,
    createdAt: at,
    updatedAt: at,
    completedAt,
    ...(withLink && { abandonedCheckoutUrl: body.abandoned_checkout_url }),
    totalPriceSet: { shopMoney: { amount: body.total_price, currencyCode: 'INR' } },
    customer: { id: 'gid://shopify/Customer/5', firstName, lastName },
    billingAddress: { name: body.billing_address.name, phone: body.billing_address.phone },
    shippingAddress: { name: body.shipping_address.name, phone: body.shipping_address.phone },
    lineItems: {
      nodes: items ?? [
        {
          title: line.title,
          variantTitle: line.variant_title,
          quantity: line.quantity,
          originalUnitPriceSet: { shopMoney: { amount: line.price } },
          product: { id: `gid://shopify/Product/${line.product_id}` },
          variant: { id: `gid://shopify/ProductVariant/${line.variant_id}` },
        },
      ],
    },
    ...change,
  };
  return (await checkouts.saveCheckout(config.shopify.stores[0], checkoutFromGraphql(node))).outcome;
}
const saved = () => models.ShopifyCheckout.find().sort({ startedAt: 1, _id: 1 }).lean();

describe('One record per checkout: webhooks and the catch-up', () => {
  for (const withLink of [true, false]) {
    const how = withLink ? 'by the cart in its link' : 'without the link, by the same person and products';
    it(`pairs copies whose start times differ, whichever came first, ${how}`, async () => {
      const first = checkoutBody({ minutesAgo: 60 });
      const second = checkoutBody({ minutesAgo: 60 });
      await deliver('checkouts/create', first);
      assert.equal(await listed(first, { minutesAgo: 49, link: withLink }), 'updated');
      assert.equal(await listed(first, { minutesAgo: 49, link: withLink }), 'unchanged');
      assert.equal(await listed(second, { minutesAgo: 49, link: withLink }), 'created');
      await deliver('checkouts/create', second);
      assert.equal(await listed(second, { minutesAgo: 49, link: withLink }), 'unchanged');
      const rows = await saved();
      assert.equal(rows.length, 2);
      for (const body of [first, second]) {
        const row = rows.find((item) => item.shopifyId === String(body.id));
        assert.equal(row.tokenHash, savedAs(body).tokenHash);
        assert.equal(row.startedAt.toISOString(), body.created_at, 'the webhook’s time counts');
        assert.equal(row.activityAt.toISOString(), body.updated_at);
        assert.equal(row.phoneHash, phoneFields(body.billing_address.phone).phoneHash);
      }
    });
  }

  it('keeps a copy once when both arrive at the same moment', async () => {
    const { checkoutFromWebhook } = await import('#modules/integration/shopify/shopify.mapper.js');
    for (let round = 0; round < 10; round += 1) {
      const body = checkoutBody({ minutesAgo: 30 });
      await Promise.all([
        listed(body, { minutesAgo: 20 }),
        checkouts.saveCheckout(config.shopify.stores[0], checkoutFromWebhook({ ...body, id: undefined })),
        listed(body, { minutesAgo: 20 }),
      ]);
      const rows = await saved();
      assert.equal(rows.length, round + 1);
      assert.ok(rows.every((row) => row.tokenHash && !row.shopifyId.startsWith('token:')));
    }
  });

  it('keeps separate checkouts of one person apart, also with the same products minutes apart', async () => {
    const phone = nextPhone();
    const [first, second] = [
      checkoutBody({ phone, minutesAgo: 40 }),
      checkoutBody({ phone, minutesAgo: 35 }),
    ];
    // The webhook of the second got lost: the list's copy is not taken for the first.
    await deliver('checkouts/create', first);
    assert.equal(await listed(second, { minutesAgo: 30 }), 'created');
    await listed(first, { minutesAgo: 30 });
    await deliver('checkouts/create', second);
    const rows = await saved();
    assert.deepEqual(
      rows.map((row) => row.shopifyId),
      [String(first.id), String(second.id)],
    );
    // Buying one leaves the other open.
    await deliver('checkouts/update', {
      ...first,
      updated_at: new Date().toISOString(),
      completed_at: new Date().toISOString(),
    });
    assert.deepEqual(
      (await saved()).map((row) => Boolean(row.completedAt)),
      [true, false],
    );
  });

  it('without the link, pairs each with its own, and never other products, people or times', async () => {
    const phone = nextPhone();
    const [first, second] = [
      checkoutBody({ phone, minutesAgo: 50 }),
      checkoutBody({ phone, minutesAgo: 40 }),
    ];
    await deliver('checkouts/create', first);
    await deliver('checkouts/create', second);
    await listed(second, { minutesAgo: 30, link: false });
    await listed(first, { minutesAgo: 30, link: false });
    assert.deepEqual(
      (await saved()).map((row) => row.shopifyId),
      [String(first.id), String(second.id)],
    );
    const left = checkoutBody({ phone, minutesAgo: 25 });
    await deliver('checkouts/create', left);
    const pillow = [
      {
        title: 'Cloud Pillow',
        quantity: 1,
        product: { id: 'gid://shopify/Product/12' },
        variant: { id: 'gid://shopify/ProductVariant/121' },
      },
    ];
    const other = (change) => ({ ...checkoutBody({ phone }), ...change });
    assert.equal(await listed(other(), { minutesAgo: 20, link: false, items: pillow }), 'created');
    assert.equal(await listed(checkoutBody(), { minutesAgo: 20, link: false }), 'created');
    assert.equal(await listed(other(), { minutesAgo: 28, link: false }), 'created', 'listed before it began');
    assert.equal(await models.ShopifyCheckout.countDocuments(), 6);
  });

  it('makes one of two copies that had nothing in common until the link came', async () => {
    const body = checkoutBody({ minutesAgo: 40 });
    await deliver('checkouts/create', body);
    const before = { ...body, line_items: [{ ...body.line_items[0], quantity: 3 }] };
    assert.equal(await listed(before, { minutesAgo: 30, link: false }), 'created');
    assert.equal(await models.ShopifyCheckout.countDocuments(), 2);
    await listed(body, { minutesAgo: 30 });
    const rows = await saved();
    assert.equal(rows.length, 1);
    assert.deepEqual([rows[0].shopifyId, rows[0].tokenHash], [String(body.id), savedAs(body).tokenHash]);
  });

  it('takes a cart used again after its purchase as a new checkout', async () => {
    const phone = nextPhone();
    const bought = checkoutBody({ phone, minutesAgo: 200 });
    await deliver('checkouts/create', bought);
    const order = orderBody({ phone: nextPhone(), cartToken: bought.cart_token });
    order.created_at = order.processed_at = new Date(Date.now() - 190 * MINUTE).toISOString();
    await deliver('orders/create', order); // another number and no checkout token: the cart ties them
    assert.ok((await saved())[0].completedAt);
    const next = { ...checkoutBody({ phone, minutesAgo: 20 }), cart_token: bought.cart_token };
    next.abandoned_checkout_url = bought.abandoned_checkout_url;
    await deliver('checkouts/create', next);
    // Later news of the old order and the old checkout don't touch the new one.
    await deliver('orders/updated', { ...order, updated_at: new Date().toISOString() });
    await listed(bought, { minutesAgo: 180, completedAt: order.created_at });
    const rows = await saved();
    assert.deepEqual(
      rows.map((row) => [row.tokenHash, Boolean(row.completedAt)]),
      [
        [savedAs(bought).tokenHash, true],
        [savedAs(next).tokenHash, false],
      ],
    );
  });

  it('keeps the number only the webhook knows, and drops it when the list shows whose it is', async () => {
    const [buyer, receiver] = [nextPhone(), nextPhone()];
    const body = { ...checkoutBody({ minutesAgo: 40 }), phone: buyer };
    body.billing_address = { name: 'Asha Verma', phone: null };
    body.shipping_address = { name: 'Ravi Rao', phone: receiver };
    await deliver('checkouts/create', body);
    await listed(body, { minutesAgo: 30 });
    assert.equal((await saved())[0].phoneHash, phoneFields(buyer).phoneHash);
    // The list now says the known number belongs to the delivery of someone else.
    body.billing_address = { name: 'Asha Verma', phone: buyer };
    body.shipping_address = { name: 'Ravi Rao', phone: buyer };
    await listed(body, { minutesAgo: 20 });
    const [row, ...more] = await saved();
    assert.deepEqual([more.length, row.phoneHash, row.phoneEnc, row.name], [0, null, null, '']);
  });
});

describe('The website pixel', () => {
  it('stores nothing for people it can’t know, and never believes a phone number', async () => {
    assert.equal((await pixel({ e: 'view', l: [ORTHO] })).status, 204);
    assert.equal((await pixel({ e: 'view', l: [ORTHO], c: tokenFor(1) })).status, 204);
    assert.equal((await pixel({ e: 'view', l: [ORTHO], u: '123456' })).status, 204);
    assert.equal(
      (await pixel({ e: 'view', l: [ORTHO], phone: nextPhone(), email: 'a@example.com' })).status,
      204,
    );
    assert.equal(await models.StorefrontVisitor.countDocuments(), 0);
    assert.equal((await pixel({ k: 'another-key-0000000000000000000000', e: 'view' })).status, 403);
    assert.equal((await pixel({ e: 'phone' })).status, 400);
    assert.equal((await pixel({ v: { $gt: '' }, e: 'view' })).status, 400);
    const { trackingKeys } = config.storefront;
    config.storefront.trackingKeys = new Map();
    assert.equal((await pixel({ e: 'view' })).status, 404);
    config.storefront.trackingKeys = trackingKeys;
  });

  it('knows a browser by its checkout and keeps its cart', async () => {
    const { token, phoneHash } = await knownVisitor();
    const answer = await pixel({ e: 'add', l: [ORTHO], c: token, id: 'same-event' });
    assert.equal(answer.headers['access-control-allow-origin'], '*');
    assert.equal(answer.headers['access-control-allow-credentials'], undefined);
    await pixel({ e: 'add', l: [ORTHO], c: token, id: 'same-event' });
    await pixel({ e: 'add', l: [PILLOW], c: token });
    let visitor = await models.StorefrontVisitor.findOne().lean();
    assert.equal(visitor.phoneHash, phoneHash);
    assert.deepEqual(
      visitor.cart.lines.map((line) => [line.productId, line.quantity]),
      [
        ['11', 1],
        ['12', 2],
      ],
    );
    await pixel({ e: 'remove', l: [{ ...PILLOW, q: 1 }], c: token });
    await pixel({ e: 'remove', l: [ORTHO], c: token });
    visitor = await models.StorefrontVisitor.findOne().lean();
    assert.deepEqual(
      visitor.cart.lines.map((line) => [line.productId, line.quantity]),
      [['12', 1]],
    );
    await pixel({ e: 'cart', l: [{ ...ORTHO, q: 3 }], c: token });
    visitor = await models.StorefrontVisitor.findOne().lean();
    assert.deepEqual(
      visitor.cart.lines.map((line) => [line.productId, line.quantity]),
      [['11', 3]],
    );
    await pixel({ e: 'cart', l: [], c: token });
    assert.equal((await models.StorefrontVisitor.findOne().lean()).cart, null);
    assert.ok(!JSON.stringify(await models.StorefrontVisitor.find().lean()).includes(token));
  });

  it('keeps several events at once from one browser', async () => {
    const { token } = await knownVisitor();
    await Promise.all(
      Array.from({ length: 5 }, (_, i) => pixel({ e: 'add', l: [{ p: String(20 + i), q: 1 }], c: token })),
    );
    const visitors = await models.StorefrontVisitor.find().lean();
    assert.equal(visitors.length, 1);
    assert.equal(visitors[0].cart.lines.length, 5);
  });

  it('knows a signed-in customer through the store, and forgets the last person’s cart', async () => {
    const { token } = await knownVisitor();
    await pixel({ e: 'add', l: [ORTHO], c: token });
    const phone = nextPhone();
    shopify = () => ({
      data: { customer: { firstName: 'Ravi', lastName: 'Rao', defaultPhoneNumber: { phoneNumber: phone } } },
    });
    await pixel({ e: 'view', l: [PILLOW], c: token, u: '555' });
    await pixel({ e: 'view', l: [PILLOW], c: token, u: '555' });
    const visitor = await models.StorefrontVisitor.findOne().lean();
    assert.equal(visitor.phoneHash, phoneFields(phone).phoneHash);
    assert.equal(visitor.name, 'Ravi Rao');
    assert.equal(visitor.cart, null);
    assert.equal(visitor.browse.line.productId, '12');
    assert.equal(shopifyCalls.length, 1, 'the store is asked once');
  });

  it('limits how many unknown customer ids are looked up', async () => {
    shopify = () => ({ data: { customer: null } });
    for (let i = 0; i < 40; i += 1) await pixel({ e: 'view', l: [ORTHO], u: String(7000 + i) });
    await pixel({ e: 'view', l: [ORTHO], u: '7000' });
    assert.ok(shopifyCalls.length >= 20 && shopifyCalls.length <= 40, String(shopifyCalls.length));
    assert.equal(await models.StorefrontVisitor.countDocuments(), 0);
  });

  /** Runs the code a store pastes, on a fake Shopify page. */
  function page({ customer = null, marketing = true, stored = {} } = {}) {
    const posts = [];
    const handlers = {};
    const consent = {};
    const context = {
      init: { data: { customer }, customerPrivacy: { marketingAllowed: marketing } },
      analytics: { subscribe: (name, fn) => (handlers[name] = fn) },
      api: { customerPrivacy: { subscribe: (name, fn) => (consent[name] = fn) } },
      browser: {
        localStorage: {
          getItem: async (key) => stored[key] ?? null,
          setItem: async (key, value) => void (stored[key] = value),
        },
      },
      fetch: async (url, init) => void posts.push({ url, init, body: JSON.parse(init.body) }),
    };
    const code = buildPixelCode({ endpoint: 'https://crm.test/api', key: SITE_KEY, brandLabel: 'Durfi' });
    vm.runInNewContext(code, context);
    let n = 0;
    const fire = async (name, data) => {
      handlers[name]({ id: `sh-event-${(n += 1)}`, clientId: 'client-0001', data });
      await new Promise((resolve) => setImmediate(resolve));
    };
    return { posts, fire, stored, consent };
  }
  const variant = {
    id: '111',
    title: 'Queen',
    product: { id: '11', title: 'Durfi Ortho', url: '/products/durfi-ortho?variant=111' },
  };

  it('says nothing for anonymous visitors, and only product ids afterwards', async () => {
    const shop = page();
    await shop.fire('product_viewed', { productVariant: variant });
    await shop.fire('product_added_to_cart', { cartLine: { merchandise: variant, quantity: 1 } });
    assert.equal(shop.posts.length, 0);
    const { token } = checkoutBody();
    const checkout = { token, phone: '+919844410999', email: 'buyer@example.com' };
    await shop.fire('checkout_contact_info_submitted', { checkout });
    await shop.fire('cart_viewed', { cart: { lines: [{ merchandise: variant, quantity: 2 }] } });
    await shop.fire('product_removed_from_cart', { cartLine: null });
    assert.deepEqual(
      shop.posts.map(({ body }) => [body.e, body.c]),
      [
        ['checkout', token],
        ['cart', token],
      ],
    );
    assert.deepEqual(shop.posts[1].body.l, [{ p: '11', vr: '111', h: 'durfi-ortho', q: 2 }]);
    assert.ok(!JSON.stringify(shop.posts).match(/98444|example\.com|Ortho/));
    assert.equal(shop.posts[0].init.credentials, 'omit');
    // The next visit on this browser, and what the endpoint makes of it.
    const again = page({ stored: shop.stored });
    await again.fire('product_viewed', { productVariant: variant });
    assert.equal(again.posts[0].body.c, token);
    assert.equal((await pixel(again.posts[0].body)).status, 204);
  });

  it('respects the shopper’s cookie choice, also when it changes', async () => {
    const shop = page({ customer: { id: 'gid://shopify/Customer/55' }, marketing: false });
    await shop.fire('product_viewed', { productVariant: variant });
    assert.equal(shop.posts.length, 0);
    shop.consent.visitorConsentCollected({ customerPrivacy: { marketingAllowed: true } });
    await shop.fire('product_viewed', { productVariant: variant });
    assert.equal(shop.posts[0].body.u, '55');
  });
});

describe('Links back', () => {
  it('fits a link to a template’s button, only on the same website', () => {
    assert.equal(links.linkEnding('https://www.durfi.test/', 'https://durfi.test/cart/1:1'), 'cart/1:1');
    assert.equal(
      links.linkEnding('https://durfi.test/products/', 'https://durfi.test/products/a?b=1'),
      'a?b=1',
    );
    assert.equal(links.linkEnding('https://durfi.test/products/', 'https://durfi.test/cart/1:1'), null);
    assert.equal(links.linkEnding('https://other.test/', 'https://durfi.test/cart/1:1'), null);
    assert.equal(links.trustedLink('durfi', 'http://durfi.test/a'), null);
    assert.equal(links.trustedLink('durfi', 'https://durfi.test@evil.test/a'), null);
    assert.equal(
      links.trustedLink('durfi', 'https://checkout.durfi.test/a'),
      'https://checkout.durfi.test/a',
    );
    assert.equal(links.redactLink('https://a.test/r?key=abc&l=en'), 'https://a.test/r?key=…&l=en');
  });
});

describe('Abandoned checkout recovery', () => {
  it('reminds after the set time, with the products, the total and a working link', async () => {
    await activate({ trigger: 'abandoned_checkout' });
    await watchedSince();
    const { body } = await abandonedCheckout({ minutes: 45 });
    await abandonedCheckout({ minutes: 20 }); // not yet
    await tick();
    await tick();
    assert.equal(sends().length, 1);
    const [message] = sends();
    assert.equal(message.id, DURFI);
    assert.deepEqual(bodyOf(message).slice(1), ['Durfi Ortho', '₹14,999']);
    assert.equal(buttonOf(message), `9/checkouts/ac/${body.cart_token}/recover?key=demo${body.id}&locale=en`);
    const [run] = await runs();
    assert.equal(run.status, 'completed');
    assert.ok(!JSON.stringify(run).includes(body.token));
  });

  it('uses a cart link when Shopify leaves the recovery link out', async () => {
    await activate({ trigger: 'abandoned_checkout' });
    await watchedSince();
    await abandonedCheckout({ url: null });
    await tick();
    assert.equal(buttonOf(sends()[0]), 'cart/111:1');
  });

  it('skips people without WhatsApp marketing consent, whatever they ticked for email', async () => {
    const id = await activate({ trigger: 'abandoned_checkout' });
    await watchedSince();
    await abandonedCheckout({ consent: false });
    const optedOut = await abandonedCheckout({ consent: false });
    await optIn(optedOut.phone, 'durfi', 'opted_out');
    const elsewhere = await abandonedCheckout({ consent: false });
    await optIn(elsewhere.phone, 'serta');
    await tick();
    assert.equal(sends().length, 0);
    const log = await builder.api.get(`/whatsapp/automations/${id}/failures`);
    const reasons = Object.fromEntries(log.body.data.groups.map((group) => [group.reason, group.count]));
    assert.deepEqual(reasons, { no_consent: 2, opted_out: 1 });
  });

  it('runs a sequence and stops the rest at once when they buy', async () => {
    const id = await activate({
      trigger: 'abandoned_checkout',
      steps: [
        send('s1', 'checkout_left', CHECKOUT_MAP),
        { id: 'w1', type: 'wait', wait: { amount: 6, unit: 'hours' } },
        send('s2', 'last_call', { 'body:1': NAME }),
      ],
    });
    await watchedSince();
    const buyer = await abandonedCheckout();
    const other = await abandonedCheckout();
    await tick();
    assert.equal(sends().length, 2);
    await deliver('orders/create', orderBody({ phone: buyer.phone }));
    await tick();
    const bought = (await runs({ phoneHash: buyer.phoneHash }))[0];
    assert.equal(bought.status, 'cancelled');
    assert.equal(bought.endReason, 'purchased');
    await models.WhatsAppAutomationRun.updateMany({ status: 'waiting' }, { $set: { nextAt: new Date() } });
    await tick();
    assert.equal(sends().length, 3, 'the one who didn’t buy gets the second message');
    assert.equal((await runs({ phoneHash: other.phoneHash }))[0].status, 'completed');
    // Measured: the order counts for the automation, though its buyer wasn't a customer before.
    const detail = await builder.api.get(`/whatsapp/automations/${id}`);
    assert.equal(detail.body.data.stats.conversions, 1);
    assert.equal(detail.body.data.stats.revenue, 14999);
    assert.equal(detail.body.data.counters.cancelled, 1);
  });

  it('never reminds someone who bought before the reminder, by phone, token, completion or sale', async () => {
    await activate({ trigger: 'abandoned_checkout' });
    await watchedSince();
    const byPhone = await abandonedCheckout();
    await deliver('orders/create', orderBody({ phone: byPhone.phone }));
    const byToken = await abandonedCheckout();
    await deliver('orders/create', orderBody({ phone: nextPhone(), checkoutToken: byToken.body.token }));
    const completed = await abandonedCheckout();
    await deliver('checkouts/update', {
      ...completed.body,
      updated_at: new Date().toISOString(),
      completed_at: new Date().toISOString(),
    });
    const inShowroom = await abandonedCheckout();
    await models.Lead.updateOne(
      { phoneHash: inShowroom.phoneHash },
      { $set: { sale: { at: new Date(), total: 9000, items: [] } } },
    );
    await tick();
    assert.equal(sends().length, 0);
    assert.equal((await runs()).length, 0);
  });

  it('checks for a purchase again right before sending', async () => {
    await activate({ trigger: 'abandoned_checkout' });
    await watchedSince();
    const { body } = await abandonedCheckout();
    await observers.observeAll({
      settings: await (
        await import('#modules/whatsapp/automation/automation.settings.js')
      ).loadAutomationSettings(),
      owner: 'test-a',
    });
    assert.equal((await runs({ status: 'waiting' })).length, 1);
    await models.ShopifyCheckout.updateOne(savedAs(body), { $set: { completedAt: new Date() } });
    const [run] = await runner.claimDue('test-b');
    const settings = await models.WhatsAppAutomationSettings.findOne().lean();
    await runner.executeRun(run, { settings, owner: 'test-b' });
    assert.equal(sends().length, 0);
    assert.equal((await runs())[0].endReason, 'purchased');
  });

  it('starts nothing from the past, and one journey for a replayed or repeated checkout', async () => {
    await activate({ trigger: 'abandoned_checkout' });
    const old = await abandonedCheckout({ minutes: 45 });
    await tick();
    assert.equal((await runs()).length, 0, 'left before it was switched on');
    await watchedSince();
    await deliver('checkouts/update', old.body);
    await Promise.all([tick(), tick(), tick()]);
    await watchedSince();
    await tick();
    assert.equal((await runs()).length, 1);
    assert.equal(sends().length, 1);
  });

  it('leaves out a checkout that reached the CRM days late', async () => {
    await activate({ trigger: 'abandoned_checkout' });
    await watchedSince(100);
    const phone = nextPhone();
    const late = await abandonedCheckout({ phone, minutes: 45 });
    const days = (count) => new Date(Date.now() - count * 24 * HOUR);
    await models.ShopifyCheckout.updateOne(savedAs(late.body), {
      $set: { startedAt: days(3), activityAt: days(3) },
    });
    await tick();
    assert.equal((await runs()).length, 0);
  });

  it('doesn’t send when the button leads to another website', async () => {
    await activate({
      trigger: 'abandoned_checkout',
      steps: [send('s1', 'elsewhere', { 'body:1': NAME, 'button:0': link })],
    });
    await watchedSince();
    await abandonedCheckout();
    await tick();
    assert.equal(sends().length, 0);
    const [run] = await runs();
    assert.match(run.journey.find((entry) => entry.outcome === 'skipped').detail, /other\.test/);
  });

  it('sends nothing in a dry run', async () => {
    await activate({ trigger: 'abandoned_checkout', mode: 'dry_run' });
    await watchedSince();
    await abandonedCheckout();
    await tick();
    assert.equal(sends().length, 0);
    assert.equal((await models.WhatsAppAutomationSend.findOne().lean()).status, 'dry_run');
  });
});

describe('No reminder after a purchase, whatever start time Shopify lists', () => {
  const ago = (minutes) => new Date(Date.now() - minutes * MINUTE);
  const quiet = () => models.ShopifyCheckout.updateMany({}, { $set: { seenAt: ago(45) } });
  beforeEach(async () => {
    await activate({ trigger: 'abandoned_checkout' });
    await watchedSince();
  });

  it('reminds about a checkout only the catch-up brought, when nobody bought', async () => {
    const phone = nextPhone();
    await optIn(phone);
    await listed(checkoutBody({ phone }), { minutesAgo: 55 });
    await quiet();
    await tick();
    assert.equal(sends().length, 1);
  });

  // The failure found on 2026-12-28: ordered, then listed as open and begun after the order.
  for (const [what, { webhook, sameCart }] of Object.entries({
    'with its webhook': { webhook: true, sameCart: true },
    'without its webhook': { webhook: false, sameCart: true },
    'from another cart than the order': { webhook: false, sameCart: false },
    'from another cart, with its webhook': { webhook: true, sameCart: false },
  })) {
    it(`stays silent when the list says it began after the order, ${what}`, async () => {
      const phone = nextPhone();
      await optIn(phone);
      const body = checkoutBody({ phone, minutesAgo: 75 });
      if (webhook) await deliver('checkouts/create', body);
      const own = { checkoutToken: body.token, cartToken: body.cart_token };
      await deliver('orders/create', orderBody({ phone, placedAt: ago(65), ...(sameCart && own) }));
      await listed(body, { minutesAgo: 55 });
      assert.equal(await models.ShopifyCheckout.countDocuments(), 1);
      await quiet();
      await tick();
      await tick();
      assert.deepEqual([sends().length, (await runs()).length], [0, 0]);
    });
  }

  it('stops a waiting reminder when such an order only shows up later', async () => {
    await models.WhatsAppAutomation.updateMany({}, { $set: { status: 'archived' } });
    await activate({
      trigger: 'abandoned_checkout',
      steps: [
        { id: 'w1', type: 'wait', wait: { amount: 1, unit: 'hours' } },
        send('s1', 'checkout_left', CHECKOUT_MAP),
      ],
    });
    await watchedSince();
    const phone = nextPhone();
    await optIn(phone);
    await listed(checkoutBody({ phone }), { minutesAgo: 55 });
    await quiet();
    await tick();
    assert.equal((await runs({ status: 'waiting' })).length, 1);
    await deliver('orders/create', orderBody({ phone, placedAt: ago(65) }));
    await models.WhatsAppAutomationRun.updateMany({}, { $set: { nextAt: ago(1) } });
    await tick();
    const [run] = await runs();
    assert.deepEqual([run.status, run.endReason, sends().length], ['cancelled', 'purchased', 0]);
  });

  it('still reminds after an earlier order of something else, an old one, or someone else’s', async () => {
    const orders = {
      'another product': (phone) => orderBody({ phone, title: 'Cloud Pillow', placedAt: ago(65) }),
      'the same product long before': (phone) => orderBody({ phone, placedAt: ago(55 + 61) }),
      'someone else': () => orderBody({ phone: nextPhone(), placedAt: ago(65) }),
    };
    let expected = 0;
    for (const [what, order] of Object.entries(orders)) {
      const phone = nextPhone();
      await optIn(phone);
      await deliver('orders/create', order(phone));
      await listed(checkoutBody({ phone }), { minutesAgo: 55 });
      await quiet();
      await watchedSince();
      await tick();
      expected += 1;
      assert.equal(sends().length, expected, what);
    }
  });
});

describe('Shopping reminders go to the buyer, never to the receiver of a gift', () => {
  // Asha shops, Ravi is the delivery.
  const asha = { first_name: 'Asha', last_name: 'Verma' };
  const at = (name, phone) => ({ name, phone, city: 'Pune' });
  /** An abandoned checkout of 45 minutes ago; both numbers agreed to marketing. */
  async function left(change, numbers) {
    const body = { ...checkoutBody({ minutesAgo: 45, phone: null }), customer: asha, ...change };
    await deliver('checkouts/create', body);
    await models.ShopifyCheckout.updateMany({}, { $set: { seenAt: new Date(Date.now() - 45 * MINUTE) } });
    for (const phone of numbers) await optIn(phone);
    const event = await models.ShopifyEvent.findOne().sort({ _id: -1 }).lean();
    await tick();
    await tick();
    return { body, outcome: event.outcome };
  }
  const reminded = () => sends().map((call) => [`+${call.body.to.replace(/\D/g, '')}`, bodyOf(call)[0]]);
  beforeEach(async () => {
    await activate({ trigger: 'abandoned_checkout' });
    await watchedSince();
  });

  it('1. the buyer’s number is only the checkout’s contact, the receiver’s on the delivery', async () => {
    const [buyer, receiver] = [nextPhone(), nextPhone()];
    await left(
      { phone: buyer, billing_address: at('Asha Verma', null), shipping_address: at('Ravi Rao', receiver) },
      [buyer, receiver],
    );
    assert.deepEqual(reminded(), [[buyer, 'Asha']]);
  });

  it('2. no billing address, the buyer’s number is only on the Shopify customer', async () => {
    const [buyer, receiver] = [nextPhone(), nextPhone()];
    await left(
      {
        customer: { ...asha, phone: buyer, default_address: { phone: receiver } },
        billing_address: null,
        shipping_address: at('Ravi Rao', receiver),
      },
      [buyer, receiver],
    );
    assert.deepEqual(reminded(), [[buyer, 'Asha']]);
  });

  it('3. only the receiver has a phone number: nobody, and the checkout isn’t kept', async () => {
    const receiver = nextPhone();
    const { outcome } = await left(
      {
        customer: { ...asha, default_address: { phone: receiver } },
        billing_address: at('Asha Verma', null),
        shipping_address: at('Ravi Rao', receiver),
      },
      [receiver],
    );
    assert.equal(outcome, 'no_buyer_phone');
    assert.deepEqual(reminded(), []);
    assert.equal(await models.ShopifyCheckout.countDocuments(), 0);
  });

  it('4. the buyer is abroad, the receiver in India', async () => {
    const receiver = nextPhone();
    const buyer = '+447400123456';
    await left({ billing_address: at('Asha Verma', buyer), shipping_address: at('Ravi Rao', receiver) }, [
      buyer,
      receiver,
    ]);
    assert.deepEqual(reminded(), [[buyer, 'Asha']]);
  });

  it('5. the buyer’s number is not a valid number', async () => {
    const receiver = nextPhone();
    const { outcome } = await left(
      {
        phone: '12345',
        billing_address: at('Asha Verma', '12345'),
        shipping_address: at('Ravi Rao', receiver),
      },
      [receiver],
    );
    assert.equal(outcome, 'no_buyer_phone');
    assert.deepEqual(reminded(), []);
  });

  it('6. a number that is another customer’s second number: never greeted as that customer', async () => {
    const [other, ravi] = [nextPhone(), nextPhone()];
    // Meera once sent something to Ravi: his number is her second number.
    await deliver('orders/create', {
      ...orderBody({ phone: other, placedAt: new Date(Date.now() - 48 * HOUR) }),
      billing_address: at('Meera Iyer', other),
      shipping_address: at('Ravi Rao', ravi),
    });
    assert.equal(await models.Customer.countDocuments({ altPhoneHash: phoneFields(ravi).phoneHash }), 1);
    await left(
      {
        phone: ravi,
        customer: { first_name: 'Ravi', last_name: 'Rao' },
        billing_address: at('Ravi Rao', ravi),
        shipping_address: at('Ravi Rao', ravi),
      },
      [ravi],
    );
    assert.deepEqual(reminded(), [[ravi, 'Ravi']]);
    const [run] = await runs();
    assert.equal(run.customer, null);
  });

  it('the receiver’s number everywhere, names that disagree, or no buyer’s name: skipped', async () => {
    for (const change of [
      (phone) => ({ phone, billing_address: at('Asha Verma', phone) }),
      (phone) => ({ billing_address: at('Ravi Rao', phone) }),
      (phone) => ({ customer: null, billing_address: at('Ravi Rao', phone) }),
    ]) {
      const phone = nextPhone();
      const { outcome } = await left({ ...change(phone), shipping_address: at('Ravi Rao', phone) }, [phone]);
      assert.equal(outcome, 'buyer_unclear');
    }
    assert.deepEqual(reminded(), []);
  });

  it('a normal checkout and a guest with only an email: the number they typed for themselves', async () => {
    const [member, guest] = [nextPhone(), nextPhone()];
    await left(
      {
        phone: member,
        customer: { ...asha, phone: member },
        billing_address: at('Asha Verma', member),
        shipping_address: at('Asha Verma', member),
      },
      [member],
    );
    await watchedSince(); // the next one also left 45 minutes ago
    await left({ billing_address: at('Asha Verma', guest), shipping_address: at('Asha Verma', guest) }, [
      guest,
    ]);
    assert.deepEqual(reminded(), [
      [member, 'Asha'],
      [guest, 'Asha'],
    ]);
  });

  it('turns out to be a gift later: the number goes, the reminder and the known browser too', async () => {
    const phone = nextPhone();
    const body = { ...checkoutBody({ minutesAgo: 45, phone }), shipping_address: null };
    await deliver('checkouts/create', body);
    await optIn(phone);
    await pixel({ e: 'add', l: [ORTHO], c: body.token });
    assert.equal(await models.StorefrontVisitor.countDocuments(), 1);
    await deliver('checkouts/update', {
      ...body,
      updated_at: new Date(Date.now() - 44 * MINUTE).toISOString(),
      shipping_address: at('Ravi Rao', phone),
    });
    const saved = await models.ShopifyCheckout.findOne().lean();
    assert.deepEqual(
      [saved.phoneHash, saved.phoneEnc, saved.phoneMasked, saved.name],
      [null, null, null, ''],
    );
    assert.equal(await models.StorefrontVisitor.countDocuments(), 0);
    await pixel({ e: 'add', l: [ORTHO], c: body.token });
    assert.equal(await models.StorefrontVisitor.countDocuments(), 0, 'not known by it again');
    await models.ShopifyCheckout.updateMany({}, { $set: { seenAt: new Date(Date.now() - 45 * MINUTE) } });
    await tick();
    assert.deepEqual([reminded(), await runs()], [[], []]);
  });

  it('a gift that shows while the reminder waits ends the journey before it is sent', async () => {
    await models.WhatsAppAutomation.updateMany({}, { $set: { status: 'archived' } });
    await activate({
      trigger: 'abandoned_checkout',
      steps: [
        { id: 'w1', type: 'wait', wait: { amount: 1, unit: 'hours' } },
        send('s1', 'checkout_left', CHECKOUT_MAP),
      ],
    });
    await watchedSince();
    const phone = nextPhone();
    const { body } = await left({ phone, billing_address: at('Asha Verma', phone), shipping_address: null }, [
      phone,
    ]);
    assert.equal((await runs({ status: 'waiting' })).length, 1);
    await deliver('checkouts/update', {
      ...body,
      updated_at: new Date().toISOString(),
      shipping_address: at('Ravi Rao', phone),
    });
    await models.WhatsAppAutomationRun.updateMany({}, { $set: { nextAt: new Date(Date.now() - 1) } });
    await tick();
    const [run] = await runs();
    assert.deepEqual([run.status, run.endReason, reminded()], ['cancelled', 'no_longer_applies', []]);
  });

  it('the same checkout again, and the catch-up that reads less: one reminder, the same number', async () => {
    const [buyer, receiver] = [nextPhone(), nextPhone()];
    const { body } = await left(
      { phone: buyer, billing_address: at('Asha Verma', null), shipping_address: at('Ravi Rao', receiver) },
      [buyer, receiver],
    );
    for (let i = 0; i < 2; i += 1) await deliver('checkouts/update', body);
    const { checkoutFromGraphql } = await import('#modules/integration/shopify/shopify.mapper.js');
    const node = {
      id: `gid://shopify/AbandonedCheckout/${body.id}`,
      createdAt: body.created_at,
      updatedAt: body.updated_at,
      customer: { firstName: 'Asha', lastName: 'Verma' },
      billingAddress: { name: 'Asha Verma', phone: null },
      shippingAddress: { name: 'Ravi Rao', phone: receiver },
    };
    assert.deepEqual(checkoutFromGraphql(node).buyer, { phone: null, name: '', issue: 'no_buyer_phone' });
    await checkouts.saveCheckout(config.shopify.stores[0], checkoutFromGraphql(node));
    const saved = await models.ShopifyCheckout.findOne().lean();
    assert.equal(saved.phoneHash, phoneFields(buyer).phoneHash);
    await tick();
    assert.deepEqual(reminded(), [[buyer, 'Asha']]);
  });
});

describe('Guests: the number typed as the contact, and what the catch-up may restore', () => {
  const at = (name, phone) => ({ name, phone, city: 'Pune' });
  /** A guest who typed a phone number (so no email) as the contact; Shopify sends no customer yet. */
  const guestBody = (phone, change = {}) => ({
    ...checkoutBody({ minutesAgo: 45, phone: null }),
    phone,
    email: null,
    customer: null,
    billing_address: null,
    shipping_address: null,
    ...change,
  });
  let version = 0;
  /** The same checkout a little later. */
  const next = (body, change) => ({
    ...body,
    ...change,
    updated_at: new Date(Date.parse(body.created_at) + ++version * 1000).toISOString(),
  });
  const outcomeOf = async (topic, body) => {
    await deliver(topic, body);
    return (await models.ShopifyEvent.findOne().sort({ _id: -1 }).lean()).outcome;
  };
  /** The list's copy, with the Shopify customer as given and the addresses of `body`. */
  const listedFor = (body, customer, change = {}) => {
    const address = body.shipping_address ?? at('Asha Verma', null);
    const full = { ...body, billing_address: body.billing_address ?? address, shipping_address: address };
    return listed(full, { minutesAgo: 30, customer, ...change });
  };
  const own = (phone, name = 'Asha Verma') => ({
    id: 'gid://shopify/Customer/5',
    firstName: name.split(' ')[0],
    lastName: name.split(' ')[1],
    defaultPhoneNumber: phone && { phoneNumber: phone },
  });
  const is = (row, phone) => assert.equal(row.phoneHash, phone && phoneFields(phone).phoneHash);
  const reminded = () => sends().map((call) => [`+${call.body.to.replace(/\D/g, '')}`, bodyOf(call)[0]]);
  const wentQuiet = () =>
    models.ShopifyCheckout.updateMany({}, { $set: { seenAt: new Date(Date.now() - 45 * MINUTE) } });
  /** Known by the contact, then opened again with an empty one: the number goes. */
  async function lostNumber(phone) {
    const body = guestBody(phone, { shipping_address: at('Asha Verma', phone) });
    assert.equal(await outcomeOf('checkouts/create', body), 'created');
    const empty = next(body, { phone: null, shipping_address: null });
    assert.equal(await outcomeOf('checkouts/update', empty), 'updated');
    is((await saved())[0], null);
    return { ...empty, shipping_address: at('Asha Verma', phone) };
  }
  beforeEach(() => {
    version = 0;
  });

  it('keeps a guest who types the same number for the delivery (Springfit, 2026-12-28)', async () => {
    await activate({ trigger: 'abandoned_checkout' });
    await watchedSince();
    const phone = nextPhone();
    const opened = guestBody(null);
    assert.equal(await outcomeOf('checkouts/create', opened), 'no_buyer_phone');
    let body = next(opened, { phone });
    assert.equal(await outcomeOf('checkouts/update', body), 'created');
    for (const change of [
      { shipping_address: at('Asha Verma', null) },
      { shipping_address: at('Asha Verma', phone) },
      { billing_address: at('Asha Verma', phone) },
    ]) {
      body = next(body, change);
      assert.equal(await outcomeOf('checkouts/update', body), 'updated');
      is((await saved())[0], phone);
    }
    await deliver('checkouts/create', next(body, {})); // opened again
    await pixel({ e: 'add', l: [ORTHO], c: body.token });
    assert.equal(await models.StorefrontVisitor.countDocuments(), 1, 'the browser is known by it');
    await listedFor(body, own(phone));
    const [row, ...more] = await saved();
    is(row, phone);
    assert.deepEqual([more.length, row.byContact, row.name], [0, true, '']);

    await wentQuiet();
    await tick();
    assert.deepEqual(reminded(), [], 'known is not agreed');
    await models.WhatsAppAutomationRun.deleteMany({});
    await optIn(phone);
    await watchedSince();
    await tick();
    await tick();
    assert.deepEqual(reminded(), [[phone, 'there']], 'the delivery name is not used as a greeting');
  });

  it('keeps blocking a guest whose number is only on the addresses, or may be someone else’s', async () => {
    for (const [what, change] of [
      ['only on the delivery', (phone) => ({ phone: null, shipping_address: at('Ravi Rao', phone) })],
      [
        'on both addresses, no contact',
        (phone) => ({
          phone: null,
          billing_address: at('Ravi Rao', phone),
          shipping_address: at('Ravi Rao', phone),
        }),
      ],
      [
        'the payer has another name',
        (phone) => ({ billing_address: at('Asha Verma', null), shipping_address: at('Ravi Rao', phone) }),
      ],
      [
        'the customer has another name',
        (phone) => ({
          customer: { first_name: 'Asha', last_name: 'Verma', phone },
          shipping_address: at('Ravi Rao', phone),
        }),
      ],
      [
        'the contact is an email address',
        (phone) => ({ email: 'buyer@example.com', shipping_address: at('Ravi Rao', phone) }),
      ],
    ]) {
      const phone = nextPhone();
      const outcome = await outcomeOf('checkouts/create', guestBody(phone, change(phone)));
      assert.ok(['no_buyer_phone', 'buyer_unclear'].includes(outcome), `${what}: ${outcome}`);
    }
    assert.equal(await models.ShopifyCheckout.countDocuments(), 0);
  });

  it('messages the guest, not the receiver, when the two numbers differ', async () => {
    const [guest, receiver] = [nextPhone(), nextPhone()];
    await deliver('checkouts/create', guestBody(guest, { shipping_address: at('Ravi Rao', receiver) }));
    is((await saved())[0], guest);
  });

  it('gets the number back from the list when it is the Shopify customer’s own, once', async () => {
    await activate({ trigger: 'abandoned_checkout' });
    await watchedSince();
    const phone = nextPhone();
    const body = await lostNumber(phone);
    await wentQuiet();
    const [before] = await saved();
    assert.equal(await listedFor(body, own(phone)), 'updated');
    const [row, ...more] = await saved();
    is(row, phone);
    assert.deepEqual([more.length, row.name, row.byContact], [0, 'Asha Verma', false]);
    assert.deepEqual([row.startedAt, row.activityAt], [before.startedAt, before.activityAt]);
    assert.ok(row.seenAt > before.seenAt, 'the quiet time starts when the number is known');
    assert.equal(await listedFor(body, own(phone)), 'unchanged');
    assert.deepEqual((await saved())[0].seenAt, row.seenAt);

    await optIn(phone);
    await wentQuiet();
    await tick();
    await tick();
    assert.deepEqual(reminded(), [[phone, 'Asha']]);
  });

  it('never gets a number back that isn’t surely the buyer’s, or from an older list', async () => {
    const phone = nextPhone();
    const body = await lostNumber(phone);
    const gift = { ...body, shipping_address: at('Ravi Rao', phone) };
    await listedFor(body, own(null)); // only on the addresses
    is((await saved())[0], null);
    await listedFor(gift, own(phone)); // the customer has another name than the delivery
    is((await saved())[0], null);
    await listedFor(gift, own(null, 'Ravi Rao')); // the receiver's, with no customer number
    is((await saved())[0], null);
    await listedFor(body, own(phone), { minutesAgo: 120 }); // from before the last webhook
    is((await saved())[0], null);
    assert.equal(await models.ShopifyCheckout.countDocuments(), 1);
  });

  it('stays silent about a number that came back after they had bought', async () => {
    await activate({ trigger: 'abandoned_checkout' });
    await watchedSince();
    const phone = nextPhone();
    const body = await lostNumber(phone);
    await optIn(phone);
    await deliver('orders/create', orderBody({ phone, placedAt: new Date(Date.now() - 40 * MINUTE) }));
    await listedFor(body, own(phone));
    is((await saved())[0], phone);
    await wentQuiet();
    await tick();
    assert.deepEqual(reminded(), []);
  });

  it('the list removes a typed contact only when it shows someone else, other numbers as before', async () => {
    const guest = nextPhone();
    const typed = guestBody(guest, { shipping_address: at('Asha Verma', guest) });
    await deliver('checkouts/create', typed);
    await listedFor(typed, null); // the list has no names to tell by
    is((await saved())[0], guest);
    await listedFor({ ...typed, shipping_address: at('Ravi Rao', guest) }, own(guest), { minutesAgo: 20 });
    is((await saved())[0], null);

    await models.ShopifyCheckout.deleteMany({});
    const payer = nextPhone();
    const billed = guestBody(null, { billing_address: at('Asha Verma', payer) });
    await deliver('checkouts/create', billed);
    is((await saved())[0], payer);
    await listedFor({ ...billed, shipping_address: at('Asha Verma', payer) }, null);
    is((await saved())[0], null);
  });
});

describe('Cart and browsing reminders', () => {
  it('reminds about a cart with a link that fills it again', async () => {
    await activate({ trigger: 'cart_reminder' });
    await watchedSince();
    const { token } = await knownVisitor();
    await pixel({ e: 'cart', l: [ORTHO, PILLOW, { p: '13', vr: '131', q: 1 }], c: token });
    await tick();
    assert.equal(sends().length, 0, 'still shopping');
    await visitorIdle(70);
    await watchedSince();
    await tick();
    assert.equal(sends().length, 1);
    // The archived product is left out; names and prices are the store's.
    assert.deepEqual(bodyOf(sends()[0]).slice(1), ['Durfi Ortho, Cloud Pillow x2', '₹16,997']);
    assert.equal(buttonOf(sends()[0]), 'cart/111:1,121:2?storefront=true');
    await tick();
    assert.equal(sends().length, 1);
  });

  it('stops when the cart is emptied or bought', async () => {
    const steps = [
      { id: 'w1', type: 'wait', wait: { amount: 1, unit: 'hours' } },
      send('s1', 'last_call', { 'body:1': NAME }),
    ];
    await activate({ trigger: 'cart_reminder', steps });
    await watchedSince();
    const emptied = await knownVisitor({ browser: 'browser-empties' });
    const bought = await knownVisitor({ browser: 'browser-buys-it' });
    for (const { token, browser } of [emptied, bought]) {
      await pixel({ e: 'add', l: [ORTHO], c: token, v: browser });
      await visitorIdle(70, browser);
    }
    await tick();
    assert.equal((await runs({ status: 'waiting' })).length, 2);
    await pixel({ e: 'cart', l: [], c: emptied.token, v: emptied.browser });
    await pixel({ e: 'bought', c: bought.token, v: bought.browser });
    await models.WhatsAppAutomationRun.updateMany({}, { $set: { nextAt: new Date() } });
    await tick();
    assert.equal(sends().length, 0);
    assert.equal((await runs({ phoneHash: emptied.phoneHash }))[0].endReason, 'no_longer_applies');
    assert.equal((await runs({ phoneHash: bought.phoneHash }))[0].endReason, 'purchased');
  });

  it('reminds about a product looked at, once a day, never one that isn’t sold any more', async () => {
    await activate({
      trigger: 'browse_reminder',
      steps: [
        send('s1', 'checkout_left', {
          ...CHECKOUT_MAP,
          'body:2': { source: 'shop.product' },
          'body:3': { source: 'shop.price' },
        }),
      ],
    });
    await patchSettings({ shoppingGapHours: 1 });
    await watchedSince();
    const { token } = await knownVisitor();
    await pixel({ e: 'view', l: [ORTHO], c: token });
    await visitorIdle(130);
    await tick();
    assert.deepEqual(bodyOf(sends()[0]).slice(1), ['Durfi Ortho', '₹14,999']);
    assert.equal(buttonOf(sends()[0]), 'products/durfi-ortho?variant=111');
    const gone = await knownVisitor({ browser: 'browser-looks-old' });
    await pixel({ e: 'view', l: [{ p: '13', vr: '131', q: 1 }], c: gone.token, v: gone.browser });
    await visitorIdle(130, gone.browser);
    await watchedSince();
    await tick();
    assert.equal(sends().length, 1);
    assert.equal((await runs({ phoneHash: gone.phoneHash }))[0].endReason, 'no_longer_applies');
  });

  it('sends one reminder at a time: a checkout beats a cart, a cart beats browsing', async () => {
    const wait = { id: 'w1', type: 'wait', wait: { amount: 1, unit: 'hours' } };
    const steps = () => [wait, send('s1', 'last_call', { 'body:1': NAME })];
    await activate({ trigger: 'browse_reminder', steps: steps() });
    await activate({ trigger: 'cart_reminder', steps: steps() });
    await activate({ trigger: 'abandoned_checkout' });
    await watchedSince();
    const person = await knownVisitor();
    // Looked at a product and filled a cart, on two devices: only the cart journey starts.
    await pixel({ e: 'view', l: [PILLOW], c: person.token });
    await pixel({ e: 'add', l: [ORTHO], c: person.token, v: 'browser-second-device' });
    await visitorIdle(130);
    await visitorIdle(130, 'browser-second-device');
    await tick();
    assert.deepEqual(
      (await runs()).map((run) => run.trigger),
      ['cart_reminder'],
    );
    // Then they left a checkout: it replaces the cart journey.
    await abandonedCheckout({ phone: person.phone, consent: false });
    await watchedSince();
    await tick();
    const all = await runs();
    assert.deepEqual(
      all.map((run) => [run.trigger, run.status, run.endReason]),
      [
        ['cart_reminder', 'cancelled', 'superseded'],
        ['abandoned_checkout', 'completed', 'completed'],
      ],
    );
    assert.equal(sends().length, 1);
    // A new cart and a second checkout within the gap start nothing.
    await pixel({ e: 'cart', l: [], c: person.token });
    await pixel({ e: 'add', l: [PILLOW], c: person.token });
    await visitorIdle(130);
    await abandonedCheckout({ phone: person.phone, consent: false });
    await watchedSince();
    await tick();
    assert.equal(sends().length, 1);
    assert.equal((await runs()).length, 2);
  });
});

/**
 * A store the CRM can't read (Amore): its checkouts come from webhooks made by hand in the store's
 * admin, its products from an export file (known by address only, sizes without ids), and every
 * question to the store is refused.
 */
describe('A store without API access: webhooks and an exported product list only', () => {
  const EXPORTED = { p: '21', vr: '211', h: 'hill-latex', q: 1 };
  const exported = (handle, title, prices) => ({
    store: STORE,
    brand: 'durfi',
    shopifyId: `handle:${handle}`,
    title,
    status: 'active',
    variants: prices.map((price, i) => ({ size: `Size ${i + 1}`, price })),
  });
  beforeEach(async () => {
    shopify = () => ({
      errors: [{ message: 'Access denied', extensions: { code: 'ACCESS_DENIED' } }],
    });
    await models.ShopifyProduct.deleteMany({});
    await models.ShopifyProduct.create([
      exported('hill-latex', 'Hill Latex', [9000, 24000]),
      exported('one-price-pillow', 'One Price Pillow', [999, 999]),
    ]);
  });

  it('keeps a checkout, reminds with the store’s own link and price, and stops at the order', async () => {
    await activate({ trigger: 'abandoned_checkout' });
    await watchedSince();
    const left = await abandonedCheckout();
    await tick();
    assert.deepEqual(bodyOf(sends()[0]).slice(1), ['Durfi Ortho', '₹14,999']);
    assert.match(buttonOf(sends()[0]), /^9\/checkouts\/ac\/.+recover\?key=/);
    const buyer = await abandonedCheckout();
    await deliver('orders/create', orderBody({ phone: buyer.phone, checkoutToken: buyer.body.token }));
    await watchedSince();
    await tick();
    assert.equal(sends().length, 1, 'whoever bought is not reminded');
    assert.ok((await models.ShopifyCheckout.findOne(savedAs(buyer.body)).lean()).completedAt);
    assert.equal(await models.ShopifyCheckout.countDocuments({ phoneHash: left.phoneHash }), 1);
  });

  it('knows a browser by its checkout, not by a customer id the store can’t be asked about', async () => {
    await pixel({ e: 'view', l: [EXPORTED], u: '4321' });
    assert.equal(await models.StorefrontVisitor.countDocuments(), 0);
    const { token, phoneHash } = await knownVisitor();
    await pixel({ e: 'view', l: [EXPORTED], c: token, u: '4321' });
    const visitor = await models.StorefrontVisitor.findOne().lean();
    assert.equal(visitor.phoneHash, phoneHash);
    assert.equal(visitor.browse.line.handle, 'hill-latex');
  });

  it('never gives the price of another size: none when the size isn’t known', async () => {
    const [latex, pillow] = await links.knownLines('durfi', [
      { productId: '21', variantId: '211', handle: 'hill-latex', quantity: 1 },
      { productId: '22', variantId: '221', handle: 'one-price-pillow', quantity: 2 },
    ]);
    assert.equal(latex.price, null, 'its sizes cost 9,000 and 24,000');
    assert.equal(pillow.price, 999, 'every size costs the same');
  });

  it('reminds about the cart and the product with working links', async () => {
    const steps = [send('s1', 'last_call', { 'body:1': NAME })];
    await activate({ trigger: 'cart_reminder', steps });
    await watchedSince();
    const { token } = await knownVisitor();
    await pixel({ e: 'cart', l: [EXPORTED], c: token });
    await visitorIdle(70);
    await watchedSince();
    await tick();
    assert.equal(buttonOf(sends()[0]), 'cart/211:1?storefront=true');
    const [line] = await links.knownLines('durfi', [
      { productId: '21', variantId: '211', handle: 'hill-latex', quantity: 1 },
    ]);
    assert.equal(links.productLink('durfi', line), 'https://durfi.test/products/hill-latex?variant=211');
  });
});

describe('Shopping reminders: setup and access', () => {
  it('can’t be switched on for a brand whose store or website sends nothing', async () => {
    const serta = await models.WhatsAppTemplate.findOne({ brand: 'serta' }).lean();
    const created = await builder.api.post('/whatsapp/automations', {
      name: 'Serta carts',
      brand: 'serta',
      trigger: { type: 'cart_reminder', config: { delayMinutes: 1 } },
      steps: [
        { id: 's1', type: 'send', send: { templateId: String(serta._id), mapping: { 'body:1': NAME } } },
      ],
    });
    const { id, trigger } = created.body.data;
    assert.equal(trigger.config.delayMinutes, 5, 'never sooner than the least');
    await builder.api.post(`/whatsapp/automations/${id}/submit`, {});
    await approver.api.post(`/whatsapp/automations/${id}/approval`, { decision: 'approve' });
    const refused = await admin.api.post(`/whatsapp/automations/${id}/activate`, {
      mode: 'dry_run',
      confirm: true,
    });
    assert.equal(refused.status, 409);
    const missing = refused.body.details.map((item) => item.field);
    assert.ok(missing.includes('checkouts') && missing.includes('website'));
  });

  it('shows what each store sends, and the website code only to people who manage', async () => {
    const all = await admin.api.get('/whatsapp/automations/shopping');
    const durfi = all.body.data.find((row) => row.brand === 'durfi');
    assert.equal(durfi.checkouts, true);
    assert.equal(durfi.site, 'durfi.test');
    assert.match(durfi.pixelCode, new RegExp(SITE_KEY));
    assert.ok(!durfi.pixelCode.includes(STORE_SECRET));
    assert.equal(all.body.data.find((row) => row.brand === 'serta').website, false);
    const seen = await viewer.api.get('/whatsapp/automations/shopping');
    assert.ok(seen.body.data.every((row) => row.pixelCode === null));
  });

  it('previews with a real shopper without giving away their checkout, names only with access', async () => {
    const id = await activate({ trigger: 'abandoned_checkout' });
    await watchedSince();
    const { body } = await abandonedCheckout();
    const samples = await builder.api.get(`/whatsapp/automations/${id}/samples`);
    assert.equal(samples.body.data.kind, 'shopping');
    const [sample] = samples.body.data.items;
    assert.match(sample.detail, /Durfi Ortho · ₹14,999/);
    const preview = await builder.api.post(`/whatsapp/automations/${id}/preview`, {
      kind: 'shopping',
      subjectId: sample.id,
    });
    assert.equal(preview.status, 200, JSON.stringify(preview.body));
    assert.ok(!JSON.stringify(preview.body).includes(`demo${body.id}`));
    assert.equal(preview.body.data.path[0].skip, null);
    assert.equal(sends().length, 0);
    await tick();
    const named = await builder.api.get(`/whatsapp/automations/${id}/runs`);
    assert.equal(named.body.data.items[0].who.title, 'Asha Verma');
    const masked = await viewer.api.get(`/whatsapp/automations/${id}/runs`);
    assert.match(masked.body.data.items[0].who.title, /X/);
  });
});
