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
let decryptField;
let mapWebsiteLead;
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
      env: {
        WEBSITE_ORIGIN_BRANDS:
          'sertaindia.com=serta,https://www.springfit.com=springfit,durfi.com=durfi,simmonsbeautyrest.in=simmons',
      },
    });
    ({ Lead } = await import('#modules/lead/lead.model.js'));
    ({ InboundLead } = await import('#modules/integration/inbound-lead.model.js'));
    ({ processInboundLeadsSoon } = await import('#modules/integration/inbound-lead.worker.js'));
    ({ decryptField } = await import('#utils/field-encryption.js'));
    ({ mapWebsiteLead } = await import('#modules/integration/website/website.lead-mapper.js'));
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

  it('records WhatsApp consent only for a ticked box with a wording version the CRM knows', async () => {
    const { AudienceConsentWording } = await import('#modules/audience/consent.model.js');
    const { AudienceContact } = await import('#modules/audience/audience.model.js');
    const text = 'Yes, send me Serta offers and news on WhatsApp. I can reply STOP to opt out at any time.';
    await AudienceConsentWording.create({
      brand: 'serta',
      channel: 'website_form',
      version: 1,
      text,
      status: 'active',
      createdBy: '000000000000000000000001',
    });
    const consentOf = async (phone) => {
      for (let i = 0; i < 100; i += 1) {
        processInboundLeadsSoon();
        const item = await InboundLead.findOne({ status: 'done' }).sort({ _id: -1 }).lean();
        if (item) {
          const lead = await Lead.findById(item.lead).lean();
          if (lead?.phoneMasked?.endsWith(phone.slice(-2))) {
            const contact = await AudienceContact.findOne({
              brand: 'serta',
              phoneHash: lead.phoneHash,
            }).lean();
            return contact?.consent ?? null;
          }
        }
        await new Promise((resolve) => setTimeout(resolve, 30));
      }
      throw new Error('no lead');
    };
    const withPhone = (phone, consent) =>
      submission({
        fields: [
          { name: 'name', label: 'Name', value: 'Ravi Kumar' },
          { name: 'phone', label: 'Phone', value: phone },
        ],
        consent,
      });

    await send(withPhone('98111 00011', { whatsapp: true, version: 1, text })).expect(204);
    const given = await consentOf('9811100011');
    assert.equal(given.status, 'opted_in');
    assert.equal(given.source, 'website_form');
    assert.equal(given.wordingVersion, 1);
    assert.match(given.reference, /^website:sertaindia.com:test-/);

    await Promise.all([Lead.deleteMany({}), InboundLead.deleteMany({})]);
    await send(withPhone('98111 00022', { whatsapp: true, version: 1, text: 'Other words' })).expect(204);
    assert.notEqual((await consentOf('9811100022'))?.status, 'opted_in', 'different words shown');
    await Promise.all([Lead.deleteMany({}), InboundLead.deleteMany({})]);
    await send(withPhone('98111 00033', { whatsapp: true, version: 7 })).expect(204);
    assert.notEqual((await consentOf('9811100033'))?.status, 'opted_in', 'unknown version');
    await Promise.all([Lead.deleteMany({}), InboundLead.deleteMany({})]);
    await send(withPhone('98111 00044', { whatsapp: false, version: 1 })).expect(204);
    assert.notEqual((await consentOf('9811100044'))?.status, 'opted_in', 'not ticked');
    await AudienceConsentWording.deleteMany({});
  });

  // What the capture script sends for an SK form: the app's request, so the label is also the name.
  const skFields = (entries) =>
    [
      ['customertags', '""'],
      ['Form submitted from', 'https://www.example.com/pages/form'],
      ...entries,
      ['visitor_consent', '{"marketing":true,"analytics":true}'],
    ].map(([label, value]) => ({ name: label, label, value }));

  describe('forms whose phone field is labelled only “Contact”', () => {
    const forms = [
      {
        form: 'Durfi custom mattress',
        origin: 'https://www.durfi.com',
        brand: 'durfi',
        fields: [
          ['Full Name', 'Asha Verma'],
          ['Contact', '9876543210'],
          ['customer_email', 'asha@example.com'],
          ['Email', 'asha@example.com'],
          ['City', 'Pune'],
          ['Query', '72×36 mattress needed'],
          ['customer_name', 'Asha Verma'],
        ],
      },
      {
        form: 'Durfi custom mattress, number with a leading 0 and no query',
        origin: 'https://www.durfi.com',
        brand: 'durfi',
        fields: [
          ['Full Name', 'Asha Verma'],
          ['Contact', '09876543210'],
          ['Email', 'asha@example.com'],
          ['City', 'Pune'],
        ],
      },
      {
        form: 'Simmons client contact',
        origin: 'https://www.simmonsbeautyrest.in',
        brand: 'simmons',
        fields: [
          ['Full Name', 'Asha Verma'],
          ['Email', 'asha@example.com'],
          ['Contact', '+91 98765 43210'],
          ['City', 'Pune'],
          ['Type of Client', 'New_customer'],
          ['Your Query', 'Which store is nearest?'],
        ],
      },
    ];
    for (const { form, origin, brand, fields } of forms) {
      it(`${form}: becomes a lead`, async () => {
        await send(submission({ fields: skFields(fields) }), origin).expect(204);
        const lead = await waitForLead();
        assert.equal(lead.brand, brand);
        assert.equal(lead.name, 'Asha Verma');
        assert.equal(lead.city, 'Pune');
        assert.equal(decryptField(lead.phoneEnc), '+919876543210');
        // The number is kept encrypted only, never as a plain form answer.
        assert.ok(!JSON.stringify(lead).includes('9876543210'));
      });
    }

    it('failed enquiries tried again keep their dates and make one lead per person', async () => {
      const { LeadActivity } = await import('#modules/lead/lead-activity.model.js');
      const { encryptField } = await import('#utils/field-encryption.js');
      const days = ['2026-12-09T05:45:00Z', '2026-12-09T05:46:00Z', '2026-12-13T09:50:00Z'];
      const phones = ['9876543210', '09876543210', '9876500000'];
      await InboundLead.insertMany(
        days.map((day, index) => ({
          source: 'website',
          externalId: `durfi.com:old-${index}`,
          payload: { brand: 'durfi', site: 'durfi.com', pagePath: '/pages/custom-mattress' },
          // As stored before `at` was kept (the first) and since.
          dataEnc: encryptField(
            JSON.stringify({
              fields: skFields([
                ['Full Name', 'Asha Verma'],
                ['Contact', phones[index]],
              ]),
              ...(index > 0 && { at: day }),
            }),
          ),
          status: 'pending',
          nextAttemptAt: new Date(Date.now() - 10_000 + index * 1000),
          createdAt: new Date(day),
        })),
      );
      const deadline = Date.now() + 5000;
      while ((await InboundLead.countDocuments({ status: 'done' })) < 3 && Date.now() < deadline) {
        processInboundLeadsSoon();
        await new Promise((resolve) => setTimeout(resolve, 30));
      }
      const leads = await Lead.find({}).sort({ receivedAt: 1 }).lean();
      assert.equal(leads.length, 2);
      assert.equal(leads[0].receivedAt.toISOString(), '2026-12-09T05:45:00.000Z');
      assert.equal(leads[0].lastEnquiryAt.toISOString(), '2026-12-09T05:46:00.000Z');
      assert.equal(leads[0].enquiryCount, 2);
      assert.equal(leads[1].receivedAt.toISOString(), '2026-12-13T09:50:00.000Z');
      const entries = await LeadActivity.find({
        lead: { $in: leads.map((lead) => lead._id) },
        type: { $in: ['received', 're_enquired'] },
      }).lean();
      assert.deepEqual(
        entries.map((entry) => entry.createdAt.toISOString()).sort(),
        days.map((day) => new Date(day).toISOString()),
      );
    });

    it('a “Contact” field that holds a name never takes the place of the phone field', () => {
      const lead = mapWebsiteLead(
        {
          fields: skFields([
            ['Contact', 'Asha Verma'],
            ['Contact Person Name', 'Asha Verma'],
            ['Phone', '9876543210'],
          ]),
        },
        { brand: 'serta', sourceRef: 'x' },
      );
      assert.equal(lead.phone, '9876543210');
      assert.ok(lead.formAnswers.some((a) => a.question === 'Contact' && a.answer === 'Asha Verma'));
    });
  });

  it('still reads the phone labels of the other website forms', () => {
    for (const [name, label] of [
      ['Phone', 'Phone'],
      ['contact[phone]', 'Phone number'],
      ['contact[phone]', 'Your phone'],
      ['contact[Mobile number]', 'Mobile number *'],
      ['contact[Phone number]', 'Phone'],
      ['Contact Number', 'Contact Number'],
    ]) {
      const fields = [
        { name: 'Name', label: 'Name', value: 'Asha Verma' },
        { name, label, value: '9876543210' },
      ];
      assert.equal(mapWebsiteLead({ fields }, { brand: 'serta', sourceRef: 'x' }).phone, '9876543210', label);
    }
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
