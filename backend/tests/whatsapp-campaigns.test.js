/**
 * WhatsApp campaigns (modules/whatsapp/campaign): permissions and brand isolation, the wizard's
 * steps, the audience through the real Audience module and Templates library, approval, launch guards, the engine
 * (batches, retries, ambiguous timeouts, restart recovery, pause/resume/cancel, scheduling,
 * budget, consent recheck, concurrency), delivery tracking from webhooks, export, and a 10,000
 * recipient run. Meta is faked (no network); every id, number and secret here is made up.
 */
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { after, before, beforeEach, describe, it, mock } from 'node:test';
import request from 'supertest';
import { API, startTestServer } from './helpers.js';

const APP_SECRET = 'test-main-app-secret';
const MAIN_TOKEN = 'main-system-user-token-000000';
const DURFI_TOKEN = 'durfi-portfolio-token-000000';
const DURFI_SECRET = 'durfi-app-secret-0000000000';

const SPRINGFIT = '1110001110001'; // legacy (partner billing): never used by campaigns
const DURFI = '2220002220002';
const SERTA = '4440004440004';
const SPRINGFIT_WABA = '9990009990009';
const DURFI_ACCOUNT = '7770007770007'; // Durfi's own, independently billed Messaging account
const SERTA_ACCOUNT = '7770007770008';

let server;
let config;
let Lead;
let Role;
let Team;
let AuditLog;
let WhatsAppConversation;
let WhatsAppMessage;
let WhatsAppCampaign;
let WhatsAppCampaignRecipient;
let engine;
let refreshBrandTemplates;
let syncPhones;
let AudienceContact;
let optOutByPhone;
let cleared; // every collection a test starts without
let resetSettingsCache;
let phoneFields;
let nameKeysFor;
let processInboundLeadsSoon;
let InboundLead;

// ---- Fake Graph API ----

let graphCalls;
let sendAnswers; // queued answers for POST /messages: { status, body } | 'timeout'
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
    if (body?.status === 'read') return json(200, { success: true });
    const answer = sendAnswers.shift();
    if (answer === 'timeout')
      throw Object.assign(new Error('The operation timed out'), { name: 'TimeoutError' });
    if (answer) return json(answer.status, answer.body);
    return json(200, { messaging_product: 'whatsapp', messages: [{ id: `wamid.cmp.${++outCounter}` }] });
  }
  if (edge === 'message_templates') return json(200, { data: metaTemplates[id] ?? [] });
  if (edge === 'media') return json(200, { id: `media-up-${graphCalls.length}` });
  if (!edge && url.searchParams.get('fields') === 'health_status') {
    return json(200, { health_status: { can_send_message: 'AVAILABLE', entities: [] }, id });
  }
  return json(400, { error: { message: 'Unsupported request', code: 100 } });
}

/** Templates as Meta lists them, per account (made up). */
const t = (id, name, category, components, extra = {}) => ({
  id,
  name,
  language: 'en',
  category,
  status: 'APPROVED',
  quality_score: { score: 'GREEN' },
  components,
  ...extra,
});
const body = (text, ...examples) => ({ type: 'BODY', text, example: { body_text: [examples] } });
const followUp = (id) =>
  t(id, 'order_follow_up', 'UTILITY', [body('Hi {{1}}, a quick update about {{2}}.', 'Asha', 'your order')]);
let metaTemplates;
const startTemplates = () => ({
  [DURFI_ACCOUNT]: [
    t('101', 'festive_offer', 'MARKETING', [
      { type: 'HEADER', format: 'IMAGE', example: { header_handle: ['https://demo.test/sample.jpg'] } },
      body('Hi {{1}}, our festive sale is on! Offers on {{2}} this week.', 'Asha', 'mattresses'),
      { type: 'FOOTER', text: 'Reply STOP to opt out' },
      {
        type: 'BUTTONS',
        buttons: [
          {
            type: 'URL',
            text: 'See offers',
            url: 'https://demo.test/{{1}}',
            example: ['https://demo.test/festive'],
          },
        ],
      },
    ]),
    followUp('102'),
    t('103', 'waiting_offer', 'MARKETING', [body('Hello {{1}}', 'Asha')], { status: 'PENDING' }),
    t('104', 'plain_offer', 'MARKETING', [{ type: 'BODY', text: 'Our sale is on. Reply STOP to opt out.' }]),
  ],
  [SERTA_ACCOUNT]: [followUp('201')],
});

const sends = () => graphCalls.filter((call) => call.edge === 'messages' && call.body?.type === 'template');
const metaError = (status, code, extra = {}) => ({
  status,
  body: { error: { message: 'Refused', type: 'OAuthException', code, fbtrace_id: 'TraceCmp1', ...extra } },
});

function post(payload) {
  const body = JSON.stringify(payload);
  return request(server.app)
    .post(`${API}/webhooks/whatsapp`)
    .set('Content-Type', 'application/json')
    .set('X-Hub-Signature-256', `sha256=${createHmac('sha256', APP_SECRET).update(body).digest('hex')}`)
    .send(body);
}

function statusWebhook(statuses, number = DURFI) {
  return {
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
  };
}

// ---- Data ----

let phoneCounter = 0;
const nextPhone = () => `+9198111${String(10000 + ++phoneCounter).padStart(5, '0')}`;

async function makeLead({
  brand = 'durfi',
  name = 'Asha Verma',
  phone = nextPhone(),
  city = 'Pune',
  chat = true,
  number = DURFI,
  assignedTo = null,
  status = 'new',
  consent = 'opted_in',
} = {}) {
  const fields = phoneFields(phone);
  const lead = await Lead.create({
    name,
    nameKeys: nameKeysFor(name),
    ...fields,
    brand,
    city,
    interest: 'Ortho mattress',
    source: 'meta',
    status,
    receivedAt: new Date(),
    lastEnquiryAt: new Date(),
    assignedTo,
  });
  if (chat) {
    await WhatsAppConversation.create({
      phoneNumberId: number,
      brand,
      phoneEnc: fields.phoneEnc,
      phoneHash: fields.phoneHash,
      lead: lead._id,
      lastInboundAt: new Date(Date.now() - 3 * 86_400_000),
      lastMessageAt: new Date(Date.now() - 3 * 86_400_000),
    });
  }
  await syncPhones([fields.phoneHash]);
  if (consent) {
    await AudienceContact.updateOne(
      { brand, phoneHash: fields.phoneHash },
      {
        $set: {
          consent: {
            status: consent,
            // An opt-in needs an evidence-backed source (the person's own tap); opt-outs any.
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

/** A CSV import through the real Audience import, by someone who may; answers its id. */
async function importPeople(rows, { brand = 'durfi', by = admin, consent = false, columns = [] } = {}) {
  const created = await by.api.post('/whatsapp/audience/imports', {
    brand,
    fileName: 'contacts.csv',
    totalRows: rows.length,
    fields: ['phone', 'name', 'city'],
    columns,
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const id = created.body.data.import.id;
  for (let i = 0; i < rows.length; i += 500) {
    const res = await by.api.post(`/whatsapp/audience/imports/${id}/rows`, {
      rows: rows.slice(i, i + 500).map((row, n) => ({ rowNumber: i + n + 2, ...row })),
    });
    assert.equal(res.status, 200, JSON.stringify(res.body));
  }
  const commit = await by.api.post(`/whatsapp/audience/imports/${id}/commit`);
  assert.equal(commit.status, 200, JSON.stringify(commit.body));
  if (consent) {
    await AudienceContact.updateMany(
      { brand, imports: id },
      { $set: { consent: { status: 'opted_in', source: 'website_form', at: new Date(), evidence: 'Test' } } },
    );
  }
  return id;
}

/** A small JPEG for the festive template's header, through the campaign's own upload. */
async function headerFile(who = builder, brand = 'durfi') {
  const res = await request(server.app)
    .post(`${API}/whatsapp/campaigns/media?brand=${brand}`)
    .set('Authorization', `Bearer ${who.accessToken}`)
    .set('Content-Type', 'image/jpeg')
    .set('X-Filename', 'festive.jpg')
    .send(Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 1)]));
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.data.item.id;
}

let admin;
let builder;
let approver;
let launcher;
let canceller;
let sertaBuilder;
let salesExec;

async function roleWith(slug, permissions, scope = 'all') {
  await Role.create({ slug, name: slug, description: 'Test role', scope, permissions });
  return slug;
}

// The library's ids (new for every test).
let UTILITY_TEMPLATE; // order_follow_up: body {{1}} {{2}}
let MARKETING_TEMPLATE; // festive_offer: image header, {{1}} {{2}}, link button

/** A Durfi campaign ready to launch (built, submitted, approved). */
async function approvedCampaign({
  leads,
  purpose = 'utility',
  template = UTILITY_TEMPLATE,
  extra = {},
  name = 'Winter follow-up',
} = {}) {
  const created = await builder.api.post('/whatsapp/campaigns', { name, brand: 'durfi', purpose });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const id = created.body.data.campaign.id;
  const mappings =
    template === UTILITY_TEMPLATE
      ? [
          { part: 'body', key: '1', source: 'first_name', fallback: 'there' },
          { part: 'body', key: '2', source: 'static', value: 'our mattresses' },
        ]
      : [
          { part: 'body', key: '1', source: 'customer_name' },
          { part: 'body', key: '2', source: 'static', value: 'mattresses' },
          { part: 'button-0', key: '1', source: 'static', value: 'festive' },
        ];
  const patched = await builder.api.patch(`/whatsapp/campaigns/${id}`, {
    templateId: template,
    ...(template === MARKETING_TEMPLATE && { headerMedia: { mediaId: await headerFile() } }),
    selection: { leadIds: leads.map((item) => String(item.lead._id)) },
    ...extra,
  });
  assert.equal(patched.status, 200, JSON.stringify(patched.body));
  const mapped = await builder.api.patch(`/whatsapp/campaigns/${id}`, { mappings });
  assert.equal(mapped.status, 200, JSON.stringify(mapped.body));
  const submitted = await builder.api.post(`/whatsapp/campaigns/${id}/submit`);
  assert.equal(submitted.status, 200, JSON.stringify(submitted.body));
  const approved = await approver.api.post(`/whatsapp/campaigns/${id}/approval`, { decision: 'approve' });
  assert.equal(approved.status, 200, JSON.stringify(approved.body));
  return approved.body.data.campaign;
}

async function launch(campaign, body = {}) {
  return launcher.api.post(`/whatsapp/campaigns/${campaign.id}/launch`, {
    confirm: true,
    expectedRecipients: campaign.audience.recipients,
    ...body,
  });
}

const runEngine = () => engine.runCampaignEngineOnce({ sliceMs: 120_000 });
const recipientsOf = (campaign) =>
  WhatsAppCampaignRecipient.find({ campaign: campaign.id }).sort({ _id: 1 }).lean();
const campaignDoc = (campaign) => WhatsAppCampaign.findById(campaign.id).lean();

async function setRates(rates) {
  const res = await admin.api.patch('/whatsapp/campaigns/settings', { rates });
  assert.equal(res.status, 200, JSON.stringify(res.body));
}

before(async () => {
  server = await startTestServer({
    env: {
      META_APP_SECRET: APP_SECRET,
      META_VERIFY_TOKEN: 'meta-verify-token-1234567890',
      WHATSAPP_VERIFY_TOKEN: 'whatsapp-verify-token-123456',
      WHATSAPP_ACCESS_TOKEN: MAIN_TOKEN,
      WHATSAPP_NUMBER_BRANDS: `${SPRINGFIT}=springfit,${DURFI}=durfi,${SERTA}=serta`,
      WHATSAPP_WABA_ID: SPRINGFIT_WABA,
      WHATSAPP_BRAND_TOKENS: `durfi=${DURFI_TOKEN},serta=${DURFI_TOKEN}`,
      WHATSAPP_BRAND_APP_SECRETS: `durfi=${DURFI_SECRET},serta=${DURFI_SECRET}`,
      WHATSAPP_SENDING_MODES: 'durfi=independent,serta=independent',
      WHATSAPP_OUTBOUND_NUMBERS: `durfi=${DURFI},serta=${SERTA}`,
      WHATSAPP_MESSAGING_ACCOUNTS: `durfi=${DURFI_ACCOUNT},serta=${SERTA_ACCOUNT}`,
      WHATSAPP_CAMPAIGNS_MODE: 'live',
    },
  });
  ({ config } = await import('#config/env.js'));
  ({ Lead } = await import('#modules/lead/lead.model.js'));
  ({ Role, Team, AuditLog } = server.models);
  ({ WhatsAppConversation, WhatsAppMessage } = await import('#modules/whatsapp/whatsapp.model.js'));
  ({ WhatsAppCampaign, WhatsAppCampaignRecipient } =
    await import('#modules/whatsapp/campaign/campaign.model.js'));
  engine = await import('#modules/whatsapp/campaign/campaign.engine.js');
  ({ refreshBrandTemplates } = await import('#modules/whatsapp/template-library.js'));
  ({ syncPhones } = await import('#modules/audience/audience.sync.js'));
  ({ optOutByPhone } = await import('#modules/audience/consent.service.js'));
  const audienceModels = await import('#modules/audience/audience.model.js');
  ({ AudienceContact } = audienceModels);
  const templateModels = await import('#modules/whatsapp/template.model.js');
  const campaignModels = await import('#modules/whatsapp/campaign/campaign.model.js');
  ({ resetSettingsCache } = await import('#modules/whatsapp/campaign/campaign.settings.js'));
  ({ phoneFields, nameKeysFor } = await import('#utils/contact.js'));
  ({ processInboundLeadsSoon } = await import('#modules/integration/inbound-lead.worker.js'));
  ({ InboundLead } = await import('#modules/integration/inbound-lead.model.js'));
  cleared = [
    Lead,
    WhatsAppConversation,
    WhatsAppMessage,
    ...[audienceModels, templateModels, campaignModels].flatMap((module) =>
      Object.values(module).filter((item) => item?.modelName),
    ),
  ];
  await Promise.all(cleared.map((model) => model.init()));
  mock.method(globalThis, 'fetch', fakeGraph);

  const region = await server.createRegion('North');
  const sertaTeam = await Team.create({ name: 'Serta Sales', region: region._id, brand: 'serta' });
  await roleWith('cmp-builder', ['campaign.view', 'campaign.create', 'lead.view']);
  await roleWith('cmp-approver', ['campaign.view', 'campaign.approve']);
  await roleWith('cmp-launcher', ['campaign.view', 'campaign.launch']);
  await roleWith('cmp-canceller', ['campaign.view', 'campaign.cancel']);
  await roleWith(
    'cmp-serta-builder',
    ['campaign.view', 'campaign.create', 'campaign.approve', 'lead.view'],
    'team',
  );
  admin = await server.signedIn({ role: 'super-admin', name: 'Admin' });
  builder = await server.signedIn({ role: 'cmp-builder', name: 'Bina Builder' });
  approver = await server.signedIn({ role: 'cmp-approver', name: 'Arjun Approver' });
  launcher = await server.signedIn({ role: 'cmp-launcher', name: 'Lata Launcher' });
  canceller = await server.signedIn({ role: 'cmp-canceller', name: 'Chetan Canceller' });
  sertaBuilder = await server.signedIn({ role: 'cmp-serta-builder', name: 'Sara Serta', team: sertaTeam });
  salesExec = await server.signedIn({ role: 'sales-exec', name: 'Sam Sales' });
});

beforeEach(async () => {
  graphCalls = [];
  sendAnswers = [];
  metaTemplates = startTemplates();
  resetSettingsCache();
  config.whatsapp.campaigns.mode = 'live';
  // The driver's own delete: some of these collections refuse changes through Mongoose on purpose.
  await Promise.all(cleared.map((model) => model.collection.deleteMany({})));
  const { WhatsAppCampaignSettings } = await import('#modules/whatsapp/campaign/campaign.model.js');
  await WhatsAppCampaignSettings.create({ key: 'default', batchSize: 50, messagesPerSecond: 1000 });
  const { WhatsAppNumberStatus, WhatsAppBrandSending } =
    await import('#modules/whatsapp/send-status.model.js');
  await Promise.all([WhatsAppNumberStatus.deleteMany({}), WhatsAppBrandSending.deleteMany({})]);
  await Promise.all([refreshBrandTemplates('durfi'), refreshBrandTemplates('serta')]);
  const { WhatsAppTemplate } = await import('#modules/whatsapp/template.model.js');
  const idOf = async (name) => String((await WhatsAppTemplate.findOne({ brand: 'durfi', name }).lean())._id);
  UTILITY_TEMPLATE = await idOf('order_follow_up');
  MARKETING_TEMPLATE = await idOf('festive_offer');
  graphCalls = [];
});

after(async () => {
  await server?.stop();
});

describe('WhatsApp campaigns: permissions and brands', () => {
  it('needs campaign permissions; each step has its own', async () => {
    assert.equal((await salesExec.api.get('/whatsapp/campaigns')).status, 403);
    assert.equal(
      (
        await approver.api.post('/whatsapp/campaigns', {
          name: 'X campaign',
          brand: 'durfi',
          purpose: 'utility',
        })
      ).status,
      403,
    );
    const leads = [await makeLead()];
    const campaign = await approvedCampaign({ leads });
    // Only launchers launch, only cancellers cancel.
    assert.equal(
      (
        await builder.api.post(`/whatsapp/campaigns/${campaign.id}/launch`, {
          confirm: true,
          expectedRecipients: 1,
        })
      ).status,
      403,
    );
    assert.equal((await launcher.api.post(`/whatsapp/campaigns/${campaign.id}/cancel`, {})).status, 403);
    assert.equal((await canceller.api.post(`/whatsapp/campaigns/${campaign.id}/pause`, {})).status, 403);
    // Settings (rates) need whatsapp.manage.
    assert.equal((await builder.api.patch('/whatsapp/campaigns/settings', { batchSize: 10 })).status, 403);
  });

  it('keeps brands apart: a Serta team member never sees or builds Durfi campaigns', async () => {
    const leads = [await makeLead()];
    const campaign = await approvedCampaign({ leads });
    assert.equal((await sertaBuilder.api.get(`/whatsapp/campaigns/${campaign.id}`)).status, 404);
    const list = await sertaBuilder.api.get('/whatsapp/campaigns');
    assert.equal(list.body.data.campaigns.length, 0);
    const meta = await sertaBuilder.api.get('/whatsapp/campaigns/meta');
    assert.deepEqual(
      meta.body.data.brands.map((b) => b.key),
      ['serta'],
    );
    assert.equal(
      (
        await sertaBuilder.api.post('/whatsapp/campaigns', {
          name: 'Durfi try',
          brand: 'durfi',
          purpose: 'utility',
        })
      ).status,
      403,
    );
    assert.equal((await sertaBuilder.api.get('/whatsapp/campaigns/templates?brand=durfi')).status, 403);
  });

  it('resolves audiences only from the brand’s leads the builder can see', async () => {
    const durfi = await makeLead();
    const serta = await makeLead({ brand: 'serta', number: SERTA });
    const created = await sertaBuilder.api.post('/whatsapp/campaigns', {
      name: 'Serta hello',
      brand: 'serta',
      purpose: 'utility',
    });
    const id = created.body.data.campaign.id;
    await sertaBuilder.api.patch(`/whatsapp/campaigns/${id}`, {
      selection: { leadIds: [String(durfi.lead._id), String(serta.lead._id)] },
    });
    const preview = await sertaBuilder.api.post(`/whatsapp/campaigns/${id}/audience/preview`);
    // Team scope: the Serta lead has no team, so it is outside a team-scoped person's leads too.
    assert.equal(preview.body.data.summary.eligible, 0);
    assert.equal(preview.body.data.summary.excluded.not_visible, 2);
  });
});

describe('WhatsApp campaigns: building, approval and launch', () => {
  it('runs the whole flow: template, audience with exclusions, approval, send, ticks, export', async () => {
    const consented = [
      await makeLead({ name: 'Asha Verma' }),
      await makeLead({ name: 'Ravi Kumar' }),
      await makeLead({ name: 'Meera Shah' }),
    ];
    // Nobody is opted in by enquiring, chatting or being imported.
    const noConsent = await makeLead({ name: 'Nita Rao', consent: null });
    const optedOut = await makeLead({ name: 'Om Prakash', consent: 'opted_out' });
    await makeLead({ brand: 'serta', number: SERTA, name: 'Serta Person' });

    const created = await builder.api.post('/whatsapp/campaigns', {
      name: 'Festive sale',
      brand: 'durfi',
      purpose: 'marketing',
      description: 'Diwali',
    });
    assert.equal(created.status, 201);
    const id = created.body.data.campaign.id;

    // Step 2: approved templates of the brand, marketing only for a marketing campaign.
    const templates = await builder.api.get('/whatsapp/campaigns/templates?brand=durfi&purpose=marketing');
    assert.equal(templates.status, 200);
    assert.ok(templates.body.data.templates.every((t) => t.category === 'MARKETING' && t.brand === 'durfi'));
    const festive = templates.body.data.templates.find((t) => t.id === MARKETING_TEMPLATE);
    assert.equal(festive.header.format, 'IMAGE');
    assert.deepEqual(
      festive.variables.map((v) => `${v.part}.${v.key}`),
      ['body.1', 'body.2', 'button-0.1'],
    );
    // A utility template is refused on a marketing campaign.
    const wrong = await builder.api.patch(`/whatsapp/campaigns/${id}`, { templateId: UTILITY_TEMPLATE });
    assert.equal(wrong.body.code, 'CAMPAIGN_TEMPLATE_CATEGORY');

    // Step 3: leads by filter plus a CSV import (the Audience module's).
    const importId = await importPeople(
      [
        { phone: consented[0].phone, name: 'Asha Again', city: 'Pune' }, // also a lead: once only
        { phone: '12345', name: 'Bad Number' },
        { phone: '+919811199991', name: 'New Person', city: 'Mumbai' },
        { phone: '+919811199992', name: 'No Consent', city: 'Mumbai' },
      ],
      {},
    );
    await AudienceContact.updateOne(
      { brand: 'durfi', phoneHash: phoneFields('+919811199991').phoneHash },
      { $set: { consent: { status: 'opted_in', source: 'website_form', at: new Date(), evidence: 'Form' } } },
    );
    const imports = await builder.api.get(`/whatsapp/campaigns/${id}/audience/imports`);
    assert.equal(imports.status, 200, JSON.stringify(imports.body));

    await builder.api.patch(`/whatsapp/campaigns/${id}`, {
      selection: { leadFilters: { city: 'pune' }, importIds: [importId] },
    });
    // No template yet: said as such.
    const noTemplate = await builder.api.post(`/whatsapp/campaigns/${id}/submit`);
    assert.equal(noTemplate.body.code, 'CAMPAIGN_INCOMPLETE');
    await builder.api.patch(`/whatsapp/campaigns/${id}`, { templateId: MARKETING_TEMPLATE });
    // Step 4: an unresolved variable blocks submitting.
    const incomplete = await builder.api.post(`/whatsapp/campaigns/${id}/submit`);
    assert.equal(incomplete.body.code, 'CAMPAIGN_INCOMPLETE');
    await builder.api.patch(`/whatsapp/campaigns/${id}`, {
      headerMedia: { mediaId: await headerFile() },
      mappings: [
        { part: 'body', key: '1', source: 'customer_name' },
        { part: 'body', key: '2', source: 'static', value: 'mattresses' },
        { part: 'button-0', key: '1', source: 'static', value: 'festive' },
      ],
    });
    const preview = await builder.api.post(`/whatsapp/campaigns/${id}/audience/preview`);
    assert.equal(preview.status, 200, JSON.stringify(preview.body));
    const { summary, samples, cost } = preview.body.data;
    // 3 consented leads + 1 consented import; not: 2 without consent, 1 opted out, 1 repeat.
    assert.equal(summary.eligible, 4);
    assert.equal(summary.excluded.no_consent, 2);
    assert.equal(summary.excluded.opted_out, 1);
    assert.equal(summary.excluded.duplicate, 1);
    assert.ok(samples[0].text.startsWith('Hi Asha Verma, our festive sale is on!'));
    assert.equal(cost.available, true); // nothing set by hand: Meta's rate card
    assert.equal(cost.rates[0].source, 'meta_rate_card');
    assert.equal(noConsent.lead.brand, 'durfi');

    // Submit freezes the send list; the builder can't approve (no permission) and the
    // four-eyes rule stops an admin approving their own campaign.
    const submitted = await builder.api.post(`/whatsapp/campaigns/${id}/submit`);
    assert.equal(submitted.status, 200, JSON.stringify(submitted.body));
    assert.equal(submitted.body.data.campaign.audience.recipients, 4);
    assert.equal(submitted.body.data.campaign.approval.status, 'pending');
    const own = await admin.api.post('/whatsapp/campaigns', {
      name: 'Own one',
      brand: 'durfi',
      purpose: 'utility',
    });
    await admin.api.patch(`/whatsapp/campaigns/${own.body.data.campaign.id}`, {
      templateId: UTILITY_TEMPLATE,
      selection: { leadIds: [String(consented[0].lead._id)] },
    });
    await admin.api.patch(`/whatsapp/campaigns/${own.body.data.campaign.id}`, {
      mappings: [
        { part: 'body', key: '1', source: 'first_name' },
        { part: 'body', key: '2', source: 'static', value: 'x' },
      ],
    });
    await admin.api.post(`/whatsapp/campaigns/${own.body.data.campaign.id}/submit`);
    const self = await admin.api.post(`/whatsapp/campaigns/${own.body.data.campaign.id}/approval`, {
      decision: 'approve',
    });
    assert.equal(self.body.code, 'CAMPAIGN_SELF_APPROVAL');

    const approved = await approver.api.post(`/whatsapp/campaigns/${id}/approval`, {
      decision: 'approve',
      note: 'Looks good',
    });
    assert.equal(approved.body.data.campaign.approval.status, 'approved');

    // Launch guards: confirmation, the recipient count, an unknown cost.
    const campaign = approved.body.data.campaign;
    assert.equal((await launch(campaign, { confirm: false })).body.code, 'CAMPAIGN_CONFIRM');
    assert.equal((await launch(campaign, { expectedRecipients: 3 })).body.code, 'CAMPAIGN_CONFIRM');
    // Without any rate (not the business's, not a rate card's) nothing passes for free.
    const { resetPricing } = await import('#modules/whatsapp/pricing/pricing.service.js');
    resetPricing({ rateCards: [] });
    assert.equal((await launch(campaign)).body.code, 'CAMPAIGN_COST_UNKNOWN');
    assert.equal(
      (await launch(campaign, { budgetCap: 10, acknowledgeUnknownCost: true })).body.code,
      'CAMPAIGN_COST_UNKNOWN',
    );
    resetPricing();
    await setRates({ MARKETING: { inr: 0.9, note: 'Checked on Meta rate card (test)' } });
    const launched = await launch(campaign, { budgetCap: 100 });
    assert.equal(launched.status, 200, JSON.stringify(launched.body));
    assert.equal(launched.body.data.campaign.status, 'running');
    assert.equal(launched.body.data.campaign.cost.estimate, 3.6);

    await runEngine();
    const calls = sends();
    assert.equal(calls.length, 4);
    for (const call of calls) {
      assert.equal(call.id, DURFI);
      assert.equal(call.token, DURFI_TOKEN);
      assert.equal(call.body.messaging_account_id, DURFI_ACCOUNT);
      assert.equal(call.body.template.name, 'festive_offer');
      assert.match(call.body.biz_opaque_callback_data, /^vfi-campaign:[a-f\d]{24}:[a-f\d]{24}$/);
      const [header, body, button] = call.body.template.components;
      assert.deepEqual(header, {
        type: 'header',
        parameters: [{ type: 'image', image: { id: header.parameters[0].image.id } }],
      });
      assert.equal(body.parameters[1].text, 'mattresses');
      assert.deepEqual(button, {
        type: 'button',
        sub_type: 'url',
        index: '0',
        parameters: [{ type: 'text', text: 'festive' }],
      });
    }
    // The header file went to WhatsApp once, not once per person.
    assert.equal(graphCalls.filter((call) => call.edge === 'media').length, 1);
    assert.ok(calls.some((call) => call.body.template.components[1].parameters[0].text === 'Asha Verma'));
    assert.equal((await campaignDoc(campaign)).status, 'completed');

    // Ticks from the webhook, with Meta's pricing block.
    const recipients = await recipientsOf(campaign);
    assert.ok(recipients.every((r) => r.status === 'sent' && r.waMessageId));
    const res = await post(
      statusWebhook([
        {
          id: recipients[0].waMessageId,
          status: 'delivered',
          timestamp: '1798700000',
          pricing: { billable: true, category: 'marketing', type: 'regular' },
        },
        { id: recipients[0].waMessageId, status: 'read', timestamp: '1798700100' },
        {
          id: recipients[1].waMessageId,
          status: 'read',
          timestamp: '1798700200',
          pricing: { billable: true, category: 'marketing' },
        },
        {
          id: recipients[2].waMessageId,
          status: 'failed',
          timestamp: '1798700300',
          errors: [{ code: 131050, title: 'User stopped marketing messages' }],
        },
        // Out of order: a "delivered" after "read" never moves it back.
        { id: recipients[1].waMessageId, status: 'delivered', timestamp: '1798700150' },
      ]),
    );
    assert.equal(res.status, 200);
    const detail = (await builder.api.get(`/whatsapp/campaigns/${campaign.id}`)).body.data.campaign;
    assert.equal(detail.stats.sent, 3);
    assert.equal(detail.stats.delivered, 2);
    assert.equal(detail.stats.read, 2);
    assert.equal(detail.stats.failed, 1);
    assert.equal(detail.stats.billable, 2);
    assert.equal(detail.cost.recorded, 1.8);
    assert.equal(detail.failures[0].code, 131050);
    // 131050 is passed to the Audience module (it owns suppression).
    const stopped = await AudienceContact.findById(recipients[2].contact).lean();
    assert.equal(stopped.consent.status, 'opted_out');
    assert.equal(stopped.consent.source, 'whatsapp_preference');
    // The read tick filled the delivered time it skipped.
    const second = await WhatsAppCampaignRecipient.findById(recipients[1]._id).lean();
    assert.ok(second.deliveredAt && second.readAt && second.status === 'read');

    // On the chat, but the inbox isn't flooded: leads keep their place and unread counts.
    const chatMessages = await WhatsAppMessage.find({ campaign: campaign.id }).lean();
    assert.equal(chatMessages.length, 4);
    assert.equal(chatMessages.find((m) => m.waMessageId === recipients[0].waMessageId).status, 'read');
    const lead = await Lead.findById(consented[0].lead._id).lean();
    assert.equal(lead.whatsappAt, null);
    assert.equal(lead.whatsappUnread, 0);

    // Recipients list and CSV export: masked numbers only; the export is audited.
    const list = await builder.api.get(`/whatsapp/campaigns/${campaign.id}/recipients?status=read`);
    assert.equal(list.body.data.recipients.length, 2);
    assert.match(list.body.data.recipients[0].phoneMasked, /X/);
    const exported = await builder.api.post(`/whatsapp/campaigns/${campaign.id}/export`);
    assert.equal(exported.status, 200);
    assert.match(exported.headers['content-type'], /text\/csv/);
    for (const item of [...consented, optedOut]) assert.ok(!exported.text.includes(item.phone.slice(3)));
    assert.equal(exported.text.trim().split('\r\n').length, 5);
    assert.ok(await AuditLog.exists({ action: 'whatsapp.campaign_export', targetId: campaign.id }));
    assert.ok(await AuditLog.exists({ action: 'whatsapp.campaign_launch', targetId: campaign.id }));
    assert.ok(await AuditLog.exists({ action: 'whatsapp.campaign_approval', targetId: campaign.id }));
  });

  it('counts the audience before personalisation is set, without leaving people out for it', async () => {
    const leads = [await makeLead(), await makeLead({ city: '' })];
    const created = await builder.api.post('/whatsapp/campaigns', {
      name: 'Count before mapping',
      brand: 'durfi',
      purpose: 'utility',
    });
    const id = created.body.data.campaign.id;
    await builder.api.patch(`/whatsapp/campaigns/${id}`, {
      templateId: UTILITY_TEMPLATE,
      selection: { leadIds: leads.map((item) => String(item.lead._id)) },
    });
    const early = await builder.api.post(`/whatsapp/campaigns/${id}/audience/preview`);
    assert.equal(early.status, 200, JSON.stringify(early.body));
    assert.equal(early.body.data.summary.eligible, 2);
    assert.equal(early.body.data.summary.excluded.missing_variable, undefined);
    // Sending for approval still needs every blank filled.
    const submitted = await builder.api.post(`/whatsapp/campaigns/${id}/submit`);
    assert.equal(submitted.body.code, 'CAMPAIGN_INCOMPLETE');
    // Once mapped, a person with no value and no fallback is left out.
    await builder.api.patch(`/whatsapp/campaigns/${id}`, {
      mappings: [
        { part: 'body', key: '1', source: 'first_name' },
        { part: 'body', key: '2', source: 'city' },
      ],
    });
    const mapped = await builder.api.post(`/whatsapp/campaigns/${id}/audience/preview`);
    assert.equal(mapped.body.data.summary.eligible, 1);
    assert.equal(mapped.body.data.summary.excluded.missing_variable, 1);
  });

  it('any edit after approval needs a new approval', async () => {
    const campaign = await approvedCampaign({ leads: [await makeLead()] });
    await builder.api.patch(`/whatsapp/campaigns/${campaign.id}`, { name: 'Renamed campaign' });
    const res = await launch(campaign, { acknowledgeUnknownCost: true });
    assert.equal(res.body.code, 'CAMPAIGN_APPROVAL');
  });

  it('never sends for a brand on legacy (partner) billing', async () => {
    const res = await admin.api.post('/whatsapp/campaigns', {
      name: 'Springfit try',
      brand: 'springfit',
      purpose: 'utility',
    });
    const meta = await admin.api.get('/whatsapp/campaigns/meta');
    const springfit = meta.body.data.brands.find((b) => b.key === 'springfit');
    assert.equal(springfit.canSend, false);
    assert.match(springfit.problem, /own Messaging account/);
    const { sendGate } = await import('#modules/whatsapp/campaign/campaign.service.js');
    const gate = await sendGate(
      { ...res.body.data.campaign, brand: 'springfit', template: { id: 'x' } },
      { launching: true },
    );
    assert.equal(gate.reason, 'not_independent');
  });

  it('refuses to launch while sending is off on the server (the default)', async () => {
    const campaign = await approvedCampaign({ leads: [await makeLead()] });
    config.whatsapp.campaigns.mode = 'off';
    const off = await launch(campaign, { acknowledgeUnknownCost: true });
    assert.equal(off.body.details.reason, 'sending_off');
    assert.equal(sends().length, 0);
  });

  it('dry run: the whole engine runs and nothing reaches Meta', async () => {
    config.whatsapp.campaigns.mode = 'dry_run';
    const campaign = await approvedCampaign({ leads: [await makeLead(), await makeLead()] });
    const res = await launch(campaign, { acknowledgeUnknownCost: true });
    assert.equal(res.body.data.campaign.dryRun, true);
    await runEngine();
    assert.equal(graphCalls.filter((c) => c.method === 'POST').length, 0);
    const recipients = await recipientsOf(campaign);
    assert.ok(recipients.every((r) => r.status === 'sent' && r.waMessageId.startsWith('dryrun.')));
    assert.equal(await WhatsAppMessage.countDocuments({ campaign: campaign.id }), 0);
  });
});

describe('WhatsApp campaigns: the engine', () => {
  it('sends each person once, however often the engine runs, even two at a time', async () => {
    const leads = await Promise.all(Array.from({ length: 12 }, () => makeLead()));
    const campaign = await approvedCampaign({ leads });
    await launch(campaign, { acknowledgeUnknownCost: true });
    await Promise.all([runEngine(), runEngine(), runEngine()]);
    await runEngine();
    assert.equal(sends().length, 12);
    const to = new Set(sends().map((c) => c.body.to));
    assert.equal(to.size, 12);
    assert.equal((await campaignDoc(campaign)).status, 'completed');
  });

  it('a timeout is "unknown", never resent, and a webhook with its callback id reconciles it', async () => {
    const leads = [await makeLead(), await makeLead()];
    const campaign = await approvedCampaign({ leads });
    sendAnswers = ['timeout'];
    await launch(campaign, { acknowledgeUnknownCost: true });
    await runEngine();
    await runEngine();
    assert.equal(sends().length, 2);
    const [first] = await recipientsOf(campaign);
    assert.equal(first.status, 'unknown');
    assert.equal(first.waMessageId, null);
    // Meta did take it: its status arrives with our callback id.
    const callback = sends()[0].body.biz_opaque_callback_data;
    await post(
      statusWebhook([
        {
          id: 'wamid.late.1',
          status: 'delivered',
          timestamp: '1798700000',
          biz_opaque_callback_data: callback,
        },
      ]),
    );
    const reconciled = await WhatsAppCampaignRecipient.findById(first._id).lean();
    assert.equal(reconciled.status, 'delivered');
    assert.equal(reconciled.waMessageId, 'wamid.late.1');
    assert.equal((await campaignDoc(campaign)).status, 'completed');
  });

  it('retries only confirmed transient refusals (rate limit), with a wait', async () => {
    const campaign = await approvedCampaign({ leads: [await makeLead()] });
    sendAnswers = [metaError(400, 130429)];
    await launch(campaign, { acknowledgeUnknownCost: true });
    await runEngine();
    let [recipient] = await recipientsOf(campaign);
    assert.equal(recipient.status, 'pending');
    assert.ok(recipient.nextAttemptAt > new Date());
    assert.equal((await campaignDoc(campaign)).status, 'running');
    // Not before its time.
    await runEngine();
    assert.equal(sends().length, 1);
    await WhatsAppCampaignRecipient.updateOne(
      { _id: recipient._id },
      { $set: { nextAttemptAt: new Date(Date.now() - 1000) } },
    );
    await runEngine();
    [recipient] = await recipientsOf(campaign);
    assert.equal(sends().length, 2);
    assert.equal(recipient.status, 'sent');
    assert.equal(recipient.attempts, 2);
  });

  it('a permanent refusal fails that person only; an authorization refusal pauses the campaign', async () => {
    const leads = await Promise.all(Array.from({ length: 4 }, () => makeLead()));
    const campaign = await approvedCampaign({ leads });
    sendAnswers = [metaError(400, 131026), metaError(403, 10, { error_subcode: 2593181 })];
    await launch(campaign, { acknowledgeUnknownCost: true });
    await runEngine();
    const recipients = await recipientsOf(campaign);
    assert.deepEqual(
      recipients.map((r) => r.status),
      ['failed', 'failed', 'pending', 'pending'],
    );
    const doc = await campaignDoc(campaign);
    assert.equal(doc.status, 'paused');
    assert.equal(doc.paused.reason, 'sending_blocked');
    assert.equal(sends().length, 2);
    // The number is now refused: resuming is refused until it is fixed.
    const resume = await launcher.api.post(`/whatsapp/campaigns/${campaign.id}/resume`, {});
    assert.equal(resume.body.code, 'CAMPAIGN_CANNOT_SEND');
    // "Undeliverable" is about today, not about consent: it never opts anyone out.
    const contact = await AudienceContact.findById(recipients[0].contact).lean();
    assert.equal(contact.consent.status, 'opted_in');
  });

  it('a template refusal pauses the campaign', async () => {
    const campaign = await approvedCampaign({ leads: [await makeLead(), await makeLead()] });
    sendAnswers = [metaError(400, 132001)];
    await launch(campaign, { acknowledgeUnknownCost: true });
    await runEngine();
    const doc = await campaignDoc(campaign);
    assert.equal(doc.paused.reason, 'template_problem');
    assert.equal(sends().length, 1);
  });

  it('recovers after a restart: recipients left mid-send become unknown, the rest go', async () => {
    const leads = await Promise.all(Array.from({ length: 3 }, () => makeLead()));
    const campaign = await approvedCampaign({ leads });
    await launch(campaign, { acknowledgeUnknownCost: true });
    // As if a worker died: one recipient claimed, the campaign's lease run out.
    const [first] = await recipientsOf(campaign);
    await WhatsAppCampaignRecipient.updateOne(
      { _id: first._id },
      { $set: { status: 'sending', attemptId: 'dead-worker', attempts: 1, sendingAt: new Date() } },
    );
    await WhatsAppCampaign.updateOne(
      { _id: campaign.id },
      { $set: { lock: { owner: 'dead-worker', until: new Date(Date.now() - 1000) } } },
    );
    await runEngine();
    const recipients = await recipientsOf(campaign);
    assert.equal(recipients[0].status, 'unknown');
    assert.equal(recipients[0].error.kind, 'interrupted');
    assert.deepEqual(
      recipients.slice(1).map((r) => r.status),
      ['sent', 'sent'],
    );
    assert.equal(sends().length, 2);
  });

  it('leaves a campaign alone while another live worker holds it', async () => {
    const campaign = await approvedCampaign({ leads: [await makeLead()] });
    await launch(campaign, { acknowledgeUnknownCost: true });
    await WhatsAppCampaign.updateOne(
      { _id: campaign.id },
      { $set: { lock: { owner: 'other-worker', until: new Date(Date.now() + 60_000) } } },
    );
    await runEngine();
    assert.equal(sends().length, 0);
  });

  it('pause, resume and cancel', async () => {
    const leads = await Promise.all(Array.from({ length: 5 }, () => makeLead()));
    const campaign = await approvedCampaign({ leads });
    await launch(campaign, { acknowledgeUnknownCost: true });
    const paused = await launcher.api.post(`/whatsapp/campaigns/${campaign.id}/pause`, {
      note: 'Check wording',
    });
    assert.equal(paused.body.data.campaign.status, 'paused');
    await runEngine();
    assert.equal(sends().length, 0);
    const resumed = await launcher.api.post(`/whatsapp/campaigns/${campaign.id}/resume`, {});
    assert.equal(resumed.body.data.campaign.status, 'running');
    // Send two, then cancel: the rest are never sent.
    const { WhatsAppCampaignSettings } = await import('#modules/whatsapp/campaign/campaign.model.js');
    await WhatsAppCampaignSettings.updateOne({ key: 'default' }, { $set: { batchSize: 2 } });
    resetSettingsCache();
    await WhatsAppCampaign.updateOne({ _id: campaign.id }, { $set: { lock: { owner: null, until: null } } });
    const original = engine.runCampaignEngineOnce;
    await original({ sliceMs: 1 }); // one batch
    assert.equal(sends().length, 2);
    const cancelled = await canceller.api.post(`/whatsapp/campaigns/${campaign.id}/cancel`, {
      note: 'Wrong offer',
    });
    assert.equal(cancelled.body.data.campaign.status, 'cancelled');
    await runEngine();
    assert.equal(sends().length, 2);
    const statuses = (await recipientsOf(campaign)).map((r) => r.status);
    assert.deepEqual(statuses, ['sent', 'sent', 'cancelled', 'cancelled', 'cancelled']);
    assert.equal(
      (await launcher.api.post(`/whatsapp/campaigns/${campaign.id}/resume`, {})).body.code,
      'CAMPAIGN_STATE',
    );
  });

  it('schedules in Asia/Kolkata time and starts when due', async () => {
    const campaign = await approvedCampaign({ leads: [await makeLead()] });
    const at = new Date(Date.now() + 2 * 86_400_000);
    // The same moment written as Kolkata wall-clock time (UTC+05:30).
    const local = new Date(at.getTime() + 330 * 60_000).toISOString().slice(0, 16);
    const res = await launch(campaign, {
      acknowledgeUnknownCost: true,
      schedule: { mode: 'later', at: local, timezone: 'Asia/Kolkata' },
    });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.data.campaign.status, 'scheduled');
    const doc = await campaignDoc(campaign);
    assert.equal(doc.schedule.at.toISOString().slice(0, 16), at.toISOString().slice(0, 16));
    await runEngine();
    assert.equal(sends().length, 0);
    await WhatsAppCampaign.updateOne(
      { _id: campaign.id },
      { $set: { 'schedule.at': new Date(Date.now() - 1000) } },
    );
    await runEngine();
    assert.equal(sends().length, 1);
    // A past time is refused.
    const second = await approvedCampaign({ leads: [await makeLead()], name: 'Another one' });
    const past = await launch(second, {
      acknowledgeUnknownCost: true,
      schedule: { mode: 'later', at: '2020-01-01T10:00' },
    });
    assert.equal(past.body.code, 'CAMPAIGN_SCHEDULE');
  });

  it('stops at the budget cap, and resumes with a bigger one', async () => {
    await setRates({ UTILITY: { inr: 1 } });
    const leads = await Promise.all(Array.from({ length: 5 }, () => makeLead()));
    const campaign = await approvedCampaign({ leads });
    await launch(campaign, { budgetCap: 2 });
    await runEngine();
    assert.equal(sends().length, 2);
    const doc = await campaignDoc(campaign);
    assert.equal(doc.status, 'paused');
    assert.equal(doc.paused.reason, 'budget_reached');
    assert.equal(
      (await launcher.api.post(`/whatsapp/campaigns/${campaign.id}/resume`, {})).body.code,
      'CAMPAIGN_BUDGET',
    );
    await launcher.api.post(`/whatsapp/campaigns/${campaign.id}/resume`, { budgetCap: 10 });
    await runEngine();
    assert.equal(sends().length, 5);
  });

  it('checks consent again just before sending (opted out after approval)', async () => {
    const leads = [await makeLead(), await makeLead()];
    const campaign = await approvedCampaign({ leads });
    await optOutByPhone({ brand: 'durfi', e164: leads[1].phone, source: 'whatsapp_stop', evidence: 'STOP' });
    await launch(campaign, { acknowledgeUnknownCost: true });
    await runEngine();
    const recipients = await recipientsOf(campaign);
    assert.equal(recipients[1].status, 'skipped');
    assert.equal(recipients[1].skipReason, 'opted_out');
    assert.equal(sends().length, 1);
  });

  it('skips chats another app controls, and never applies another number’s ticks', async () => {
    const leads = [await makeLead(), await makeLead()];
    await WhatsAppConversation.updateOne(
      { lead: leads[0].lead._id },
      { $set: { standby: { since: new Date(), source: 'standby' } } },
    );
    const campaign = await approvedCampaign({ leads });
    await launch(campaign, { acknowledgeUnknownCost: true });
    await runEngine();
    const recipients = await recipientsOf(campaign);
    assert.equal(recipients[0].skipReason, 'read_only_chat');
    // A tick for this message arriving through Serta's number is ignored.
    await post(
      statusWebhook([{ id: recipients[1].waMessageId, status: 'read', timestamp: '1798700000' }], SERTA),
    );
    assert.equal((await WhatsAppCampaignRecipient.findById(recipients[1]._id).lean()).status, 'sent');
  });

  it('a reply from someone who only got a broadcast becomes a normal lead', async () => {
    const created = await builder.api.post('/whatsapp/campaigns', {
      name: 'CSV only',
      brand: 'durfi',
      purpose: 'utility',
    });
    const id = created.body.data.campaign.id;
    const phone = '+919811177777';
    const importId = await importPeople([{ phone, name: 'Kiran Das' }], { consent: true });
    await builder.api.patch(`/whatsapp/campaigns/${id}`, {
      templateId: UTILITY_TEMPLATE,
      selection: { importIds: [importId] },
    });
    await builder.api.patch(`/whatsapp/campaigns/${id}`, {
      mappings: [
        { part: 'body', key: '1', source: 'customer_name' },
        { part: 'body', key: '2', source: 'static', value: 'your order' },
      ],
    });
    await builder.api.post(`/whatsapp/campaigns/${id}/submit`);
    const approved = await approver.api.post(`/whatsapp/campaigns/${id}/approval`, { decision: 'approve' });
    await launch(approved.body.data.campaign, { acknowledgeUnknownCost: true });
    await runEngine();
    assert.equal(sends()[0].body.template.components[0].parameters[0].text, 'Kiran Das');
    assert.equal(await Lead.countDocuments({ phoneHash: phoneFields(phone).phoneHash }), 0);
    // They reply: the normal WhatsApp path makes a lead, with the campaign message on its chat.
    const reply = {
      object: 'whatsapp_business_account',
      entry: [
        {
          changes: [
            {
              field: 'messages',
              value: {
                messaging_product: 'whatsapp',
                metadata: { phone_number_id: DURFI },
                contacts: [{ profile: { name: 'Kiran Das' }, wa_id: phone.slice(1) }],
                messages: [
                  {
                    from: phone.slice(1),
                    id: 'wamid.reply.1',
                    timestamp: String(Math.floor(Date.now() / 1000)),
                    type: 'text',
                    text: { body: 'Yes please' },
                  },
                ],
              },
            },
          ],
        },
      ],
    };
    assert.equal((await post(reply)).status, 200);
    for (let i = 0; i < 100; i += 1) {
      await processInboundLeadsSoon();
      const item = await InboundLead.findOne({ externalId: 'wamid.reply.1' }).lean();
      if (item && item.status === 'done') break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    const lead = await Lead.findOne({ phoneHash: phoneFields(phone).phoneHash }).lean();
    assert.ok(lead, 'the reply became a lead');
    const chat = await WhatsAppConversation.findOne({ phoneHash: lead.phoneHash }).lean();
    assert.equal(String(chat.lead), String(lead._id));
    assert.equal(await WhatsAppMessage.countDocuments({ conversation: chat._id }), 2);
  });
});

describe('WhatsApp campaigns: 10,000 recipients', () => {
  it(
    'imports, deduplicates, freezes and sends 10,000 people exactly once',
    { timeout: 600_000 },
    async () => {
      const { WhatsAppCampaignSettings } = await import('#modules/whatsapp/campaign/campaign.model.js');
      await WhatsAppCampaignSettings.updateOne(
        { key: 'default' },
        { $set: { batchSize: 500, messagesPerSecond: 1000 } },
      );
      resetSettingsCache();
      const rows = [];
      const phoneOf = (i) => `+9198${String(20_000_000 + i)}`;
      for (let i = 0; i < 10_000; i += 1)
        rows.push({ phone: phoneOf(i), name: `Person ${i}`, columns: { Slot: `slot ${i % 7}` } });
      for (let i = 0; i < 200; i += 1) rows.push({ phone: phoneOf(i), name: `Again ${i}` });
      for (let i = 0; i < 50; i += 1) rows.push({ phone: `12-${i}`, name: `Broken ${i}` });
      const created = await builder.api.post('/whatsapp/campaigns', {
        name: 'Big broadcast',
        brand: 'durfi',
        purpose: 'utility',
      });
      const id = created.body.data.campaign.id;
      const started = Date.now();
      const importId = await importPeople(rows, { consent: true, columns: ['Slot'] });
      const { counts } = (await admin.api.get(`/whatsapp/audience/imports/${importId}`)).body.data.import;
      assert.equal(
        await AudienceContact.countDocuments({ imports: importId }),
        10_000,
        JSON.stringify(counts),
      );
      await builder.api.patch(`/whatsapp/campaigns/${id}`, {
        templateId: UTILITY_TEMPLATE,
        selection: { importIds: [importId] },
      });
      await builder.api.patch(`/whatsapp/campaigns/${id}`, {
        mappings: [
          { part: 'body', key: '1', source: 'first_name' },
          { part: 'body', key: '2', source: 'column', column: 'Slot' },
        ],
      });
      const submitted = await builder.api.post(`/whatsapp/campaigns/${id}/submit`);
      assert.equal(submitted.status, 200, JSON.stringify(submitted.body));
      assert.equal(submitted.body.data.campaign.audience.recipients, 10_000);
      const approved = await approver.api.post(`/whatsapp/campaigns/${id}/approval`, { decision: 'approve' });
      await setRates({ UTILITY: { inr: 0.12 } });
      const launched = await launch(approved.body.data.campaign);
      assert.equal(launched.body.data.campaign.cost.estimate, 1200);
      const frozenAt = Date.now();
      for (let round = 0; round < 20; round += 1) {
        await runEngine();
        if ((await campaignDoc(launched.body.data.campaign)).status === 'completed') break;
      }
      const doneAt = Date.now();
      assert.equal(sends().length, 10_000);
      assert.equal(new Set(sends().map((c) => c.body.to)).size, 10_000);
      assert.equal(await WhatsAppCampaignRecipient.countDocuments({ campaign: id, status: 'sent' }), 10_000);
      assert.equal((await campaignDoc(launched.body.data.campaign)).status, 'completed');
      const list = await builder.api.get('/whatsapp/campaigns');
      assert.equal(list.body.data.totals.sent, 10_000);
      // The timings, for the report (not an assertion).
      // eslint-disable-next-line no-console
      console.log(
        `    10,000 recipients: import+freeze ${((frozenAt - started) / 1000).toFixed(1)} s, send ${((doneAt - frozenAt) / 1000).toFixed(1)} s`,
      );
    },
  );
});
