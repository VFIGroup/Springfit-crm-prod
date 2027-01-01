/**
 * WhatsApp marketing consent from website and Meta forms, for all five brands:
 *   - the real website script (frontend/public/website/lead-capture.js) on a page with each kind of
 *     form the brands use, and what the CRM makes of the enquiry it sends;
 *   - consent belongs to the number typed in the form, also when the lead has another main number;
 *   - the wording prepared in docs/whatsapp-audience.md passes the CRM's own rules.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, beforeEach, describe, it } from 'node:test';
import { JSDOM } from 'jsdom';
import request from 'supertest';
import { API, startTestServer } from './helpers.js';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const SCRIPT = read('../../frontend/public/website/lead-capture.js');
const DOC = read('../../docs/whatsapp-audience.md');

const SITES = {
  durfi: 'durfi.com',
  springfit: 'springfit.com',
  serta: 'sertaindia.com',
  simmons: 'simmonsbeautyrest.in',
  amore: 'amoremattress.com',
};
const BRANDS = Object.keys(SITES);
const WORDING = Object.fromEntries(
  BRANDS.map((brand) => {
    const row = DOC.split('\n').find((line) => line.toLowerCase().startsWith(`| ${brand} | would you`));
    const [, , ask, box] = row.split('|').map((cell) => cell.trim());
    return [brand, { ask, box }];
  }),
);
const STAFF = '000000000000000000000001';
const FORM_ID = '700000000000001';

let server;
let models;
let services;
let counter = 0;
const nextPhone = () => `98${String(76500000 + (counter += 1))}`;

// ---- A page with a form, the way each kind is built on the brands' websites --------------------

const box = (attributes, checked) => `<input type="checkbox" ${attributes} ${checked ? 'checked' : ''}>`;

const SK_TOKEN = '654e000000000001';
const SK_API = 'https://formbuilder.magento2extensions.com/api';

/** What SK's own code sends for a form (seen on Springfit's contact form, 2026-12-28). */
function skAnswers({ window, root }) {
  const form = new window.FormData();
  const value = (selector) => root.querySelector(selector).value;
  form.append('shop', 'demo.myshopify.com');
  form.append('token', SK_TOKEN);
  form.append('customertags', '""');
  form.append('Form submitted from', window.location.href);
  form.append('Full Name', value('#n'));
  form.append('customer_phone', `+91${value('#p')}`);
  form.append('Phone', `+91${value('#p')}`);
  form.append('Message', value('#m'));
  const tick = root.querySelector('input[type="checkbox"]');
  if (tick) form.append(tick.parentElement.textContent.trim(), String(tick.checked));
  form.append('customer_name', value('#n'));
  return form;
}

const FORMS = {
  // A form in the theme (Shopify contact form).
  shopify: {
    html: ({ words, preTicked }) => `
      <form action="/contact#contact_form"><h2>Contact us</h2>
        <label for="n">Name</label><input id="n" name="contact[name]">
        ${words ? `${box('id="c" name="contact[whatsapp]" value="1"', preTicked)}<label for="c">${words}</label>` : ''}
        <label for="p">Phone</label><input id="p" name="contact[phone]" type="tel">
        <label for="m">Message</label><textarea id="m" name="contact[body]"></textarea>
        <button type="submit">Send</button>
      </form>`,
    submit: ({ window, document }) =>
      document
        .querySelector('form')
        .dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })),
  },
  // SK Form Builder: no link between the box and its words; sends labels as field names with fetch.
  sk: {
    html: ({ words, preTicked }) => `
      <div class="sk-form" sk-form-block data-token="t"><h2>Custom Mattress</h2>
        ${words ? `<div class="checkbox-wrapper">${box('name="box_1" sk-single-checkbox data-id="9"', preTicked)}<span>${words}</span></div>` : ''}
        <div><label>Full Name</label><input id="n" name="Full_Name"></div>
        <div><label>Contact</label><input id="p" name="Contact" type="number"></div>
        <div><label>Query</label><textarea id="m" name="Query"></textarea></div>
        <a class="sk-submit">Submit</a>
      </div>`,
    submit: ({ window, document }) => {
      const form = new window.FormData();
      const ticked = document.querySelector('input[type="checkbox"]');
      if (ticked?.checked) form.append(ticked.parentElement.textContent.trim(), 'Yes');
      form.append('Full Name', document.querySelector('#n').value);
      form.append('Contact', document.querySelector('#p').value);
      form.append('Query', document.querySelector('#m').value);
      window.fetch('https://formbuilder.magento2extensions.com/api/form/submit', {
        method: 'POST',
        body: form,
      });
    },
  },
  // SK Form Builder as it is now: the whole form is in a closed shadow root, which no script on the
  // page can look into. Only its settings and the Submit button are in the page itself.
  skClosed: {
    html: ({ words, preTicked, flat }) => {
      const settings = [
        { type: 'text', label: 'Full Name', id: 1 },
        { type: 'tel', label: 'Phone', id: 2 },
        { type: 'textarea', label: 'Message', id: 3 },
      ];
      if (words)
        settings.push({
          type: 'single_checkbox',
          label: `<p>${words}</p>`,
          required: false,
          defaultValue: Boolean(preTicked),
          id: 4,
        });
      const formData = JSON.stringify(flat ? settings : [{ id: 'page-1', elements: settings }]);
      return `<h2>Contact us</h2><sk-form-main><sk-form>
        <script type="application/json" sk-forms data-id="${SK_TOKEN}">${JSON.stringify({
          form_token: SK_TOKEN,
          formData,
        })}</script>
        <button type="submit" sk-submit-btn>Submit</button></sk-form></sk-form-main>`;
    },
    mount: ({ document }, { words, preTicked }) => {
      const root = document.querySelector('sk-form').attachShadow({ mode: 'closed' });
      root.innerHTML = `<div class="sk-form" sk-form-block><form class="sk-form">
        <label for="n">Full Name</label><input id="n" name="Full_Name">
        <label for="p">Phone</label><input id="p" name="Phone" type="tel">
        <label for="m">Message</label><textarea id="m" name="Message"></textarea>
        ${words ? `<div class="checkbox-wrapper">${box(`id="c" name="${words.replace(/[^a-zA-Z0-9]/g, '_')}" sk-single-checkbox`, preTicked)}<label for="c"><span><p>${words}</p></span></label></div>` : ''}
      </form></div>`;
      return root;
    },
    submit: (page) => {
      const send = (path, body) => page.window.fetch(`${SK_API}/${path}`, { method: 'POST', body });
      send('saveResponse', skAnswers(page));
      const after = new page.window.FormData();
      after.append('shop', 'demo.myshopify.com');
      after.append('token', SK_TOKEN);
      send('form/submit', after);
    },
  },
  // Nerdy Form Builder: `htmlFor` in the page, a ticked box sent as "name[]" with XMLHttpRequest.
  nerdy: {
    html: ({ words, preTicked }) => `
      <div id="nerdy-form-14515"><h2>Enquiry</h2>
        ${words ? `<div class="nf-form-check">${box('class="nf-form-check-input" name="agreement-1" id="nf-agree-agreement-1" value="agreement_agreement-1"', preTicked)}<label class="nf-form-check-label" htmlFor="nf-agree-agreement-1">${words}</label></div>` : ''}
        <label for="n">Name</label><input id="n" name="text-1">
        <label for="p">Phone number</label><input id="p" name="phone-1">
        <label for="m">Message</label><textarea id="m" name="textarea-1"></textarea>
        <button type="button">Send</button>
      </div>`,
    submit: ({ window, document }) => {
      const form = new window.FormData();
      for (const el of document.querySelectorAll('input, textarea')) {
        if (el.type !== 'checkbox') form.set(el.name, el.value);
        else if (el.checked) form.append(`${el.name}[]`, el.value);
        else form.set(el.name, '');
      }
      const xhr = new window.XMLHttpRequest();
      xhr.open('POST', 'https://form.nerdy-apps.com/contact-form/submit');
      xhr.send(form);
    },
  },
};

// Older SK forms (two of Durfi's) list their fields directly in the settings, without pages.
FORMS.skOlder = {
  ...FORMS.skClosed,
  html: (options) => FORMS.skClosed.html({ ...options, flat: true }),
};

/** Opens a page with the script running; `sent` collects what it sends to the CRM. */
function openPage(brand, html) {
  const { window } = new JSDOM(`<!doctype html><title>Page</title><body>${html}</body>`, {
    url: `https://www.${SITES[brand]}/pages/contact`,
    runScripts: 'outside-only',
  });
  const sent = [];
  window.Blob = Blob;
  window.fetch = async (url, init) => {
    if (String(url).endsWith('/api/v1/webhooks/website')) sent.push(init.body.text().then(JSON.parse));
    return { ok: true };
  };
  window.XMLHttpRequest.prototype.send = () => {};
  window.eval(SCRIPT);
  return { window, document: window.document, sent };
}

/** Fills in and sends a brand's form; returns the page and what reached the CRM's address. */
async function visit(brand, kind, options = {}) {
  const {
    tick = true,
    words = WORDING[brand].box,
    preTicked = false,
    phone,
    message = 'King size',
  } = options;
  const page = openPage(brand, FORMS[kind].html({ words, preTicked }));
  const root = FORMS[kind].mount?.(page, { words, preTicked }) ?? page.document;
  page.root = root;
  root.querySelector('#n').value = 'Asha Verma';
  root.querySelector('#p').value = phone;
  root.querySelector('#m').value = message;
  const tickBox = root.querySelector('input[type="checkbox"]');
  if (tickBox) tickBox.checked = tick;
  FORMS[kind].submit(page);
  return { page, sent: await Promise.all(page.sent) };
}

// ---- The CRM's side ----------------------------------------------------------------------------

async function toCrm(brand, body) {
  await request(server.app)
    .post(`${API}/webhooks/website`)
    .set('Origin', `https://www.${SITES[brand]}`)
    .set('Content-Type', 'text/plain')
    .send(JSON.stringify(body))
    .expect(204);
  const externalId = `${SITES[brand]}:${body.id}`;
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    services.processInboundLeadsSoon();
    const item = await models.InboundLead.findOne({ externalId, status: { $in: ['done', 'failed'] } }).lean();
    if (item) {
      assert.equal(item.status, 'done', JSON.stringify(item.error));
      return models.Lead.findById(item.lead).lean();
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error('enquiry not processed');
}

const consentOf = async (brand, phone) => {
  const phoneHash = services.phoneHashFor(`+91${phone}`);
  return (await models.AudienceContact.findOne({ brand, phoneHash }).lean())?.consent ?? null;
};
const statusOf = async (brand, phone) => (await consentOf(brand, phone))?.status ?? 'unknown';

/** A lead whose main number is `main`, with `second` from a lead merged into it. */
async function mergedLead(brand, main, second) {
  const lead = await toCrm(brand, {
    id: `merged-${counter}-${main}`,
    fields: [
      { name: 'name', label: 'Name', value: 'Asha Verma' },
      { name: 'phone', label: 'Phone', value: main },
    ],
  });
  await models.Lead.updateOne(
    { _id: lead._id },
    {
      $set: {
        altPhones: [
          {
            hash: services.phoneHashFor(`+91${second}`),
            enc: services.encryptField(`+91${second}`),
            masked: 'x',
          },
        ],
      },
    },
  );
  return lead;
}

before(async () => {
  server = await startTestServer({
    env: {
      WEBSITE_ORIGIN_BRANDS: Object.entries(SITES)
        .map(([brand, site]) => `${site}=${brand}`)
        .join(','),
    },
  });
  const [lead, inbound, worker, audience, consent, wording, contact, encryption, meta, consentService] =
    await Promise.all([
      import('#modules/lead/lead.model.js'),
      import('#modules/integration/inbound-lead.model.js'),
      import('#modules/integration/inbound-lead.worker.js'),
      import('#modules/audience/audience.model.js'),
      import('#modules/audience/consent.model.js'),
      import('#modules/audience/consent-wording.service.js'),
      import('#utils/contact.js'),
      import('#utils/field-encryption.js'),
      import('#modules/integration/meta/meta.service.js'),
      import('#modules/audience/consent.service.js'),
    ]);
  models = { ...lead, ...inbound, ...audience, ...consent };
  services = { ...worker, ...wording, ...contact, ...encryption, ...meta, ...consentService };
  await models.AudienceConsentWording.insertMany(
    BRANDS.flatMap((brand) => [
      { brand, channel: 'website_form', version: 1, text: WORDING[brand].box, createdBy: STAFF },
      {
        brand,
        channel: 'meta_lead_form',
        version: 1,
        text: WORDING[brand].box,
        checkboxKey: 'whatsapp_offers',
        formIds: [FORM_ID],
        createdBy: STAFF,
      },
    ]),
  );
  // Saved before anybody submits.
  await models.AudienceConsentWording.collection.updateMany(
    {},
    { $set: { createdAt: new Date(Date.now() - 86_400_000) } },
  );
});
after(() => server.stop());
beforeEach(() => Promise.all([models.Lead.deleteMany({}), models.InboundLead.deleteMany({})]));

for (const brand of BRANDS) {
  describe(`${brand}: consent from forms`, () => {
    it('has explicit wording for the WhatsApp request, the website and Meta', () => {
      const { ask, box: text } = WORDING[brand];
      const check = (channel, words, more = {}) =>
        assert.deepEqual(services.wordingProblems({ brand, channel, text: words, ...more }), []);
      check('whatsapp_button', ask, { yesLabel: 'Yes, send offers', noLabel: 'No, thanks' });
      check('website_form', text);
      check('meta_lead_form', text, { checkboxKey: 'whatsapp_offers' });
      for (const words of [ask, text]) {
        for (const part of ['offers', 'product updates', 'shopping reminders'])
          assert.ok(words.includes(part));
      }
    });

    for (const kind of Object.keys(FORMS)) {
      it(`${kind} form: a ticked box is consent, an unticked one is not, and both become leads`, async () => {
        for (const tick of [true, false]) {
          const phone = nextPhone();
          const { sent } = await visit(brand, kind, { tick, phone });
          assert.equal(sent.length, 1);
          assert.deepEqual(sent[0].consent, { whatsapp: tick, text: WORDING[brand].box });
          assert.ok(!JSON.stringify(sent[0].fields).includes('WhatsApp'), 'the box is not a form field');

          const lead = await toCrm(brand, sent[0]);
          assert.equal(lead.brand, brand);
          assert.equal(services.decryptField(lead.phoneEnc), `+91${phone}`);
          assert.ok(lead.formAnswers.some((answer) => answer.answer === 'King size'));
          const consent = await consentOf(brand, phone);
          assert.equal(consent?.status ?? 'unknown', tick ? 'opted_in' : 'unknown');
          if (tick) {
            assert.equal(consent.source, 'website_form');
            assert.equal(consent.wordingVersion, 1);
            assert.equal(consent.reference, `website:${SITES[brand]}:${sent[0].id}`);
          }
          for (const other of BRANDS.filter((item) => item !== brand)) {
            assert.equal(await statusOf(other, phone), 'unknown', 'only this brand');
          }
        }
      });
    }

    it('merged lead: website consent belongs to the number typed in the form', async () => {
      for (const kind of ['shopify', 'skClosed']) {
        const [main, second] = [nextPhone(), nextPhone()];
        const lead = await mergedLead(brand, main, second);
        const { sent } = await visit(brand, kind, { phone: second });
        const joined = await toCrm(brand, sent[0]);
        assert.equal(String(joined._id), String(lead._id), 'no second lead');
        assert.equal(await statusOf(brand, second), 'opted_in', kind);
        assert.equal(await statusOf(brand, main), 'unknown', kind);
      }
    });

    it('someone who sent STOP stays opted out when they tick the box, and still becomes a lead', async () => {
      for (const kind of Object.keys(FORMS)) {
        const phone = nextPhone();
        await services.optOutByPhone({ brand, e164: `+91${phone}`, waMessageId: `stop-${phone}` });
        const { sent } = await visit(brand, kind, { phone });
        assert.equal(sent[0].consent.whatsapp, true, kind);
        const lead = await toCrm(brand, sent[0]);
        assert.equal(services.decryptField(lead.phoneEnc), `+91${phone}`);
        assert.equal(await statusOf(brand, phone), 'opted_out', kind);
      }
    });

    it('merged lead: Meta consent belongs to the number given in the lead form', async () => {
      const [main, second] = [nextPhone(), nextPhone()];
      const lead = await mergedLead(brand, main, second);
      const result = await services.addMetaLead(
        {
          id: `meta-${second}`,
          form_id: FORM_ID,
          created_time: new Date().toISOString(),
          field_data: [
            { name: 'full_name', values: ['Asha Verma'] },
            { name: 'phone_number', values: [`+91${second}`] },
          ],
          custom_disclaimer_responses: [{ checkbox_key: 'whatsapp_offers', is_checked: '1' }],
        },
        { brand, formName: 'Offers' },
      );
      assert.equal(String(result.lead), String(lead._id), 'no second lead');
      assert.equal(await statusOf(brand, second), 'opted_in');
      assert.equal(await statusOf(brand, main), 'unknown');
    });
  });
}

describe('consent from forms: what never counts, and never loses a lead', () => {
  it('an opt-out of the typed number stays, and one of the lead’s other number is not touched', async () => {
    const [main, second] = [nextPhone(), nextPhone()];
    await mergedLead('serta', main, second);
    await services.optOutByPhone({ brand: 'serta', e164: `+91${main}`, waMessageId: 'stop-main' });
    const first = await visit('serta', 'shopify', { phone: second });
    await toCrm('serta', first.sent[0]);
    assert.equal(await statusOf('serta', main), 'opted_out');
    assert.equal(await statusOf('serta', second), 'opted_in');

    await services.optOutByPhone({ brand: 'serta', e164: `+91${second}`, waMessageId: 'stop-second' });
    const again = await visit('serta', 'shopify', { phone: second });
    await toCrm('serta', again.sent[0]);
    assert.equal(await statusOf('serta', second), 'opted_out');
  });

  it('a box that was ticked when the page opened', async () => {
    for (const kind of Object.keys(FORMS)) {
      const phone = nextPhone();
      const { sent } = await visit('durfi', kind, { phone, preTicked: true });
      assert.equal(sent[0].consent.whatsapp, false, kind);
      await toCrm('durfi', sent[0]);
      assert.equal(await statusOf('durfi', phone), 'unknown');
    }
  });

  it('words the CRM doesn’t have, or another brand’s words', async () => {
    for (const words of ['Yes, send me things on WhatsApp. Reply STOP to stop.', WORDING.amore.box]) {
      const phone = nextPhone();
      const { sent } = await visit('durfi', 'shopify', { phone, words });
      assert.equal(sent[0].consent.whatsapp, true);
      await toCrm('durfi', sent[0]);
      assert.equal(await statusOf('durfi', phone), 'unknown');
    }
  });

  it('a form without a consent box sends what it always did', async () => {
    for (const kind of Object.keys(FORMS)) {
      const { sent } = await visit('simmons', kind, { phone: nextPhone(), words: '' });
      assert.equal(sent.length, 1, kind);
      assert.ok(!('consent' in sent[0]));
    }
  });

  it('keeps a customer’s own message about WhatsApp and stopping', async () => {
    const message = 'Please WhatsApp me the price and stop calling';
    for (const kind of Object.keys(FORMS)) {
      const { sent } = await visit('amore', kind, { phone: nextPhone(), tick: false, message });
      assert.ok(
        sent[0].fields.some((field) => field.value === message),
        kind,
      );
    }
  });

  it('two forms with the same number: no guess about whose box it is', async () => {
    const phone = nextPhone();
    const html = FORMS.sk.html({ words: WORDING.durfi.box });
    const page = openPage('durfi', html + html.replaceAll('id="', 'id="x'));
    for (const input of page.document.querySelectorAll('[name="Contact"]')) input.value = phone;
    page.document.querySelector('input[type="checkbox"]').checked = true;
    FORMS.sk.submit(page);
    const [sent] = await Promise.all(page.sent);
    assert.ok(sent.fields.some((field) => field.value === phone));
    assert.ok(!('consent' in sent));
  });

  it('SK form: a tick in a form that was not sent, or a box that is not in its settings', async () => {
    const phone = nextPhone();
    const words = WORDING.springfit.box;
    const options = { phone, words };
    // Ticked, then left: SK saves the unfinished form at another address.
    const left = openPage('springfit', FORMS.skClosed.html(options));
    left.root = FORMS.skClosed.mount(left, options);
    left.root.querySelector('#p').value = phone;
    left.root.querySelector('input[type="checkbox"]').checked = true;
    left.window.fetch(`${SK_API}/partialResponse/save`, { method: 'POST', body: skAnswers(left) });
    for (const sent of await Promise.all(left.sent)) assert.ok(!sent.consent?.whatsapp);

    const { page } = await visit('springfit', 'skClosed', { ...options, tick: false });
    page.document.querySelector('script[sk-forms]').remove();
    page.root.querySelector('input[type="checkbox"]').checked = true;
    page.root.querySelector('#p').value = nextPhone();
    FORMS.skClosed.submit(page);
    assert.equal(page.sent.length, 2, 'the lead is still sent');
    assert.ok(!(await page.sent[1]).consent?.whatsapp);
  });

  it('SK form: its own answer counts, not a ticked box in another form with the same number', async () => {
    const phone = nextPhone();
    const { page } = await visit('springfit', 'skClosed', { phone: nextPhone(), tick: false });
    page.document.body.insertAdjacentHTML('beforeend', FORMS.shopify.html({ words: WORDING.springfit.box }));
    page.document.querySelector('form #p').value = phone;
    page.document.querySelector('form #c').checked = true;
    page.root.querySelector('#p').value = phone;
    FORMS.skClosed.submit(page);
    assert.equal((await page.sent[1]).consent.whatsapp, false);
  });

  it('sends once per enquiry, and again only when the box is ticked after a first try', async () => {
    const phone = nextPhone();
    const { page } = await visit('springfit', 'shopify', { phone, tick: false });
    FORMS.shopify.submit(page);
    assert.equal(page.sent.length, 1);
    page.document.querySelector('input[type="checkbox"]').checked = true;
    FORMS.shopify.submit(page);
    FORMS.shopify.submit(page);
    assert.equal(page.sent.length, 2);
    assert.equal((await page.sent[1]).consent.whatsapp, true);
  });

  it('a page still running the old script: the box arrives as a field, the lead is kept', async () => {
    for (const label of [WORDING.durfi.box, 'Contact me on WhatsApp']) {
      const phone = nextPhone();
      const lead = await toCrm('durfi', {
        id: `old-script-${phone}`,
        fields: [
          { name: 'name', label: 'Name', value: 'Asha Verma' },
          { name: 'box', label, value: 'on' },
          { name: 'phone', label: 'Phone', value: phone },
        ],
      });
      assert.equal(services.decryptField(lead.phoneEnc), `+91${phone}`);
      assert.equal(await statusOf('durfi', phone), 'unknown');
    }
  });
});
