/**
 * What replaces ConvertWay's last flows: cross-sell at once after an order (and what it suggests), win-back a set number of days
 * after the last order, and the "Order delivered" message from what Shopify knows about parcels. Also the
 * template drafts in docs/whatsapp-template-drafts, checked against Meta's rules as the editor has them.
 * Shopify and Meta are faked (no network); every id, name, number and secret is made up.
 */
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { after, before, beforeEach, describe, it, mock } from 'node:test';
import request from 'supertest';
import { API, startTestServer } from './helpers.js';

const APP_SECRET = 'test-main-app-secret';
const TOKEN = 'brand-portfolio-token-000000';
const STORE = 'durfi-demo.myshopify.com';
const SERTA_STORE = 'serta-demo.myshopify.com';
const SPRINGFIT_STORE = 'springfit-demo.myshopify.com';
const STORE_SECRET = 'demo_secret_for_tests_only_1234567890';
const DURFI = '2220002220002';
const SERTA = '4440004440004';
const SPRINGFIT = '3330003330003';
const DURFI_ACCOUNT = '7770007770007';
const SERTA_ACCOUNT = '7770007770008';
const SPRINGFIT_ACCOUNT = '7770007770009';
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

let server;
let config;
let models;
let engine;
let observers;
let runner;
let worker;
let sync;
let deliveries;
let syncPhones;
let phoneFields;
let refreshBrandTemplates;
let cleared;
let admin;
let builder;
let approver;
let TPL;

// ---- Fake Meta and Shopify ----

let graphCalls = [];
let shopifyCalls = [];
let parcels; // shopifyId -> [{ status, deliveredAt }], as Shopify would answer
let deliveriesFail = false;
let sent = 0;
const json = (status, body) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const realFetch = globalThis.fetch;
const tpl = (id, name, category) => ({
  id,
  name,
  language: 'en',
  category,
  status: 'APPROVED',
  components: [{ type: 'BODY', text: 'Hi {{1}}, a note.', example: { body_text: [['Asha']] } }],
});
const TEMPLATES = {
  [DURFI_ACCOUNT]: [
    tpl('501', 'pillow_offer', 'MARKETING'),
    tpl('502', 'come_back', 'MARKETING'),
    tpl('503', 'delivered_note', 'UTILITY'),
  ],
  [SERTA_ACCOUNT]: [tpl('601', 'come_back', 'MARKETING')],
  [SPRINGFIT_ACCOUNT]: [
    {
      ...tpl('701', 'cross_sell', 'MARKETING'),
      components: [
        {
          type: 'BODY',
          text: 'Hi {{1}}, have a look at our {{2}} too.',
          example: { body_text: [['Asha', 'pillows']] },
        },
        {
          type: 'BUTTONS',
          buttons: [
            {
              type: 'URL',
              text: 'Take a look',
              url: 'https://www.springfit.test/{{1}}',
              example: ['https://www.springfit.test/collections/pillows'],
            },
          ],
        },
      ],
    },
  ],
};

function shopifyAnswer(query, variables) {
  if (query.includes('query Deliveries')) {
    if (deliveriesFail) return { errors: [{ message: 'Internal error' }] };
    return {
      data: {
        nodes: variables.ids.map((gid) => {
          const id = gid.split('/').pop();
          return parcels[id]
            ? { legacyResourceId: id, displayFulfillmentStatus: 'FULFILLED', fulfillments: parcels[id] }
            : null;
        }),
      },
    };
  }
  if (query.includes('webhookSubscriptions('))
    return {
      data: {
        webhookSubscriptions: {
          nodes: ['ORDERS_CREATE', 'ORDERS_UPDATED'].map((topic) => ({
            id: topic,
            topic,
            uri: config.shopify.webhookUrl,
          })),
        },
      },
    };
  return { data: { orders: { pageInfo: { hasNextPage: false }, nodes: [] } } };
}

async function fakeFetch(input, init = {}) {
  const url = new URL(input);
  if (url.hostname === '127.0.0.1') return realFetch(input, init);
  if (url.hostname === 'shopify.test') {
    if (url.pathname.endsWith('/access_token'))
      return json(200, { access_token: 'demo-token', scope: 'read_orders', expires_in: 86399 });
    const { query, variables } = JSON.parse(init.body);
    shopifyCalls.push({ query, variables });
    return json(200, shopifyAnswer(query, variables));
  }
  if (url.hostname !== 'graph.facebook.com') throw new Error(`Unexpected host ${url.hostname}`);
  const [, , id, edge] = url.pathname.split('/');
  const body = typeof init.body === 'string' ? JSON.parse(init.body) : null;
  graphCalls.push({ id, edge, body });
  if (edge === 'messages')
    return json(200, { messaging_product: 'whatsapp', messages: [{ id: `wamid.parity.${++sent}` }] });
  if (edge === 'message_templates') return json(200, { data: TEMPLATES[id] ?? [] });
  return json(200, { health_status: { can_send_message: 'AVAILABLE', entities: [] }, id });
}
const messages = () => graphCalls.filter((call) => call.edge === 'messages');
const toNumbers = () => messages().map((call) => `+${String(call.body.to).replace(/^\+/, '')}`);

// ---- Data ----

let ids = 7000;
let phones = 0;
let webhooks = 0;
const nextPhone = () => `+9198555${String(10000 + ++phones).padStart(5, '0')}`;

/** An order as Shopify's webhook sends it, through the signed webhook and the worker. */
async function order({
  id = ++ids,
  phone = nextPhone(),
  daysAgo = 0,
  placedAt = new Date(Date.now() - daysAgo * DAY),
  updatedAt = new Date(),
  financial = 'paid',
  fulfillment = null,
  cancelled = false,
  title = 'Durfi Ortho Mattress',
  titles = [title],
  fulfillments,
  store = STORE,
  billing = {},
  shipping,
} = {}) {
  const body = {
    id,
    name: `#D${id}`,
    created_at: placedAt.toISOString(),
    processed_at: placedAt.toISOString(),
    updated_at: updatedAt.toISOString(),
    cancelled_at: cancelled ? updatedAt.toISOString() : null,
    financial_status: financial,
    fulfillment_status: fulfillment,
    current_total_price: '14999.00',
    currency: 'INR',
    customer: { first_name: 'Asha', last_name: 'Verma', phone: billing.phone ?? phone },
    billing_address: { name: 'Asha Verma', phone, city: 'Pune', ...billing },
    ...(shipping && { shipping_address: shipping }),
    line_items: titles.map((name, index) => ({
      id: id * 10 + index,
      sku: `SKU-${name}`,
      title: name,
      quantity: 1,
      price: '14999.00',
    })),
    ...(fulfillments && { fulfillments }),
  };
  const raw = JSON.stringify(body);
  const res = await request(server.app)
    .post(`${API}/webhooks/shopify`)
    .set('Content-Type', 'application/json')
    .set('X-Shopify-Shop-Domain', store)
    .set('X-Shopify-Topic', 'orders/updated')
    .set('X-Shopify-Webhook-Id', `parity-${++webhooks}`)
    .set('X-Shopify-Hmac-Sha256', createHmac('sha256', STORE_SECRET).update(raw).digest('base64'))
    .send(raw);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  await worker.processShopifyEventsSoon();
  const saved = await models.Order.findOne({ store, shopifyId: String(id) }).lean();
  assert.ok(saved, 'the order was saved');
  return { id, phone, phoneHash: phoneFields(phone).phoneHash, row: saved, placedAt };
}

async function consent(phone, status = 'opted_in', brand = 'durfi') {
  const { phoneHash } = phoneFields(phone);
  await syncPhones([phoneHash]);
  const { matchedCount } = await models.AudienceContact.updateOne(
    { brand, phoneHash },
    { $set: { consent: { status, source: 'whatsapp_button', at: new Date(), evidence: 'Test' } } },
  );
  assert.equal(matchedCount, 1);
}

const send = (id, name) => ({
  id,
  type: 'send',
  send: { templateId: TPL[name], mapping: { 'body:1': { source: 'lead.first_name', fallback: 'there' } } },
});

async function patchSettings(body) {
  const res = await admin.api.patch('/whatsapp/automations/settings', body);
  assert.equal(res.status, 200, JSON.stringify(res.body));
}

async function build(trigger, steps, { config: triggerConfig = {}, quietHours, brand = 'durfi' } = {}) {
  const created = await builder.api.post('/whatsapp/automations', {
    name: `${brand} ${trigger}`,
    brand,
    trigger: { type: trigger, config: triggerConfig },
    steps,
    quietHours: quietHours ?? { enabled: false, start: '21:00', end: '09:00' },
    frequency: { cooldownHours: 0 },
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const { id } = created.body.data;
  assert.equal((await builder.api.post(`/whatsapp/automations/${id}/submit`, {})).status, 200);
  const approval = await approver.api.post(`/whatsapp/automations/${id}/approval`, { decision: 'approve' });
  assert.equal(approval.status, 200);
  await patchSettings({
    brands: { [brand]: { enabled: true } },
    triggers: { [trigger]: { enabled: true } },
    convertway: { add: [{ brand, trigger, note: 'Checked: its flow is off' }] },
  });
  return id;
}
async function activate(trigger, steps, { mode = 'live', activatedDaysAgo = 0, ...options } = {}) {
  const id = await build(trigger, steps, options);
  const on = await admin.api.post(`/whatsapp/automations/${id}/activate`, { mode, confirm: true });
  assert.equal(on.status, 200, JSON.stringify(on.body));
  if (activatedDaysAgo) {
    await models.WhatsAppAutomation.updateOne(
      { _id: id },
      { $set: { activatedAt: new Date(Date.now() - activatedDaysAgo * DAY) } },
    );
    observers.forgetActiveAutomations();
  }
  return id;
}
const tick = () => engine.tick({ force: true });
const runsOf = (automation) => models.WhatsAppAutomationRun.find({ automation }).sort({ _id: 1 }).lean();
const sendsOf = (automation) => models.WhatsAppAutomationSend.find({ automation }).sort({ _id: 1 }).lean();
const numbersOf = (runs) => runs.map((run) => run.phoneHash).sort();

before(async () => {
  server = await startTestServer({
    env: {
      META_APP_SECRET: APP_SECRET,
      META_VERIFY_TOKEN: 'meta-verify-token-1234567890',
      WHATSAPP_VERIFY_TOKEN: 'whatsapp-verify-token-123456',
      WHATSAPP_ACCESS_TOKEN: 'main-system-user-token-000000',
      WHATSAPP_NUMBER_BRANDS: `${SPRINGFIT}=springfit,${DURFI}=durfi,${SERTA}=serta`,
      WHATSAPP_WABA_ID: '9990009990009',
      WHATSAPP_BRAND_TOKENS: `springfit=${TOKEN},durfi=${TOKEN},serta=${TOKEN}`,
      WHATSAPP_BRAND_APP_SECRETS: `springfit=${APP_SECRET},durfi=${APP_SECRET},serta=${APP_SECRET}`,
      WHATSAPP_SENDING_MODES: 'springfit=independent,durfi=independent,serta=independent',
      WHATSAPP_OUTBOUND_NUMBERS: `springfit=${SPRINGFIT},durfi=${DURFI},serta=${SERTA}`,
      WHATSAPP_MESSAGING_ACCOUNTS: `springfit=${SPRINGFIT_ACCOUNT},durfi=${DURFI_ACCOUNT},serta=${SERTA_ACCOUNT}`,
      WHATSAPP_AUTOMATIONS_MODE: 'live',
      SHOPIFY_STORES: `${STORE}=durfi,${SERTA_STORE}=serta,${SPRINGFIT_STORE}=springfit`,
      SHOPIFY_CLIENT_IDS: `${STORE}=democlientid00000001,${SERTA_STORE}=democlientid00000002,${SPRINGFIT_STORE}=democlientid00000003`,
      SHOPIFY_CLIENT_SECRETS: `${STORE}=${STORE_SECRET},${SERTA_STORE}=${STORE_SECRET},${SPRINGFIT_STORE}=${STORE_SECRET}`,
      SHOPIFY_DELIVERY_STORES: STORE,
      WEBSITE_ORIGIN_BRANDS: 'www.springfit.test=springfit',
      SHOPIFY_API_ORIGIN: 'http://shopify.test',
    },
  });
  ({ config } = await import('#config/env.js'));
  const modules = await Promise.all([
    import('#modules/lead/lead.model.js'),
    import('#modules/customer/customer.model.js'),
    import('#modules/customer/order.model.js'),
    import('#modules/customer/warranty.model.js'),
    import('#modules/whatsapp/whatsapp.model.js'),
    import('#modules/audience/audience.model.js'),
    import('#modules/whatsapp/automation/automation.model.js'),
    import('#modules/whatsapp/template.model.js'),
    import('#modules/integration/shopify/shopify.models.js'),
  ]);
  models = Object.assign({}, server.models, ...modules);
  engine = await import('#modules/whatsapp/automation/automation.engine.js');
  observers = await import('#modules/whatsapp/automation/automation.observers.js');
  runner = await import('#modules/whatsapp/automation/automation.runner.js');
  worker = await import('#modules/integration/shopify/shopify.worker.js');
  sync = await import('#modules/integration/shopify/shopify.sync.js');
  deliveries = await import('#modules/integration/shopify/shopify.deliveries.js');
  ({ phoneFields } = await import('#utils/contact.js'));
  ({ syncPhones } = await import('#modules/audience/audience.sync.js'));
  ({ refreshBrandTemplates } = await import('#modules/whatsapp/template-library.js'));
  observers.observerOptions.lagMs = -2_000;
  cleared = modules.flatMap((module) => Object.values(module).filter((item) => item?.modelName));
  await Promise.all(cleared.map((model) => model.init()));
  mock.method(globalThis, 'fetch', fakeFetch);
  const role = (slug, permissions) =>
    models.Role.create({ slug, name: slug, description: 'Test', scope: 'all', permissions });
  await role('parity-builder', ['automation.view', 'automation.create', 'lead.view', 'customer.view']);
  await role('parity-approver', ['automation.view', 'automation.approve']);
  admin = await server.signedIn({ role: 'super-admin', name: 'Admin' });
  builder = await server.signedIn({ role: 'parity-builder', name: 'Bina Builder' });
  approver = await server.signedIn({ role: 'parity-approver', name: 'Arjun Approver' });
});

beforeEach(async () => {
  parcels = {};
  deliveriesFail = false;
  shopifyCalls = [];
  config.whatsapp.automations.mode = 'live';
  config.shopify.deliveryStores = new Set([STORE]);
  await Promise.all(cleared.map((model) => model.collection.deleteMany({})));
  (await import('#modules/whatsapp/automation/automation.settings.js')).resetAutomationSettingsCache();
  observers.forgetActiveAutomations();
  engine.resetEngineClock();
  runner.resetSendSlots();
  await Promise.all(['springfit', 'durfi', 'serta'].map((brand) => refreshBrandTemplates(brand)));
  TPL = Object.fromEntries(
    (await models.WhatsAppTemplate.find({ brand: { $ne: 'serta' } }).lean()).map((row) => [
      row.name,
      String(row._id),
    ]),
  );
  graphCalls = [];
  await tick(); // starts watching
});

after(async () => {
  await server?.stop();
});

describe('Win-back: a set number of days after the last order', () => {
  const winBack = (options) =>
    activate('win_back', [send('s1', 'come_back')], {
      config: { inactiveDays: 60 },
      activatedDaysAgo: 1,
      ...options,
    });

  it('reaches past customers on the day they cross the line, and nobody who crossed it earlier', async () => {
    const crossed = await order({ daysAgo: 60.5 });
    await order({ daysAgo: 61.5 }); // before it was switched on
    await order({ daysAgo: 400 });
    await order({ daysAgo: 59 });
    await consent(crossed.phone);
    const id = await winBack();
    await tick();
    const runs = await runsOf(id);
    assert.deepEqual(numbersOf(runs), [crossed.phoneHash]);
    assert.equal(runs[0].status, 'completed');
    assert.deepEqual(toNumbers(), [crossed.phone]);
    await tick();
    await tick();
    assert.equal((await runsOf(id)).length, 1, 'once per last order');
    assert.equal(messages().length, 1);
  });

  it('never looks back when it is only just switched on', async () => {
    await order({ daysAgo: 60.5 });
    const id = await winBack({ activatedDaysAgo: 0 });
    await tick();
    assert.equal((await runsOf(id)).length, 0);
  });

  it('counts from the last order: anything bought since leaves them out', async () => {
    const again = await order({ daysAgo: 60.5 });
    await order({ phone: again.phone, daysAgo: 10 });
    const unpaidSince = await order({ daysAgo: 60.5 });
    await order({ phone: unpaidSince.phone, daysAgo: 1, financial: 'pending' });
    const cancelledSince = await order({ daysAgo: 60.5 });
    await order({ phone: cancelledSince.phone, daysAgo: 10, cancelled: true });
    // Bought in a shop since: staff recorded the sale on their lead.
    const shop = await order({ daysAgo: 60.5 });
    const lead = (phone, at) =>
      models.Lead.collection.insertOne({
        ...phoneFields(phone),
        name: 'Asha Verma',
        brand: 'durfi',
        sale: { at },
        receivedAt: new Date(),
      });
    await lead(shop.phone, new Date(Date.now() - 20 * DAY));
    // The sale staff recorded for that same online order is no new purchase.
    const same = await order({ daysAgo: 60.5 });
    await lead(same.phone, new Date(same.placedAt.getTime() + DAY));
    const id = await winBack();
    await tick();
    assert.deepEqual(numbersOf(await runsOf(id)), [cancelledSince.phoneHash, same.phoneHash].sort());
  });

  it('leaves out cancelled, refunded and unpaid orders, and other brands', async () => {
    await order({ daysAgo: 60.5, cancelled: true });
    await order({ daysAgo: 60.5, financial: 'refunded' });
    await order({ daysAgo: 60.5, financial: 'pending' });
    await order({ daysAgo: 60.5, store: SERTA_STORE });
    // Bought from Serta since: still a Durfi customer who hasn't come back to Durfi.
    const both = await order({ daysAgo: 60.5 });
    await order({ phone: both.phone, daysAgo: 5, store: SERTA_STORE });
    const id = await winBack();
    await tick();
    assert.deepEqual(numbersOf(await runsOf(id)), [both.phoneHash]);
  });

  it('needs marketing consent, and STOP or the do-not-contact list ends it', async () => {
    const none = await order({ daysAgo: 60.5 });
    const stopped = await order({ daysAgo: 60.5 });
    const blocked = await order({ daysAgo: 60.5 });
    await consent(stopped.phone, 'opted_out');
    await consent(blocked.phone);
    await models.AudienceContact.updateOne(
      { brand: 'durfi', phoneHash: blocked.phoneHash },
      { $set: { 'suppression.active': true } },
    );
    const id = await winBack();
    await tick();
    assert.equal(messages().length, 0);
    const reasons = Object.fromEntries(
      (await sendsOf(id)).map((item) => [String(item.order), item.skipReason]),
    );
    assert.equal(reasons[String(none.row._id)], 'no_consent');
    assert.equal(reasons[String(stopped.row._id)], 'opted_out');
    assert.equal(reasons[String(blocked.row._id)], 'suppressed');
  });

  it('stops when they buy while the message waits', async () => {
    const buyer = await order({ daysAgo: 60.5 });
    await consent(buyer.phone);
    const id = await winBack();
    await models.WhatsAppAutomation.updateOne(
      { _id: id },
      {
        $set: {
          steps: [{ id: 'w1', type: 'wait', wait: { amount: 1, unit: 'hours' } }, send('s1', 'come_back')],
        },
      },
    );
    observers.forgetActiveAutomations();
    await tick();
    assert.equal((await runsOf(id))[0].status, 'waiting');
    await order({ phone: buyer.phone });
    await models.WhatsAppAutomationRun.updateMany({ automation: id }, { $set: { nextAt: new Date() } });
    await tick();
    const [run] = await runsOf(id);
    assert.equal(run.status, 'cancelled');
    assert.equal(run.endReason, 'no_longer_applies');
    assert.equal(messages().length, 0);
  });

  it('does nothing while its switch is off, and a dry run sends nothing', async () => {
    const buyer = await order({ daysAgo: 60.5 });
    await consent(buyer.phone);
    const id = await winBack({ mode: 'dry_run' });
    await patchSettings({ triggers: { win_back: { enabled: false } } });
    await tick();
    assert.equal((await runsOf(id)).length, 0);
    await patchSettings({ triggers: { win_back: { enabled: true } } });
    await tick();
    assert.equal((await sendsOf(id))[0].status, 'dry_run');
    assert.equal(messages().length, 0);
  });
});

describe('Cross-sell: at once after a paid order', () => {
  const steps = () => [
    {
      id: 'c1',
      type: 'condition',
      condition: { field: 'order.items', op: 'contains', value: 'mattress' },
      yes: [send('s1', 'pillow_offer')],
      no: [{ id: 'e1', type: 'end' }],
    },
  ];

  it('goes out the same minute, once, only for the chosen products and with consent', async () => {
    const id = await activate('repeat_purchase', steps(), { config: { delayDays: 0 } });
    const phone = nextPhone();
    await order({ phone, daysAgo: 200 });
    await consent(phone);
    const mattress = await order({ phone });
    const pillow = await order({ title: 'Cloud Pillow' });
    const noConsent = await order({});
    await tick();
    assert.deepEqual(toNumbers(), [phone]);
    // Shopify sends the same order again, and changes it.
    await order({ id: mattress.id, phone, placedAt: mattress.placedAt, fulfillment: 'fulfilled' });
    await tick();
    assert.equal(messages().length, 1);
    const runs = await runsOf(id);
    assert.equal(runs.length, 3);
    assert.ok(runs.every((run) => run.status === 'completed'));
    const skipped = (await sendsOf(id)).filter((item) => item.status === 'skipped');
    assert.deepEqual(
      skipped.map((item) => [String(item.order), item.skipReason]),
      [[String(noConsent.row._id), 'no_consent']],
    );
    assert.ok(pillow);
  });

  it('waits for the payment, and runs beside a win-back for the same brand', async () => {
    const cross = await activate('repeat_purchase', steps(), { config: { delayDays: 0 } });
    const back = await activate('win_back', [send('s1', 'come_back')], { activatedDaysAgo: 1 });
    const unpaid = await order({ financial: 'pending' });
    const old = await order({ daysAgo: 60.5 });
    await tick();
    assert.equal((await runsOf(cross)).length, 0);
    assert.deepEqual(numbersOf(await runsOf(back)), [old.phoneHash]);
    await order({ id: unpaid.id, phone: unpaid.phone, placedAt: unpaid.placedAt });
    await tick();
    assert.deepEqual(numbersOf(await runsOf(cross)), [unpaid.phoneHash]);
  });

  it('keeps the usual 30 days when the delay is left empty', async () => {
    const id = await activate('repeat_purchase', steps(), { config: { delayDays: null } });
    await order({});
    await tick();
    const [run] = await runsOf(id);
    assert.ok(run.nextAt > new Date(Date.now() + 29 * DAY));
  });
});

describe('Cross-sell: suggests a kind of product they haven’t bought', () => {
  const PRODUCTS = [
    ['Silico Pillow', 'silico-pillow'],
    ['Platinum Quilt', 'platinum-quilt'],
    ['Platinum Protector', 'platinum-protector'],
    ['Microfill Mattress Topper', 'microfill-topper'],
    ['Silico Cushions', 'silico-cushion'],
    ['Reactive Ortho Mattress', 'reactive-ortho'],
  ];
  const stock = (products = PRODUCTS, status = 'active') =>
    models.ShopifyProduct.collection.insertMany(
      products.map(([title, handle], index) => ({
        brand: 'springfit',
        store: SPRINGFIT_STORE,
        shopifyId: `gid://shopify/Product/${status}-${index}`,
        title,
        handle,
        status,
      })),
    );
  const suggestStep = () => ({
    id: 's1',
    type: 'send',
    send: {
      templateId: TPL.cross_sell,
      mapping: {
        'body:1': { source: 'lead.first_name', fallback: 'there' },
        'body:2': { source: 'suggest.category' },
        'button:0': { source: 'suggest.link' },
      },
    },
  });
  const crossSell = (options) =>
    activate('repeat_purchase', [suggestStep()], {
      brand: 'springfit',
      config: { delayDays: 0 },
      ...options,
    });
  const bought = (titles, options) => order({ store: SPRINGFIT_STORE, titles, ...options });
  /** Consent needs a known contact: an old order of theirs, of a kind that says nothing. */
  async function person(titles = ['Gift Card'], options = {}) {
    const phone = nextPhone();
    await bought(titles, { phone, daysAgo: 200, ...options });
    await consent(phone, 'opted_in', 'springfit');
    return phone;
  }
  /** number -> [suggestion, where the button leads], from what reached Meta. */
  const offered = () =>
    Object.fromEntries(
      messages().map(({ body }) => {
        const part = (type) => body.template.components.find((item) => item.type === type);
        return [
          `+${String(body.to).replace(/^\+/, '')}`,
          [part('body').parameters[1].text, part('button').parameters[0].text],
        ];
      }),
    );

  it('fits the order, whatever was bought', async () => {
    await stock();
    await crossSell();
    const cases = [
      [['Reactive Ortho Mattress'], ['pillows', 'collections/pillows']],
      [
        ['Gen X (73*42*6)', 'Silico Pillow'],
        ['mattress protectors', 'products/platinum-protector'],
      ],
      [
        ['Reactive Classic', 'Silico Pillow', 'Platinium Protector 72x66'],
        ['quilts', 'collections/quilts'],
      ],
      [['Silico Pillow'], ['quilts', 'collections/quilts']],
      [['Premium Duvet Quilt'], ['pillows', 'collections/pillows']],
      [['Silico Cushions'], ['pillows', 'collections/pillows']],
      [
        ['Slim Chill Pillow', 'Platinum Quilt'],
        ['mattress toppers', 'collections/toppers'],
      ],
      // A new mattress needs no topper.
      [
        ['ProActiv Back Mattress', 'Silico Pillow', 'Platinum Quilt', 'Platinum Protector'],
        ['cushions', 'products/silico-cushion'],
      ],
      [
        [
          'Silico Pillow',
          'Platinum Quilt',
          'Silcofill Mattress Topper',
          'Platinum Protector',
          'Silico Cushions',
        ],
        ['mattresses', 'collections/mattress'],
      ],
      [['Something new'], ['pillows', 'collections/pillows']],
    ];
    const expected = {};
    for (const [titles, offer] of cases) {
      const phone = await person();
      await bought(titles, { phone });
      expected[phone] = offer;
    }
    await tick();
    assert.deepEqual(offered(), expected);
  });

  it('leaves out what they bought earlier: online, in a shop or under warranty', async () => {
    await stock();
    await crossSell();
    const online = await person(['Silico Pillow']);
    await bought(['Silico Cushions'], { phone: online });
    const shop = await person();
    await models.Lead.collection.insertOne({
      ...phoneFields(shop),
      name: 'Asha Verma',
      brand: 'springfit',
      sale: { at: new Date(Date.now() - 90 * DAY), items: [{ name: 'Slim Chill Pillow' }] },
      receivedAt: new Date(),
    });
    await bought(['Silico Cushions'], { phone: shop });
    const covered = await person();
    const customer = await models.Customer.findOne({ phoneHash: phoneFields(covered).phoneHash }).lean();
    const warranty = (code, name, status) => ({
      code,
      customer: customer._id,
      brand: 'springfit',
      status,
      productSnapshot: { name, category: 'other' },
    });
    await models.Warranty.collection.insertMany([
      warranty('W1', 'Neck Medic Pillow', 'active'),
      warranty('W2', 'Platinum Quilt', 'cancelled'), // entered by mistake
    ]);
    await bought(['Silico Cushions'], { phone: covered });
    // These don't count as bought.
    const cancelled = await person(['Silico Pillow'], { cancelled: true });
    await bought(['Silico Cushions'], { phone: cancelled });
    const refunded = await person(['Silico Pillow'], { financial: 'refunded' });
    await bought(['Silico Cushions'], { phone: refunded });
    const elsewhere = await person();
    await order({ phone: elsewhere, titles: ['Durfi Pillow'], daysAgo: 100 });
    await bought(['Silico Cushions'], { phone: elsewhere });
    await tick();
    const suggested = Object.fromEntries(Object.entries(offered()).map(([phone, [kind]]) => [phone, kind]));
    assert.deepEqual(suggested, {
      [online]: 'quilts',
      [shop]: 'quilts',
      [covered]: 'quilts',
      [cancelled]: 'pillows',
      [refunded]: 'pillows',
      [elsewhere]: 'pillows',
    });
  });

  it('suggests only what the store sells now, and sends nothing when nothing is left', async () => {
    await stock([['Platinum Quilt', 'platinum-quilt']]);
    await stock([['Silico Pillow', 'silico-pillow']], 'draft');
    const id = await crossSell();
    const cushions = await person();
    await bought(['Silico Cushions'], { phone: cushions });
    const quilts = await person();
    const last = await bought(['Platinum Quilt'], { phone: quilts });
    await tick();
    assert.deepEqual(offered(), { [cushions]: ['quilts', 'collections/quilts'] });
    const skipped = (await sendsOf(id)).filter((item) => item.status === 'skipped');
    assert.deepEqual(
      skipped.map((item) => [String(item.order), item.skipReason]),
      [[String(last.row._id), 'nothing_to_suggest']],
    );
  });

  it('still needs consent, honours STOP, and a dry run sends nothing', async () => {
    await stock();
    const id = await crossSell({ mode: 'dry_run' });
    const agreed = await person();
    await bought(['Silico Pillow'], { phone: agreed });
    const stranger = await bought(['Silico Pillow']);
    const stopped = await person();
    await consent(stopped, 'opted_out', 'springfit');
    const after = await bought(['Silico Pillow'], { phone: stopped });
    await tick();
    assert.equal(messages().length, 0);
    const sends = await sendsOf(id);
    assert.equal(sends.length, 3);
    const outcome = (row) => {
      const item = sends.find((one) => String(one.order) === String(row._id));
      return item.skipReason ?? item.status;
    };
    assert.equal(outcome(stranger.row), 'no_consent');
    assert.equal(outcome(after.row), 'opted_out');
    assert.equal(sends.filter((item) => item.status === 'dry_run').length, 1);
  });

  it('can only be switched on for a trigger, brand and store that can suggest something', async () => {
    const checkOf = async (id) => {
      const { readiness } = (await builder.api.get(`/whatsapp/automations/${id}`)).body.data;
      const check = readiness.dryRun.checks.find((item) => item.key === 'suggestions');
      return { ready: readiness.dryRun.ready, ok: check?.ok, message: check?.message };
    };
    const id = await build('repeat_purchase', [suggestStep()], { brand: 'springfit' });
    const empty = await checkOf(id);
    assert.deepEqual([empty.ready, empty.ok], [false, false], 'no products known');
    await stock();
    const full = await checkOf(id);
    assert.deepEqual([full.ready, full.ok], [true, true]);
    assert.match(
      full.message,
      /pillows, mattress protectors, quilts, mattress toppers, cushions, mattresses/,
    );
    const update = await build('order_paid', [suggestStep()], { brand: 'springfit' });
    assert.equal((await checkOf(update)).ok, false, 'an order update never suggests anything');
    const plain = await build('repeat_purchase', [send('s1', 'pillow_offer')]);
    assert.equal((await checkOf(plain)).ok, undefined, 'only asked when the message suggests something');
    const { variableSources } = (await builder.api.get('/whatsapp/automations/meta')).body.data;
    const source = variableSources.find((item) => item.key === 'suggest.category');
    assert.deepEqual([source.triggers, source.brands], [['repeat_purchase', 'win_back'], ['springfit']]);
  });
});

describe('Order delivered: from what Shopify knows', () => {
  const connected = () =>
    models.ShopifyStoreState.create([
      { store: STORE, lastSyncedAt: new Date(Date.now() - HOUR) },
      { store: SERTA_STORE, lastSyncedAt: new Date(Date.now() - HOUR) },
    ]);
  const storeOf = (domain) => config.shopify.stores.find((store) => store.domain === domain);
  const catchUp = (domain = STORE) => sync.catchUpStore(storeOf(domain));
  const asked = () => shopifyCalls.filter((call) => call.query.includes('query Deliveries'));
  const minutesAgo = (minutes) => new Date(Date.now() - minutes * 60_000).toISOString();
  const ok = (deliveredAt = null) => ({ status: 'SUCCESS', deliveredAt });

  it('messages the buyer once, when the last parcel has arrived', async () => {
    await connected();
    const id = await activate('order_delivered', [send('s1', 'delivered_note')], { activatedDaysAgo: 1 });
    const buyer = await order({ daysAgo: 0.5, fulfillment: 'fulfilled' });
    parcels[buyer.id] = [ok(minutesAgo(50)), ok()];
    assert.equal((await catchUp()).delivered, 0);
    await tick();
    assert.equal((await runsOf(id)).length, 0, 'one parcel is still on its way');
    parcels[buyer.id] = [ok(minutesAgo(50)), ok(minutesAgo(5)), { status: 'CANCELLED', deliveredAt: null }];
    assert.equal((await catchUp()).delivered, 1);
    await tick();
    assert.deepEqual(toNumbers(), [buyer.phone]);
    const saved = await models.Order.findById(buyer.row._id).lean();
    assert.equal(saved.deliveredAt.toISOString(), parcels[buyer.id][1].deliveredAt);
    // Later catch-ups, webhooks and changes to the order never say it twice.
    const before = asked().length;
    await catchUp();
    assert.equal(asked().length, before, 'a delivered order isn’t asked about again');
    await order({ id: buyer.id, phone: buyer.phone, placedAt: buyer.placedAt, fulfillment: 'fulfilled' });
    await tick();
    assert.equal(messages().length, 1);
    assert.equal(
      (await models.Order.findById(buyer.row._id).lean()).deliveredAt.toISOString(),
      saved.deliveredAt.toISOString(),
      'an order webhook without delivery news keeps it',
    );
  });

  it('takes the news from an order webhook too', async () => {
    const id = await activate('order_delivered', [send('s1', 'delivered_note')]);
    const parcel = (shipment_status) => ({ status: 'success', shipment_status, updated_at: minutesAgo(0) });
    const buyer = await order({ fulfillment: 'fulfilled', fulfillments: [parcel('in_transit')] });
    const partly = await order({ fulfillment: 'partial', fulfillments: [parcel('delivered')] });
    await tick();
    assert.equal((await runsOf(id)).length, 0);
    await order({
      id: buyer.id,
      phone: buyer.phone,
      placedAt: buyer.placedAt,
      fulfillment: 'fulfilled',
      fulfillments: [parcel('delivered')],
    });
    await tick();
    assert.deepEqual(numbersOf(await runsOf(id)), [buyer.phoneHash]);
    assert.ok(partly);
  });

  it('reaches an order placed before watching started, but not a delivery from days ago', async () => {
    await connected();
    const recent = await order({ daysAgo: 12, fulfillment: 'fulfilled' });
    const old = await order({ daysAgo: 20, fulfillment: 'fulfilled' });
    const id = await activate('order_delivered', [send('s1', 'delivered_note')]);
    parcels[recent.id] = [ok(minutesAgo(0))];
    parcels[old.id] = [ok(new Date(Date.now() - 5 * DAY).toISOString())];
    assert.equal((await catchUp()).delivered, 2, 'both are noted');
    await tick();
    assert.deepEqual(numbersOf(await runsOf(id)), [recent.phoneHash]);
  });

  it('is an order update: it reaches people who stopped marketing, not the do-not-contact list', async () => {
    const id = await activate('order_delivered', [send('s1', 'delivered_note')]);
    const stopped = await order({ fulfillment: 'fulfilled' });
    const blocked = await order({ fulfillment: 'fulfilled' });
    const cancelled = await order({ fulfillment: 'fulfilled' });
    await consent(stopped.phone, 'opted_out');
    await consent(blocked.phone);
    await models.AudienceContact.updateOne(
      { brand: 'durfi', phoneHash: blocked.phoneHash },
      { $set: { 'suppression.active': true } },
    );
    for (const { row } of [stopped, blocked, cancelled]) await deliveries.recordDelivery(row._id, new Date());
    await order({
      id: cancelled.id,
      phone: cancelled.phone,
      placedAt: cancelled.placedAt,
      fulfillment: 'fulfilled',
      cancelled: true,
    });
    await tick();
    assert.deepEqual(toNumbers(), [stopped.phone]);
    const runs = await runsOf(id);
    assert.equal(runs.find((run) => run.phoneHash === cancelled.phoneHash).endReason, 'no_longer_applies');
  });

  it('asks only the stores switched on, about orders that can still be news', async () => {
    await connected();
    await order({ store: SERTA_STORE, fulfillment: 'fulfilled' });
    await catchUp(SERTA_STORE);
    assert.equal(asked().length, 0);
    await order({ daysAgo: 90, fulfillment: 'fulfilled' });
    await order({ fulfillment: null });
    await order({ fulfillment: 'fulfilled', cancelled: true });
    await catchUp();
    assert.equal(asked().length, 0);
    const parcel = [{ status: 'success', shipment_status: 'delivered', updated_at: minutesAgo(0) }];
    const other = await order({ store: SERTA_STORE, fulfillment: 'fulfilled', fulfillments: parcel });
    assert.equal(other.row.deliveredAt, null, 'a webhook of a store that is off is left alone');
  });

  it('a problem reading deliveries never holds up the orders', async () => {
    await connected();
    await order({ fulfillment: 'fulfilled' });
    deliveriesFail = true;
    const earlier = (await models.ShopifyStoreState.findOne({ store: STORE }).lean()).lastSyncedAt;
    await catchUp();
    const state = await models.ShopifyStoreState.findOne({ store: STORE }).lean();
    assert.ok(state.lastSyncedAt > earlier);
    assert.equal(state.lastError, null);
  });

  it('says what is missing before it can be switched on', async () => {
    config.shopify.deliveryStores = new Set();
    const id = await build('order_delivered', [send('s1', 'delivered_note')]);
    const checksOf = async () => {
      const { readiness } = (await builder.api.get(`/whatsapp/automations/${id}`)).body.data;
      return {
        ready: readiness.dryRun.ready,
        ...Object.fromEntries(readiness.dryRun.checks.map((check) => [check.key, check.ok])),
      };
    };
    const off = await checksOf();
    assert.deepEqual([off.ready, off.deliveries, off.deliveries_seen], [false, false, false]);
    const refused = await admin.api.post(`/whatsapp/automations/${id}/activate`, {
      mode: 'dry_run',
      confirm: true,
    });
    assert.notEqual(refused.status, 200);
    config.shopify.deliveryStores = new Set([STORE]);
    const silent = await checksOf();
    assert.deepEqual([silent.ready, silent.deliveries, silent.deliveries_seen], [true, true, false]);
    const buyer = await order({ fulfillment: 'fulfilled' });
    await deliveries.recordDelivery(buyer.row._id, new Date());
    assert.equal((await checksOf()).deliveries_seen, true);
  });
});

describe('Template drafts for the ConvertWay replacements', () => {
  const file = new URL('../../docs/whatsapp-template-drafts/convertway-replacements.json', import.meta.url);
  const drafts = JSON.parse(readFileSync(file, 'utf8'));
  const sites = { springfit: 'https://www.springfit.com/', durfi: 'https://www.durfi.com/' };

  it('pass Meta’s rules, are marketing with a way out, and stay on the brand’s own website', async () => {
    const { buildDefinition, validateDraft } = await import('#modules/whatsapp/template-editor.js');
    const { analyzeTemplate } = await import('#modules/whatsapp/template-compat.js');
    const { triggerInfo } = await import('#modules/whatsapp/automation/automation.triggers.js');
    const triggers = ['repeat_purchase', 'win_back', 'browse_reminder'];
    assert.equal(drafts.length, triggers.length);
    drafts.forEach(({ brand, use, mapping, draft }, index) => {
      assert.equal(use, triggerInfo(triggers[index]).label);
      assert.deepEqual(validateDraft(draft), { problems: [], warnings: [] }, draft.name);
      assert.ok(triggerInfo(triggers[index]).categories.includes(draft.category));
      assert.equal(draft.footer, 'Reply STOP to opt out');
      for (const button of draft.buttons) assert.ok(button.url.startsWith(sites[brand]), button.url);
      const definition = buildDefinition(draft);
      const { slots } = analyzeTemplate({ ...definition, status: 'APPROVED' });
      // A shopping reminder's link button leads back by itself; every other blank is mapped.
      const blanks = slots.filter((slot) => slot.kind === 'text' || triggers[index] !== 'browse_reminder');
      assert.deepEqual(
        Object.keys(mapping),
        blanks.map((slot) => slot.slot),
        `${draft.name}: every blank has a value`,
      );
    });
  });
});
