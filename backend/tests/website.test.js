/**
 * Website enquiry forms: the capture script on each brand website posts to /webhooks/website.
 */
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import request from 'supertest';
import { API, startTestServer } from './helpers.js';

const URL_ = `${API}/webhooks/website`;

let server;
let Lead;
let InboundLead;
let processInboundLeadsSoon;
let counter = 0;

const submission = (overrides = {}) => ({
  id: `test-${Date.now()}-${counter++}`,
  form: { name: 'Contact Us' },
  page: { url: 'https://sertaindia.com/pages/contact?utm_source=google&secret=x', title: 'Contact' },
  utm: { source: 'google', medium: 'cpc', campaign: 'Serta Winter' },
  fields: [
    { name: 'contact[name]', label: 'Name', value: 'Asha Verma' },
    { name: 'contact[phone]', label: 'Phone Number', value: '98765 43210' },
    { name: 'contact[email]', label: 'Email', value: 'asha@example.com' },
    { name: 'city', label: 'City', value: 'Pune' },
    { name: 'contact[body]', label: 'Your Query', value: 'Need a king size mattress' },
  ],
  ...overrides,
});

const send = (body, origin = 'https://www.sertaindia.com') =>
  request(server.app)
    .post(URL_)
    .set('Origin', origin)
    .set('Content-Type', 'text/plain')
    .send(typeof body === 'string' ? body : JSON.stringify(body));

describe('website leads', () => {
  before(async () => {
    server = await startTestServer({
      env: { WEBSITE_ORIGIN_BRANDS: 'sertaindia.com=serta,https://www.springfit.com=springfit' },
    });
    ({ Lead } = await import('#modules/lead/lead.model.js'));
    ({ InboundLead } = await import('#modules/integration/inbound-lead.model.js'));
    ({ processInboundLeadsSoon } = await import('#modules/integration/inbound-lead.worker.js'));
  });
  after(() => server.stop());
  beforeEach(async () => {
    await Promise.all([Lead.deleteMany({}), InboundLead.deleteMany({})]);
  });

  async function waitForLead() {
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline) {
      processInboundLeadsSoon();
      const lead = await Lead.findOne({}).lean();
      if (lead) return lead;
      await new Promise((resolve) => setTimeout(resolve, 30));
    }
    throw new Error('no lead created');
  }

  it('turns a website enquiry into a lead for the website’s brand', async () => {
    const res = await send(submission());
    assert.equal(res.status, 204);

    const lead = await waitForLead();
    assert.equal(lead.brand, 'serta');
    assert.equal(lead.source, 'website');
    assert.equal(lead.name, 'Asha Verma');
    assert.equal(lead.city, 'Pune');
    assert.equal(lead.campaign.name, 'Serta Winter');
    assert.equal(lead.campaign.formName, 'Contact Us');
    assert.equal(lead.campaign.formId, '/pages/contact'); // query string dropped

    const answers = Object.fromEntries(lead.formAnswers.map((a) => [a.question, a.answer]));
    assert.equal(answers['Your Query'], 'Need a king size mattress');
    assert.equal(answers['Came from'], 'google / cpc');
    assert.equal(answers['Website page'], '/pages/contact');
    // contact details are not kept in plain text with the answers
    assert.ok(!lead.formAnswers.some((a) => /98765|asha@example/.test(a.answer)));

    const item = await InboundLead.findOne({}).select('+dataEnc').lean();
    assert.ok(!JSON.stringify(item.payload).includes('98765'));
  });

  it('stores a submission sent twice only once', async () => {
    const body = submission();
    await send(body).expect(204);
    await send(body).expect(204);
    await waitForLead();
    assert.equal(await InboundLead.countDocuments({}), 1);
    assert.equal(await Lead.countDocuments({}), 1);
  });

  it('uses the Referer when there is no Origin, and accepts configured full URLs', async () => {
    await request(server.app)
      .post(URL_)
      .set('Referer', 'https://springfit.com/pages/contact')
      .set('Content-Type', 'text/plain')
      .send(JSON.stringify(submission()))
      .expect(204);
    const lead = await waitForLead();
    assert.equal(lead.brand, 'springfit');
  });

  it('refuses websites that are not configured', async () => {
    const res = await send(submission(), 'https://evil.example.com');
    assert.equal(res.status, 403);
    assert.equal(res.body.error?.code ?? res.body.code, 'UNKNOWN_WEBSITE');
    assert.equal(await InboundLead.countDocuments({}), 0);
  });

  it('skips submissions without a phone number, and bad JSON', async () => {
    const noPhone = submission({ fields: [{ name: 'email', label: 'Email', value: 'a@b.com' }] });
    assert.equal((await send(noPhone)).status, 400);
    assert.equal((await send('{not json')).status, 400);
    assert.equal((await send({ fields: [] })).status, 400);
    assert.equal(await InboundLead.countDocuments({}), 0);
  });
});
