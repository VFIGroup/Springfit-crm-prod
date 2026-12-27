/**
 * WhatsApp marketing end to end, on the real modules together: Templates -> Audience -> Campaigns ->
 * chats and leads, for all five brands. Covers what no single module can: a template written here,
 * approved by (a fake) Meta and used in a campaign; imported people with kept columns; STOP before,
 * during and between sends; renewed consent; two workers at once; the budget under concurrency;
 * crashes; and that costs come from Meta's delivery reports, never invented.
 * Meta is faked (no network); every id, number and name here is made up.
 */
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { after, before, beforeEach, describe, it, mock } from 'node:test';
import request from 'supertest';
import { API, startTestServer } from './helpers.js';

const APP_SECRET = 'test-main-app-secret';
const BRANDS = ['springfit', 'durfi', 'serta', 'simmons', 'amore'];
// Per brand: its number, its own Messaging account (templates and billing) and its token.
const NUMBER = Object.fromEntries(BRANDS.map((brand, i) => [brand, `${i + 1}110001110001`]));
const ACCOUNT = Object.fromEntries(BRANDS.map((brand, i) => [brand, `${i + 1}770007770007`]));
const TOKEN = Object.fromEntries(BRANDS.map((brand) => [brand, `${brand}-portfolio-token-000000`]));
const pairs = (map) => BRANDS.map((brand) => `${brand}=${map[brand]}`).join(',');

let server;
let config;
let m; // models by name
let engine;
let sync;
let library;
let phoneFields;
let nameKeysFor;
let resetSettingsCache;
let processInboundLeadsSoon;
let cleared;
let consentService;

// ---- Fake Meta ----

let graphCalls;
let metaTemplates; // account -> templates as Meta lists them
let onSend; // (call) => Response | undefined, before the default answer
let counter = 0;
const json = (status, value) =>
  new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
const realFetch = globalThis.fetch;

async function fakeGraph(input, init = {}) {
  const url = new URL(input);
  if (url.hostname === '127.0.0.1') return realFetch(input, init);
  if (url.hostname !== 'graph.facebook.com') throw new Error(`Unexpected host ${url.hostname}`);
  const method = init.method ?? 'GET';
  const value = typeof init.body === 'string' ? JSON.parse(init.body) : null;
  const [, , id, edge] = url.pathname.split('/');
  const call = { id, edge, method, body: value, token: url.searchParams.get('access_token') };
  graphCalls.push(call);
  if (edge === 'message_templates' && method === 'GET') {
    return json(200, { data: metaTemplates[id] ?? [] });
  }
  if (edge === 'message_templates') {
    const template = { ...value, id: String(900 + ++counter), status: 'PENDING' };
    (metaTemplates[id] ??= []).push(template);
    return json(200, { id: template.id, status: 'PENDING', category: value.category });
  }
  if (edge === 'messages') {
    if (value?.status === 'read') return json(200, { success: true });
    const answer = await onSend?.(call);
    if (answer) return answer;
    return json(200, { messaging_product: 'whatsapp', messages: [{ id: `wamid.mkt.${++counter}` }] });
  }
  if (!edge && url.searchParams.get('fields') === 'health_status') {
    return json(200, { health_status: { can_send_message: 'AVAILABLE', entities: [] }, id });
  }
  return json(400, { error: { message: 'Unsupported request', code: 100 } });
}
const sends = () => graphCalls.filter((call) => call.edge === 'messages' && call.body?.type === 'template');

const webhook = (value) => {
  const payload = JSON.stringify({
    object: 'whatsapp_business_account',
    entry: [{ changes: [{ field: 'messages', value: { messaging_product: 'whatsapp', ...value } }] }],
  });
  const signature = createHmac('sha256', APP_SECRET).update(payload).digest('hex');
  return request(server.app)
    .post(`${API}/webhooks/whatsapp`)
    .set('Content-Type', 'application/json')
    .set('X-Hub-Signature-256', `sha256=${signature}`)
    .send(payload);
};
const statuses = (brand, list) => webhook({ metadata: { phone_number_id: NUMBER[brand] }, statuses: list });
const incoming = (brand, phone, text, id = `wamid.in.${++counter}`) =>
  webhook({
    metadata: { phone_number_id: NUMBER[brand] },
    contacts: [{ profile: { name: 'Wendy Whats' }, wa_id: phone.slice(1) }],
    messages: [
      {
        from: phone.slice(1),
        id,
        timestamp: String(Math.floor(Date.now() / 1000)),
        type: 'text',
        text: { body: text },
      },
    ],
  });
const buttonTap = (brand, phone, buttonId, id = `wamid.tap.${++counter}`) =>
  webhook({
    metadata: { phone_number_id: NUMBER[brand] },
    contacts: [{ profile: { name: 'Wendy Whats' }, wa_id: phone.slice(1) }],
    messages: [
      {
        from: phone.slice(1),
        id,
        timestamp: String(Math.floor(Date.now() / 1000)),
        type: 'interactive',
        interactive: { type: 'button_reply', button_reply: { id: buttonId, title: 'Yes' } },
      },
    ],
  });
/** Waits until the queue worker has added a message to its chat. */
async function processed(id) {
  for (let i = 0; i < 200; i += 1) {
    await processInboundLeadsSoon();
    const item = await m.InboundLead.findOne({ externalId: id }).lean();
    if (item?.status === 'done') return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.fail(`message ${id} was not processed`);
}

// ---- Data ----

let phones = 0;
const nextPhone = () => `+9197${String(10_000_000 + ++phones)}`;
const OPTED_IN = { status: 'opted_in', source: 'website_form', at: new Date(), evidence: 'Test form' };

/** `n` people of a brand, each with a lead; opted in unless `optIn` is false. */
async function people(brand, n, { optIn = true, city = 'Pune', phones: given = [] } = {}) {
  const list = Array.from({ length: n }, (_, i) => {
    const phone = given[i] ?? nextPhone();
    return { phone, name: `Person ${i} Test`, phoneHash: phoneFields(phone).phoneHash };
  });
  await m.Lead.insertMany(
    list.map(({ phone, name }) => ({
      name,
      nameKeys: nameKeysFor(name),
      ...phoneFields(phone),
      brand,
      city,
      interest: 'Ortho mattress',
      source: 'meta',
      status: 'new',
      receivedAt: new Date(),
      lastEnquiryAt: new Date(),
    })),
  );
  const hashes = list.map((item) => item.phoneHash);
  await sync.syncPhones(hashes);
  if (optIn) {
    await m.AudienceContact.updateMany(
      { brand, phoneHash: { $in: hashes } },
      { $set: { consent: OPTED_IN } },
    );
  }
  return list;
}

const contactOf = (brand, phone) =>
  m.AudienceContact.findOne({ brand, phoneHash: phoneFields(phone).phoneHash }).lean();
const consentOf = async (brand, phone) => (await contactOf(brand, phone)).consent.status;

let dev;
let builder;
let approver;
let launcher;

const ok = (res, status = 200) => {
  assert.equal(res.status, status, JSON.stringify(res.body));
  return res.body.data;
};
const setRates = async (rates) => ok(await dev.api.patch('/whatsapp/campaigns/settings', { rates }));

/** A one-blank approved template at Meta, read into the library; answers its CRM id. */
async function approvedTemplate(brand, name = 'hello_offer', category = 'MARKETING') {
  (metaTemplates[ACCOUNT[brand]] ??= []).push({
    id: String(500 + ++counter),
    name,
    language: 'en',
    category,
    status: 'APPROVED',
    components: [
      {
        type: 'BODY',
        text: 'Hi {{1}}, there is news for you. Reply STOP to opt out.',
        example: { body_text: [['Asha']] },
      },
    ],
  });
  await library.syncBrandTemplates(brand);
  return String((await m.WhatsAppTemplate.findOne({ brand, name }).lean())._id);
}

/** A marketing campaign to these people, submitted and approved by someone else. */
async function approvedCampaign(brand, list, templateId) {
  const template = templateId ?? (await approvedTemplate(brand));
  const leads = await m.Lead.find({ brand, phoneHash: { $in: list.map((item) => item.phoneHash) } })
    .select('_id')
    .lean();
  const { id } = ok(
    await builder.api.post('/whatsapp/campaigns', { name: `Sale ${brand}`, brand, purpose: 'marketing' }),
    201,
  ).campaign;
  ok(
    await builder.api.patch(`/whatsapp/campaigns/${id}`, {
      templateId: template,
      selection: { leadIds: leads.map((lead) => String(lead._id)) },
    }),
  );
  ok(
    await builder.api.patch(`/whatsapp/campaigns/${id}`, {
      mappings: [{ part: 'body', key: '1', source: 'first_name', fallback: 'there' }],
    }),
  );
  ok(await builder.api.post(`/whatsapp/campaigns/${id}/submit`));
  return ok(await approver.api.post(`/whatsapp/campaigns/${id}/approval`, { decision: 'approve' })).campaign;
}
const launch = (campaign, body = {}) =>
  launcher.api.post(`/whatsapp/campaigns/${campaign.id}/launch`, {
    confirm: true,
    expectedRecipients: campaign.audience.recipients,
    ...body,
  });
async function running(brand, list, { budgetCap, templateId } = {}) {
  const campaign = await approvedCampaign(brand, list, templateId);
  ok(await launch(campaign, budgetCap === undefined ? { acknowledgeUnknownCost: true } : { budgetCap }));
  return campaign;
}
/** Tomorrow, as the wizard sends it (Kolkata wall-clock time). */
const tomorrow = () => new Date(Date.now() + 86_400_000 + 330 * 60_000).toISOString().slice(0, 16);
const makeDue = (campaign) =>
  m.WhatsAppCampaign.updateOne({ _id: campaign.id }, { $set: { 'schedule.at': new Date(Date.now() - 1) } });

const recipientsOf = (campaign) =>
  m.WhatsAppCampaignRecipient.find({ campaign: campaign.id }).sort({ _id: 1 }).lean();
const campaignDoc = (campaign) => m.WhatsAppCampaign.findById(campaign.id).lean();
const run = () => engine.runCampaignEngineOnce({ sliceMs: 60_000 });
async function engineSettings(set) {
  await m.WhatsAppCampaignSettings.updateOne({ key: 'default' }, { $set: set });
  resetSettingsCache();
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
    },
  });
  ({ config } = await import('#config/env.js'));
  const modules = await Promise.all([
    import('#modules/lead/lead.model.js'),
    import('#modules/whatsapp/whatsapp.model.js'),
    import('#modules/whatsapp/template.model.js'),
    import('#modules/whatsapp/send-status.model.js'),
    import('#modules/whatsapp/campaign/campaign.model.js'),
    import('#modules/audience/audience.model.js'),
    import('#modules/audience/consent.model.js'),
    import('#modules/integration/inbound-lead.model.js'),
  ]);
  m = Object.assign({}, server.models, ...modules);
  cleared = modules.flatMap((module) => Object.values(module).filter((item) => item?.modelName));
  engine = await import('#modules/whatsapp/campaign/campaign.engine.js');
  sync = await import('#modules/audience/audience.sync.js');
  library = await import('#modules/whatsapp/template-library.js');
  ({ resetSettingsCache } = await import('#modules/whatsapp/campaign/campaign.settings.js'));
  ({ phoneFields, nameKeysFor } = await import('#utils/contact.js'));
  ({ processInboundLeadsSoon } = await import('#modules/integration/inbound-lead.worker.js'));
  consentService = await import('#modules/audience/consent.service.js');
  await Promise.all(cleared.map((model) => model.init()));
  mock.method(globalThis, 'fetch', fakeGraph);

  const role = (slug, permissions) =>
    m.Role.create({ slug, name: slug, description: 'Test role', scope: 'all', permissions });
  await role('mkt-builder', [
    'campaign.view',
    'campaign.create',
    'lead.view',
    'audience.view',
    'audience.import',
    'audience.segment.create',
  ]);
  await role('mkt-approver', ['campaign.view', 'campaign.approve']);
  await role('mkt-launcher', ['campaign.view', 'campaign.launch', 'campaign.cancel']);
  dev = await server.signedIn({ role: 'super-admin', name: 'Dev Person' });
  builder = await server.signedIn({ role: 'mkt-builder', name: 'Bina Builder' });
  approver = await server.signedIn({ role: 'mkt-approver', name: 'Arjun Approver' });
  launcher = await server.signedIn({ role: 'mkt-launcher', name: 'Lata Launcher' });
});

beforeEach(async () => {
  graphCalls = [];
  metaTemplates = {};
  onSend = null;
  config.whatsapp.campaigns.mode = 'live';
  // The driver's own delete: some of these collections refuse changes through Mongoose on purpose.
  await Promise.all(cleared.map((model) => model.collection.deleteMany({})));
  await m.WhatsAppCampaignSettings.create({ key: 'default', batchSize: 50, messagesPerSecond: 1000 });
  resetSettingsCache();
});

after(async () => {
  await server?.stop();
});

describe('WhatsApp marketing: the whole way', () => {
  it('template, Meta’s approval, import, segments, campaign, approval, schedule, ticks, analytics', async () => {
    // A template written in the CRM goes to Durfi's own account only.
    const { draft } = ok(
      await dev.api.post('/whatsapp/templates/drafts', {
        brand: 'durfi',
        name: 'winter_offer',
        language: 'en',
        category: 'MARKETING',
        body: 'Hi {{1}}, use the code {{2}} for a gift from us this winter.',
        footer: 'Reply STOP to opt out',
        samples: { 'body:1': 'Asha', 'body:2': 'WINTER' },
      }),
      201,
    );
    ok(await dev.api.post(`/whatsapp/templates/drafts/${draft.id}/submit`));
    const posted = graphCalls.filter((call) => call.edge === 'message_templates' && call.method === 'POST');
    assert.deepEqual(
      posted.map((call) => call.id),
      [ACCOUNT.durfi],
    );
    await library.syncBrandTemplates('durfi');
    const listFor = async (brand) =>
      ok(await builder.api.get(`/whatsapp/campaigns/templates?brand=${brand}&purpose=marketing`)).templates;
    assert.equal((await listFor('durfi')).length, 0, 'waiting for approval: not offered');
    // Meta approves it; the library reads that.
    metaTemplates[ACCOUNT.durfi][0].status = 'APPROVED';
    await library.syncBrandTemplates('durfi');
    const [template] = await listFor('durfi');
    assert.equal(template.name, 'winter_offer');
    assert.equal((await listFor('serta')).length, 0, 'never offered to another brand');

    // A file with a kept column. Importing opts nobody in.
    const { import: file } = ok(
      await builder.api.post('/whatsapp/audience/imports', {
        brand: 'durfi',
        fileName: 'fair.csv',
        totalRows: 4,
        fields: ['phone', 'name', 'city'],
        columns: ['Code'],
      }),
      201,
    );
    ok(
      await builder.api.post(`/whatsapp/audience/imports/${file.id}/rows`, {
        rows: Array.from({ length: 4 }, (_, i) => ({
          rowNumber: i + 2,
          phone: nextPhone(),
          name: `Fair Guest ${i}`,
          city: 'Jaipur',
          columns: { Code: `GIFT${i}` },
        })),
      }),
    );
    ok(await builder.api.post(`/whatsapp/audience/imports/${file.id}/commit`));
    const row = await m.AudienceImportRow.findOne({ import: file.id }).lean();
    assert.ok(!JSON.stringify(row).includes('GIFT'), 'kept columns are encrypted');
    const guests = await m.AudienceContact.find({ imports: file.id }).lean();
    assert.equal(guests.length, 4);
    assert.ok(guests.every((contact) => contact.consent.status === 'unknown'));
    // Three of them ticked the brand's WhatsApp box on its website form.
    for (const contact of guests.slice(0, 3)) {
      await consentService.recordOptIn({
        brand: 'durfi',
        phoneHash: contact.phoneHash,
        source: 'website_form',
        reference: `website:fair-${contact._id}`,
        wordingText: 'Yes, send me Durfi offers on WhatsApp. Reply STOP to opt out.',
      });
    }

    // A dynamic segment (Pune), and a static one to leave out.
    const pune = await people('durfi', 3);
    const { segment: dynamic } = ok(
      await builder.api.post('/whatsapp/audience/segments', {
        brand: 'durfi',
        name: 'Pune',
        type: 'dynamic',
        conditions: {
          type: 'group',
          op: 'and',
          children: [{ type: 'rule', field: 'city', operator: 'equals', value: 'Pune' }],
        },
      }),
      201,
    );
    const { segment: leaveOut } = ok(
      await dev.api.post('/whatsapp/audience/segments', {
        brand: 'durfi',
        name: 'Leave out',
        type: 'static',
        contactIds: [String((await contactOf('durfi', pune[0].phone))._id)],
      }),
      201,
    );

    const { id } = ok(
      await builder.api.post('/whatsapp/campaigns', { name: 'Winter', brand: 'durfi', purpose: 'marketing' }),
      201,
    ).campaign;
    const { imports } = ok(await builder.api.get(`/whatsapp/campaigns/${id}/audience/imports`));
    assert.deepEqual(imports[0].columns, ['Code']);
    ok(
      await builder.api.patch(`/whatsapp/campaigns/${id}`, {
        templateId: template.id,
        selection: { segmentIds: [dynamic.id], excludeSegmentIds: [leaveOut.id], importIds: [file.id] },
      }),
    );
    ok(
      await builder.api.patch(`/whatsapp/campaigns/${id}`, {
        mappings: [
          { part: 'body', key: '1', source: 'first_name' },
          { part: 'body', key: '2', source: 'column', column: 'Code', fallback: 'WINTER' },
        ],
      }),
    );
    await setRates({ MARKETING: { inr: 0.8, note: 'Test rate' } });
    const preview = ok(await builder.api.post(`/whatsapp/campaigns/${id}/audience/preview`));
    assert.equal(preview.summary.eligible, 5, '2 in Pune and 3 guests');
    assert.equal(preview.summary.excluded.excluded_segment, 1);
    assert.equal(preview.summary.excluded.no_consent, 1);
    assert.equal(preview.cost.estimate, 4);
    // The segment is worked out again on submitting; from then on the list is fixed.
    await people('durfi', 1);
    const submitted = ok(await builder.api.post(`/whatsapp/campaigns/${id}/submit`)).campaign;
    assert.equal(submitted.audience.recipients, 6);
    await people('durfi', 2);
    const own = await builder.api.post(`/whatsapp/campaigns/${id}/approval`, { decision: 'approve' });
    assert.equal(own.status, 403);
    const { campaign: approved } = ok(
      await approver.api.post(`/whatsapp/campaigns/${id}/approval`, { decision: 'approve' }),
    );
    ok(await launch(approved, { budgetCap: 100, schedule: { mode: 'later', at: tomorrow() } }));
    await run();
    assert.equal(sends().length, 0, 'not before its time');
    await makeDue(approved);
    await run();
    const codes = sends().map((call) => call.body.template.components[0].parameters[1].text);
    assert.deepEqual(codes.sort(), ['GIFT0', 'GIFT1', 'GIFT2', 'WINTER', 'WINTER', 'WINTER']);

    // Ticks: twice, and out of order.
    const list = await recipientsOf(approved);
    const pricing = { billable: true, category: 'marketing' };
    const read = { id: list[0].waMessageId, status: 'read', timestamp: '1798700300' };
    const delivered = (i) => ({
      id: list[i].waMessageId,
      status: 'delivered',
      timestamp: '1798700200',
      pricing,
    });
    await statuses('durfi', [read, read]);
    await statuses('durfi', [
      delivered(0),
      delivered(1),
      { id: list[2].waMessageId, status: 'failed', timestamp: '1798700200', errors: [{ code: 131026 }] },
    ]);
    await statuses('durfi', [delivered(1)]);
    const { campaign } = ok(await builder.api.get(`/whatsapp/campaigns/${id}`));
    const { stats } = campaign;
    assert.deepEqual([stats.sent, stats.delivered, stats.read, stats.failed], [5, 2, 1, 1]);
    assert.deepEqual([stats.billable, stats.priced], [2, 2]);
    assert.equal(campaign.cost.recorded, 1.6, 'two reported billable at our rate; nothing for the rest');

    // Templates → Analytics counts the same six messages once.
    const analytics = ok(await dev.api.get('/whatsapp/templates/analytics?brand=durfi'));
    assert.deepEqual(analytics.origins, { campaign: 6 });
    assert.equal(analytics.totals.failed, 1);
    assert.equal(analytics.totals.read, 1);
  });

  it('sends each of the five brands from its own number, account and token', async () => {
    for (const brand of BRANDS) await running(brand, await people(brand, 2));
    await run();
    assert.equal(sends().length, 10);
    for (const call of sends()) {
      const brand = BRANDS.find((key) => NUMBER[key] === call.id);
      assert.equal(call.body.messaging_account_id, ACCOUNT[brand]);
      assert.equal(call.token, TOKEN[brand]);
      const contact = await contactOf(brand, `+${call.body.to}`);
      assert.ok(contact, 'to a person of that brand');
    }
    // One brand's template or segment can't go into another brand's campaign.
    const { campaign } = ok(
      await builder.api.post('/whatsapp/campaigns', { name: 'Mix up', brand: 'serta', purpose: 'marketing' }),
      201,
    );
    const durfiTemplate = await m.WhatsAppTemplate.findOne({ brand: 'durfi' }).lean();
    const wrongTemplate = await builder.api.patch(`/whatsapp/campaigns/${campaign.id}`, {
      templateId: String(durfiTemplate._id),
    });
    assert.equal(wrongTemplate.body.code, 'CAMPAIGN_TEMPLATE');
    const { segment } = ok(
      await dev.api.post('/whatsapp/audience/segments', {
        brand: 'durfi',
        name: 'Durfi people',
        type: 'static',
        contactIds: [String((await m.AudienceContact.findOne({ brand: 'durfi' }).lean())._id)],
      }),
      201,
    );
    ok(
      await builder.api.patch(`/whatsapp/campaigns/${campaign.id}`, {
        selection: { segmentIds: [segment.id] },
      }),
    );
    const wrongSegment = await builder.api.post(`/whatsapp/campaigns/${campaign.id}/audience/preview`);
    assert.equal(wrongSegment.body.code, 'SEGMENT_WRONG_BRAND');
  });

  it('stops, and never uses another account, when the brand’s account isn’t the launched one', async () => {
    const campaign = await running('amore', await people('amore', 2));
    await m.WhatsAppCampaign.updateOne(
      { _id: campaign.id },
      { $set: { 'sending.messagingAccountId': ACCOUNT.durfi } },
    );
    await run();
    assert.equal(sends().length, 0);
    const doc = await campaignDoc(campaign);
    assert.equal(doc.status, 'paused');
    assert.equal(doc.paused.reason, 'profile_changed');
  });
});

describe('WhatsApp marketing: STOP', () => {
  it('opts out at once for that brand, with evidence, once per message; lead and chat go on', async () => {
    const [person] = await people('durfi', 1);
    const copy = await m.Lead.findOne({ phoneHash: person.phoneHash }).lean();
    delete copy._id;
    await m.Lead.create({ ...copy, brand: 'serta' });
    await sync.syncPhones([person.phoneHash]);
    await m.AudienceContact.updateMany({ phoneHash: person.phoneHash }, { $set: { consent: OPTED_IN } });

    assert.equal((await incoming('durfi', person.phone, ' Stop! ', 'wamid.stop.1')).status, 200);
    const contact = await contactOf('durfi', person.phone);
    assert.equal(contact.consent.status, 'opted_out', 'before the queue got to it');
    assert.equal(contact.consent.source, 'whatsapp_stop');
    assert.equal(await consentOf('serta', person.phone), 'opted_in', 'per brand');
    await processed('wamid.stop.1');
    await incoming('durfi', person.phone, 'Stop!', 'wamid.stop.1');
    const events = await m.AudienceConsentEvent.find({ contact: contact._id }).lean();
    assert.equal(events.length, 1);
    assert.equal(events[0].from, 'opted_in');
    assert.match(events[0].evidence, /stop/i);
    assert.ok(
      await m.AuditLog.exists({ action: 'audience.consent_update', targetId: String(contact._id) }),
      'in the audit log',
    );

    const chat = await m.WhatsAppConversation.findOne({ phoneHash: person.phoneHash, brand: 'durfi' }).lean();
    assert.ok(chat.lead);
    assert.equal(await m.WhatsAppMessage.countDocuments({ conversation: chat._id }), 1);
    ok(await dev.api.post(`/whatsapp/leads/${chat.lead}/messages`, { text: 'Noted, no more offers.' }), 201);
  });

  it('a first message that says STOP: a lead as always, already opted out', async () => {
    const phone = nextPhone();
    await incoming('serta', phone, 'UNSUBSCRIBE', 'wamid.stop.new');
    assert.equal(await consentOf('serta', phone), 'opted_out');
    await processed('wamid.stop.new');
    const lead = await m.Lead.findOne({ brand: 'serta', phoneHash: phoneFields(phone).phoneHash }).lean();
    assert.ok(lead);
    await sync.syncPhones([lead.phoneHash]);
    const contact = await contactOf('serta', phone);
    assert.equal(contact.consent.status, 'opted_out');
    assert.equal(String(contact.lead), String(lead._id));
  });

  it('knows a request to stop from a sentence that only mentions it', async () => {
    const { isOptOutText, replyTextOf } = await import('#modules/audience/opt-out.keywords.js');
    const yes = ['STOP', 'stop.', 'Please STOP 🙏', 'Unsubscribe', 'band karo', 'बंद करो', 'Stop offers'];
    for (const text of yes) assert.ok(isOptOutText(text), text);
    const no = ['Do not stop my delivery', 'Is there a bus stop near you?', 'cancel', 'non stop', '', null];
    for (const text of no) assert.ok(!isOptOutText(text), String(text));
    assert.equal(replyTextOf({ type: 'button', button: { text: 'Stop offers' } }), 'Stop offers');
    assert.equal(replyTextOf({ type: 'image', image: { caption: 'stop' } }), null);
  });

  it('nothing they write opts them back in; only their own Yes on a new consent request', async () => {
    const [person] = await people('durfi', 1);
    await incoming('durfi', person.phone, 'stop', 'wamid.stop.2');
    for (const [i, text] of ['START', 'Yes I want offers', 'Price of ortho?'].entries()) {
      await incoming('durfi', person.phone, text, `wamid.back.${i}`);
      await processed(`wamid.back.${i}`);
    }
    await sync.syncPhones([person.phoneHash]);
    assert.equal(await consentOf('durfi', person.phone), 'opted_out');
    // Staff can't opt anyone in by hand.
    const manual = await dev.api.post('/whatsapp/audience/contacts/consent', {
      contactIds: [String((await contactOf('durfi', person.phone))._id)],
      status: 'opted_in',
      source: 'phone_call',
      purpose: 'Offers on WhatsApp',
      evidence: 'Asked on the phone to get offers again',
    });
    assert.equal(manual.status, 400);
    // Their STOP was a while ago (Meta's message times are to the second).
    await m.AudienceContact.updateOne(
      { brand: 'durfi', phoneHash: person.phoneHash },
      { $set: { 'consent.optedOutAt': new Date(Date.now() - 60_000) } },
    );

    ok(
      await dev.api.post('/whatsapp/audience/consent/wordings', {
        brand: 'durfi',
        channel: 'whatsapp_button',
        text: 'Would you like Durfi offers and news on WhatsApp? You can reply STOP at any time to opt out.',
        yesLabel: 'Yes, send offers',
        noLabel: 'No thanks',
      }),
      201,
    );
    const lead = await m.Lead.findOne({ brand: 'durfi', phoneHash: person.phoneHash }).lean();
    const url = `/whatsapp/leads/${lead._id}/consent`;
    const status = ok(await dev.api.get(url));
    assert.equal(status.canAsk, true);
    assert.equal(status.needsResubscribeConfirm, true);
    assert.equal((await dev.api.post(url, {})).body.code, 'CONSENT_RESUBSCRIBE_CONFIRM');
    ok(await dev.api.post(url, { resubscribeRequest: true }), 201);
    const asked = graphCalls.filter((call) => call.edge === 'messages' && call.body?.type === 'interactive');
    assert.equal(asked.length, 1);
    const buttons = asked[0].body.interactive.action.buttons.map((button) => button.reply);
    assert.deepEqual(
      buttons.map((button) => button.title),
      ['Yes, send offers', 'No thanks'],
    );
    assert.equal(await consentOf('durfi', person.phone), 'opted_out', 'asking changes nothing');

    await buttonTap('durfi', person.phone, buttons[0].id, 'wamid.tap.yes');
    await processed('wamid.tap.yes');
    const contact = await contactOf('durfi', person.phone);
    assert.equal(contact.consent.status, 'opted_in');
    assert.equal(contact.consent.source, 'whatsapp_button');
    assert.equal(contact.consent.wordingVersion, 1);
    // Meta delivers the old STOP again: already handled, so the renewed consent stands.
    await incoming('durfi', person.phone, 'stop', 'wamid.stop.2');
    assert.equal(await consentOf('durfi', person.phone), 'opted_in');
    // A new STOP counts, and tapping the old request again doesn't undo it.
    await incoming('durfi', person.phone, 'stop', 'wamid.stop.3');
    assert.equal(await consentOf('durfi', person.phone), 'opted_out');
    await buttonTap('durfi', person.phone, buttons[0].id, 'wamid.tap.again');
    await processed('wamid.tap.again');
    assert.equal(await consentOf('durfi', person.phone), 'opted_out');
  });

  it('a STOP beats a form opt-in that was being saved at that moment', async () => {
    for (let i = 0; i < 5; i += 1) {
      const [person] = await people('durfi', 1, { optIn: false });
      const optIn = consentService.recordOptIn({
        brand: 'durfi',
        phoneHash: person.phoneHash,
        source: 'website_form',
        reference: `website:race-${i}`,
      });
      await Promise.all([optIn, incoming('durfi', person.phone, 'STOP', `wamid.stop.race.${i}`)]);
      assert.equal(await consentOf('durfi', person.phone), 'opted_out');
    }
  });

  it('while a campaign is sending: skipped, even when already claimed for this batch', async () => {
    const list = await people('durfi', 8);
    const campaign = await running('durfi', list);
    const order = await recipientsOf(campaign);
    const person = list.find((item) => item.phoneHash === order[5].phoneHash);
    onSend = async () => {
      if (sends().length === 2) await incoming('durfi', person.phone, 'STOP', 'wamid.stop.mid');
    };
    await run();
    assert.equal(sends().length, 7);
    assert.ok(!sends().some((call) => call.body.to === person.phone.slice(1)));
    const skipped = (await recipientsOf(campaign))[5];
    assert.equal(skipped.status, 'skipped');
    assert.equal(skipped.skipReason, 'opted_out');
    assert.equal((await campaignDoc(campaign)).status, 'completed');
  });

  it('for scheduled and paused campaigns, and for the do-not-contact list', async () => {
    const list = await people('durfi', 4);
    const campaign = await approvedCampaign('durfi', list);
    ok(
      await launch(campaign, {
        acknowledgeUnknownCost: true,
        schedule: { mode: 'later', at: tomorrow() },
      }),
    );
    await incoming('durfi', list[0].phone, 'STOP');
    await makeDue(campaign);
    await engineSettings({ batchSize: 1 });
    // Pause after the first message, then a complaint and another STOP.
    onSend = () =>
      m.WhatsAppCampaign.updateOne(
        { _id: campaign.id },
        { $set: { status: 'paused', paused: { reason: 'manual', at: new Date() } } },
      ).then(() => undefined);
    await run();
    assert.equal(sends().length, 1);
    const left = list.slice(1).filter((item) => item.phone.slice(1) !== sends()[0].body.to);
    ok(
      await dev.api.post('/whatsapp/audience/suppression', {
        contactIds: [String((await contactOf('durfi', left[0].phone))._id)],
        reason: 'complaint',
      }),
    );
    await incoming('durfi', left[1].phone, 'STOP');
    onSend = null;
    ok(await launcher.api.post(`/whatsapp/campaigns/${campaign.id}/resume`, {}));
    await run();
    assert.equal(sends().length, 1);
    const reasons = (await recipientsOf(campaign)).map((item) => item.skipReason).filter(Boolean);
    assert.deepEqual(reasons.sort(), ['blocked', 'opted_out', 'opted_out']);
  });

  it('staff can’t send marketing templates to someone who opted out; utility ones still go', async () => {
    const [person] = await people('durfi', 1);
    await incoming('durfi', person.phone, 'STOP', 'wamid.stop.chat');
    await processed('wamid.stop.chat');
    const lead = await m.Lead.findOne({ phoneHash: person.phoneHash }).lean();
    const offer = await approvedTemplate('durfi', 'chat_offer');
    const update = await approvedTemplate('durfi', 'order_update', 'UTILITY');
    const send = (id, sendKey) =>
      dev.api.post(`/whatsapp/leads/${lead._id}/templates/send`, {
        template: { id },
        values: { 'body:1': 'Asha' },
        confirm: { leadId: String(lead._id), brand: 'durfi' },
        sendKey,
      });
    const refused = await send(offer, 'key-offer-0001');
    assert.equal(refused.body.code, 'WHATSAPP_OPTED_OUT', JSON.stringify(refused.body));
    assert.equal(sends().length, 0);
    ok(await send(update, 'key-update-0001'), 201);
    assert.equal(sends().length, 1);
  });
});

describe('WhatsApp marketing: several workers, crashes and money', () => {
  it('keeps to one rate per number, whichever worker or campaign asks', async () => {
    await engineSettings({ messagesPerSecond: 20 });
    const templateId = await approvedTemplate('durfi');
    const first = await running('durfi', await people('durfi', 10), { templateId });
    const second = await running('durfi', await people('durfi', 10), { templateId });
    const times = [];
    onSend = () => void times.push(Date.now());
    await Promise.all([run(), run()]);
    assert.equal(sends().length, 20);
    // 20 messages at 20 a second are 19 gaps of 50 ms (less a little timer slack).
    const took = times.at(-1) - times[0];
    assert.ok(took >= 880, `took ${took} ms`);
    assert.equal((await campaignDoc(first)).status, 'completed');
    assert.equal((await campaignDoc(second)).status, 'completed');
  });

  it('never goes over the budget: several workers, timeouts, a dead worker, then a raise', async () => {
    await setRates({ MARKETING: { inr: 1 } });
    await engineSettings({ batchSize: 3 });
    const campaign = await running('durfi', await people('durfi', 30), { budgetCap: 10 });
    let n = 0;
    onSend = () => {
      n += 1;
      // Every third answer never comes: that message may have been sent and charged.
      if (n % 3 === 0) throw Object.assign(new Error('timed out'), { name: 'TimeoutError' });
    };
    await engine.runCampaignEngineOnce({ sliceMs: 1 });
    // As if this worker died: its lease ran out and its count of the money is wrong.
    await m.WhatsAppCampaign.updateOne(
      { _id: campaign.id },
      {
        $set: {
          lock: { owner: 'dead', until: new Date(Date.now() - 1) },
          'cost.reserved': 0,
          'cost.reservedInr': 0,
        },
      },
    );
    await Promise.all([run(), run(), run(), run()]);
    await run();
    assert.equal(sends().length, 10, 'unanswered ones count as spent');
    const doc = await campaignDoc(campaign);
    assert.equal(doc.status, 'paused');
    assert.equal(doc.paused.reason, 'budget_reached');
    const count = (...list) =>
      m.WhatsAppCampaignRecipient.countDocuments({ campaign: campaign.id, status: { $in: list } });
    assert.equal(await count('sent', 'unknown'), 10);
    assert.equal(await count('pending'), 20);
    const refused = await launcher.api.post(`/whatsapp/campaigns/${campaign.id}/resume`, {});
    assert.equal(refused.body.code, 'CAMPAIGN_BUDGET');
    onSend = null;
    ok(await launcher.api.post(`/whatsapp/campaigns/${campaign.id}/resume`, { budgetCap: 15 }));
    await Promise.all([run(), run()]);
    assert.equal(sends().length, 15);
  });

  it('a message WhatsApp refused gives its money back', async () => {
    await setRates({ MARKETING: { inr: 1 } });
    const campaign = await running('durfi', await people('durfi', 6), { budgetCap: 3 });
    let n = 0;
    onSend = () => ((n += 1) <= 2 ? json(400, { error: { message: 'x', code: 131026 } }) : undefined);
    await run();
    const list = await recipientsOf(campaign);
    assert.equal(list.filter((item) => item.status === 'failed').length, 2);
    assert.equal(list.filter((item) => item.status === 'sent').length, 3);
    const doc = await campaignDoc(campaign);
    assert.equal(doc.paused.reason, 'budget_reached');
    assert.equal(doc.cost.reserved, 3);
    assert.equal(doc.cost.reservedInr, 3);
  });

  it('a worker that lost its lease stops before the next message; nobody gets it twice', async () => {
    const campaign = await running('durfi', await people('durfi', 6));
    let taken = false;
    onSend = async () => {
      if (taken || sends().length !== 2) return;
      taken = true;
      await m.WhatsAppCampaign.updateOne(
        { _id: campaign.id },
        { $set: { lock: { owner: 'someone-else', until: new Date(Date.now() + 60_000) } } },
      );
    };
    await run();
    assert.equal(sends().length, 2);
    await m.WhatsAppCampaign.updateOne({ _id: campaign.id }, { $set: { 'lock.until': new Date(1) } });
    await run();
    assert.equal(sends().length, 6);
    assert.equal(new Set(sends().map((call) => call.body.to)).size, 6);
  });

  it('after a crash: claimed but not begun goes again; begun is never sent again', async () => {
    const campaign = await running('durfi', await people('durfi', 4));
    const list = await recipientsOf(campaign);
    const claim = { status: 'sending', attemptId: 'dead', attempts: 1, claimedAt: new Date() };
    await m.WhatsAppCampaignRecipient.updateOne({ _id: list[0]._id }, { $set: claim });
    await m.WhatsAppCampaignRecipient.updateOne(
      { _id: list[1]._id },
      { $set: { ...claim, sendingAt: new Date() } },
    );
    await m.WhatsAppCampaign.updateOne(
      { _id: campaign.id },
      { $set: { lock: { owner: 'dead', until: new Date(Date.now() - 1) } } },
    );
    await run();
    assert.deepEqual(
      (await recipientsOf(campaign)).map((item) => item.status),
      ['sent', 'unknown', 'sent', 'sent'],
    );
    assert.equal(sends().length, 3);
  });

  it('cancelled while a dead worker held people: settled, never sent', async () => {
    const campaign = await running('durfi', await people('durfi', 3));
    const [first] = await recipientsOf(campaign);
    await m.WhatsAppCampaignRecipient.updateOne(
      { _id: first._id },
      { $set: { status: 'sending', attemptId: 'dead', attempts: 1 } },
    );
    await m.WhatsAppCampaign.updateOne(
      { _id: campaign.id },
      { $set: { lock: { owner: 'dead', until: new Date(Date.now() - 1) } } },
    );
    ok(await launcher.api.post(`/whatsapp/campaigns/${campaign.id}/cancel`, {}));
    await run();
    assert.deepEqual(
      (await recipientsOf(campaign)).map((item) => item.status),
      ['cancelled', 'cancelled', 'cancelled'],
    );
    assert.equal(sends().length, 0);
  });

  it('stops for good when the template was edited at WhatsApp after approval', async () => {
    const campaign = await running('durfi', await people('durfi', 2));
    metaTemplates[ACCOUNT.durfi][0].components[0].text = 'Hi {{1}}, something else entirely.';
    await library.syncBrandTemplates('durfi');
    await run();
    const doc = await campaignDoc(campaign);
    assert.equal(doc.status, 'failed');
    assert.equal(doc.failure.reason, 'template_changed');
    assert.equal(sends().length, 0);
  });

  it('counts a cost only from Meta’s reports, and shows messages charged as another category', async () => {
    await setRates({ MARKETING: { inr: 1 }, UTILITY: { inr: 0.1 } });
    const campaign = await running('durfi', await people('durfi', 4), { budgetCap: 10 });
    await run();
    const view = async () => ok(await builder.api.get(`/whatsapp/campaigns/${campaign.id}`)).campaign;
    const before = await view();
    assert.equal(before.cost.recorded, 0, 'sent, but nothing reported yet');
    assert.equal(before.cost.priced, 0);
    const list = await recipientsOf(campaign);
    const tick = (i, pricing) => ({
      id: list[i].waMessageId,
      status: 'delivered',
      timestamp: '1798700200',
      pricing,
    });
    await statuses('durfi', [
      tick(0, { billable: true, category: 'marketing' }),
      tick(1, { billable: false, category: 'marketing', type: 'free_entry_point' }),
      tick(2, { billable: true, category: 'utility' }),
      tick(3, undefined),
    ]);
    const { cost, stats } = await view();
    assert.equal(stats.delivered, 4);
    // The one charged as utility counts at the utility rate.
    assert.deepEqual([cost.billable, cost.billableOther, cost.priced, cost.recorded], [1, 1, 3, 1.1]);
    assert.equal(cost.recordedUnknown, 0);
  });

  it('counts the budget at each country’s own rate, not India’s for everyone', async () => {
    await setRates({ MARKETING: { inr: null }, UTILITY: { inr: null } });
    const india = await people('durfi', 2);
    const uae = await people('durfi', 1, { phones: ['+971501234567'] });
    const { rateAt } = await import('#modules/whatsapp/pricing/pricing.service.js');
    const rate = (market) => rateAt({ category: 'marketing', market }).inr;
    const total = 2 * rate('India') + rate('United Arab Emirates');
    const campaign = await approvedCampaign('durfi', [...india, ...uae]);
    assert.equal(campaign.cost.estimate, Math.round(total * 100) / 100);
    assert.equal(campaign.cost.available, true);
    assert.deepEqual(
      campaign.cost.rates.map((row) => [row.market, row.count, row.source]),
      [
        ['India', 2, 'meta_rate_card'],
        ['United Arab Emirates', 1, 'meta_rate_card'],
      ],
    );
    // Enough for both Indian numbers, or for three at India's rate; not for the one in the UAE.
    ok(await launch(campaign, { budgetCap: 3 }));
    await run();
    assert.equal(sends().length, 2);
    const doc = await campaignDoc(campaign);
    assert.equal(doc.paused.reason, 'budget_reached');
    ok(await launcher.api.post(`/whatsapp/campaigns/${campaign.id}/resume`, { budgetCap: 10 }));
    await run();
    assert.equal(sends().length, 3);
    const { cost } = ok(await builder.api.get(`/whatsapp/campaigns/${campaign.id}`)).campaign;
    assert.equal(cost.spent, Math.round(total * 100) / 100);
    const messages = await m.WhatsAppMessage.find({ campaign: campaign.id }).sort({ _id: 1 }).lean();
    assert.deepEqual(
      messages.map((message) => [message.template.market, message.template.rate]),
      [
        ['India', rate('India')],
        ['India', rate('India')],
        ['United Arab Emirates', rate('United Arab Emirates')],
      ],
    );
  });

  it('a message without a known rate never gets past a budget', async () => {
    const { resetPricing } = await import('#modules/whatsapp/pricing/pricing.service.js');
    await setRates({ MARKETING: { inr: 1 } });
    const list = await people('durfi', 3);
    const uae = await people('durfi', 1, { phones: ['+971501234568'] });
    try {
      resetPricing({ rateCards: [] }); // only India has a rate: the business's own
      const campaign = await approvedCampaign('durfi', [...list, ...uae]);
      assert.equal(campaign.cost.estimate, null, 'no sum that leaves someone out');
      assert.equal(campaign.cost.unpriced, 1);
      const refused = await launch(campaign, { budgetCap: 100, acknowledgeUnknownCost: true });
      assert.equal(refused.body.code, 'CAMPAIGN_COST_UNKNOWN');
      assert.match(refused.body.message, /1 recipient \(United Arab Emirates\)/);
      assert.equal((await launch(campaign)).body.code, 'CAMPAIGN_COST_UNKNOWN');
      ok(await launch(campaign, { acknowledgeUnknownCost: true }));
      // Even if a cap gets there another way, the engine stops at the message without a rate.
      await m.WhatsAppCampaign.updateOne({ _id: campaign.id }, { $set: { 'cost.budgetCap': 100 } });
      await run();
      assert.equal(sends().length, 3);
      const doc = await campaignDoc(campaign);
      assert.equal(doc.status, 'paused');
      assert.equal(doc.paused.reason, 'cost_unknown');
      const resumed = await launcher.api.post(`/whatsapp/campaigns/${campaign.id}/resume`, {});
      assert.equal(resumed.body.code, 'CAMPAIGN_COST_UNKNOWN');
      ok(await launcher.api.post(`/whatsapp/campaigns/${campaign.id}/resume`, { budgetCap: null }));
      await run();
      assert.equal(sends().length, 4);
      const { cost } = ok(await builder.api.get(`/whatsapp/campaigns/${campaign.id}`)).campaign;
      assert.equal(cost.spent, null, 'not known, and not ₹3');
    } finally {
      resetPricing();
    }
  });

  it('keeps what was spent when rates change, and sends the rest at the new rate', async () => {
    await setRates({ MARKETING: { inr: 1 } });
    const campaign = await running('durfi', await people('durfi', 4), { budgetCap: 2 });
    await run();
    assert.equal(sends().length, 2);
    await setRates({ MARKETING: { inr: 3 } });
    const view = async () => ok(await builder.api.get(`/whatsapp/campaigns/${campaign.id}`)).campaign.cost;
    assert.equal((await view()).spent, 2, 'the past keeps its rate');
    const resume = (budgetCap) =>
      launcher.api.post(`/whatsapp/campaigns/${campaign.id}/resume`, { budgetCap });
    assert.equal((await resume(4)).body.code, 'CAMPAIGN_BUDGET', '2 spent + 3 for the next is over 4');
    ok(await resume(5));
    await run();
    assert.equal(sends().length, 3);
    assert.equal((await view()).spent, 5);
    assert.deepEqual(
      (await recipientsOf(campaign)).map((item) => item.rate),
      [1, 1, 3, 3],
    );
  });

  it('a campaign launched before rates were kept per person still holds its budget', async () => {
    await setRates({ MARKETING: { inr: 1 } });
    const campaign = await running('durfi', await people('durfi', 4), { budgetCap: 2 });
    await m.WhatsAppCampaign.updateOne(
      { _id: campaign.id },
      { $unset: { 'cost.rates': 1, 'cost.reservedInr': 1 } },
    );
    await m.WhatsAppCampaignRecipient.updateMany(
      { campaign: campaign.id },
      { $unset: { rate: 1, market: 1 } },
    );
    await run();
    assert.equal(sends().length, 2);
    assert.equal((await campaignDoc(campaign)).paused.reason, 'budget_reached');
    assert.equal(ok(await builder.api.get(`/whatsapp/campaigns/${campaign.id}`)).campaign.cost.spent, 2);
  });

  it('stops when WhatsApp moved the template to another category: its price is not the approved one', async () => {
    const campaign = await running('durfi', await people('durfi', 2), { budgetCap: 10 });
    metaTemplates[ACCOUNT.durfi][0].category = 'UTILITY';
    await library.syncBrandTemplates('durfi');
    await run();
    const doc = await campaignDoc(campaign);
    assert.equal(doc.status, 'failed');
    assert.equal(doc.failure.reason, 'template_changed');
    assert.equal(sends().length, 0);
  });

  it('refuses a rate of 0: messages would look free and a budget endless', async () => {
    const res = await dev.api.patch('/whatsapp/campaigns/settings', { rates: { MARKETING: { inr: 0 } } });
    assert.equal(res.status, 400);
    // One saved by an older version counts as not set.
    await engineSettings({ 'rates.MARKETING': { inr: 0 } });
    const { settings } = ok(await dev.api.get('/whatsapp/campaigns/settings'));
    assert.equal(settings.pricing.rates.MARKETING.source, 'meta_rate_card');
    assert.ok(settings.pricing.rates.MARKETING.inr > 0);
  });

  it('switched off: campaigns stop, customer service goes on', async () => {
    const campaign = await running('durfi', await people('durfi', 1));
    config.whatsapp.campaigns.mode = 'off';
    await run();
    assert.equal(sends().length, 0);
    assert.equal((await campaignDoc(campaign)).paused.reason, 'sending_off');
    const [person] = await people('durfi', 1);
    await incoming('durfi', person.phone, 'Hello', 'wamid.hello');
    await processed('wamid.hello');
    const lead = await m.Lead.findOne({ phoneHash: person.phoneHash }).lean();
    ok(await dev.api.post(`/whatsapp/leads/${lead._id}/messages`, { text: 'Hello!' }), 201);
  });
});
