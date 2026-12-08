import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import request from 'supertest';
import { API, startTestServer } from './helpers.js';

const KEY = 'test-google-key-0123456789abcdefghij';
const SERTA_FORM_ID = '40000000077';
const WEBHOOK = `${API}/webhooks/google`;

let server;
let Lead;
let InboundLead;
let processInboundLeadsSoon;

let leadCounter = 0;
let phoneCounter = 0;

/** A webhook body as Google Ads sends it. */
function googleLead(overrides = {}) {
  const phone = `+9197${String(++phoneCounter).padStart(8, '0')}`;
  return {
    lead_id: `Lead-${Date.now()}-${++leadCounter}`,
    api_version: '1.0',
    form_id: 40000000001,
    campaign_id: 20000000001,
    adgroup_id: 30000000001,
    creative_id: 50000000001,
    gcl_id: 'Cj0KCQ-test',
    google_key: KEY,
    is_test: false,
    lead_submit_time: '2026-12-07 09:15:00+00:00',
    user_column_data: [
      { column_id: 'FULL_NAME', column_name: 'Full Name', string_value: 'Aman Gupta' },
      { column_id: 'PHONE_NUMBER', column_name: 'User Phone', string_value: phone },
      { column_id: 'EMAIL', column_name: 'User Email', string_value: 'Aman@Example.com' },
      { column_id: 'CITY', column_name: 'City', string_value: 'Gurugram' },
      { column_id: 'POSTAL_CODE', column_name: 'Postal Code', string_value: '122001' },
      {
        column_id: 'which_mattress',
        column_name: 'Which mattress are you interested in?',
        string_value: 'King, pocket spring',
      },
      { column_id: 'q2', column_name: 'Alternate mobile number', string_value: '+919999999999' },
    ],
    ...overrides,
  };
}

const post = (body, path = '/springfit') => request(server.app).post(`${WEBHOOK}${path}`).send(body);

/** Delivers a lead, waits for the worker, and returns its queue record. */
async function deliver(body, path) {
  const res = await post(body, path);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  await processInboundLeadsSoon();
  return InboundLead.findOne({ source: 'google', externalId: body.lead_id }).lean();
}

before(async () => {
  server = await startTestServer({
    env: { GOOGLE_WEBHOOK_KEY: KEY, GOOGLE_FORM_BRANDS: `${SERTA_FORM_ID}=serta` },
  });
  ({ Lead } = await import('#modules/lead/lead.model.js'));
  ({ InboundLead } = await import('#modules/integration/inbound-lead.model.js'));
  ({ processInboundLeadsSoon } = await import('#modules/integration/inbound-lead.worker.js'));
  await Promise.all([Lead.init(), InboundLead.init()]);
});

after(async () => {
  await server?.stop();
});

describe('Google Ads webhook: receiving leads', () => {
  it('refuses a call without the right key, and stores nothing', async () => {
    const body = googleLead({ google_key: 'wrong-key-wrong-key-wrong-key-wrong' });
    const res = await post(body);
    assert.equal(res.status, 401);
    const missing = await post({ ...googleLead(), google_key: undefined });
    assert.equal(missing.status, 401);
    assert.equal(await InboundLead.countDocuments({ externalId: body.lead_id }), 0);
  });

  it('turns a lead into a CRM lead for the brand in the URL, contact details encrypted', async () => {
    const body = googleLead();
    const item = await deliver(body);
    assert.equal(item.status, 'done');
    assert.equal(item.outcome, 'created');

    const lead = await Lead.findById(item.lead).lean();
    assert.equal(lead.source, 'google');
    assert.equal(lead.brand, 'springfit');
    assert.equal(lead.name, 'Aman Gupta');
    assert.equal(lead.city, 'Gurugram');
    assert.equal(lead.pincode, '122001');
    assert.equal(lead.interest, 'King, pocket spring');
    assert.equal(lead.receivedAt.toISOString(), '2026-12-07T09:15:00.000Z');
    assert.deepEqual(lead.campaign, {
      id: '20000000001',
      adSetId: '30000000001',
      adId: '50000000001',
      formId: '40000000001',
    });
    assert.deepEqual(lead.formAnswers, [
      { question: 'Which mattress are you interested in?', answer: 'King, pocket spring' },
    ]);
    assert.match(lead.phoneEnc, /^v1\./);
    assert.equal(lead.emailMasked, 'am•••@example.com');

    const stored = JSON.stringify(lead);
    const phoneDigits = body.user_column_data[1].string_value.slice(3);
    assert.ok(!stored.includes(phoneDigits), 'no phone digits on the lead');
    assert.ok(!stored.includes('9999999999'), 'the alternate number is not kept as an answer');
  });

  it('never keeps contact details in the queue: encrypted while waiting, deleted once processed', async () => {
    const body = googleLead();
    const phoneDigits = body.user_column_data[1].string_value.slice(3);

    // Queued but not processed yet.
    const res = await post(body);
    assert.equal(res.status, 200);
    const waiting = await InboundLead.findOne({ externalId: body.lead_id }).lean();
    const raw = JSON.stringify(waiting);
    assert.match(waiting.dataEnc, /^v1\./);
    assert.ok(!raw.includes(phoneDigits) && !raw.toLowerCase().includes('aman@example.com'));
    assert.deepEqual(Object.keys(waiting.payload).sort(), [
      'adGroupId',
      'brand',
      'campaignId',
      'creativeId',
      'formId',
      'isTest',
    ]);

    await processInboundLeadsSoon();
    const done = await InboundLead.findOne({ externalId: body.lead_id }).lean();
    assert.equal(done.status, 'done');
    assert.equal(done.dataEnc, null);
  });

  it('stores a lead delivered twice only once', async () => {
    const body = googleLead();
    await deliver(body);
    const again = await post(body);
    assert.equal(again.status, 200);
    assert.equal(again.body.data.queued, false);
    assert.equal(await Lead.countDocuments({ sourceRefs: `google:${body.lead_id}` }), 1);
  });

  it('files a form listed in GOOGLE_FORM_BRANDS under that brand, whatever the URL', async () => {
    const item = await deliver(googleLead({ form_id: Number(SERTA_FORM_ID) }));
    assert.equal((await Lead.findById(item.lead).lean()).brand, 'serta');
  });

  it("merges into the person's open lead from another source", async () => {
    const body = googleLead();
    const phone = body.user_column_data[1].string_value;
    const { ingestLead } = await import('#modules/lead/lead-intake.service.js');
    const { lead: metaLead } = await ingestLead({ name: 'Aman', phone, brand: 'springfit', source: 'meta' });
    const item = await deliver(body);
    assert.equal(item.outcome, 'merged');
    assert.equal(String(item.lead), String(metaLead._id));
  });
});

describe('Google Ads webhook: problems', () => {
  it('ignores test leads ("Send test data"): the connection works', async () => {
    const item = await deliver(googleLead({ is_test: true }));
    assert.equal(item.status, 'ignored');
    assert.match(item.note, /connection works/);
    assert.equal(item.dataEnc, null);
    assert.equal(await Lead.countDocuments({ sourceRefs: `google:${item.externalId}` }), 0);
  });

  it('also recognises a test flag sent as text', async () => {
    const item = await deliver(googleLead({ is_test: 'true' }));
    assert.equal(item.status, 'ignored');
  });

  it('answers 404 for an unknown brand in the URL', async () => {
    const res = await post(googleLead(), '/acme');
    assert.equal(res.status, 404);
    assert.equal(res.body.code, 'UNKNOWN_BRAND');
  });

  it('holds a lead with no brand (generic URL, form not mapped) and says how to fix it', async () => {
    const item = await deliver(googleLead(), '');
    assert.equal(item.status, 'pending');
    assert.equal(item.error.code, 'BRAND_NOT_MAPPED');
    assert.match(item.error.message, /GOOGLE_FORM_BRANDS/);
    assert.match(item.dataEnc, /^v1\./, 'kept (encrypted) so it can be retried');
  });

  it('marks a lead without a usable phone number as failed straight away', async () => {
    const body = googleLead({
      user_column_data: [{ column_id: 'FULL_NAME', column_name: 'Full Name', string_value: 'No Phone' }],
    });
    const item = await deliver(body);
    assert.equal(item.status, 'failed');
    assert.equal(item.error.code, 'INVALID_LEAD');
  });

  it('refuses a body that is not a lead, without echoing it back', async () => {
    const res = await post({ google_key: KEY, user_column_data: 'nope' });
    assert.equal(res.status, 400);
    assert.equal(res.body.code, 'INVALID_LEAD_DATA');
  });
});
