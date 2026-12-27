/**
 * The WhatsApp modules together, the way customers go through them: a Shopify order, a chat, a
 * consent request answered "Yes", a campaign, an automation that waits, a STOP, and what must not
 * arrive afterwards. Shopify and WhatsApp calls come in as signed webhooks; people act through the
 * API. Also: campaigns, automations and staff templates give the same consent answer, and with
 * everything switched off (as released) leads, chats, orders and replies go on and nothing is sent.
 * Meta is faked (no network); every id, number, name and secret here is made up.
 */
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { after, before, beforeEach, describe, it, mock } from 'node:test';
import request from 'supertest';
import { API, startTestServer } from './helpers.js';

const APP_SECRET = 'test-main-app-secret';
const STORE_SECRET = 'demo-store-secret-0000000000000000';
const BRANDS = ['springfit', 'durfi', 'serta', 'simmons', 'amore'];
const NUMBER = Object.fromEntries(BRANDS.map((brand, i) => [brand, `${i + 1}220002220002`]));
const ACCOUNT = Object.fromEntries(BRANDS.map((brand, i) => [brand, `${i + 1}880008880008`]));
const TOKEN = Object.fromEntries(BRANDS.map((brand) => [brand, `${brand}-portfolio-token-000000`]));
const SHOP = { durfi: 'durfi-demo.myshopify.com', serta: 'serta-demo.myshopify.com' };
const pairs = (map) => BRANDS.map((brand) => `${brand}=${map[brand]}`).join(',');
const DAY = 86_400_000;

let server;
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
let campaignAudience;
let automationContext;
let prompts;
let settingsCaches;
let phoneFields;
let processInboundLeadsSoon;
let cleared;

// ---- Fake Meta ----

let graphCalls;
let metaTemplates;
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
const taps = (brand, phone, buttonId) =>
  customerSends(brand, phone, {
    type: 'interactive',
    interactive: { type: 'button_reply', button_reply: { id: buttonId, title: 'Yes' } },
  });

let orderCounter = 5000;
function shopifyOrder({ phone, financial = 'pending', fulfillment = null, id = ++orderCounter, step = 0 }) {
  const placed = new Date();
  return {
    id,
    name: `#R${id}`,
    created_at: placed.toISOString(),
    processed_at: placed.toISOString(),
    updated_at: new Date(placed.getTime() + step * 1000).toISOString(),
    cancelled_at: null,
    financial_status: financial,
    fulfillment_status: fulfillment,
    current_total_price: '14999.00',
    total_price: '14999.00',
    currency: 'INR',
    customer: { first_name: 'Asha', last_name: 'Verma', phone },
    billing_address: { name: 'Asha Verma', phone, city: 'Pune', zip: '411001', address1: '1 Demo Road' },
    line_items: [{ id: id * 10, sku: 'DEMO-Q', title: 'Demo Mattress', quantity: 1, price: '14999.00' }],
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
let staff;

/** The person writes, staff ask, they tap "Yes": the only way a chat opts anyone in. */
async function optInByChat(brand, phone, label) {
  if (!(await m.AudienceConsentWording.exists({ brand, channel: 'whatsapp_button', status: 'active' }))) {
    ok(
      await admin.api.post('/whatsapp/audience/consent/wordings', {
        brand,
        channel: 'whatsapp_button',
        yesLabel: 'Yes, send offers',
        noLabel: 'No thanks',
        text: `Would you like ${label} offers and news on WhatsApp? You can reply STOP at any time to opt out.`,
      }),
      201,
    );
  }
  await says(brand, phone, 'Hi, what is the price of the queen size?');
  const lead = await leadOf(brand, phone);
  await sync.syncPhones([lead.phoneHash]);
  const before = graphCalls.length;
  ok(await admin.api.post(`/whatsapp/leads/${lead._id}/consent`, {}), 201);
  const ask = graphCalls.slice(before).find((call) => call.body?.type === 'interactive');
  assert.equal(ask.id, NUMBER[brand]);
  await taps(brand, phone, ask.body.interactive.action.buttons[0].reply.id);
  const contact = await contactOf(brand, phone);
  assert.equal(contact.consent.status, 'opted_in');
  assert.equal(contact.consent.source, 'whatsapp_button');
  return lead;
}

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
  server = await startTestServer({
    env: {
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
  campaignAudience = await import('#modules/audience/campaign-audience.service.js');
  prompts = await import('#modules/audience/consent-prompt.service.js');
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
  await role('rel-builder', [
    'campaign.view',
    'campaign.create',
    'automation.view',
    'automation.create',
    'audience.view',
    'lead.view',
    'customer.view',
  ]);
  await role('rel-approver', ['campaign.view', 'campaign.approve', 'automation.view', 'automation.approve']);
  await role('rel-launcher', ['campaign.view', 'campaign.launch', 'automation.view', 'automation.activate']);
  admin = await server.signedIn({ role: 'super-admin', name: 'Admin' });
  builder = await server.signedIn({ role: 'rel-builder', name: 'Bina Builder' });
  approver = await server.signedIn({ role: 'rel-approver', name: 'Arjun Approver' });
  launcher = await server.signedIn({ role: 'rel-launcher', name: 'Lata Launcher' });
  staff = await server.signedIn({ role: 'sales-exec', name: 'Sam Sales' });
});

beforeEach(async () => {
  graphCalls = [];
  metaTemplates = {};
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
});

describe('WhatsApp release: one customer, every module', () => {
  it('order, opt-in, campaign, waiting automation, STOP: nothing marketing afterwards, the rest goes on', async () => {
    const phone = nextPhone();
    const offer = await template('durfi', 'new_offer', 'MARKETING');
    const update = await template('durfi', 'order_note', 'UTILITY');
    await automation('durfi', 'order_created', [sendStep('s1', update)]);
    await automation(
      'durfi',
      'lead_status_changed',
      [{ id: 'w1', type: 'wait', wait: { amount: 2, unit: 'days' } }, sendStep('s1', offer)],
      { toStatuses: ['contacted'] },
    );

    // The order comes in; Shopify delivers it again, and once more under another webhook id.
    const order = shopifyOrder({ phone });
    const webhookId = await shopify('durfi', order);
    await runAutomations();
    await shopify('durfi', order, { webhookId });
    await shopify('durfi', { ...order }, { topic: 'orders/updated' });
    await runAutomations();
    assert.deepEqual(templatesTo(phone), ['order_note'], 'confirmed once');
    assert.equal(await m.Order.countDocuments({ shopifyId: String(order.id) }), 1);

    // Buying and chatting are not consent: a campaign leaves them out.
    await says('durfi', phone, 'Hello, when does it arrive?');
    const lead = await leadOf('durfi', phone);
    await sync.syncPhones([lead.phoneHash]);
    const tooEarly = await campaignTo('durfi', [lead], offer);
    const preview = ok(await builder.api.post(`/whatsapp/campaigns/${tooEarly}/audience/preview`));
    assert.equal(preview.summary.eligible, 0);
    assert.equal(preview.summary.excluded.no_consent, 1);

    // They tap "Yes": now the campaign reaches them, once, from Durfi's own number and token.
    await optInByChat('durfi', phone, 'Durfi');
    await launched(await campaignTo('durfi', [lead], offer));
    await runCampaigns();
    await runCampaigns();
    assert.deepEqual(templatesTo(phone), ['order_note', 'new_offer']);
    assert.ok(
      sent().every((item) => item.from === NUMBER.durfi && item.token === TOKEN.durfi),
      'only Durfi’s own number and account',
    );

    // Interested: the automation will write in two days. Before that they say STOP.
    ok(await admin.api.post(`/leads/${lead._id}/status`, { status: 'contacted', note: 'Likes it' }));
    await runAutomations();
    const [journey] = await m.WhatsAppAutomationRun.find({ trigger: 'lead_status_changed' }).lean();
    assert.equal(journey?.status, 'waiting');
    const pending = await campaignTo('durfi', [lead], offer);
    await launched(pending, {
      acknowledgeUnknownCost: true,
      schedule: { mode: 'later', at: new Date(Date.now() + DAY + 330 * 60_000).toISOString().slice(0, 16) },
    });
    const stop = await says('durfi', phone, 'STOP', 'wamid.stop.release');
    await whatsapp(stop); // delivered twice
    assert.equal((await contactOf('durfi', phone)).consent.status, 'opted_out');
    const contact = await contactOf('durfi', phone);
    assert.equal(
      await m.AudienceConsentEvent.countDocuments({ contact: contact._id, to: 'opted_out' }),
      1,
      'one opt-out, though the message came twice',
    );

    // The waiting message and the scheduled campaign come due: nothing goes.
    await m.WhatsAppAutomationRun.updateOne(
      { _id: journey._id },
      { $set: { nextAt: new Date(Date.now() - 1) } },
    );
    await m.WhatsAppCampaign.updateOne(
      { _id: pending },
      { $set: { 'schedule.at': new Date(Date.now() - 1) } },
    );
    await runAutomations();
    await runCampaigns();
    assert.deepEqual(templatesTo(phone), ['order_note', 'new_offer'], 'nothing after STOP');
    const ended = await m.WhatsAppAutomationRun.findById(journey._id).lean();
    assert.deepEqual([ended.status, ended.endReason], ['cancelled', 'opted_out']);

    // Staff can't send marketing either; they can answer the chat, and order updates still arrive.
    const byStaff = await admin.api.post(`/whatsapp/leads/${lead._id}/templates/send`, {
      template: { id: offer },
      values: { 'body:1': 'Asha' },
      confirm: { leadId: String(lead._id), brand: 'durfi' },
      sendKey: 'release-offer-0001',
    });
    assert.equal(byStaff.body.code, 'WHATSAPP_OPTED_OUT');
    ok(await admin.api.post(`/whatsapp/leads/${lead._id}/messages`, { text: 'Of course, noted!' }), 201);
    assert.equal(sent().at(-1).type, 'text');
    await shopify('durfi', shopifyOrder({ phone }));
    await runAutomations();
    assert.equal(templatesTo(phone).at(-1), 'order_note');
  });

  it('two brands and the same person: consent, STOP and accounts stay apart', async () => {
    const phone = nextPhone();
    const offers = {
      durfi: await template('durfi', 'durfi_offer', 'MARKETING'),
      serta: await template('serta', 'serta_offer', 'MARKETING'),
    };
    const leads = {
      durfi: await optInByChat('durfi', phone, 'Durfi'),
      serta: await optInByChat('serta', phone, 'Serta'),
    };
    await automation('serta', 'lead_status_changed', [sendStep('s1', offers.serta)], {
      toStatuses: ['contacted'],
    });
    await says('durfi', phone, 'STOP');
    assert.equal((await contactOf('serta', phone)).consent.status, 'opted_in');

    ok(await admin.api.post(`/leads/${leads.serta._id}/status`, { status: 'contacted', note: 'Likes it' }));
    await runAutomations();
    assert.deepEqual(templatesTo(phone), ['serta_offer']);
    const last = sent().at(-1);
    assert.equal(last.from, NUMBER.serta);
    assert.equal(last.token, TOKEN.serta);

    // Durfi's store and Serta's automation have nothing to do with each other.
    await shopify('durfi', shopifyOrder({ phone, financial: 'paid' }));
    await runAutomations();
    assert.deepEqual(templatesTo(phone), ['serta_offer']);
    // Another brand's template is never accepted.
    const wrong = await builder.api.post('/whatsapp/automations', {
      name: 'Wrong brand',
      brand: 'durfi',
      trigger: { type: 'lead_status_changed', config: { toStatuses: ['contacted'] } },
      steps: [sendStep('s1', offers.serta)],
    });
    if (wrong.status === 201) {
      const { id } = wrong.body.data;
      await builder.api.post(`/whatsapp/automations/${id}/submit`, {});
      await approver.api.post(`/whatsapp/automations/${id}/approval`, { decision: 'approve' });
      ok(
        await admin.api.patch('/whatsapp/automations/settings', {
          brands: { durfi: { enabled: true } },
          convertway: {
            add: [{ brand: 'durfi', trigger: 'lead_status_changed', note: 'Checked ConvertWay' }],
          },
        }),
      );
      const on = await launcher.api.post(`/whatsapp/automations/${id}/activate`, {
        mode: 'live',
        confirm: true,
      });
      assert.ok(on.status >= 400, 'never switched on');
    }
  });

  it('campaigns, automations and staff templates give the same answer for everybody', async () => {
    const people = {
      unknown: { expected: false },
      yes: { consent: { status: 'opted_in', source: 'whatsapp_button' }, expected: true },
      form: { consent: { status: 'opted_in', source: 'website_form' }, expected: true },
      metaForm: { consent: { status: 'opted_in', source: 'meta_lead_form' }, expected: true },
      file: { consent: { status: 'opted_in', source: 'consent_import' }, expected: true },
      oldStaffTick: { consent: { status: 'opted_in', source: 'staff' }, expected: false },
      noSource: { consent: { status: 'opted_in' }, expected: false },
      stopped: { consent: { status: 'opted_out', source: 'whatsapp_stop' }, expected: false },
      // "Not on WhatsApp" is never a way around the opt-in, and such a number is blocked even with one.
      notWhatsApp: { whatsappCapable: false, expected: false },
      notWhatsAppStopped: {
        whatsappCapable: false,
        consent: { status: 'opted_out', source: 'whatsapp_stop' },
        expected: false,
      },
      notWhatsAppYes: {
        whatsappCapable: false,
        consent: { status: 'opted_in', source: 'whatsapp_button' },
        expected: false,
      },
      blocked: {
        consent: { status: 'opted_in', source: 'whatsapp_button' },
        suppression: { active: true, reason: 'other', at: new Date() },
        expected: false,
      },
    };
    for (const brand of BRANDS) {
      for (const [name, person] of Object.entries(people)) {
        const phone = nextPhone();
        const phoneHash = hashOf(phone);
        await m.Lead.create({
          name,
          nameKeys: [name.toLowerCase()],
          ...phoneFields(phone),
          brand,
          source: 'meta',
          status: 'new',
          receivedAt: new Date(),
          lastEnquiryAt: new Date(),
        });
        await sync.syncPhones([phoneHash]);
        const set = {};
        if (person.consent) set.consent = { ...person.consent, at: new Date(), evidence: 'Test' };
        if (person.suppression) set.suppression = person.suppression;
        if (person.whatsappCapable === false) set.whatsappCapable = false;
        if (Object.keys(set).length) await m.AudienceContact.updateOne({ brand, phoneHash }, { $set: set });
        const contact = await m.AudienceContact.findOne({ brand, phoneHash }).lean();
        const answers = {
          campaign: (await campaignAudience.checkSendable(contact._id, { phoneHash, brand })).sendable,
          automation:
            (await automationContext.eligibility({ brand, phoneHash, category: 'MARKETING' })) === null,
          interface: (await marketing.checkMarketingConsent({ brand, phoneHash })).allowed,
          staff: (await consent.marketingBlock({ brand, phoneHash })) === null,
        };
        assert.deepEqual(
          answers,
          Object.fromEntries(Object.keys(answers).map((key) => [key, person.expected])),
          `${brand} ${name}`,
        );
      }
    }
  });
});

describe('WhatsApp release: switched off, as released', () => {
  it('orders, leads, chats and replies go on; nothing is sent, watched or asked by itself', async () => {
    config.whatsapp.campaigns.mode = 'off';
    config.whatsapp.automations.mode = 'off';
    await m.WhatsAppAutomationCursor.collection.deleteMany({});
    await m.WhatsAppAutomationSettings.collection.deleteMany({});
    for (const reset of settingsCaches) reset();
    const phone = nextPhone();
    await shopify('durfi', shopifyOrder({ phone, financial: 'paid' }));
    await says('durfi', phone, 'Hi, I need a new mattress');
    const lead = await leadOf('durfi', phone);
    assert.ok(lead, 'the chat became a lead');
    assert.deepEqual(await runAutomations(), { skipped: 'off' });
    await runCampaigns();
    await prompts.runAutoPrompts(new Date(Date.now() + 60 * 60_000));
    assert.deepEqual(sent(), [], 'nothing by itself');
    for (const model of [
      m.WhatsAppAutomationCursor,
      m.WhatsAppAutomationRun,
      m.WhatsAppAutomationSend,
      m.WhatsAppAutomationOrderState,
      m.AudienceConsentPrompt,
    ])
      assert.equal(await model.countDocuments({}), 0, model.modelName);

    ok(await admin.api.post(`/whatsapp/leads/${lead._id}/messages`, { text: 'Hello, happy to help!' }), 201);
    assert.equal(sent().length, 1);
    assert.equal(sent()[0].from, NUMBER.durfi);

    // Sales staff see none of the marketing pages.
    for (const path of ['campaigns', 'automations', 'audience/overview'])
      assert.equal((await staff.api.get(`/whatsapp/${path}`)).status, 403, path);
  });
});
