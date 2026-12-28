/**
 * Final validation before ConvertWay is replaced: the gaps the other WhatsApp tests leave.
 *   - cross-sell and win-back as one sequence, through signed Shopify webhooks: who gets what, and
 *     what a new order, a cancelled one, a STOP or a late opt-in changes on the way
 *   - brand isolation of those sequences, and chats ConvertWay still owns
 *   - more quiet leads than one sweep takes, and leads deleted while a journey waits
 *   - a campaign whose header file WhatsApp refuses
 *   - opt-out files for all five brands, as spreadsheets really deliver numbers, and what an opt-in
 *     file may never do
 * Meta and Shopify are faked (no network); every id, number, name and secret here is made up.
 */
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, describe, it, mock } from 'node:test';
import request from 'supertest';
import { API, startTestServer } from './helpers.js';

const APP_SECRET = 'test-main-app-secret';
const STORE_SECRET = 'demo-store-secret-0000000000000000';
const BRANDS = ['springfit', 'durfi', 'serta', 'simmons', 'amore'];
const NUMBER = Object.fromEntries(BRANDS.map((brand, i) => [brand, `${i + 1}220002220002`]));
const ACCOUNT = Object.fromEntries(BRANDS.map((brand, i) => [brand, `${i + 1}880008880008`]));
const TOKEN = Object.fromEntries(BRANDS.map((brand) => [brand, `${brand}-portfolio-token-000000`]));
const SHOP = Object.fromEntries(BRANDS.map((brand) => [brand, `${brand}-demo.myshopify.com`]));
const pairs = (map) => BRANDS.map((brand) => `${brand}=${map[brand]}`).join(',');
const DAY = 86_400_000;

let server;
let uploads;
let config;
let m;
let campaigns;
let automations;
let observers;
let runner;
let sync;
let library;
let consent;
let marketing;
let automationContext;
let settingsCaches;
let phoneFields;
let processInboundLeadsSoon;
let cleared;

// ---- Fake Meta ----

let graphCalls;
let metaTemplates;
let mediaAnswer;
let counter = 0;
const json = (status, value) =>
  new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
const realFetch = globalThis.fetch;

async function fakeGraph(input, init = {}) {
  const url = new URL(input);
  if (url.hostname === '127.0.0.1') return realFetch(input, init);
  if (url.hostname !== 'graph.facebook.com') throw new Error(`Unexpected host ${url.hostname}`);
  const body = typeof init.body === 'string' ? JSON.parse(init.body) : null;
  const [, , id, edge] = url.pathname.split('/');
  graphCalls.push({
    id,
    edge,
    method: init.method ?? 'GET',
    body,
    token: url.searchParams.get('access_token'),
  });
  if (edge === 'message_templates') return json(200, { data: metaTemplates[id] ?? [] });
  if (edge === 'media') {
    if (mediaAnswer) return json(mediaAnswer.status, mediaAnswer.body);
    return json(200, { id: `media-up-${++counter}` });
  }
  if (edge === 'messages') {
    if (body?.status === 'read') return json(200, { success: true });
    return json(200, { messaging_product: 'whatsapp', messages: [{ id: `wamid.rel.${++counter}` }] });
  }
  if (!edge && url.searchParams.get('fields') === 'health_status')
    return json(200, { health_status: { can_send_message: 'AVAILABLE', entities: [] }, id });
  return json(400, { error: { message: 'Unsupported request', code: 100 } });
}
/** What went to customers: [{ from, to, type, template, token }]. */
const sent = () =>
  graphCalls
    .filter((call) => call.edge === 'messages' && call.body?.status !== 'read')
    .map(({ id, body, token }) => ({
      from: id,
      to: body.to,
      type: body.type,
      template: body.template?.name,
      token,
      body,
    }));
const templatesTo = (phone) =>
  sent()
    .filter((item) => item.type === 'template' && String(item.to).replace('+', '') === phone.slice(1))
    .map((item) => item.template);

// ---- Webhooks ----

function whatsapp(value) {
  const payload = JSON.stringify({
    object: 'whatsapp_business_account',
    entry: [{ changes: [{ field: 'messages', value: { messaging_product: 'whatsapp', ...value } }] }],
  });
  return request(server.app)
    .post(`${API}/webhooks/whatsapp`)
    .set('Content-Type', 'application/json')
    .set('X-Hub-Signature-256', `sha256=${createHmac('sha256', APP_SECRET).update(payload).digest('hex')}`)
    .send(payload);
}
async function customerSends(brand, phone, message, id = `wamid.in.${++counter}`) {
  const value = {
    metadata: { phone_number_id: NUMBER[brand] },
    contacts: [{ profile: { name: 'Asha Verma' }, wa_id: phone.slice(1) }],
    messages: [{ from: phone.slice(1), id, timestamp: String(Math.floor(Date.now() / 1000)), ...message }],
  };
  assert.equal((await whatsapp(value)).status, 200);
  for (let i = 0; i < 300; i += 1) {
    await processInboundLeadsSoon();
    const item = await m.InboundLead.findOne({ externalId: id }).lean();
    if (item?.status === 'done') return value;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  return assert.fail(`message ${id} was not processed`);
}
const says = (brand, phone, text, id) =>
  customerSends(brand, phone, { type: 'text', text: { body: text } }, id);
let orderCounter = 5000;
function shopifyOrder({
  phone,
  financial = 'pending',
  fulfillment = null,
  id = ++orderCounter,
  step = 0,
  item = 'Demo Mattress',
  cancelled = false,
}) {
  const placed = new Date();
  return {
    id,
    name: `#R${id}`,
    created_at: placed.toISOString(),
    processed_at: placed.toISOString(),
    updated_at: new Date(placed.getTime() + step * 1000).toISOString(),
    cancelled_at: cancelled ? placed.toISOString() : null,
    financial_status: financial,
    fulfillment_status: fulfillment,
    current_total_price: '14999.00',
    total_price: '14999.00',
    currency: 'INR',
    customer: { first_name: 'Asha', last_name: 'Verma', phone },
    billing_address: { name: 'Asha Verma', phone, city: 'Pune', zip: '411001', address1: '1 Demo Road' },
    line_items: [{ id: id * 10, sku: 'DEMO-Q', title: item, quantity: 1, price: '14999.00' }],
  };
}
async function shopify(brand, order, { topic = 'orders/create', webhookId = `wh-rel-${++counter}` } = {}) {
  const body = JSON.stringify(order);
  const res = await request(server.app)
    .post(`${API}/webhooks/shopify`)
    .set('Content-Type', 'application/json')
    .set('X-Shopify-Shop-Domain', SHOP[brand])
    .set('X-Shopify-Topic', topic)
    .set('X-Shopify-Webhook-Id', webhookId)
    .set('X-Shopify-Hmac-Sha256', createHmac('sha256', STORE_SECRET).update(body).digest('base64'))
    .send(body);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  for (let i = 0; i < 200; i += 1) {
    const event = await m.ShopifyEvent.findOne({ webhookId }).lean();
    if (!event || ['done', 'ignored'].includes(event.status)) return webhookId;
    assert.notEqual(event.status, 'failed', JSON.stringify(event.error));
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  return assert.fail('order not applied');
}

// ---- People ----

let phones = 0;
const nextPhone = () => `+9195${String(10_000_000 + ++phones)}`;
const hashOf = (phone) => phoneFields(phone).phoneHash;
const contactOf = (brand, phone) => m.AudienceContact.findOne({ brand, phoneHash: hashOf(phone) }).lean();
const leadOf = (brand, phone) => m.Lead.findOne({ brand, phoneHash: hashOf(phone) }).lean();
const ok = (res, status = 200) => {
  assert.equal(res.status, status, JSON.stringify(res.body));
  return res.body.data;
};

let admin;
let builder;
let approver;
let launcher;

async function template(brand, name, category, text = 'Hi {{1}}, a note from us. Reply STOP to opt out.') {
  (metaTemplates[ACCOUNT[brand]] ??= []).push({
    id: String(700 + ++counter),
    name,
    language: 'en',
    category,
    status: 'APPROVED',
    components: [{ type: 'BODY', text, example: { body_text: [['Asha']] } }],
  });
  await library.syncBrandTemplates(brand);
  return String((await m.WhatsAppTemplate.findOne({ brand, name }).lean())._id);
}

async function campaignTo(brand, leads, templateId) {
  const { id } = ok(
    await builder.api.post('/whatsapp/campaigns', {
      name: `Offer ${++counter}`,
      brand,
      purpose: 'marketing',
    }),
    201,
  ).campaign;
  ok(
    await builder.api.patch(`/whatsapp/campaigns/${id}`, {
      templateId,
      selection: { leadIds: leads.map((lead) => String(lead._id)) },
    }),
  );
  ok(
    await builder.api.patch(`/whatsapp/campaigns/${id}`, {
      mappings: [{ part: 'body', key: '1', source: 'first_name', fallback: 'there' }],
    }),
  );
  return id;
}
async function launched(id, body = { acknowledgeUnknownCost: true }) {
  ok(await builder.api.post(`/whatsapp/campaigns/${id}/submit`));
  assert.equal(
    (await builder.api.post(`/whatsapp/campaigns/${id}/approval`, { decision: 'approve' })).status,
    403,
    'the person who built it can’t approve it',
  );
  const { campaign } = ok(
    await approver.api.post(`/whatsapp/campaigns/${id}/approval`, { decision: 'approve' }),
  );
  ok(
    await launcher.api.post(`/whatsapp/campaigns/${id}/launch`, {
      confirm: true,
      expectedRecipients: campaign.audience.recipients,
      ...body,
    }),
  );
}
const runCampaigns = () => campaigns.runCampaignEngineOnce({ sliceMs: 30_000 });
const runAutomations = () => automations.tick({ force: true });

const sendStep = (id, templateId) => ({
  id,
  type: 'send',
  send: { templateId, mapping: { 'body:1': { source: 'lead.first_name', fallback: 'there' } } },
});
async function automation(brand, trigger, steps, triggerConfig = {}) {
  const { id } = ok(
    await builder.api.post('/whatsapp/automations', {
      name: `${brand} ${trigger}`,
      brand,
      trigger: { type: trigger, config: triggerConfig },
      steps,
      quietHours: { enabled: false, start: '21:00', end: '09:00' },
      frequency: { cooldownHours: 0 },
    }),
    201,
  );
  ok(await builder.api.post(`/whatsapp/automations/${id}/submit`, {}));
  assert.notEqual(
    (await builder.api.post(`/whatsapp/automations/${id}/approval`, { decision: 'approve' })).status,
    200,
  );
  ok(await approver.api.post(`/whatsapp/automations/${id}/approval`, { decision: 'approve' }));
  const early = await launcher.api.post(`/whatsapp/automations/${id}/activate`, {
    mode: 'live',
    confirm: true,
  });
  assert.notEqual(early.status, 200, 'not before the switches and the ConvertWay check');
  ok(
    await admin.api.patch('/whatsapp/automations/settings', {
      brands: { [brand]: { enabled: true } },
      triggers: { [trigger]: { enabled: true } },
      convertway: { add: [{ brand, trigger, note: 'Checked ConvertWay: no such flow' }] },
    }),
  );
  ok(await launcher.api.post(`/whatsapp/automations/${id}/activate`, { mode: 'live', confirm: true }));
  observers.forgetActiveAutomations();
  return id;
}

before(async () => {
  uploads = await mkdtemp(path.join(tmpdir(), 'vfi-validation-'));
  server = await startTestServer({
    env: {
      UPLOAD_DIR: uploads,
      META_APP_SECRET: APP_SECRET,
      META_VERIFY_TOKEN: 'meta-verify-token-1234567890',
      WHATSAPP_VERIFY_TOKEN: 'whatsapp-verify-token-123456',
      WHATSAPP_ACCESS_TOKEN: 'main-system-user-token-000000',
      WHATSAPP_NUMBER_BRANDS: BRANDS.map((brand) => `${NUMBER[brand]}=${brand}`).join(','),
      WHATSAPP_WABA_ID: '9990009990009',
      WHATSAPP_BRAND_TOKENS: pairs(TOKEN),
      WHATSAPP_BRAND_APP_SECRETS: BRANDS.map((brand) => `${brand}=${brand}-app-secret-0000000000`).join(','),
      WHATSAPP_SENDING_MODES: BRANDS.map((brand) => `${brand}=independent`).join(','),
      WHATSAPP_OUTBOUND_NUMBERS: pairs(NUMBER),
      WHATSAPP_MESSAGING_ACCOUNTS: pairs(ACCOUNT),
      WHATSAPP_CAMPAIGNS_MODE: 'live',
      WHATSAPP_AUTOMATIONS_MODE: 'live',
      SHOPIFY_STORES: Object.entries(SHOP)
        .map(([brand, shop]) => `${shop}=${brand}`)
        .join(','),
      SHOPIFY_CLIENT_IDS: Object.values(SHOP)
        .map((shop) => `${shop}=democlientid000000000001`)
        .join(','),
      SHOPIFY_CLIENT_SECRETS: Object.values(SHOP)
        .map((shop) => `${shop}=${STORE_SECRET}`)
        .join(','),
    },
  });
  ({ config } = await import('#config/env.js'));
  const modules = await Promise.all([
    import('#modules/lead/lead.model.js'),
    import('#modules/lead/lead-activity.model.js'),
    import('#modules/customer/customer.model.js'),
    import('#modules/customer/order.model.js'),
    import('#modules/whatsapp/whatsapp.model.js'),
    import('#modules/whatsapp/template.model.js'),
    import('#modules/whatsapp/send-status.model.js'),
    import('#modules/whatsapp/campaign/campaign.model.js'),
    import('#modules/whatsapp/automation/automation.model.js'),
    import('#modules/audience/audience.model.js'),
    import('#modules/audience/consent.model.js'),
    import('#modules/integration/inbound-lead.model.js'),
    import('#modules/integration/shopify/shopify.models.js'),
  ]);
  m = Object.assign({}, server.models, ...modules);
  cleared = modules.flatMap((module) => Object.values(module).filter((item) => item?.modelName));
  campaigns = await import('#modules/whatsapp/campaign/campaign.engine.js');
  automations = await import('#modules/whatsapp/automation/automation.engine.js');
  observers = await import('#modules/whatsapp/automation/automation.observers.js');
  runner = await import('#modules/whatsapp/automation/automation.runner.js');
  automationContext = await import('#modules/whatsapp/automation/automation.context.js');
  sync = await import('#modules/audience/audience.sync.js');
  library = await import('#modules/whatsapp/template-library.js');
  consent = await import('#modules/audience/consent.service.js');
  marketing = await import('#modules/audience/marketing-consent.js');
  settingsCaches = [
    (await import('#modules/whatsapp/campaign/campaign.settings.js')).resetSettingsCache,
    (await import('#modules/whatsapp/automation/automation.settings.js')).resetAutomationSettingsCache,
  ];
  ({ phoneFields } = await import('#utils/contact.js'));
  ({ processInboundLeadsSoon } = await import('#modules/integration/inbound-lead.worker.js'));
  await Promise.all(cleared.map((model) => model.init()));
  observers.observerOptions.lagMs = -2_000; // read the current second at once
  mock.method(globalThis, 'fetch', fakeGraph);

  const role = (slug, permissions) =>
    m.Role.create({ slug, name: slug, description: 'Test role', scope: 'all', permissions });
  await role('val-builder', [
    'campaign.view',
    'campaign.create',
    'automation.view',
    'automation.create',
    'audience.view',
    'lead.view',
    'customer.view',
  ]);
  await role('val-approver', ['campaign.view', 'campaign.approve', 'automation.view', 'automation.approve']);
  await role('val-launcher', ['campaign.view', 'campaign.launch', 'automation.view', 'automation.activate']);
  admin = await server.signedIn({ role: 'super-admin', name: 'Admin' });
  builder = await server.signedIn({ role: 'val-builder', name: 'Bina Builder' });
  approver = await server.signedIn({ role: 'val-approver', name: 'Arjun Approver' });
  launcher = await server.signedIn({ role: 'val-launcher', name: 'Lata Launcher' });
});

beforeEach(async () => {
  graphCalls = [];
  metaTemplates = {};
  mediaAnswer = null;
  config.whatsapp.campaigns.mode = 'live';
  config.whatsapp.automations.mode = 'live';
  await Promise.all(cleared.map((model) => model.collection.deleteMany({})));
  for (const reset of settingsCaches) reset();
  observers.forgetActiveAutomations();
  automations.resetEngineClock();
  runner.resetSendSlots();
  await runAutomations(); // starts watching from now
});

after(async () => {
  await server?.stop();
  await rm(uploads, { recursive: true, force: true });
});

const wait = (id, amount, unit = 'days') => ({ id, type: 'wait', wait: { amount, unit } });
const journeysOf = (phone) =>
  m.WhatsAppAutomationRun.find({ phoneHash: hashOf(phone) })
    .sort({ _id: 1 })
    .lean();
/** Moves everyone's waiting journeys to their next moment, then runs the engine. */
async function timePasses() {
  await m.WhatsAppAutomationRun.updateMany(
    { status: 'waiting' },
    { $set: { nextAt: new Date(Date.now() - 1), dueAt: new Date(Date.now() - 1) } },
  );
  runner.resetSendSlots();
  await runAutomations();
}
/** A customer of the brand with a valid marketing opt-in (as if from the website form). */
async function optIn(brand, phone) {
  await consent.recordOptIn({
    brand,
    e164: phone,
    source: 'website_form',
    reference: `website:validation-${++counter}`,
    wordingText: 'Yes, send me offers on WhatsApp. Reply STOP to opt out.',
  });
  assert.equal((await contactOf(brand, phone)).consent.status, 'opted_in');
}

describe('Validation: cross-sell and win-back', () => {
  // As ConvertWay ran them for Springfit: a cross-sell after a mattress, a win-back after 60 days.
  const sequence = (offers) => [
    {
      id: 'c1',
      type: 'condition',
      condition: { field: 'order.items', op: 'contains', value: 'mattress' },
      yes: [sendStep('pillow', offers.pillow)],
      no: [],
    },
    wait('w1', 59),
    sendStep('winback', offers.winback),
  ];
  async function start(brand) {
    const offers = {
      pillow: await template(brand, `${brand}_pillow`, 'MARKETING'),
      winback: await template(brand, `${brand}_winback`, 'MARKETING'),
    };
    await automation(brand, 'repeat_purchase', sequence(offers), { delayDays: 1 });
  }
  async function buys(brand, phone, options = {}) {
    await shopify(brand, shopifyOrder({ phone, financial: 'paid', ...options }));
    await runAutomations();
  }

  it('sends the pillow after a mattress, and the win-back only to people who did not buy again', async () => {
    await start('durfi');
    const quiet = nextPhone();
    const again = nextPhone();
    const pillowOnly = nextPhone();
    const stopped = nextPhone();
    const never = nextPhone();
    for (const phone of [quiet, again, pillowOnly, stopped]) await optIn('durfi', phone);
    for (const phone of [quiet, again, stopped, never]) await buys('durfi', phone);
    await buys('durfi', pillowOnly, { item: 'Demo Pillow' });
    assert.deepEqual(sent(), [], 'nothing on the day of the order');

    await timePasses();
    assert.deepEqual(templatesTo(quiet), ['durfi_pillow']);
    assert.deepEqual(templatesTo(again), ['durfi_pillow']);
    assert.deepEqual(templatesTo(stopped), ['durfi_pillow']);
    assert.deepEqual(templatesTo(pillowOnly), [], 'no pillow offer for a pillow');
    assert.deepEqual(templatesTo(never), [], 'buying is not consent');

    await buys('durfi', again, { item: 'Demo Pillow' });
    await says('durfi', stopped, 'STOP');
    // The new order starts its own sequence; only the first one is moved on here.
    const first = (await journeysOf(again))[0];
    await m.WhatsAppAutomationRun.deleteMany({ phoneHash: hashOf(again), _id: { $ne: first._id } });

    await timePasses();
    assert.deepEqual(templatesTo(quiet), ['durfi_pillow', 'durfi_winback']);
    assert.deepEqual(templatesTo(pillowOnly), ['durfi_winback']);
    assert.deepEqual(templatesTo(again), ['durfi_pillow'], 'bought again: no win-back');
    assert.deepEqual(templatesTo(stopped), ['durfi_pillow'], 'nothing after STOP');
    assert.deepEqual(templatesTo(never), []);
    const ended = async (phone) => {
      const [run] = await journeysOf(phone);
      return [run.status, run.endReason];
    };
    assert.deepEqual(await ended(quiet), ['completed', 'completed']);
    assert.deepEqual(await ended(again), ['cancelled', 'no_longer_applies']);
    assert.deepEqual(await ended(stopped), ['cancelled', 'opted_out']);
    await timePasses();
    assert.equal(templatesTo(quiet).length, 2, 'finished: never again');
  });

  it('a second order that was cancelled is not "bought again"', async () => {
    const offers = { winback: await template('durfi', 'back', 'MARKETING') };
    await automation(
      'durfi',
      'repeat_purchase',
      [
        {
          id: 'c1',
          type: 'condition',
          condition: { field: 'customer.ordered_again', op: 'is', value: true },
          yes: [{ id: 'e1', type: 'end' }],
          no: [sendStep('s1', offers.winback)],
        },
      ],
      { delayDays: 60 },
    );
    const phone = nextPhone();
    await optIn('durfi', phone);
    await buys('durfi', phone);
    await shopify('durfi', shopifyOrder({ phone, cancelled: true }));
    await timePasses();
    assert.deepEqual(templatesTo(phone), ['back']);
  });

  it('a refund or cancellation ends it; an opt-in that comes while waiting counts from then on', async () => {
    await start('durfi');
    const refunded = nextPhone();
    const late = nextPhone();
    await optIn('durfi', refunded);
    const order = shopifyOrder({ phone: refunded, financial: 'paid' });
    await shopify('durfi', order);
    await buys('durfi', late);
    await timePasses();
    assert.deepEqual(templatesTo(refunded), ['durfi_pillow']);
    assert.deepEqual(templatesTo(late), [], 'no opt-in yet: this message is skipped, the journey goes on');

    await shopify(
      'durfi',
      { ...order, financial_status: 'refunded', updated_at: new Date(Date.now() + 60_000).toISOString() },
      { topic: 'orders/updated' },
    );
    await optIn('durfi', late);
    await timePasses();
    assert.deepEqual(templatesTo(refunded), ['durfi_pillow']);
    assert.deepEqual(templatesTo(late), ['durfi_winback']);
  });

  it('two brands: an order or a STOP at one changes nothing at the other', async () => {
    await start('durfi');
    await start('serta');
    const phone = nextPhone();
    await optIn('durfi', phone);
    await optIn('serta', phone);
    await buys('durfi', phone);
    await buys('serta', phone);
    await timePasses();
    assert.deepEqual(templatesTo(phone).sort(), ['durfi_pillow', 'serta_pillow']);
    await says('durfi', phone, 'STOP');
    await timePasses();
    assert.deepEqual(templatesTo(phone).sort(), ['durfi_pillow', 'serta_pillow', 'serta_winback']);
    for (const item of sent().filter((message) => message.type === 'template')) {
      const brand = item.template.split('_')[0];
      assert.deepEqual([item.from, item.token], [NUMBER[brand], TOKEN[brand]]);
    }
  });

  it('leaves out people whose chat ConvertWay still handles', async () => {
    await start('durfi');
    const phone = nextPhone();
    await optIn('durfi', phone);
    await says('durfi', phone, 'Hello');
    await m.WhatsAppConversation.updateMany(
      { phoneHash: hashOf(phone) },
      { $set: { standby: { since: new Date(), at: new Date(), source: 'standby' } } },
    );
    await buys('durfi', phone);
    await timePasses();
    assert.deepEqual(templatesTo(phone), []);
    const [skip] = await m.WhatsAppAutomationSend.find({ phoneHash: hashOf(phone) }).lean();
    assert.equal(skip?.skipReason, 'read_only_chat');
  });
});

describe('Validation: leads', () => {
  async function quietLead(brand, daysAgo, i = 0) {
    const at = new Date(Date.now() - daysAgo * DAY - i * 1000);
    const phone = nextPhone();
    return {
      name: `Quiet ${i}`,
      nameKeys: ['quiet'],
      ...phoneFields(phone),
      brand,
      source: 'meta',
      status: 'new',
      receivedAt: at,
      lastEnquiryAt: at,
      lastActivityAt: at,
    };
  }

  it('starts for every quiet lead, also when more go quiet than one sweep takes', async () => {
    const offer = await template('durfi', 'still_looking', 'MARKETING');
    const id = await automation('durfi', 'lead_inactive', [sendStep('s1', offer)], { inactiveDays: 14 });
    // Switched on three days ago; since then 450 leads went quiet.
    await m.WhatsAppAutomation.updateOne(
      { _id: id },
      { $set: { activatedAt: new Date(Date.now() - 3 * DAY) } },
    );
    observers.forgetActiveAutomations();
    const leads = [];
    for (let i = 0; i < 450; i += 1) leads.push(await quietLead('durfi', 15, i));
    await m.Lead.insertMany(leads);
    const settings = await (
      await import('#modules/whatsapp/automation/automation.settings.js')
    ).loadAutomationSettings();
    const counts = [];
    for (let i = 0; i < 4; i += 1) {
      await observers.sweepInactiveLeads({ settings });
      counts.push(await m.WhatsAppAutomationRun.countDocuments({ automation: id }));
    }
    assert.deepEqual(counts, [200, 400, 450, 450], 'at most 200 a sweep, everyone once');
  });

  it('a lead deleted while its journey waits before an If / else ends the journey', async () => {
    const offer = await template('durfi', 'reminder', 'MARKETING');
    await automation(
      'durfi',
      'lead_status_changed',
      [
        wait('w1', 1),
        {
          id: 'c1',
          type: 'condition',
          condition: { field: 'lead.status', op: 'in', value: ['contacted'] },
          yes: [sendStep('s1', offer)],
          no: [],
        },
      ],
      { toStatuses: ['contacted'] },
    );
    const phone = nextPhone();
    await says('durfi', phone, 'Hi, a mattress please');
    const lead = await leadOf('durfi', phone);
    ok(await admin.api.post(`/leads/${lead._id}/status`, { status: 'contacted', note: 'Called' }));
    await runAutomations();
    assert.equal((await journeysOf(phone))[0].status, 'waiting');
    await m.Lead.deleteOne({ _id: lead._id });
    await timePasses();
    const [run] = await journeysOf(phone);
    assert.deepEqual([run.status, run.endReason], ['cancelled', 'no_longer_applies']);
    assert.deepEqual(templatesTo(phone), []);
  });
});

describe('Validation: a campaign with a header file', () => {
  it('WhatsApp refuses the file: paused before anyone is claimed; after resuming, everyone once', async () => {
    (metaTemplates[ACCOUNT.durfi] ??= []).push({
      id: '799',
      name: 'brochure',
      language: 'en',
      category: 'MARKETING',
      status: 'APPROVED',
      components: [
        { type: 'HEADER', format: 'DOCUMENT', example: { header_handle: ['https://demo.test/sample.pdf'] } },
        { type: 'BODY', text: 'Hi {{1}}, our new brochure.', example: { body_text: [['Asha']] } },
      ],
    });
    await library.syncBrandTemplates('durfi');
    const templateId = String((await m.WhatsAppTemplate.findOne({ name: 'brochure' }).lean())._id);
    const phones = [nextPhone(), nextPhone()];
    const leads = [];
    for (const phone of phones) {
      await says('durfi', phone, 'Hi, a brochure please');
      await optIn('durfi', phone);
      leads.push(await leadOf('durfi', phone));
    }
    await sync.syncPhones(phones.map(hashOf));
    const id = await campaignTo('durfi', leads, templateId);
    assert.equal(
      (await builder.api.post(`/whatsapp/campaigns/${id}/submit`)).status,
      400,
      'not without the file',
    );
    const upload = await request(server.app)
      .post(`${API}/whatsapp/campaigns/media?brand=durfi`)
      .set('Authorization', `Bearer ${builder.accessToken}`)
      .set('Content-Type', 'application/pdf')
      .set('X-Filename', 'brochure.pdf')
      .send(Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(64, 1)]));
    const { item } = ok(upload, 201);
    ok(await builder.api.patch(`/whatsapp/campaigns/${id}`, { headerMedia: { mediaId: item.id } }));
    mediaAnswer = { status: 400, body: { error: { message: 'Bad file', code: 131053 } } };
    await launched(id);
    await runCampaigns();
    let campaign = await m.WhatsAppCampaign.findById(id).lean();
    assert.deepEqual([campaign.status, campaign.paused.reason], ['paused', 'media_problem']);
    assert.deepEqual(await m.WhatsAppCampaignRecipient.distinct('status', { campaign: id }), ['pending']);
    assert.equal(sent().filter((message) => message.type === 'template').length, 0);

    mediaAnswer = null;
    ok(await launcher.api.post(`/whatsapp/campaigns/${id}/resume`, {}));
    await runCampaigns();
    await runCampaigns();
    campaign = await m.WhatsAppCampaign.findById(id).lean();
    assert.equal(campaign.status, 'completed');
    for (const phone of phones) assert.deepEqual(templatesTo(phone), ['brochure']);
    const [header] = sent().find((message) => message.type === 'template').body.template.components;
    assert.equal(header.type, 'header');
    assert.equal(header.parameters[0].document.filename, 'brochure.pdf');
  });

  it('“Leads that match” with no filter is every lead of the brand, also after saving', async () => {
    const [agreed, never] = [nextPhone(), nextPhone()];
    for (const phone of [agreed, never]) await says('durfi', phone, 'Hello');
    await optIn('durfi', agreed);
    await sync.syncPhones([hashOf(agreed), hashOf(never)]);
    const { AudienceContact } = await import('#modules/audience/audience.model.js');
    const leads = await AudienceContact.countDocuments({ brand: 'durfi', lead: { $ne: null } });
    const templateId = await template('durfi', 'everyone', 'MARKETING');
    const id = await campaignTo('durfi', [], templateId);
    ok(await builder.api.patch(`/whatsapp/campaigns/${id}`, { selection: { leadFilters: {} } }));
    const saved = await m.WhatsAppCampaign.findById(id).lean();
    assert.deepEqual(saved.audience.selection.leadFilters, {});
    const { summary } = ok(await builder.api.post(`/whatsapp/campaigns/${id}/audience/preview`));
    assert.equal(summary.total, leads);
    assert.ok(summary.excluded.no_consent >= 1, 'still only people who agreed');
    assert.ok(summary.eligible >= 1 && summary.eligible < leads);
  });
});

describe('Validation: order confirmations on WhatsApp', () => {
  // The text of the approved utility template each brand has.
  const TEXT =
    'Hi {{1}},\nYour order {{2}} at {{3}} has been placed successfully.\nOrder Items: {{4}}\nThank you for shopping with us.';
  async function confirmations(brand) {
    const templateId = await template(brand, `order_placed_${brand}`, 'UTILITY', TEXT);
    const mapping = {
      'body:1': { source: 'lead.first_name', fallback: 'there' },
      'body:2': { source: 'order.number' },
      'body:3': { source: 'brand.name' },
      'body:4': { source: 'order.items', fallback: 'see your order email' },
    };
    return automation(brand, 'order_created', [{ id: 's1', type: 'send', send: { templateId, mapping } }]);
  }
  const messages = () =>
    sent()
      .filter((item) => item.type === 'template')
      .map((item) => ({
        from: item.from,
        to: `+${String(item.to).replace(/\D/g, '')}`,
        values: item.body.template.components
          .find((part) => part.type === 'body')
          .parameters.map((p) => p.text),
      }));

  it('all five brands: name, order number, brand and items, to the buyer, from the brand, once', async () => {
    const label = {
      springfit: 'Springfit',
      durfi: 'Durfi',
      serta: 'Serta',
      simmons: 'Simmons Beautyrest',
      amore: 'Amore',
    };
    const expected = [];
    for (const brand of BRANDS) {
      await confirmations(brand);
      const phone = nextPhone();
      const order = shopifyOrder({ phone, item: `${brand} mattress` });
      order.line_items.push({ id: 7, title: 'Demo Pillow', quantity: 2, price: '900.00' });
      await shopify(brand, order);
      await shopify(brand, order); // delivered twice by Shopify
      await shopify(
        brand,
        { ...order, updated_at: new Date(Date.now() + 5_000).toISOString(), financial_status: 'paid' },
        { topic: 'orders/updated' },
      );
      expected.push({
        from: NUMBER[brand],
        to: phone,
        values: ['Asha', order.name, label[brand], `${brand} mattress, Demo Pillow x2`],
      });
    }
    await Promise.all([runAutomations(), runAutomations()]);
    await runAutomations();
    assert.deepEqual(
      messages().sort((a, b) => a.from.localeCompare(b.from)),
      expected.sort((a, b) => a.from.localeCompare(b.from)),
    );
  });

  it('goes to the number on the order, not to somebody who once had it as a second number', async () => {
    await confirmations('durfi');
    const [asha, ravi] = [nextPhone(), nextPhone()];
    // Asha orders for Ravi: his number is on the delivery address, so it is her second number.
    const gift = shopifyOrder({ phone: asha });
    gift.shipping_address = {
      name: 'Ravi Rao',
      phone: ravi,
      city: 'Pune',
      zip: '411001',
      address1: '2 Demo Road',
    };
    await shopify('durfi', gift);
    await runAutomations();
    // Later Ravi orders for himself.
    const own = shopifyOrder({ phone: ravi });
    own.customer = { first_name: 'Ravi', last_name: 'Rao', phone: ravi };
    own.billing_address.name = 'Ravi Rao';
    await shopify('durfi', own);
    await runAutomations();
    assert.deepEqual(
      messages().map(({ to, values }) => [to, values[0], values[1]]),
      [
        [asha, 'Asha', gift.name],
        [ravi, 'there', own.name], // his own number, and not greeted as Asha
      ],
    );
  });

  it('only the buyer’s number, and only while it is on the order’s customer', async () => {
    const { orderPhone } = await import('#modules/customer/order-phone.js');
    const customer = { phoneHash: 'a', phoneEnc: 'A', altPhoneHash: 'b', altPhoneEnc: 'B' };
    const buyer = (phoneHash, rest) => ({ buyer: { phoneHash, named: true, issue: null, ...rest } });
    assert.equal(orderPhone(buyer('a'), customer).phoneEnc, 'A');
    assert.equal(orderPhone(buyer('b'), customer).phoneEnc, 'B');
    assert.equal(orderPhone(buyer('b', { named: false }), customer).named, false);
    assert.deepEqual(orderPhone(buyer('z'), customer), { issue: 'buyer_not_on_customer' });
    assert.deepEqual(orderPhone(buyer('a'), null), { issue: 'buyer_not_on_customer' });
    assert.deepEqual(orderPhone(buyer(null, { issue: 'no_buyer_phone' }), customer), {
      issue: 'no_buyer_phone',
    });
    // Saved before the buyer was kept: nobody is guessed.
    assert.deepEqual(orderPhone({}, customer), { issue: 'buyer_unclear' });
  });

  it('a buyer without a name gets the fallback; without a phone number nothing is sent', async () => {
    await confirmations('durfi');
    const phone = nextPhone();
    const nameless = shopifyOrder({ phone });
    nameless.customer = { phone };
    delete nameless.billing_address.name;
    await shopify('durfi', nameless);
    const silent = shopifyOrder({ phone: null });
    await shopify('durfi', silent);
    await runAutomations();
    assert.deepEqual(
      messages().map(({ to, values }) => [to, values[0]]),
      [[phone, 'there']],
    );
  });

  // Asha buys, Ravi receives. Ravi must never get Asha's order, nor Asha be greeted as Ravi.
  const deliveredTo = (phone, name = 'Ravi Rao') => ({
    name,
    phone,
    city: 'Pune',
    zip: '411001',
    address1: '2 Demo Road',
  });
  const billedTo = (phone, name = 'Asha Verma') => ({
    name,
    phone,
    city: 'Mumbai',
    zip: '400001',
    address1: '1 Demo Road',
  });
  const asha = (phone = null) => ({ first_name: 'Asha', last_name: 'Verma', phone });
  /** Places the order and runs the confirmation: { to: [[number, name]], skips: [reason] }. */
  async function confirm(change, { brand = 'durfi', times = 1 } = {}) {
    const order = { ...shopifyOrder({ phone: null }), phone: null, ...change };
    for (let i = 0; i < times; i += 1) await shopify(brand, order);
    await Promise.all([runAutomations(), runAutomations()]);
    await runAutomations();
    const saved = await m.Order.findOne({ number: order.name }).lean();
    const sends = await m.WhatsAppAutomationSend.find({ order: saved._id }).lean();
    return {
      order,
      to: messages()
        .filter(({ values }) => values[1] === order.name)
        .map(({ to, values }) => [to, values[0]]),
      skips: sends.filter((send) => send.status === 'skipped').map((send) => send.skipReason),
    };
  }

  describe('a gift: the buyer’s number and name, or nothing', () => {
    it('1. the buyer’s number is only on the order, the receiver’s on the delivery address', async () => {
      await confirmations('durfi');
      const [buyer, receiver] = [nextPhone(), nextPhone()];
      const { to, skips } = await confirm({
        phone: buyer,
        customer: asha(),
        billing_address: billedTo(null),
        shipping_address: deliveredTo(receiver),
      });
      assert.deepEqual([to, skips], [[[buyer, 'Asha']], []]);
      // The journey belongs to the buyer too (a STOP ends it by this number).
      assert.equal((await journeysOf(buyer)).length, 1);
      assert.equal((await journeysOf(receiver)).length, 0);
    });

    it('2. no billing address, the buyer’s number is only on the Shopify customer', async () => {
      await confirmations('durfi');
      const [buyer, receiver] = [nextPhone(), nextPhone()];
      const { to, skips } = await confirm({
        customer: { ...asha(buyer), default_address: { phone: receiver } },
        billing_address: null,
        shipping_address: deliveredTo(receiver),
      });
      assert.deepEqual([to, skips], [[[buyer, 'there']], []]); // the CRM customer is called Ravi
    });

    it('3. only the receiver has a phone number', async () => {
      await confirmations('durfi');
      const receiver = nextPhone();
      const { to, skips } = await confirm({
        customer: { ...asha(), default_address: { phone: receiver } },
        billing_address: billedTo(null),
        shipping_address: deliveredTo(receiver),
      });
      assert.deepEqual([to, skips], [[], ['no_buyer_phone']]);
    });

    it('4. the buyer is abroad, the receiver in India', async () => {
      await confirmations('durfi');
      const { to, skips } = await confirm({
        customer: asha(),
        billing_address: billedTo('+447400123456'),
        shipping_address: deliveredTo(nextPhone()),
      });
      assert.deepEqual([to, skips], [[['+447400123456', 'Asha']], []]);
    });

    it('5. the buyer’s number is not a valid number', async () => {
      await confirmations('durfi');
      const { to, skips } = await confirm({
        phone: '12345',
        customer: asha('12345'),
        billing_address: billedTo('12345'),
        shipping_address: deliveredTo(nextPhone()),
      });
      assert.deepEqual([to, skips], [[], ['no_buyer_phone']]);
    });

    it('6. the buyer is new, the receiver a customer with a second number already', async () => {
      const [receiver, second, buyer] = [nextPhone(), nextPhone(), nextPhone()];
      await shopify('durfi', {
        ...shopifyOrder({ phone: receiver }),
        customer: { first_name: 'Ravi', last_name: 'Rao', phone: receiver },
        billing_address: billedTo(receiver, 'Ravi Rao'),
        shipping_address: deliveredTo(second, 'Meera Rao'),
      });
      await confirmations('durfi');
      const { to, skips } = await confirm({
        phone: buyer,
        customer: asha(buyer),
        billing_address: billedTo(buyer),
        shipping_address: deliveredTo(receiver),
      });
      assert.deepEqual([to, skips], [[], ['buyer_not_on_customer']]);
    });

    it('the receiver’s number typed everywhere, or the names disagree: skipped as unclear', async () => {
      await confirmations('durfi');
      const [one, two, three] = [nextPhone(), nextPhone(), nextPhone()];
      const everywhere = await confirm({
        phone: one,
        customer: asha(one),
        billing_address: billedTo(one),
        shipping_address: deliveredTo(one),
      });
      const otherPayer = await confirm({
        customer: asha(),
        billing_address: billedTo(two, 'Ravi Rao'),
        shipping_address: deliveredTo(two),
      });
      const nobodyNamed = await confirm({
        customer: null,
        billing_address: billedTo(three, 'Ravi Rao'),
        shipping_address: deliveredTo(three),
      });
      for (const { to, skips } of [everywhere, otherPayer, nobodyNamed])
        assert.deepEqual([to, skips], [[], ['buyer_unclear']]);
    });

    it('a guest’s name that Shopify took from the delivery address is not used', async () => {
      await confirmations('durfi');
      const buyer = nextPhone();
      const { to } = await confirm({
        phone: buyer,
        customer: { first_name: 'Ravi', last_name: 'Rao' },
        billing_address: billedTo(null, 'Ravi Rao'),
        shipping_address: deliveredTo(nextPhone()),
      });
      assert.deepEqual(to, [[buyer, 'there']]);
    });

    it('the same through the catch-up, which reads fewer fields', async () => {
      const { fromGraphql } = await import('#modules/integration/shopify/shopify.mapper.js');
      const [buyer, receiver] = [nextPhone(), nextPhone()];
      const node = (change) => ({
        legacyResourceId: '1',
        name: '#G1',
        customer: { displayName: 'Asha Verma' },
        billingAddress: { name: 'Asha Verma', phone: null },
        shippingAddress: { name: 'Ravi Rao', phone: receiver },
        ...change,
      });
      const of = (change) => fromGraphql(node(change)).buyer;
      assert.deepEqual(of({ phone: buyer }), { phone: buyer, name: 'Asha Verma', issue: null });
      assert.deepEqual(of({}), { phone: null, name: '', issue: 'no_buyer_phone' });
      assert.deepEqual(of({ phone: receiver }), { phone: null, name: '', issue: 'buyer_unclear' });
      // Shopify shows a nameless customer's email or number as the name.
      assert.equal(of({ phone: receiver, customer: { displayName: 'asha@example.com' } }).phone, null);
    });
  });

  it('a normal order and a guest checkout: billing and delivery are the buyer’s', async () => {
    await confirmations('durfi');
    const [member, guest] = [nextPhone(), nextPhone()];
    const normal = await confirm({
      phone: member,
      customer: asha(member),
      billing_address: billedTo(member),
      shipping_address: deliveredTo(member, 'Asha Verma'),
    });
    // A guest: no phone on the Shopify customer or the order, only what was typed as the address.
    const asGuest = await confirm({
      customer: asha(),
      billing_address: billedTo(guest),
      shipping_address: deliveredTo(guest, 'Asha'),
    });
    assert.deepEqual([normal.to, normal.skips], [[[member, 'Asha']], []]);
    assert.deepEqual([asGuest.to, asGuest.skips], [[[guest, 'Asha']], []]);
  });

  it('several numbers of the buyer: one message, to the number given for the order', async () => {
    await confirmations('durfi');
    const [forOrder, billing, delivery] = [nextPhone(), nextPhone(), nextPhone()];
    const known = await confirm({
      phone: forOrder,
      customer: asha(billing),
      billing_address: billedTo(billing),
      shipping_address: deliveredTo(forOrder, 'Asha Verma'),
    });
    assert.deepEqual([known.to, known.skips], [[[forOrder, 'Asha']], []]);
    // Three numbers: the customer keeps two, so the buyer's may not be there. Never another instead.
    const three = await confirm({
      phone: nextPhone(),
      customer: asha(),
      billing_address: billedTo(nextPhone()),
      shipping_address: deliveredTo(delivery),
    });
    assert.deepEqual([three.to, three.skips], [[], ['buyer_not_on_customer']]);
  });

  it('the same Shopify event again and again: one message, or one recorded skip', async () => {
    await confirmations('durfi');
    const [buyer, receiver] = [nextPhone(), nextPhone()];
    const gift = await confirm(
      {
        phone: buyer,
        customer: asha(buyer),
        billing_address: billedTo(buyer),
        shipping_address: deliveredTo(receiver),
      },
      { times: 3 },
    );
    assert.deepEqual([gift.to, gift.skips], [[[buyer, 'Asha']], []]);
    const unclear = await confirm(
      {
        customer: asha(),
        billing_address: billedTo(null),
        shipping_address: deliveredTo(nextPhone()),
      },
      { times: 3 },
    );
    assert.deepEqual([unclear.to, unclear.skips], [[], ['no_buyer_phone']]);
    // A later version of both orders (paid, and now with a number) starts nothing new.
    for (const { order } of [gift, unclear]) {
      const later = { ...order, financial_status: 'paid', phone: nextPhone() };
      later.updated_at = new Date(Date.now() + 5_000).toISOString();
      await shopify('durfi', later, { topic: 'orders/updated' });
    }
    await runAutomations();
    await runAutomations();
    assert.equal(messages().length, 1);
  });

  it('Durfi’s confirmation as a dry run: right person, right details, once, and nothing to WhatsApp', async () => {
    config.whatsapp.automations.mode = 'dry_run';
    const { decryptField } = await import('#utils/field-encryption.js');
    const templateId = await template('durfi', 'sms_app_order_create_updated_28338', 'UTILITY', TEXT);
    const mapping = {
      'body:1': { source: 'lead.first_name', fallback: 'there' },
      'body:2': { source: 'order.number' },
      'body:3': { source: 'brand.name' },
      'body:4': { source: 'order.items', fallback: 'see your order email' },
    };
    const { id } = ok(
      await builder.api.post('/whatsapp/automations', {
        name: 'Durfi: order confirmation',
        brand: 'durfi',
        trigger: { type: 'order_created', config: {} },
        steps: [{ id: 's1', type: 'send', send: { templateId, mapping } }],
        quietHours: { enabled: false, start: '21:00', end: '09:00' },
        frequency: { cooldownHours: 0 },
      }),
      201,
    );
    ok(await builder.api.post(`/whatsapp/automations/${id}/submit`, {}));
    ok(await approver.api.post(`/whatsapp/automations/${id}/approval`, { decision: 'approve' }));
    ok(
      await admin.api.patch('/whatsapp/automations/settings', {
        brands: { durfi: { enabled: true } },
        triggers: { order_created: { enabled: true } },
      }),
    );
    ok(await launcher.api.post(`/whatsapp/automations/${id}/activate`, { mode: 'dry_run', confirm: true }));
    observers.forgetActiveAutomations();

    const [normal, guest, buyer, receiver, only] = Array.from({ length: 5 }, nextPhone);
    const line = (n, title, quantity) => ({ id: n, title, quantity, price: '900.00' });
    const cases = [
      {
        change: { phone: normal, customer: asha(normal), billing_address: billedTo(normal) },
        items: [line(1, 'Durfi Ortho Queen', 1), line(2, 'Memory Foam Pillow', 2)],
        expected: [normal, 'Asha', 'Durfi Ortho Queen, Memory Foam Pillow x2'],
      },
      {
        change: {
          customer: asha(),
          billing_address: billedTo(guest),
          shipping_address: deliveredTo(guest, 'Asha Verma'),
        },
        items: [line(3, 'Durfi Hybrid King', 1)],
        expected: [guest, 'Asha', 'Durfi Hybrid King'],
      },
      {
        change: {
          phone: buyer,
          customer: asha(buyer),
          billing_address: billedTo(buyer),
          shipping_address: deliveredTo(receiver),
        },
        items: [line(4, 'Durfi Cloud Single', 1)],
        expected: [buyer, 'Asha', 'Durfi Cloud Single'],
      },
      {
        change: { customer: asha(), billing_address: billedTo(null), shipping_address: deliveredTo(only) },
        items: [line(5, 'Durfi Ortho Queen', 1)],
        skipped: 'no_buyer_phone',
      },
    ];
    for (const item of cases) {
      item.order = {
        ...shopifyOrder({ phone: null }),
        phone: null,
        ...item.change,
        line_items: item.items,
      };
      const paid = {
        ...item.order,
        financial_status: 'paid',
        updated_at: new Date(Date.now() + 5_000).toISOString(),
      };
      for (let i = 0; i < 3; i += 1) await shopify('durfi', item.order);
      await shopify('durfi', paid, { topic: 'orders/updated' });
    }
    await Promise.all([runAutomations(), runAutomations(), runAutomations()]);
    await runAutomations();

    for (const { order, expected, skipped } of cases) {
      const saved = await m.Order.findOne({ number: order.name }).lean();
      const sends = await m.WhatsAppAutomationSend.find({ order: saved._id }).lean();
      assert.equal(sends.length, 1, 'one message per order');
      assert.equal(await m.WhatsAppAutomationRun.countDocuments({ order: saved._id }), 1);
      const [send] = sends;
      if (skipped) {
        assert.deepEqual([send.status, send.skipReason, send.previewEnc], ['skipped', skipped, null]);
        continue;
      }
      const [phone, name, bought] = expected;
      assert.deepEqual([send.status, send.phoneHash], ['dry_run', hashOf(phone)]);
      const text = decryptField(send.previewEnc);
      for (const part of [
        `Hi ${name},`,
        `Your order ${order.name} at Durfi has been placed successfully.`,
        `Order Items: ${bought}`,
      ])
        assert.ok(text.includes(part), text);
      assert.doesNotMatch(text, /\{\{|undefined|null/);
    }
    assert.equal(sent().length, 0, 'nothing went to WhatsApp');
  });

  it('the order keeps no number or name of the buyer, only a keyed hash', async () => {
    const buyer = nextPhone();
    const { order } = await confirm({
      phone: buyer,
      customer: asha(buyer),
      billing_address: billedTo(buyer),
    });
    const saved = await m.Order.findOne({ number: order.name }).lean();
    assert.deepEqual(saved.buyer, { phoneHash: hashOf(buyer), named: true, issue: null });
    assert.doesNotMatch(JSON.stringify(saved), new RegExp(`${buyer.slice(3)}|Asha`));
  });
});

describe('Validation: moving opt-outs and opt-ins over, all five brands', () => {
  const BASE = '/whatsapp/audience/consent/imports';
  async function upload(who, kind, brand, rows) {
    const { import: file } = ok(
      await who.api.post(BASE, {
        kind,
        brand,
        origin: 'convertway',
        fileName: `${brand}-${kind}.csv`,
        totalRows: rows.length,
      }),
      201,
    );
    const { rows: checked } = ok(
      await who.api.post(`${BASE}/${file.id}/rows`, {
        rows: rows.map((row, i) => ({ rowNumber: i + 2, ...row })),
      }),
    );
    return { id: file.id, checked };
  }
  const digits = (phone) => phone.slice(1);

  it('opt-out files: every way a sheet writes a number, only the file’s brand, nothing marketing after', async () => {
    const shared = nextPhone(); // a customer of all five brands
    const people = {};
    for (const brand of BRANDS) await optIn(brand, shared);
    for (const [i, brand] of BRANDS.entries()) {
      const plain = nextPhone();
      const list = {
        plus: nextPhone(),
        code: nextPhone(),
        local: nextPhone(),
        zero: nextPhone(),
        text: nextPhone(),
        spaced: nextPhone(),
      };
      people[brand] = [plain, ...Object.values(list)];
      const { id, checked } = await upload(admin, 'opt_out', brand, [
        { phone: digits(plain), at: '2026-11-02 10:15:30' },
        { phone: list.plus, at: '02/11/2026' },
        { phone: digits(list.code), at: '46327.5' },
        { phone: list.local.slice(3) },
        { phone: `0${list.zero.slice(3)}` },
        { phone: `'${digits(list.text)}`, note: 'Replied STOP' },
        { phone: `+91 ${list.spaced.slice(3, 8)}-${list.spaced.slice(8)}` },
        { phone: digits(plain) }, // twice in the file
        { phone: '9.1952E+11' }, // digits lost by a spreadsheet: refused, never guessed
        { phone: '' },
        // Only the first brand's file has the customer of all five.
        ...(i === 0 ? [{ phone: digits(shared) }] : []),
      ]);
      assert.deepEqual(
        checked.map((row) => row.status),
        [...Array(7).fill('valid'), 'duplicate', 'invalid', 'invalid', ...(i === 0 ? ['valid'] : [])],
        brand,
      );
      const { import: done } = ok(await admin.api.post(`${BASE}/${id}/submit`));
      assert.deepEqual([done.status, done.counts.applied], ['completed', i === 0 ? 8 : 7], brand);
    }
    for (const brand of BRANDS) {
      for (const phone of people[brand]) {
        const phoneHash = hashOf(phone);
        assert.equal((await contactOf(brand, phone)).consent.status, 'opted_out', brand);
        assert.equal(
          await automationContext.eligibility({ brand, phoneHash, category: 'MARKETING' }),
          'opted_out',
        );
        assert.equal(await automationContext.eligibility({ brand, phoneHash, category: 'UTILITY' }), null);
        for (const other of BRANDS.filter((item) => item !== brand))
          assert.equal(await contactOf(other, phone), null, 'never written to another brand');
      }
      assert.equal(
        (await marketing.checkMarketingConsent({ brand, phoneHash: hashOf(shared) })).allowed,
        brand !== BRANDS[0],
        'opted out of one brand only',
      );
    }
    assert.equal(await m.Lead.countDocuments({}), 0, 'no leads made');

    // The same file again changes nothing, and no opt-in file brings anyone back.
    const again = await upload(admin, 'opt_out', 'serta', [{ phone: people.serta[0] }]);
    const { import: second } = ok(await admin.api.post(`${BASE}/${again.id}/submit`));
    assert.deepEqual([second.counts.applied, second.counts.unchanged], [0, 1]);
    const back = await upload(admin, 'opt_in', 'serta', [
      {
        phone: people.serta[0],
        at: new Date(Date.now() - 5 * DAY).toISOString().slice(0, 10),
        method: 'checkout_checkbox',
        wording: 'Yes, send me Serta offers on WhatsApp. Reply STOP to opt out.',
        preTicked: 'no',
      },
    ]);
    assert.equal(back.checked[0].status, 'blocked');
  });

  it('opt-in files: no evidence or another brand’s words are refused, the uploader can’t approve, a STOP wins', async () => {
    const second = await server.signedIn({ role: 'super-admin', name: 'Second Admin' });
    const recent = new Date(Date.now() - 5 * DAY).toISOString().slice(0, 10);
    const label = {
      springfit: 'Springfit',
      durfi: 'Durfi',
      serta: 'Serta',
      simmons: 'Simmons',
      amore: 'Amore',
    };
    for (const [i, brand] of BRANDS.entries()) {
      const good = nextPhone();
      const stops = nextPhone();
      const other = label[BRANDS[(i + 1) % BRANDS.length]];
      const row = (phone, extra = {}) => ({
        phone,
        at: recent,
        method: 'checkout_checkbox',
        wording: `Yes, send me ${label[brand]} offers on WhatsApp. Reply STOP to opt out.`,
        preTicked: 'no',
        ...extra,
      });
      const { id, checked } = await upload(admin, 'opt_in', brand, [
        row(good),
        row(stops),
        { phone: nextPhone() }, // a bare list of numbers, as ConvertWay has them
        row(nextPhone(), { wording: `Yes, send me ${other} offers on WhatsApp.` }),
        row(nextPhone(), { preTicked: 'yes' }),
      ]);
      assert.deepEqual(
        checked.map((item) => item.status),
        ['valid', 'valid', 'invalid', 'invalid', 'invalid'],
        brand,
      );
      ok(await admin.api.post(`${BASE}/${id}/submit`));
      assert.equal(await contactOf(brand, good), null, 'nothing before approval');
      assert.equal((await admin.api.post(`${BASE}/${id}/approve`, {})).status, 403, 'not their own file');
      await says(brand, stops, 'STOP');
      ok(await second.api.post(`${BASE}/${id}/approve`, {}));
      assert.equal((await contactOf(brand, good)).consent.status, 'opted_in');
      assert.equal((await contactOf(brand, stops)).consent.status, 'opted_out');
    }
    assert.deepEqual(sent(), [], 'an import never writes to anyone');
  });
});
