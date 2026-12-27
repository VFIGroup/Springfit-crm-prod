import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { after, before, beforeEach, describe, it, mock } from 'node:test';
import request from 'supertest';
import { API, startTestServer } from './helpers.js';

const APP_SECRET = 'test-app-secret';
const VERIFY_TOKEN = 'test-verify-token-1234567890';
const ACCESS_TOKEN = 'system-user-token';
const PAGE_ID = '1111111111';
const UNMAPPED_PAGE_ID = '2222222222';
const SERTA_FORM_ID = '3333333333';
const FORM_ID = '5555555555';
const WEBHOOK = `${API}/webhooks/meta`;

let server;
let Lead;
let InboundLead;
let processInboundLeadsSoon;
let resetMetaCaches;
let mapMetaLead;
let isTestLead;
let importMetaHistory;

// ---- Fake Graph API ----

let graphLeads; // leadgen_id -> lead object Meta would return
let graphFailure; // when set, every Graph call answers with this error
let graphCalls;
let refusedField; // Meta doesn't know this field: asking for it fails the whole request

function graphResponse(status, body) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

function fakeGraph(input) {
  const url = new URL(input);
  graphCalls.push(url);
  if (graphFailure) return graphResponse(400, { error: graphFailure });

  const [, , id, edge] = url.pathname.split('/'); // /v26.0/<id>[/<edge>]
  const fields = url.searchParams.get('fields') ?? '';
  if (refusedField && fields.split(',').includes(refusedField)) {
    const message = `(#100) Tried accessing nonexisting field (${refusedField})`;
    return graphResponse(400, { error: { message, type: 'OAuthException', code: 100 } });
  }
  if (id === PAGE_ID && edge === 'leadgen_forms') {
    return graphResponse(200, {
      data: [
        { id: FORM_ID, name: 'Diwali form' },
        { id: SERTA_FORM_ID, name: 'Serta form' },
      ],
    });
  }
  if (edge === 'leads') return graphResponse(200, { data: formLeads(id, url.searchParams.get('filtering')) });
  if (id === PAGE_ID && fields === 'access_token')
    return graphResponse(200, { access_token: 'page-token', id });
  if ([FORM_ID, SERTA_FORM_ID].includes(id) && fields === 'name')
    return graphResponse(200, { name: 'Diwali form', id });
  if (graphLeads.has(id)) return graphResponse(200, graphLeads.get(id));
  return graphResponse(400, { error: { message: 'Unsupported get request', code: 100, error_subcode: 33 } });
}

/** A form's leads, filtered by time_created the way Meta does. */
function formLeads(formId, filtering) {
  const rules = JSON.parse(filtering ?? '[]');
  const createdAt = (lead) =>
    Math.floor(new Date(lead.created_time.replace(/(\d{2})(\d{2})$/, '$1:$2')) / 1000);
  return [...graphLeads.values()].filter(
    (lead) =>
      lead.form_id === formId &&
      rules.every((rule) =>
        rule.operator === 'GREATER_THAN' ? createdAt(lead) > rule.value : createdAt(lead) < rule.value,
      ),
  );
}

let leadCounter = 0;
let phoneCounter = 0;

/** A lead as the Graph API returns it, registered with the fake Graph API. */
function metaLead(overrides = {}) {
  const id = String(900000000000 + ++leadCounter);
  const lead = {
    id,
    created_time: '2026-12-05T09:30:00+0000',
    form_id: FORM_ID,
    ad_id: '7001',
    ad_name: 'Queen offer – video',
    adset_id: '7002',
    adset_name: 'Delhi NCR 25-45',
    campaign_id: '7003',
    campaign_name: 'Diwali Sale',
    platform: 'ig',
    field_data: [
      { name: 'full_name', values: ['Priya Sharma'] },
      { name: 'phone_number', values: [`+9198${String(++phoneCounter).padStart(8, '0')}`] },
      { name: 'email', values: ['Priya@Example.com'] },
      { name: 'city', values: ['Noida'] },
      { name: 'post_code', values: ['201301'] },
      { name: 'which_mattress_are_you_interested_in?', values: ['queen_orthopedic'] },
      { name: 'alternate_phone', values: ['+919999999999'] },
    ],
    ...overrides,
  };
  graphLeads.set(id, lead);
  return lead;
}

// ---- Webhook calls ----

function leadgenBody(lead, { pageId = PAGE_ID, formId = lead.form_id } = {}) {
  return {
    object: 'page',
    entry: [
      {
        id: pageId,
        time: 1764927000,
        changes: [
          {
            field: 'leadgen',
            value: {
              leadgen_id: lead.id,
              page_id: pageId,
              form_id: formId,
              ad_id: '7001',
              created_time: 1764927000,
            },
          },
        ],
      },
    ],
  };
}

const sign = (raw, secret = APP_SECRET) => `sha256=${createHmac('sha256', secret).update(raw).digest('hex')}`;

function postWebhook(body, { signature } = {}) {
  const raw = JSON.stringify(body);
  return request(server.app)
    .post(WEBHOOK)
    .set('Content-Type', 'application/json')
    .set('X-Hub-Signature-256', signature ?? sign(raw))
    .send(raw);
}

/** Delivers a lead, waits for the worker, and returns its queue record. */
async function deliver(lead, options) {
  const res = await postWebhook(leadgenBody(lead, options));
  assert.equal(res.status, 200, JSON.stringify(res.body));
  await processInboundLeadsSoon();
  return InboundLead.findOne({ source: 'meta', externalId: lead.id }).lean();
}

before(async () => {
  server = await startTestServer({
    env: {
      META_APP_SECRET: APP_SECRET,
      META_VERIFY_TOKEN: VERIFY_TOKEN,
      META_ACCESS_TOKEN: ACCESS_TOKEN,
      META_PAGE_BRANDS: `${PAGE_ID}=springfit`,
      META_FORM_BRANDS: `${SERTA_FORM_ID}=serta`,
    },
  });
  ({ Lead } = await import('#modules/lead/lead.model.js'));
  ({ InboundLead } = await import('#modules/integration/inbound-lead.model.js'));
  ({ processInboundLeadsSoon } = await import('#modules/integration/inbound-lead.worker.js'));
  ({ resetMetaCaches } = await import('#modules/integration/meta/meta.service.js'));
  ({ mapMetaLead, isTestLead } = await import('#modules/integration/meta/meta.lead-mapper.js'));
  ({ importMetaHistory } = await import('#modules/integration/meta/meta.history.js'));
  await Promise.all([Lead.init(), InboundLead.init()]);
  mock.method(globalThis, 'fetch', async (input) => fakeGraph(input));
});

beforeEach(() => {
  graphLeads = new Map();
  graphFailure = null;
  refusedField = null;
  graphCalls = [];
  resetMetaCaches();
});

after(async () => {
  await server?.stop();
});

describe('Meta webhook: verification', () => {
  it('answers the challenge when the verify token matches', async () => {
    const res = await request(server.app)
      .get(WEBHOOK)
      .query({ 'hub.mode': 'subscribe', 'hub.verify_token': VERIFY_TOKEN, 'hub.challenge': '1158201444' });
    assert.equal(res.status, 200);
    assert.equal(res.text, '1158201444');
  });

  it('refuses a wrong verify token', async () => {
    const res = await request(server.app)
      .get(WEBHOOK)
      .query({ 'hub.mode': 'subscribe', 'hub.verify_token': 'wrong-token-0000000000', 'hub.challenge': '1' });
    assert.equal(res.status, 403);
    assert.equal(res.body.code, 'META_VERIFY_FAILED');
  });
});

describe('Meta webhook: receiving leads', () => {
  it('refuses a body that is not signed with the app secret', async () => {
    const lead = metaLead();
    const raw = JSON.stringify(leadgenBody(lead));
    const res = await postWebhook(leadgenBody(lead), { signature: sign(raw, 'someone-else') });
    assert.equal(res.status, 401);
    assert.equal(res.body.code, 'INVALID_SIGNATURE');
    assert.equal(await InboundLead.countDocuments({ externalId: lead.id }), 0);
  });

  it('turns a lead into a CRM lead with contact details encrypted and campaign details kept', async () => {
    const meta = metaLead();
    const item = await deliver(meta);

    assert.equal(item.status, 'done');
    assert.equal(item.outcome, 'created');
    const lead = await Lead.findById(item.lead).lean();
    assert.equal(lead.name, 'Priya Sharma');
    assert.equal(lead.brand, 'springfit');
    assert.equal(lead.source, 'meta');
    assert.deepEqual(lead.sourceRefs, [`meta:${meta.id}`]);
    assert.equal(lead.city, 'Noida');
    assert.equal(lead.pincode, '201301');
    assert.equal(lead.interest, 'queen orthopedic');
    assert.equal(lead.receivedAt.toISOString(), '2026-12-05T09:30:00.000Z');
    assert.equal(lead.emailMasked, 'pr•••@example.com');
    assert.match(lead.phoneEnc, /^v1\./);
    assert.deepEqual(lead.campaign, {
      id: '7003',
      name: 'Diwali Sale',
      adSetId: '7002',
      adSetName: 'Delhi NCR 25-45',
      adId: '7001',
      adName: 'Queen offer – video',
      formId: FORM_ID,
      formName: 'Diwali form',
    });
    // The extra phone question is dropped: form answers aren't encrypted.
    assert.deepEqual(lead.formAnswers, [
      { question: 'Which mattress are you interested in?', answer: 'queen orthopedic' },
    ]);
    assert.ok(!JSON.stringify(lead).includes('9999999999'));
  });

  it('records WhatsApp consent from a ticked consent box whose wording is saved in the CRM', async () => {
    const { AudienceConsentWording } = await import('#modules/audience/consent.model.js');
    const { AudienceContact, AudienceConsentEvent } = await import('#modules/audience/audience.model.js');
    const wording = await AudienceConsentWording.create({
      brand: 'springfit',
      channel: 'meta_lead_form',
      version: 1,
      text: 'Yes, Springfit may send me offers on WhatsApp. I can reply STOP to opt out at any time.',
      checkboxKey: 'whatsapp_offers',
      formIds: [FORM_ID],
      status: 'active',
      createdBy: '000000000000000000000001',
    });
    // Saved before the lead came in.
    await AudienceConsentWording.collection.updateOne(
      { _id: wording._id },
      { $set: { createdAt: new Date(Date.now() - 86_400_000) } },
    );
    const now = new Date().toISOString().replace(/\.\d+Z$/, '+0000');
    const ticked = metaLead({
      created_time: now,
      custom_disclaimer_responses: [{ checkbox_key: 'whatsapp_offers', is_checked: '1' }],
    });
    const item = await deliver(ticked);
    assert.equal(item.status, 'done');
    const lead = await Lead.findById(item.lead).lean();
    const contact = await AudienceContact.findOne({ brand: 'springfit', phoneHash: lead.phoneHash }).lean();
    assert.equal(contact.consent.status, 'opted_in');
    assert.equal(contact.consent.source, 'meta_lead_form');
    assert.equal(contact.consent.wordingVersion, 1);
    assert.equal(contact.consent.reference, `meta-lead:${ticked.id}`);
    const event = await AudienceConsentEvent.findOne({ contact: contact._id }).lean();
    assert.equal(event.wordingText, wording.text);

    // Not ticked, or a box the CRM has no wording for: the lead comes in, no consent.
    for (const responses of [
      [{ checkbox_key: 'whatsapp_offers', is_checked: '' }],
      [{ checkbox_key: 'something_else', is_checked: '1' }],
    ]) {
      const other = metaLead({ created_time: now, custom_disclaimer_responses: responses });
      const done = await deliver(other);
      assert.equal(done.status, 'done');
      const otherLead = await Lead.findById(done.lead).lean();
      const known = await AudienceContact.findOne({
        brand: 'springfit',
        phoneHash: otherLead.phoneHash,
      }).lean();
      assert.notEqual(known?.consent?.status, 'opted_in');
    }
    await AudienceConsentWording.deleteMany({});
  });

  it('still takes the lead, with its ad names, when Meta refuses the consent checkboxes', async () => {
    refusedField = 'custom_disclaimer_responses';
    const item = await deliver(metaLead());
    assert.equal(item.status, 'done', JSON.stringify(item.error));
    const lead = await Lead.findById(item.lead).lean();
    assert.equal(lead.campaign.adName, 'Queen offer – video');
  });

  it('reads the lead with the page token, signed with appsecret_proof', async () => {
    await deliver(metaLead());
    const leadCall = graphCalls.find((url) => url.searchParams.get('fields')?.includes('field_data'));
    assert.equal(leadCall.searchParams.get('access_token'), 'page-token');
    const proof = createHmac('sha256', APP_SECRET).update('page-token').digest('hex');
    assert.equal(leadCall.searchParams.get('appsecret_proof'), proof);
  });

  it('stores a lead delivered twice only once', async () => {
    const meta = metaLead();
    await deliver(meta);
    const second = await postWebhook(leadgenBody(meta));
    assert.equal(second.body.data.queued, 0);
    await processInboundLeadsSoon();
    assert.equal(await Lead.countDocuments({ sourceRefs: `meta:${meta.id}` }), 1);
    assert.equal(await InboundLead.countDocuments({ externalId: meta.id }), 1);
  });

  it('files a form listed in META_FORM_BRANDS under that brand', async () => {
    const item = await deliver(metaLead({ form_id: SERTA_FORM_ID }), { formId: SERTA_FORM_ID });
    const lead = await Lead.findById(item.lead).lean();
    assert.equal(lead.brand, 'serta');
  });
});

describe('Meta webhook: problems', () => {
  it('holds a lead from a page with no brand, and says how to fix it', async () => {
    const item = await deliver(metaLead(), { pageId: UNMAPPED_PAGE_ID });
    assert.equal(item.status, 'pending');
    assert.equal(item.attempts, 1);
    assert.equal(item.error.code, 'BRAND_NOT_MAPPED');
    assert.match(item.error.message, /META_PAGE_BRANDS/);
    assert.ok(item.nextAttemptAt > new Date(), 'retried later, with back-off');
    assert.equal(graphCalls.length, 0, 'Meta is not called for a lead that cannot be filed');
  });

  it('retries later when the token is rejected', async () => {
    const meta = metaLead();
    graphFailure = { message: 'Error validating access token: Session has expired', code: 190 };
    const item = await deliver(meta);
    assert.equal(item.status, 'pending');
    assert.equal(item.error.code, 'META_TOKEN_INVALID');

    // Token fixed: the next attempt goes through.
    graphFailure = null;
    await InboundLead.updateOne({ _id: item._id }, { $set: { nextAttemptAt: new Date() } });
    await processInboundLeadsSoon();
    const retried = await InboundLead.findById(item._id).lean();
    assert.equal(retried.status, 'done');
    assert.equal(retried.attempts, 2);
  });

  it('marks a lead without a usable phone number as failed straight away', async () => {
    const item = await deliver(
      metaLead({
        field_data: [
          { name: 'full_name', values: ['No Phone'] },
          { name: 'email', values: ['np@example.com'] },
        ],
      }),
    );
    assert.equal(item.status, 'failed');
    assert.equal(item.error.code, 'INVALID_LEAD');
    assert.equal(item.lead, null);
  });

  it("ignores leads from Meta's testing tool and the dashboard's sample notification", async () => {
    const testLead = metaLead({
      field_data: [
        { name: 'full_name', values: ['<test lead: dummy data for full_name>'] },
        { name: 'phone_number', values: ['<test lead: dummy data for phone_number>'] },
      ],
    });
    const fromTool = await deliver(testLead);
    assert.equal(fromTool.status, 'ignored');
    assert.match(fromTool.note, /connection works/);

    const sample = await deliver({ id: '444444444444', form_id: '444444444444' }, { pageId: '444444444444' });
    assert.equal(sample.status, 'ignored');
    assert.equal(
      await Lead.countDocuments({ sourceRefs: { $in: [`meta:${testLead.id}`, 'meta:444444444444'] } }),
      0,
    );
  });

  it('accepts and ignores notifications that are not leads', async () => {
    const res = await postWebhook({
      object: 'page',
      entry: [{ id: PAGE_ID, changes: [{ field: 'feed', value: {} }] }],
    });
    assert.equal(res.status, 200);
    assert.equal(res.body.data.received, 0);
  });
});

describe('Meta history import', () => {
  const RANGE = { since: new Date('2026-09-08T00:00:00Z'), until: new Date('2026-12-03T00:00:00Z') };

  async function runImport() {
    const forms = [];
    for await (const item of importMetaHistory(RANGE)) forms.push(item);
    return forms;
  }

  it('imports older leads as History, in bulk, skipping leads already in the CRM', async () => {
    const october = metaLead({ created_time: '2026-10-12T09:30:00+0000' });
    const november = metaLead({ created_time: '2026-11-20T09:30:00+0000' });
    const alreadyIn = metaLead({ created_time: '2026-11-25T09:30:00+0000' });
    const afterGoLive = metaLead({ created_time: '2026-12-04T09:30:00+0000' });
    const testLead = metaLead({
      created_time: '2026-11-01T09:30:00+0000',
      field_data: [{ name: 'full_name', values: ['<test lead: dummy data for full_name>'] }],
    });
    await deliver(alreadyIn);
    graphCalls = [];

    const forms = await runImport();
    assert.equal(forms.length, 1, 'only forms with leads in the range are reported');
    assert.equal(forms[0].form.name, 'Diwali form');
    assert.deepEqual(forms[0].counts, {
      found: 4,
      added: 2,
      merged: 0,
      alreadyIn: 1,
      ignored: 1,
      failed: 0,
      retrying: 0,
    });

    const imported = await Lead.findOne({ sourceRefs: `meta:${october.id}` }).lean();
    assert.equal(imported.isHistory, true);
    assert.equal(imported.receivedAt.toISOString(), '2026-10-12T09:30:00.000Z');
    assert.equal(imported.campaign.formName, 'Diwali form');
    assert.equal((await Lead.findOne({ sourceRefs: `meta:${november.id}` }).lean()).isHistory, true);
    assert.notEqual((await Lead.findOne({ sourceRefs: `meta:${alreadyIn.id}` }).lean()).isHistory, true);
    assert.equal(await Lead.countDocuments({ sourceRefs: `meta:${afterGoLive.id}` }), 0);
    assert.equal(await Lead.countDocuments({ sourceRefs: `meta:${testLead.id}` }), 0);

    // Leads were read with the form's list, never one call per lead.
    assert.ok(!graphCalls.some((url) => graphLeads.has(url.pathname.split('/')[2])));

    // Running it again changes nothing: every lead was received before.
    const again = await runImport();
    assert.equal(again[0].counts.added, 0);
    assert.equal(again[0].counts.alreadyIn, 4);
  });

  it('lets the worker finish an interrupted import, still as History', async () => {
    const lead = metaLead({ created_time: '2026-10-01T09:30:00+0000' });
    // Recorded by an import that stopped before finishing it.
    await InboundLead.create({
      source: 'meta',
      externalId: lead.id,
      payload: { pageId: PAGE_ID, formId: FORM_ID, history: true },
      status: 'processing',
      attempts: 1,
      lockedUntil: new Date(Date.now() - 1000),
    });
    await processInboundLeadsSoon();

    const created = await Lead.findOne({ sourceRefs: `meta:${lead.id}` }).lean();
    assert.equal(created.isHistory, true);
  });
});

describe('Meta lead mapping', () => {
  it('builds the name from first and last name, and drops a malformed email and pincode', () => {
    const input = mapMetaLead(
      {
        id: '1',
        field_data: [
          { name: 'first_name', values: ['Aman'] },
          { name: 'last_name', values: ['Gupta'] },
          { name: 'phone_number', values: ['9876543210'] },
          { name: 'email', values: ['not-an-email'] },
          { name: 'zip_code', values: ['#12!'] },
          { name: 'aadhaar_number', values: ['1234 5678 9012'] },
        ],
      },
      { brand: 'serta' },
    );
    assert.equal(input.name, 'Aman Gupta');
    assert.equal(input.phone, '9876543210');
    assert.equal(input.email, undefined);
    assert.equal(input.pincode, undefined);
    assert.deepEqual(input.formAnswers, [{ question: 'Pincode', answer: '#12!' }]);
    assert.equal(input.campaign, undefined);
  });

  it('recognises test leads', () => {
    assert.equal(
      isTestLead({ field_data: [{ name: 'email', values: ['<test lead: dummy data for email>'] }] }),
      true,
    );
    assert.equal(isTestLead({ field_data: [{ name: 'email', values: ['a@b.com'] }] }), false);
  });
});
