/**
 * WhatsApp automations (modules/whatsapp/automation): the trigger catalog's honesty, permissions
 * and brand isolation, approval and switching on, the engine (Shopify orders through the real
 * Shopify order code, lead timeline, WhatsApp keywords, inactive leads), consent and do-not-contact
 * from the Audience module, quiet hours and frequency limits, cancelling what no longer applies,
 * webhook replays / catch-up / concurrent workers, ambiguous timeouts, retries, restart recovery,
 * billing locks, ConvertWay overlap, dry runs, previews, delivery tracking and a 10,000-order run.
 * Meta is faked (no network); every id, number and secret here is made up.
 */
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { after, before, beforeEach, describe, it, mock } from 'node:test';
import request from 'supertest';
import { API, startTestServer } from './helpers.js';

const APP_SECRET = 'test-main-app-secret';
const MAIN_TOKEN = 'main-system-user-token-000000';
const BRAND_TOKEN = 'brand-portfolio-token-000000';
const BRAND_SECRET = 'brand-app-secret-0000000000';

const SPRINGFIT = '1110001110001'; // legacy (partner billing): automations never use it
const DURFI = '2220002220002';
const SERTA = '4440004440004';
const SPRINGFIT_WABA = '9990009990009';
const DURFI_ACCOUNT = '7770007770007';
const SERTA_ACCOUNT = '7770007770008';
const STORE = { domain: 'durfi-demo.myshopify.com', brand: 'durfi' };

let server;
let config;
let models;
let engine;
let observers;
let runner;
let upsertOrder;
let fromWebhook;
let refreshBrandTemplates;
let syncPhones;
let phoneFields;
let nameKeysFor;
let cleared;

// ---- Fake Graph API ----

let graphCalls;
let sendAnswers;
let outCounter = 0;
const json = (status, body) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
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
  if (edge === 'messages') {
    const answer = sendAnswers.shift();
    if (answer === 'timeout')
      throw Object.assign(new Error('The operation timed out'), { name: 'TimeoutError' });
    if (answer) return json(answer.status, answer.body);
    return json(200, { messaging_product: 'whatsapp', messages: [{ id: `wamid.auto.${++outCounter}` }] });
  }
  if (edge === 'message_templates') return json(200, { data: TEMPLATES[id] ?? [] });
  if (!edge && url.searchParams.get('fields') === 'health_status') {
    return json(200, { health_status: { can_send_message: 'AVAILABLE', entities: [] }, id });
  }
  return json(400, { error: { message: 'Unsupported request', code: 100 } });
}

const tpl = (id, name, category, text, examples) => ({
  id,
  name,
  language: 'en',
  category,
  status: 'APPROVED',
  quality_score: { score: 'GREEN' },
  components: [{ type: 'BODY', text, ...(examples && { example: { body_text: [examples] } }) }],
});
const TEMPLATES = {
  [DURFI_ACCOUNT]: [
    tpl('501', 'order_update', 'UTILITY', 'Hi {{1}}, your order {{2}} is confirmed.', ['Asha', '#D1']),
    tpl('502', 'order_shipped_note', 'UTILITY', 'Hi {{1}}, order {{2}} is on its way.', ['Asha', '#D1']),
    tpl('503', 'comeback_offer', 'MARKETING', 'Hi {{1}}, something new for you. Reply STOP to opt out.', [
      'Asha',
    ]),
    tpl('504', 'big_order_thanks', 'UTILITY', 'Thank you {{1}} for order {{2}}!', ['Asha', '#D1']),
  ],
  [SERTA_ACCOUNT]: [
    tpl('601', 'order_update', 'UTILITY', 'Hi {{1}}, your order {{2}} is confirmed.', ['Asha', '#S1']),
  ],
};
let TPL; // name -> library id (durfi)

const templateSends = () =>
  graphCalls.filter((call) => call.edge === 'messages' && call.body?.type === 'template');
const metaError = (status, code) => ({
  status,
  body: { error: { message: 'Refused', type: 'OAuthException', code, fbtrace_id: 'TraceAuto1' } },
});

function webhook(payload) {
  const body = JSON.stringify(payload);
  return request(server.app)
    .post(`${API}/webhooks/whatsapp`)
    .set('Content-Type', 'application/json')
    .set('X-Hub-Signature-256', `sha256=${createHmac('sha256', APP_SECRET).update(body).digest('hex')}`)
    .send(body);
}
const statusWebhook = (statuses, number = DURFI) => ({
  object: 'whatsapp_business_account',
  entry: [
    {
      changes: [
        {
          field: 'messages',
          value: { messaging_product: 'whatsapp', metadata: { phone_number_id: number }, statuses },
        },
      ],
    },
  ],
});

// ---- Data ----

let phoneCounter = 0;
const nextPhone = () => `+9198333${String(10000 + ++phoneCounter).padStart(5, '0')}`;

/** A Shopify order through the real Shopify order code (the webhook and the catch-up both use it). */
async function shopifyOrder(
  id,
  {
    phone = nextPhone(),
    financial = 'pending',
    fulfillment = null,
    cancelledAt = null,
    placedAt = new Date(),
    updatedAt = new Date(),
    total = '14999.00',
    name = 'Asha Verma',
  } = {},
) {
  const [first, ...rest] = name.split(' ');
  const payload = {
    id,
    name: `#D${id}`,
    order_number: id,
    created_at: placedAt.toISOString(),
    processed_at: placedAt.toISOString(),
    updated_at: updatedAt.toISOString(),
    cancelled_at: cancelledAt ? cancelledAt.toISOString() : null,
    financial_status: financial,
    fulfillment_status: fulfillment,
    current_total_price: total,
    currency: 'INR',
    customer: { first_name: first, last_name: rest.join(' '), phone },
    billing_address: { name, phone, city: 'Pune', zip: '411001', address1: '1 Demo Road' },
    line_items: [{ id: id * 10, sku: 'DUR-ORTHO-Q', title: 'Durfi Ortho', quantity: 1, price: total }],
  };
  const result = await upsertOrder(STORE, fromWebhook(payload));
  return { ...result, phone, payload };
}

async function makeLead({
  brand = 'durfi',
  name = 'Ravi Kumar',
  phone = nextPhone(),
  status = 'new',
  consent = null,
  followUpAt = null,
  lastActivityAt = new Date(),
} = {}) {
  const fields = phoneFields(phone);
  const lead = await models.Lead.create({
    name,
    nameKeys: nameKeysFor(name),
    ...fields,
    brand,
    city: 'Pune',
    source: 'meta',
    status,
    nextFollowUpAt: followUpAt,
    receivedAt: new Date(),
    lastEnquiryAt: new Date(),
    lastActivityAt,
  });
  await models.LeadActivity.create({ lead: lead._id, type: 'received', data: { source: 'meta' } });
  if (consent) {
    await syncPhones([fields.phoneHash]);
    await models.AudienceContact.updateOne(
      { brand, phoneHash: fields.phoneHash },
      {
        $set: {
          consent: {
            status: consent,
            source: consent === 'opted_in' ? 'whatsapp_button' : 'staff',
            reference: 'test',
            at: new Date(),
            evidence: 'Test',
          },
        },
      },
    );
  }
  return { lead, phone, phoneHash: fields.phoneHash };
}

const send = (id, template, mapping = {}) => ({ id, type: 'send', send: { templateId: template, mapping } });
const ORDER_MAPPING = {
  'body:1': { source: 'lead.first_name', fallback: 'there' },
  'body:2': { source: 'order.number' },
};

let admin;
let builder;
let approver;
let activator;
let manager;
let sertaBuilder;
let salesExec;

async function roleWith(slug, permissions, scope = 'all') {
  await models.Role.create({ slug, name: slug, description: 'Test role', scope, permissions });
}

async function setSettings(body) {
  const res = await admin.api.patch('/whatsapp/automations/settings', body);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return res.body.data;
}

/** Switches on the brand and trigger, and records the ConvertWay check (what live needs). */
async function allow(trigger, brand = 'durfi') {
  await setSettings({
    brands: { [brand]: { enabled: true } },
    triggers: { [trigger]: { enabled: true } },
    convertway: { add: [{ brand, trigger, note: 'Checked ConvertWay: no such flow' }] },
  });
}

/** Builds, submits, approves and switches on an automation. */
async function activeAutomation({
  trigger = 'order_created',
  steps,
  mode = 'live',
  brand = 'durfi',
  config: triggerConfig = {},
  quietHours = { enabled: false, start: '21:00', end: '09:00' },
  frequency = { cooldownHours: 0 },
  name = 'Order confirmation',
  allowIt = true,
} = {}) {
  const created = await builder.api.post('/whatsapp/automations', {
    name,
    brand,
    trigger: { type: trigger, config: triggerConfig },
    steps: steps ?? [send('s1', TPL.order_update, ORDER_MAPPING)],
    quietHours,
    frequency,
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const id = created.body.data.id;
  const submitted = await builder.api.post(`/whatsapp/automations/${id}/submit`, {});
  assert.equal(submitted.status, 200, JSON.stringify(submitted.body));
  const approved = await approver.api.post(`/whatsapp/automations/${id}/approval`, { decision: 'approve' });
  assert.equal(approved.status, 200, JSON.stringify(approved.body));
  if (allowIt) await allow(trigger, brand);
  const activated = await activator.api.post(`/whatsapp/automations/${id}/activate`, { mode, confirm: true });
  assert.equal(activated.status, 200, JSON.stringify(activated.body));
  return activated.body.data;
}

const tick = () => engine.tick({ force: true });
/** Starts the observers watching (their first round only notes "from now on"). */
const startWatching = () => tick();
const runsOf = (automation) =>
  models.WhatsAppAutomationRun.find({ automation: automation.id }).sort({ _id: 1 }).lean();
const sendsOf = (automation) =>
  models.WhatsAppAutomationSend.find({ automation: automation.id }).sort({ _id: 1 }).lean();

before(async () => {
  server = await startTestServer({
    env: {
      META_APP_SECRET: APP_SECRET,
      META_VERIFY_TOKEN: 'meta-verify-token-1234567890',
      WHATSAPP_VERIFY_TOKEN: 'whatsapp-verify-token-123456',
      WHATSAPP_ACCESS_TOKEN: MAIN_TOKEN,
      WHATSAPP_NUMBER_BRANDS: `${SPRINGFIT}=springfit,${DURFI}=durfi,${SERTA}=serta`,
      WHATSAPP_WABA_ID: SPRINGFIT_WABA,
      WHATSAPP_BRAND_TOKENS: `durfi=${BRAND_TOKEN},serta=${BRAND_TOKEN}`,
      WHATSAPP_BRAND_APP_SECRETS: `durfi=${BRAND_SECRET},serta=${BRAND_SECRET}`,
      WHATSAPP_SENDING_MODES: 'durfi=independent,serta=independent',
      WHATSAPP_OUTBOUND_NUMBERS: `durfi=${DURFI},serta=${SERTA}`,
      WHATSAPP_MESSAGING_ACCOUNTS: `durfi=${DURFI_ACCOUNT},serta=${SERTA_ACCOUNT}`,
      WHATSAPP_AUTOMATIONS_MODE: 'live',
    },
  });
  ({ config } = await import('#config/env.js'));
  const lead = await import('#modules/lead/lead.model.js');
  const activity = await import('#modules/lead/lead-activity.model.js');
  const customer = await import('#modules/customer/customer.model.js');
  const order = await import('#modules/customer/order.model.js');
  const whatsapp = await import('#modules/whatsapp/whatsapp.model.js');
  const audience = await import('#modules/audience/audience.model.js');
  const automation = await import('#modules/whatsapp/automation/automation.model.js');
  const template = await import('#modules/whatsapp/template.model.js');
  const sendStatus = await import('#modules/whatsapp/send-status.model.js');
  models = {
    ...server.models,
    ...lead,
    ...activity,
    ...customer,
    ...order,
    ...whatsapp,
    ...audience,
    ...automation,
    ...template,
    ...sendStatus,
  };
  engine = await import('#modules/whatsapp/automation/automation.engine.js');
  observers = await import('#modules/whatsapp/automation/automation.observers.js');
  runner = await import('#modules/whatsapp/automation/automation.runner.js');
  ({ upsertOrder } = await import('#modules/integration/shopify/shopify.orders.js'));
  ({ fromWebhook } = await import('#modules/integration/shopify/shopify.mapper.js'));
  ({ refreshBrandTemplates } = await import('#modules/whatsapp/template-library.js'));
  ({ syncPhones } = await import('#modules/audience/audience.sync.js'));
  ({ phoneFields, nameKeysFor } = await import('#utils/contact.js'));
  observers.observerOptions.lagMs = -2_000; // read the current second at once
  cleared = [
    models.Lead,
    models.LeadActivity,
    models.Customer,
    models.Order,
    models.WhatsAppConversation,
    models.WhatsAppMessage,
    models.WhatsAppNumberStatus,
    models.WhatsAppBrandSending,
    ...[audience, automation, template].flatMap((module) =>
      Object.values(module).filter((item) => item?.modelName),
    ),
  ];
  await Promise.all(cleared.map((model) => model.init()));
  mock.method(globalThis, 'fetch', fakeGraph);

  const region = await server.createRegion('West');
  const sertaTeam = await models.Team.create({ name: 'Serta Sales', region: region._id, brand: 'serta' });
  await roleWith('auto-builder', ['automation.view', 'automation.create', 'lead.view', 'customer.view']);
  await roleWith('auto-approver', ['automation.view', 'automation.approve']);
  await roleWith('auto-activator', ['automation.view', 'automation.activate']);
  await roleWith('auto-manager', ['automation.view', 'automation.manage']);
  await roleWith('auto-serta', ['automation.view', 'automation.create', 'lead.view'], 'team');
  admin = await server.signedIn({ role: 'super-admin', name: 'Admin' });
  builder = await server.signedIn({ role: 'auto-builder', name: 'Bina Builder' });
  approver = await server.signedIn({ role: 'auto-approver', name: 'Arjun Approver' });
  activator = await server.signedIn({ role: 'auto-activator', name: 'Asha Activator' });
  manager = await server.signedIn({ role: 'auto-manager', name: 'Manu Manager' });
  sertaBuilder = await server.signedIn({ role: 'auto-serta', name: 'Sara Serta', team: sertaTeam });
  salesExec = await server.signedIn({ role: 'sales-exec', name: 'Sam Sales' });
});

beforeEach(async () => {
  graphCalls = [];
  sendAnswers = [];
  config.whatsapp.automations.mode = 'live';
  await Promise.all(cleared.map((model) => model.collection.deleteMany({})));
  const settings = await import('#modules/whatsapp/automation/automation.settings.js');
  settings.resetAutomationSettingsCache();
  observers.forgetActiveAutomations();
  engine.resetEngineClock();
  runner.resetSendSlots();
  await Promise.all([refreshBrandTemplates('durfi'), refreshBrandTemplates('serta')]);
  TPL = Object.fromEntries(
    (await models.WhatsAppTemplate.find({ brand: 'durfi' }).lean()).map((row) => [row.name, String(row._id)]),
  );
  graphCalls = [];
  await startWatching();
});

after(async () => {
  await server?.stop();
});

describe('WhatsApp automations: triggers are honest', () => {
  it('marks what the CRM can’t see as unavailable, with what it needs, and never lets it run', async () => {
    const meta = await builder.api.get('/whatsapp/automations/meta');
    assert.equal(meta.status, 200, JSON.stringify(meta.body));
    const byKey = Object.fromEntries(meta.body.data.triggers.map((trigger) => [trigger.key, trigger]));
    for (const key of [
      'order_created',
      'order_paid',
      'order_shipped',
      'order_cancelled',
      'order_refunded',
      'post_purchase_feedback',
      'repeat_purchase',
      'win_back',
      'order_delivered',
      'lead_created',
      'lead_follow_up',
      'lead_status_changed',
      'lead_inactive',
      'whatsapp_keyword',
      'abandoned_checkout',
      'cart_reminder',
      'browse_reminder',
    ]) {
      assert.equal(byKey[key].availability, 'available', key);
    }
    for (const key of ['cod_confirmation', 'out_for_delivery']) {
      assert.equal(byKey[key].availability, 'needs_integration', key);
      assert.ok(byKey[key].needs.length > 40, `${key} says what it needs`);
    }
    for (const key of ['customer_birthday', 'customer_anniversary'])
      assert.equal(byKey[key].availability, 'no_data', key);

    // Can be drafted (to plan), never submitted, switched on or enabled.
    const draft = await builder.api.post('/whatsapp/automations', {
      name: 'Birthday wishes',
      brand: 'durfi',
      trigger: { type: 'customer_birthday' },
      steps: [send('s1', TPL.comeback_offer, { 'body:1': { source: 'lead.first_name' } })],
    });
    assert.equal(draft.status, 201);
    const submit = await builder.api.post(`/whatsapp/automations/${draft.body.data.id}/submit`, {});
    assert.equal(submit.status, 400);
    assert.equal(submit.body.code, 'AUTOMATION_TRIGGER_UNAVAILABLE');
    const enable = await admin.api.patch('/whatsapp/automations/settings', {
      triggers: { out_for_delivery: { enabled: true } },
    });
    assert.equal(enable.status, 400);
    assert.equal(enable.body.code, 'AUTOMATION_TRIGGER_UNAVAILABLE');
  });
});

describe('WhatsApp automations: permissions, brands and approval', () => {
  it('keeps building, approving, switching on and running apart, and brands apart', async () => {
    assert.equal((await salesExec.api.get('/whatsapp/automations')).status, 403);
    assert.equal(
      (
        await approver.api.post('/whatsapp/automations', {
          name: 'Nope',
          brand: 'durfi',
          trigger: { type: 'order_created' },
        })
      ).status,
      403,
    );
    const created = await builder.api.post('/whatsapp/automations', {
      name: 'Order confirmation',
      brand: 'durfi',
      trigger: { type: 'order_created' },
      steps: [send('s1', TPL.order_update, ORDER_MAPPING)],
    });
    const id = created.body.data.id;
    // Serta-only builder can't see Durfi's automation, or create one for Durfi.
    assert.equal((await sertaBuilder.api.get(`/whatsapp/automations/${id}`)).status, 404);
    assert.equal(
      (
        await sertaBuilder.api.post('/whatsapp/automations', {
          name: 'Durfi one',
          brand: 'durfi',
          trigger: { type: 'order_created' },
        })
      ).status,
      403,
    );
    assert.equal((await sertaBuilder.api.get('/whatsapp/automations')).body.data.items.length, 0);

    // Not approvable before it is submitted; the builder can't approve; the approver can't switch it on.
    assert.equal(
      (await approver.api.post(`/whatsapp/automations/${id}/approval`, { decision: 'approve' })).status,
      409,
    );
    await builder.api.post(`/whatsapp/automations/${id}/submit`, {});
    assert.equal(
      (await builder.api.post(`/whatsapp/automations/${id}/approval`, { decision: 'approve' })).status,
      403,
    );
    // A Super Admin who built it is refused too (someone else approves).
    const own = await admin.api.post('/whatsapp/automations', {
      name: 'Admin built',
      brand: 'durfi',
      trigger: { type: 'order_paid' },
      steps: [send('s1', TPL.order_update, ORDER_MAPPING)],
    });
    await admin.api.post(`/whatsapp/automations/${own.body.data.id}/submit`, {});
    const self = await admin.api.post(`/whatsapp/automations/${own.body.data.id}/approval`, {
      decision: 'approve',
    });
    assert.equal(self.status, 403);
    assert.equal(self.body.code, 'AUTOMATION_OWN_APPROVAL');
    // Rejecting needs a note and sends it back to draft.
    assert.equal(
      (await approver.api.post(`/whatsapp/automations/${id}/approval`, { decision: 'reject' })).status,
      400,
    );
    const rejected = await approver.api.post(`/whatsapp/automations/${id}/approval`, {
      decision: 'reject',
      note: 'Add the order number',
    });
    assert.equal(rejected.body.data.status, 'draft');
    await builder.api.post(`/whatsapp/automations/${id}/submit`, {});
    await approver.api.post(`/whatsapp/automations/${id}/approval`, { decision: 'approve' });
    assert.equal(
      (await approver.api.post(`/whatsapp/automations/${id}/activate`, { mode: 'dry_run', confirm: true }))
        .status,
      403,
    );
    assert.equal((await activator.api.post(`/whatsapp/automations/${id}/pause`, {})).status, 403);

    // Every step is in the Activity log.
    const actions = (await models.AuditLog.find({ targetId: id }).lean()).map((entry) => entry.action);
    assert.ok(actions.includes('whatsapp.automation_create'));
    assert.ok(actions.filter((action) => action === 'whatsapp.automation_approval').length >= 4);
  });

  it('checks the steps: templates of the right category, conditions for this trigger, limits', async () => {
    const bad = await builder.api.post('/whatsapp/automations', {
      name: 'Bad steps',
      brand: 'durfi',
      trigger: { type: 'order_created' },
      steps: [
        { id: 'c1', type: 'condition', condition: { field: 'lead.status', op: 'in', value: ['new'] } },
        { id: 'w1', type: 'wait', wait: { amount: 200, unit: 'days' } },
      ],
    });
    assert.equal(bad.status, 400);
    assert.equal(bad.body.code, 'AUTOMATION_STEPS');
    assert.equal(bad.body.details.length, 2);
    // A marketing template on an order-update trigger: saved as a draft, but it can't be switched on.
    const created = await builder.api.post('/whatsapp/automations', {
      name: 'Wrong category',
      brand: 'durfi',
      trigger: { type: 'order_created' },
      steps: [send('s1', TPL.comeback_offer, { 'body:1': { source: 'lead.first_name' } })],
    });
    const id = created.body.data.id;
    await builder.api.post(`/whatsapp/automations/${id}/submit`, {});
    await approver.api.post(`/whatsapp/automations/${id}/approval`, { decision: 'approve' });
    await allow('order_created');
    const refused = await activator.api.post(`/whatsapp/automations/${id}/activate`, {
      mode: 'live',
      confirm: true,
    });
    assert.equal(refused.status, 409);
    assert.ok(refused.body.details.some((detail) => /marketing/.test(detail.message)));
  });
});

describe('WhatsApp automations: switching on safely', () => {
  it('is off by default: the server mode, the switches and ConvertWay all have to allow it', async () => {
    config.whatsapp.automations.mode = 'off';
    const settings = (await admin.api.get('/whatsapp/automations/settings')).body.data;
    assert.equal(settings.serverMode, 'off');
    assert.ok(
      Object.values(settings.brands).every((entry) => !entry.enabled),
      'brands start off',
    );
    assert.ok(
      Object.values(settings.triggers).every((entry) => !entry.enabled),
      'triggers start off',
    );
    const created = await builder.api.post('/whatsapp/automations', {
      name: 'Off test',
      brand: 'durfi',
      trigger: { type: 'order_created' },
      steps: [send('s1', TPL.order_update, ORDER_MAPPING)],
    });
    const id = created.body.data.id;
    await builder.api.post(`/whatsapp/automations/${id}/submit`, {});
    await approver.api.post(`/whatsapp/automations/${id}/approval`, { decision: 'approve' });
    const offRefused = await activator.api.post(`/whatsapp/automations/${id}/activate`, {
      mode: 'dry_run',
      confirm: true,
    });
    assert.equal(offRefused.status, 409);
    assert.ok(offRefused.body.details.some((detail) => detail.field === 'server'));
    assert.deepEqual(await engine.tick({ force: true }), { skipped: 'off' });

    config.whatsapp.automations.mode = 'dry_run';
    const liveRefused = await activator.api.post(`/whatsapp/automations/${id}/activate`, {
      mode: 'live',
      confirm: true,
    });
    assert.equal(liveRefused.status, 409);
    const fields = liveRefused.body.details.map((detail) => detail.field);
    assert.ok(fields.includes('server') && fields.includes('convertway'), JSON.stringify(fields));
    // A dry run may start without the ConvertWay check (it sends nothing).
    const dry = await activator.api.post(`/whatsapp/automations/${id}/activate`, {
      mode: 'dry_run',
      confirm: true,
    });
    assert.equal(dry.status, 200, JSON.stringify(dry.body));
  });

  it('never uses a legacy (partner-billed) brand, and one automation per brand and trigger', async () => {
    const created = await admin.api.post('/whatsapp/automations', {
      name: 'Springfit orders',
      brand: 'springfit',
      trigger: { type: 'order_created' },
      steps: [],
    });
    assert.equal(created.status, 201);
    const detail = (await admin.api.get(`/whatsapp/automations/${created.body.data.id}`)).body.data;
    assert.equal(detail.readiness.live.checks.find((check) => check.key === 'profile').ok, false);

    await activeAutomation();
    const second = await builder.api.post('/whatsapp/automations', {
      name: 'Another confirmation',
      brand: 'durfi',
      trigger: { type: 'order_created' },
      steps: [send('s1', TPL.order_update, ORDER_MAPPING)],
    });
    const id = second.body.data.id;
    await builder.api.post(`/whatsapp/automations/${id}/submit`, {});
    await approver.api.post(`/whatsapp/automations/${id}/approval`, { decision: 'approve' });
    const clash = await activator.api.post(`/whatsapp/automations/${id}/activate`, {
      mode: 'live',
      confirm: true,
    });
    assert.equal(clash.status, 409);
    assert.ok(clash.body.details.some((detail) => detail.field === 'overlap'));
  });
});

describe('WhatsApp automations: Shopify orders', () => {
  it('confirms a new order once: real send, delivery ticks, replays and catch-up change nothing', async () => {
    const automation = await activeAutomation();
    const placed = new Date();
    const order = await shopifyOrder(1001, { placedAt: placed, updatedAt: placed });
    await tick();
    const sent = templateSends();
    assert.equal(sent.length, 1);
    const [call] = sent;
    assert.equal(call.id, DURFI, 'from the brand’s own number');
    assert.equal(
      call.body.messaging_account_id,
      DURFI_ACCOUNT,
      'billed to the brand’s own Messaging account',
    );
    assert.equal(call.token, BRAND_TOKEN, 'with the brand’s own credentials');
    assert.equal(call.body.template.name, 'order_update');
    assert.deepEqual(
      call.body.template.components[0].parameters.map((p) => p.text),
      ['Asha', '#D1001'],
    );
    assert.match(call.body.biz_opaque_callback_data, /^vfi-automation:[a-f\d]{24}$/);
    assert.equal(call.body.to.replace(/\D/g, ''), order.phone.replace(/\D/g, ''));

    // On the customer's chat, as an automation message, without moving the chat up.
    const message = await models.WhatsAppMessage.findOne({ 'template.origin': 'automation' }).lean();
    assert.equal(message.template.automationId, automation.id);
    const chat = await models.WhatsAppConversation.findById(message.conversation).lean();
    assert.equal(chat.lastMessageAt ?? null, null, 'the inbox order is untouched');

    // The same webhook again (stale), then the catch-up with a newer copy and nothing changed.
    await shopifyOrder(1001, { phone: order.phone, placedAt: placed, updatedAt: placed });
    await shopifyOrder(1001, {
      phone: order.phone,
      placedAt: placed,
      updatedAt: new Date(placed.getTime() + 60_000),
    });
    // Two servers observing at once.
    const settings = await (
      await import('#modules/whatsapp/automation/automation.settings.js')
    ).loadAutomationSettings();
    await Promise.all([
      observers.observeOrders({ settings, owner: 'a' }),
      observers.observeOrders({ settings, owner: 'b' }),
    ]);
    await Promise.all([tick(), tick()]);
    assert.equal(templateSends().length, 1, 'sent once');
    assert.equal((await runsOf(automation)).length, 1);

    // Ticks from another number are ignored; the brand's own move it forward.
    const wamid = (await sendsOf(automation))[0].waMessageId;
    await webhook(statusWebhook([{ id: wamid, status: 'read', timestamp: '1798000000' }], SERTA));
    assert.equal((await sendsOf(automation))[0].status, 'sent');
    await webhook(
      statusWebhook([
        {
          id: wamid,
          status: 'delivered',
          timestamp: '1798000000',
          pricing: { billable: true, category: 'utility' },
        },
      ]),
    );
    await webhook(statusWebhook([{ id: wamid, status: 'read', timestamp: '1798000100' }]));
    const [record] = await sendsOf(automation);
    assert.equal(record.status, 'read');
    assert.equal(record.billable, true);
    assert.equal((await runsOf(automation))[0].status, 'completed');

    const summary = (await builder.api.get('/whatsapp/automations/summary')).body.data;
    assert.equal(summary.totals.triggered, 1);
    assert.equal(summary.totals.sent, 1);
    assert.equal(summary.totals.delivered, 1);
    assert.equal(summary.totals.read, 1);
    assert.equal(summary.byStatus.active, 1);
    // The price is kept at sending; the calculated cost comes from Meta's report on a delivered message.
    assert.equal(record.rate, 0.115);
    assert.equal(record.market, 'India');
    assert.equal(message.template.rate, 0.115);
    assert.equal(summary.totals.estimatedCost, 0.12);
    assert.equal(summary.totals.recordedCost, 0.12);
    assert.deepEqual(
      [summary.totals.costUnknown, summary.totals.recordedUnknown, summary.totals.unreported],
      [0, 0, 0],
    );
  });

  it('never enrols history: orders from before watching or switching on, or old changes', async () => {
    const old = new Date(Date.now() - 3 * 86_400_000);
    // An order placed days ago, first met now (e.g. the catch-up brought it): nothing.
    await shopifyOrder(2001, { placedAt: old, updatedAt: old, financial: 'paid' });
    const automation = await activeAutomation({ trigger: 'order_paid' });
    await tick();
    // Placed before the automation was switched on, paid now: paid is new, so it counts…
    const before = await shopifyOrder(2002, {
      placedAt: new Date(Date.now() - 60 * 60_000),
      updatedAt: new Date(Date.now() - 60 * 60_000),
    });
    await tick();
    await shopifyOrder(2002, {
      phone: before.phone,
      placedAt: new Date(Date.now() - 60 * 60_000),
      financial: 'paid',
      updatedAt: new Date(),
    });
    // …but a change Shopify dated three days ago (a late catch-up) doesn't.
    const late = await shopifyOrder(2003, { placedAt: new Date(), updatedAt: new Date() });
    await tick();
    await shopifyOrder(2003, { phone: late.phone, placedAt: new Date(), financial: 'paid', updatedAt: old });
    await tick();
    const runs = await runsOf(automation);
    assert.equal(runs.length, 1, JSON.stringify(runs.map((run) => run.event.key)));
    assert.match(runs[0].event.key, /:paid$/);
  });

  it('cancels what no longer applies, follows branches, and waits', async () => {
    const automation = await activeAutomation({
      trigger: 'order_shipped',
      name: 'Shipped',
      steps: [
        { id: 'w1', type: 'wait', wait: { amount: 1, unit: 'hours' } },
        {
          id: 'c1',
          type: 'condition',
          condition: { field: 'order.total', op: 'gt', value: 20000 },
          yes: [send('big', TPL.big_order_thanks, ORDER_MAPPING)],
          no: [send('small', TPL.order_shipped_note, ORDER_MAPPING)],
        },
      ],
    });
    const a = await shopifyOrder(3001, { financial: 'paid', fulfillment: 'fulfilled', total: '35000.00' });
    const b = await shopifyOrder(3002, { financial: 'paid', fulfillment: 'fulfilled', total: '9000.00' });
    const c = await shopifyOrder(3003, { financial: 'paid', fulfillment: 'fulfilled' });
    await tick();
    assert.equal(templateSends().length, 0, 'waiting an hour first');
    // Order c is cancelled while waiting.
    await shopifyOrder(3003, {
      phone: c.phone,
      financial: 'paid',
      fulfillment: 'fulfilled',
      cancelledAt: new Date(),
      updatedAt: new Date(Date.now() + 1000),
    });
    await models.WhatsAppAutomationRun.updateMany(
      { automation: automation.id },
      { $set: { nextAt: new Date() } },
    );
    await tick();
    const names = templateSends()
      .map((call) => call.body.template.name)
      .sort();
    assert.deepEqual(names, ['big_order_thanks', 'order_shipped_note']);
    const runs = await runsOf(automation);
    const cancelled = runs.find((run) => String(run.order) === String(c.order));
    assert.equal(cancelled.status, 'cancelled');
    assert.equal(cancelled.endReason, 'no_longer_applies');
    assert.ok(runs.filter((run) => run.status === 'completed').length === 2);
    assert.ok(a && b);
  });

  it('repeat purchase: marketing needs consent, and it stops if they ordered again', async () => {
    const automation = await activeAutomation({
      trigger: 'repeat_purchase',
      name: 'Come back',
      config: { delayDays: 30 },
      steps: [send('s1', TPL.comeback_offer, { 'body:1': { source: 'lead.first_name' } })],
    });
    const withConsent = await shopifyOrder(4001, { financial: 'paid' });
    const without = await shopifyOrder(4002, { financial: 'paid' });
    const again = await shopifyOrder(4003, { financial: 'paid' });
    await tick();
    const runs = await runsOf(automation);
    assert.equal(runs.length, 3);
    assert.ok(
      runs.every((run) => run.nextAt > new Date(Date.now() + 29 * 86_400_000)),
      'starts in 30 days',
    );
    // Consent for the first (a real opt-in through the Audience module's contact).
    const customers = await models.Customer.find({}).lean();
    await syncPhones(customers.map((customer) => customer.phoneHash));
    const first = customers.find(
      (customer) => customer.phoneHash === phoneFields(withConsent.phone).phoneHash,
    );
    await models.AudienceContact.updateOne(
      { brand: 'durfi', phoneHash: first.phoneHash },
      {
        $set: {
          consent: { status: 'opted_in', source: 'whatsapp_button', at: new Date(), evidence: 'Test' },
        },
      },
    );
    // The third ordered again since.
    await shopifyOrder(4004, {
      phone: again.phone,
      financial: 'paid',
      placedAt: new Date(Date.now() + 1000),
    });
    await models.WhatsAppAutomationRun.updateMany(
      { automation: automation.id },
      { $set: { nextAt: new Date(), dueAt: new Date() } },
    );
    await tick();
    assert.equal(templateSends().length, 1);
    const sends = await sendsOf(automation);
    assert.deepEqual(sends.map((item) => item.status).sort(), ['sent', 'skipped']);
    assert.equal(sends.find((item) => item.status === 'skipped').skipReason, 'no_consent');
    const final = await runsOf(automation);
    assert.equal(
      final.find((run) => run.endReason === 'no_longer_applies')?.phoneHash,
      phoneFields(again.phone).phoneHash,
    );
    assert.ok(without);
  });
});

describe('WhatsApp automations: consent, limits and quiet hours', () => {
  it('order updates still reach people who stopped marketing, never the do-not-contact list', async () => {
    const automation = await activeAutomation();
    const stopped = await shopifyOrder(5001);
    const blocked = await shopifyOrder(5002);
    const customers = await models.Customer.find({}).lean();
    await syncPhones(customers.map((customer) => customer.phoneHash));
    await models.AudienceContact.updateOne(
      { phoneHash: phoneFields(stopped.phone).phoneHash },
      {
        $set: { consent: { status: 'opted_out', source: 'whatsapp_stop', at: new Date(), evidence: 'STOP' } },
      },
    );
    await models.AudienceContact.updateOne(
      { phoneHash: phoneFields(blocked.phone).phoneHash },
      { $set: { suppression: { active: true, at: new Date(), note: 'Asked us to stop' } } },
    );
    await tick();
    assert.equal(templateSends().length, 1);
    const sends = await sendsOf(automation);
    assert.equal(sends.find((item) => item.status === 'skipped').skipReason, 'suppressed');
  });

  it('marketing: consent is checked again at send time; an opt-out ends the sequence, a late 131050 opts out', async () => {
    const offer = (id) => send(id, TPL.comeback_offer, { 'body:1': { source: 'lead.first_name' } });
    const automation = await activeAutomation({
      trigger: 'lead_created',
      name: 'Hello sequence',
      steps: [offer('s1'), { id: 'w1', type: 'wait', wait: { amount: 1, unit: 'days' } }, offer('s2')],
    });
    const { phoneHash } = await makeLead({ consent: 'opted_in' });
    await tick();
    assert.equal(templateSends().length, 1);
    const [run] = await runsOf(automation);
    assert.equal(run.status, 'waiting');

    // They send STOP before the second message: it isn't sent and the rest of the journey ends.
    await models.AudienceContact.updateOne(
      { brand: 'durfi', phoneHash },
      { $set: { 'consent.status': 'opted_out', 'consent.optedOutAt': new Date() } },
    );
    await models.WhatsAppAutomationRun.updateOne({ _id: run._id }, { $set: { nextAt: new Date() } });
    await tick();
    assert.equal(templateSends().length, 1);
    const ended = (await runsOf(automation))[0];
    assert.equal(ended.status, 'cancelled');
    assert.equal(ended.endReason, 'opted_out');

    // The send-time check itself (in the same job as the Meta call): no consent, nothing reaches Meta.
    const sender = await import('#modules/whatsapp/automation/automation.sender.js');
    const calls = graphCalls.length;
    const result = await sender.deliverSend({
      automation: { _id: automation.id, brand: 'durfi' },
      run: {},
      prepared: { category: 'MARKETING', recipient: { phoneHash } },
      sendId: '0'.repeat(24),
      dryRun: false,
    });
    assert.deepEqual(result, { outcome: 'skipped', skipReason: 'opted_out' });
    assert.equal(graphCalls.length, calls);

    // Meta reporting later that someone turned marketing off (131050) records an opt-out.
    const second = await makeLead({ consent: 'opted_in' });
    await tick();
    const sent = (await sendsOf(automation)).find((item) => item.phoneHash === second.phoneHash);
    assert.equal(sent.status, 'sent');
    await webhook(
      statusWebhook([
        {
          id: sent.waMessageId,
          status: 'failed',
          timestamp: String(Math.floor(Date.now() / 1000)),
          errors: [{ code: 131050, title: 'User has stopped marketing messages' }],
        },
      ]),
    );
    const contact = await models.AudienceContact.findOne({
      brand: 'durfi',
      phoneHash: second.phoneHash,
    }).lean();
    assert.equal(contact.consent.status, 'opted_out');
  });

  it('frequency limits and cooldowns skip; quiet hours wait (India time)', async () => {
    await setSettings({ maxPerContactPerDay: 1 });
    const automation = await activeAutomation({ frequency: { cooldownHours: 24 } });
    const phone = nextPhone();
    await shopifyOrder(6001, { phone });
    await tick();
    await shopifyOrder(6002, { phone });
    await tick();
    const sends = await sendsOf(automation);
    assert.equal(templateSends().length, 1);
    assert.equal(sends.find((item) => item.status === 'skipped')?.skipReason, 'cooldown');

    // 22:30 IST is inside 21:00–09:00: waits until 09:00 IST (03:30 UTC) the next day.
    const at = new Date('2026-12-27T17:00:00Z'); // 22:30 IST
    const until = runner.quietUntil({ enabled: true, start: '21:00', end: '09:00' }, at);
    assert.equal(until.toISOString(), '2026-12-28T03:30:00.000Z');
    assert.equal(
      runner.quietUntil({ enabled: true, start: '21:00', end: '09:00' }, new Date('2026-12-27T06:30:00Z')),
      null,
    );
    assert.equal(runner.quietUntil({ enabled: false, start: '21:00', end: '09:00' }, at), null);
  });
});

describe('WhatsApp automations: a ceiling on cost, and switching off', () => {
  it('stops at the daily limit, across automations, and goes on when there is room again', async () => {
    await setSettings({ maxPerDay: 2 });
    const automation = await activeAutomation();
    for (const id of [6101, 6102, 6103, 6104]) await shopifyOrder(id);
    await tick();
    assert.equal(templateSends().length, 2);
    const waiting = (await runsOf(automation)).filter((run) => run.status === 'waiting');
    assert.equal(waiting.length, 2, 'the others wait, they are not lost');
    assert.equal(waiting[0].journey.at(-1).type, 'daily_limit');
    const due = () =>
      models.WhatsAppAutomationRun.updateMany({ status: 'waiting' }, { $set: { nextAt: new Date() } });
    await due();
    await tick();
    assert.equal(templateSends().length, 2);
    const again = (await runsOf(automation)).find((run) => run.status === 'waiting');
    assert.equal(again.journey.filter((entry) => entry.type === 'daily_limit').length, 1, 'said once');
    // A day later the first two no longer count.
    await models.WhatsAppAutomationSend.collection.updateMany(
      {},
      { $set: { at: new Date(Date.now() - 25 * 3_600_000) } },
    );
    await due();
    await tick();
    assert.equal(templateSends().length, 4);
  });

  it('picks up a short restart, but nothing from a long time off', async () => {
    const automation = await activeAutomation();
    await shopifyOrder(6201);
    const watchedAgo = (hours) =>
      models.WhatsAppAutomationCursor.updateMany(
        {},
        { $set: { watchedAt: new Date(Date.now() - hours * 3_600_000) } },
      );
    await watchedAgo(0.5);
    await tick();
    assert.equal(templateSends().length, 1, 'a restart of half an hour loses nothing');

    // Switched off for three hours; an order comes in and the first one is paid meanwhile.
    const paidLater = await activeAutomation({
      trigger: 'order_paid',
      name: 'Paid',
      steps: [send('s1', TPL.big_order_thanks, ORDER_MAPPING)],
    });
    config.whatsapp.automations.mode = 'off';
    const placedAt = new Date();
    const missed = await shopifyOrder(6202, { placedAt });
    await shopifyOrder(6201, { financial: 'paid', updatedAt: new Date(Date.now() + 1000) });
    await tick();
    await watchedAgo(3);
    config.whatsapp.automations.mode = 'live';
    await tick();
    await tick();
    assert.equal(templateSends().length, 1, 'nothing from the time it was off');

    // From now on everything works again. The order from the gap stays history, like any order from
    // before watching started.
    await shopifyOrder(6202, {
      phone: missed.phone,
      placedAt,
      financial: 'paid',
      updatedAt: new Date(Date.now() + 2000),
    });
    await shopifyOrder(6203, { financial: 'paid' });
    await tick();
    assert.equal((await sendsOf(automation)).length, 2);
    assert.equal((await sendsOf(paidLater)).length, 1);
  });
});

describe('WhatsApp automations: failures never send twice', () => {
  it('a timeout is unconfirmed, never retried, and settled by its callback id', async () => {
    const automation = await activeAutomation();
    sendAnswers = ['timeout'];
    await shopifyOrder(7001);
    await tick();
    await tick();
    assert.equal(templateSends().length, 1);
    const [record] = await sendsOf(automation);
    assert.equal(record.status, 'unconfirmed');
    assert.equal((await runsOf(automation))[0].status, 'failed');
    await webhook(
      statusWebhook([
        {
          id: 'wamid.late.1',
          status: 'delivered',
          timestamp: '1798000000',
          biz_opaque_callback_data: `vfi-automation:${record._id}`,
        },
      ]),
    );
    const settled = (await sendsOf(automation))[0];
    assert.equal(settled.status, 'delivered');
    assert.equal(settled.waMessageId, 'wamid.late.1');
  });

  it('retries only a temporary refusal; a permanent one fails once', async () => {
    const automation = await activeAutomation();
    sendAnswers = [metaError(400, 130429)];
    await shopifyOrder(7101);
    await tick();
    let [record] = await sendsOf(automation);
    assert.equal(record.status, 'retry_wait');
    await models.WhatsAppAutomationRun.updateMany({}, { $set: { nextAt: new Date() } });
    await tick();
    [record] = await sendsOf(automation);
    assert.equal(record.status, 'sent');
    assert.equal(record.attempts, 2);

    sendAnswers = [metaError(400, 131026)];
    await shopifyOrder(7102);
    await tick();
    await models.WhatsAppAutomationRun.updateMany({ status: 'waiting' }, { $set: { nextAt: new Date() } });
    await tick();
    const failed = (await sendsOf(automation)).find((item) => item.status === 'failed');
    assert.ok(failed);
    assert.equal(templateSends().length, 3);
  });

  it('recovers after a crash without resending', async () => {
    const automation = await activeAutomation();
    await shopifyOrder(7201);
    // Observe only, then pretend a worker claimed the journey and the message and died.
    const settings = await (
      await import('#modules/whatsapp/automation/automation.settings.js')
    ).loadAutomationSettings();
    await observers.observeOrders({ settings, owner: 'dead' });
    const [run] = await runsOf(automation);
    const old = new Date(Date.now() - 10 * 60_000);
    await models.WhatsAppAutomationRun.updateOne(
      { _id: run._id },
      { $set: { status: 'running', lock: { owner: 'dead', until: old } } },
    );
    await models.WhatsAppAutomationSend.collection.insertOne({
      automation: run.automation,
      run: run._id,
      brand: 'durfi',
      trigger: 'order_created',
      stepId: 's1',
      sendKey: `${run._id}:s1`,
      status: 'sending',
      dryRun: false,
      attempts: 1,
      at: old,
      createdAt: old,
      updatedAt: old,
    });
    await tick();
    assert.equal(templateSends().length, 0, 'never sent again');
    const [record] = await sendsOf(automation);
    assert.equal(record.status, 'unconfirmed');
    assert.equal((await runsOf(automation))[0].status, 'failed');
  });

  it('pauses itself when the Messaging account no longer matches the brand’s lock', async () => {
    const automation = await activeAutomation();
    await models.WhatsAppBrandSending.updateOne(
      { brand: 'durfi' },
      { $set: { independentLock: { messagingAccountId: '7770009999999', lockedAt: new Date() } } },
      { upsert: true },
    );
    await shopifyOrder(7301);
    await tick();
    assert.equal(templateSends().length, 0);
    const doc = await models.WhatsAppAutomation.findById(automation.id).lean();
    assert.equal(doc.status, 'paused');
    assert.match(doc.pauseReason, /independent/i);
    assert.equal((await runsOf(automation))[0].status, 'waiting', 'the journey waits');
  });

  it('skips chats another app (ConvertWay) owns', async () => {
    const automation = await activeAutomation();
    const order = await shopifyOrder(7401);
    const fields = phoneFields(order.phone);
    await models.WhatsAppConversation.create({
      phoneNumberId: DURFI,
      brand: 'durfi',
      phoneEnc: fields.phoneEnc,
      phoneHash: fields.phoneHash,
      standby: { since: new Date(), source: 'standby', at: new Date() },
    });
    await tick();
    assert.equal(templateSends().length, 0);
    assert.equal((await sendsOf(automation))[0].skipReason, 'read_only_chat');
  });
});

describe('WhatsApp automations: CRM triggers', () => {
  it('new leads, status changes (through the Leads API) and follow-up reminders that move', async () => {
    const welcome = await activeAutomation({
      trigger: 'lead_created',
      name: 'Welcome',
      steps: [
        send('s1', TPL.order_update, {
          'body:1': { source: 'lead.first_name' },
          'body:2': { text: 'enquiry' },
        }),
      ],
    });
    const followUp = await activeAutomation({
      trigger: 'lead_follow_up',
      name: 'Before the call',
      config: { minutesBefore: 30 },
      steps: [
        send('s1', TPL.order_update, {
          'body:1': { source: 'lead.first_name' },
          'body:2': { text: 'callback' },
        }),
      ],
    });
    const { lead } = await makeLead();
    await tick();
    assert.equal(templateSends().length, 1);
    assert.equal((await runsOf(welcome))[0].status, 'completed');

    // A History import is never "new".
    const { lead: history } = await makeLead();
    await models.Lead.updateOne({ _id: history._id }, { $set: { isHistory: true } });
    await tick();
    assert.equal((await runsOf(welcome)).length, 1);

    // Follow-up in two days through the real Leads API, then moved: the first reminder is cancelled.
    const inTwoDays = new Date(Date.now() + 2 * 86_400_000);
    const moved = await admin.api.post(`/leads/${lead._id}/status`, {
      status: 'follow_up',
      followUpAt: inTwoDays.toISOString(),
      note: 'Call back',
    });
    assert.equal(moved.status, 200, JSON.stringify(moved.body));
    await tick();
    const [reminder] = await runsOf(followUp);
    assert.equal(new Date(reminder.nextAt).getTime(), inTwoDays.getTime() - 30 * 60_000);
    const later = new Date(Date.now() + 3 * 86_400_000);
    await admin.api.post(`/leads/${lead._id}/status`, {
      status: 'follow_up',
      followUpAt: later.toISOString(),
      note: 'Moved',
    });
    await tick();
    await models.WhatsAppAutomationRun.updateOne(
      { _id: reminder._id },
      { $set: { nextAt: new Date(), dueAt: new Date() } },
    );
    await tick();
    const runs = await runsOf(followUp);
    assert.equal(runs.length, 2);
    assert.equal(runs[0].status, 'cancelled');
    assert.equal(runs[1].status, 'waiting');
    assert.equal(templateSends().length, 1, 'the moved reminder was never sent');
  });

  it('keywords from incoming WhatsApp messages, never a stop request', async () => {
    const automation = await activeAutomation({
      trigger: 'whatsapp_keyword',
      name: 'Price list',
      config: { keywords: ['price', 'catalogue'], match: 'contains' },
      steps: [
        send('s1', TPL.order_update, {
          'body:1': { source: 'lead.first_name' },
          'body:2': { text: 'price list' },
        }),
      ],
    });
    const { lead, phoneHash } = await makeLead();
    const fields = await models.Lead.findById(lead._id).select('phoneEnc').lean();
    const chat = await models.WhatsAppConversation.create({
      phoneNumberId: DURFI,
      brand: 'durfi',
      phoneEnc: fields.phoneEnc,
      phoneHash,
      lead: lead._id,
      lastInboundAt: new Date(),
    });
    const { encryptField } = await import('#utils/field-encryption.js');
    const incoming = (id, text) =>
      models.WhatsAppMessage.create({
        conversation: chat._id,
        waMessageId: id,
        direction: 'in',
        type: 'text',
        contentEnc: encryptField(JSON.stringify({ text })),
        status: 'received',
        at: new Date(),
      });
    await incoming('wamid.in.1', 'What is the PRICE of the queen size?');
    await incoming('wamid.in.2', 'STOP');
    await incoming('wamid.in.3', 'hello');
    await tick();
    const runs = await runsOf(automation);
    assert.equal(runs.length, 1);
    assert.equal(runs[0].event.data.keyword, 'price');
    assert.equal(templateSends().length, 1);
  });

  it('inactive leads: only those that went quiet after switching on, once per quiet spell', async () => {
    const automation = await activeAutomation({
      trigger: 'lead_inactive',
      name: 'Re-engage',
      config: { inactiveDays: 14 },
      steps: [send('s1', TPL.comeback_offer, { 'body:1': { source: 'lead.first_name' } })],
    });
    // Switched on 20 days ago (pretend), so leads quiet for 14–20 days qualify; 40 days is too old.
    await models.WhatsAppAutomation.updateOne(
      { _id: automation.id },
      { $set: { activatedAt: new Date(Date.now() - 20 * 86_400_000) } },
    );
    observers.forgetActiveAutomations();
    await makeLead({ consent: 'opted_in', lastActivityAt: new Date(Date.now() - 16 * 86_400_000) });
    await makeLead({ consent: 'opted_in', lastActivityAt: new Date(Date.now() - 40 * 86_400_000) });
    await makeLead({ consent: 'opted_in', lastActivityAt: new Date(Date.now() - 2 * 86_400_000) });
    await tick();
    await engine.resetEngineClock();
    await tick();
    assert.equal((await runsOf(automation)).length, 1);
    assert.equal(templateSends().length, 1);
  });
});

describe('WhatsApp automations: dry runs, previews, editing and history', () => {
  it('a dry run runs every step and sends nothing', async () => {
    config.whatsapp.automations.mode = 'dry_run';
    const automation = await activeAutomation({ mode: 'dry_run' });
    await shopifyOrder(8001);
    await tick();
    assert.equal(graphCalls.filter((call) => call.edge === 'messages').length, 0);
    const [record] = await sendsOf(automation);
    assert.equal(record.status, 'dry_run');
    assert.ok(record.previewEnc);
    assert.equal(await models.WhatsAppMessage.countDocuments({}), 0, 'nothing on any chat');
    const summary = (await builder.api.get('/whatsapp/automations/summary')).body.data;
    assert.equal(summary.totals.sent, 0);
    assert.equal(summary.totals.dryRun, 1);
  });

  it('previews a real order without sending or saving anything', async () => {
    const created = await builder.api.post('/whatsapp/automations', {
      name: 'Preview me',
      brand: 'durfi',
      trigger: { type: 'order_created' },
      steps: [send('s1', TPL.order_update, ORDER_MAPPING)],
    });
    const id = created.body.data.id;
    const order = await shopifyOrder(8101, { name: 'Meera Shah' });
    const samples = await builder.api.get(`/whatsapp/automations/${id}/samples`);
    assert.equal(samples.body.data.items[0].id, String(order.order));
    const preview = await builder.api.post(`/whatsapp/automations/${id}/preview`, {
      kind: 'order',
      subjectId: String(order.order),
    });
    assert.equal(preview.status, 200, JSON.stringify(preview.body));
    const [step] = preview.body.data.path;
    assert.equal(step.preview.body, 'Hi Meera, your order #D8101 is confirmed.');
    assert.equal(step.skip, null);
    assert.ok(!JSON.stringify(preview.body).includes(order.phone.slice(-10)), 'no full number');
    assert.equal(templateSends().length, 0);
    assert.equal(await models.WhatsAppAutomationRun.countDocuments({}), 0);
    assert.ok(await models.AuditLog.exists({ action: 'whatsapp.automation_run', targetId: id }));
  });

  it('editing needs a pause, ends its journeys, and needs approval again; archive and duplicate', async () => {
    const automation = await activeAutomation({
      steps: [
        { id: 'w1', type: 'wait', wait: { amount: 2, unit: 'days' } },
        send('s1', TPL.order_update, ORDER_MAPPING),
      ],
    });
    await shopifyOrder(8201);
    await tick();
    assert.equal((await runsOf(automation))[0].status, 'waiting');
    const refused = await builder.api.patch(`/whatsapp/automations/${automation.id}`, {
      quietHours: { enabled: true, start: '22:00', end: '08:00' },
    });
    assert.equal(refused.status, 409);
    await manager.api.post(`/whatsapp/automations/${automation.id}/pause`, { note: 'Changing copy' });
    const edited = await builder.api.patch(`/whatsapp/automations/${automation.id}`, {
      quietHours: { enabled: true, start: '22:00', end: '08:00' },
    });
    assert.equal(edited.status, 200, JSON.stringify(edited.body));
    assert.equal(edited.body.data.status, 'draft');
    assert.equal(edited.body.data.approval.current, false);
    assert.equal((await runsOf(automation))[0].endReason, 'automation_changed');

    const copy = await builder.api.post(`/whatsapp/automations/${automation.id}/duplicate`);
    assert.equal(copy.status, 201);
    assert.equal(copy.body.data.status, 'draft');
    assert.match(copy.body.data.name, /\(copy\)$/);
    const archived = await manager.api.post(`/whatsapp/automations/${automation.id}/archive`, {});
    assert.equal(archived.body.data.status, 'archived');
    const list = (await builder.api.get('/whatsapp/automations')).body.data.items;
    assert.deepEqual(
      list.map((item) => item.id),
      [copy.body.data.id],
      'archived ones are hidden by default',
    );
  });

  it('shows journeys and failures with masked numbers, and staff can stop a waiting journey', async () => {
    const automation = await activeAutomation({
      steps: [
        { id: 'w1', type: 'wait', wait: { amount: 1, unit: 'days' } },
        send('s1', TPL.order_update, ORDER_MAPPING),
      ],
    });
    const order = await shopifyOrder(8301, { name: 'Kavya Rao' });
    await tick();
    const runs = await builder.api.get(`/whatsapp/automations/${automation.id}/runs`);
    assert.equal(runs.status, 200);
    const [journey] = runs.body.data.items;
    assert.equal(journey.who.title, 'Kavya Rao', 'builder has customer.view');
    assert.ok(!JSON.stringify(runs.body).includes(order.phone.slice(-10)));
    const approverView = await approver.api.get(`/whatsapp/automations/${automation.id}/runs`);
    assert.notEqual(approverView.body.data.items[0].who.title, 'Kavya Rao', 'no customer.view: masked only');
    const detail = await builder.api.get(`/whatsapp/automations/runs/${journey.id}`);
    assert.equal(detail.body.data.journey[0].type, 'enrolled');
    assert.equal((await builder.api.post(`/whatsapp/automations/runs/${journey.id}/cancel`)).status, 403);
    const stopped = await manager.api.post(`/whatsapp/automations/runs/${journey.id}/cancel`);
    assert.equal(stopped.body.data.status, 'cancelled');
    const failures = await builder.api.get(`/whatsapp/automations/${automation.id}/failures`);
    assert.equal(failures.status, 200);
  });
});

describe('WhatsApp automations: performance', () => {
  it('10,000 new orders: enrolled once each and run through a dry run', { timeout: 600_000 }, async () => {
    config.whatsapp.automations.mode = 'dry_run';
    const automation = await activeAutomation({ mode: 'dry_run' });
    await setSettings({ maxPerContactPerDay: 20, maxPerContactPerWeek: 50 });
    const now = new Date();
    const customers = [];
    const orders = [];
    for (let i = 0; i < 10_000; i += 1) {
      const fields = phoneFields(`+9197${String(10_000_000 + i).padStart(8, '0')}`);
      customers.push({
        code: `C-PERF-${i}`,
        name: `Perf Customer ${i}`,
        ...fields,
        brands: ['durfi'],
        source: 'shopify',
      });
    }
    const inserted = await models.Customer.insertMany(customers, { lean: true });
    inserted.forEach((customer, i) => {
      orders.push({
        store: STORE.domain,
        brand: 'durfi',
        shopifyId: String(900_000 + i),
        number: `#P${i}`,
        customer: customer._id,
        buyer: { phoneHash: customer.phoneHash, named: true, issue: null }, // as a saved order has it
        placedAt: now,
        placedDay: '2026-12-27',
        shopifyUpdatedAt: now,
        createdAt: now,
        updatedAt: now,
        financialStatus: 'pending',
        fulfillmentStatus: 'unfulfilled',
        total: 12_000,
        items: [{ lineId: `${i}`, sku: 'DUR', title: 'Durfi Ortho', quantity: 1, unitPrice: 12_000 }],
      });
    });
    await models.Order.insertMany(orders, { lean: true });
    const settings = await (
      await import('#modules/whatsapp/automation/automation.settings.js')
    ).loadAutomationSettings({ fresh: true });
    const started = Date.now();
    let enrolled = 0;
    for (;;) {
      const result = await observers.observeOrders({ settings, owner: 'perf' });
      enrolled += result.started;
      if (!result.read) break;
    }
    const enrolMs = Date.now() - started;
    assert.equal(enrolled, 10_000);
    // A replay of the whole batch adds nothing.
    await models.Order.updateMany({ store: STORE.domain }, { $set: { updatedAt: new Date() } });
    for (;;) {
      const result = await observers.observeOrders({ settings, owner: 'perf' });
      assert.equal(result.started, 0);
      if (!result.read) break;
    }
    const runStarted = Date.now();
    for (;;) {
      const claimed = await runner.claimDue('perf', { limit: 500 });
      if (claimed.length === 0) break;
      await Promise.all(claimed.map((run) => runner.executeRun(run, { settings, owner: 'perf' })));
    }
    const runMs = Date.now() - runStarted;
    assert.equal(
      await models.WhatsAppAutomationSend.countDocuments({ automation: automation.id, status: 'dry_run' }),
      10_000,
    );
    assert.equal(
      await models.WhatsAppAutomationRun.countDocuments({ automation: automation.id, status: 'completed' }),
      10_000,
    );
    assert.equal(graphCalls.filter((call) => call.edge === 'messages').length, 0);
    // eslint-disable-next-line no-console -- the measured numbers, for docs/whatsapp-automations.md
    console.log(`10,000 orders: observed and enrolled in ${enrolMs} ms, journeys run (dry) in ${runMs} ms`);
  });
});
