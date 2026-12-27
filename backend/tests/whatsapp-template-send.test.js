/**
 * The Template service (template-send.js): preparing and sending approved templates to a lead
 * with values from CRM records, sender overrides, header files, dynamic links, coupon codes and
 * quick replies; Meta's rules checked before anything is sent; the recipient and brand confirmed;
 * brand isolation; the same gates and billing as chat replies; one send per key, never retried;
 * Meta's pricing kept. Meta is faked; every id, token, name and number is made up.
 */
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it, mock } from 'node:test';
import request from 'supertest';
import { API, startTestServer } from './helpers.js';

const MAIN_TOKEN = 'main-system-user-token-000000';
const DURFI_TOKEN = 'durfi-portfolio-token-000000';
const DURFI_SECRET = 'durfi-app-secret-0000000000';
const DURFI = '2220002220002';
const AMORE = '9990009990001';
const SERTA = '4440004440004';
const DURFI_ACCOUNT = '7770007770007';
const AMORE_ACCOUNT = '7770007770008';
const SERTA_WABA = '5550005550006';

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(60, 7)]);
const PNG_NAMED_JPEG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(60, 1),
]);
const PDF = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(60, 2)]);

const t = (id, name, components, extra = {}) => ({
  id,
  name,
  language: 'en',
  status: 'APPROVED',
  category: 'UTILITY',
  components,
  ...extra,
});
const DURFI_TEMPLATES = [
  t('101', 'order_update', [
    {
      type: 'BODY',
      text: 'Hi {{1}}, your order {{2}} is on its way.',
      example: { body_text: [['Asha', '#1001']] },
    },
    { type: 'FOOTER', text: 'Team Durfi' },
  ]),
  t(
    '102',
    'summer_sale',
    [
      { type: 'HEADER', format: 'IMAGE', example: { header_handle: ['https://cdn.example.com/x.jpg'] } },
      { type: 'BODY', text: 'Big summer sale on mattresses!' },
      {
        type: 'BUTTONS',
        buttons: [
          {
            type: 'URL',
            text: 'Shop now',
            url: 'https://shop.example.com/p/{{1}}',
            example: ['https://shop.example.com/p/queen'],
          },
          { type: 'QUICK_REPLY', text: 'Stop offers' },
        ],
      },
    ],
    { category: 'MARKETING' },
  ),
  t(
    '107',
    'named_offer',
    [
      {
        type: 'BODY',
        text: 'Hello {{customer_name}}, a gift for our friends in {{city}}!',
        example: {
          body_text_named_params: [
            { param_name: 'customer_name', example: 'Ravi' },
            { param_name: 'city', example: 'Pune' },
          ],
        },
      },
      {
        type: 'BUTTONS',
        buttons: [
          { type: 'COPY_CODE', example: 'SAVE10' },
          { type: 'PHONE_NUMBER', text: 'Call us', phone_number: '+910000000000' },
        ],
      },
    ],
    { category: 'MARKETING', parameter_format: 'NAMED' },
  ),
  t('108', 'invoice_ready', [
    { type: 'HEADER', format: 'DOCUMENT' },
    { type: 'BODY', text: 'Hi {{1}}, your invoice is attached.', example: { body_text: [['Asha']] } },
  ]),
  t('109', 'brand_hello', [{ type: 'BODY', text: 'Hello from {{1}}!', example: { body_text: [['Durfi']] } }]),
  t('103', 'pending_one', [{ type: 'BODY', text: 'Soon' }], { status: 'PENDING' }),
  t(
    '106',
    'login_code',
    [
      { type: 'BODY', text: '{{1}} is your code.' },
      { type: 'BUTTONS', buttons: [{ type: 'OTP', otp_type: 'COPY_CODE', text: 'Copy code' }] },
    ],
    { category: 'AUTHENTICATION' },
  ),
];

let graphCalls;
let sendFailure;
let outCounter = 0;
let server;
let models;
let applyStatuses;
let sendTemplateToLead;

const json = (status, body) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const realFetch = globalThis.fetch;

async function fakeGraph(input, init = {}) {
  const url = new URL(input);
  if (url.hostname === '127.0.0.1') return realFetch(input, init);
  const method = init.method ?? 'GET';
  const body = typeof init.body === 'string' ? JSON.parse(init.body) : init.body;
  graphCalls.push({ url, method, body, token: url.searchParams.get('access_token') });
  const [, , id, edge] = url.pathname.split('/');
  if (edge === 'message_templates' && method === 'GET') {
    const data = {
      [DURFI_ACCOUNT]: DURFI_TEMPLATES,
      [AMORE_ACCOUNT]: [t('301', 'amore_receipt', [{ type: 'BODY', text: 'Thanks' }])],
      [SERTA_WABA]: [],
    }[id];
    return json(200, { data: data ?? [] });
  }
  if (edge === 'phone_numbers') return json(200, { data: id === SERTA_WABA ? [{ id: SERTA }] : [] });
  if (edge === 'media' && method === 'POST') return json(200, { id: `media-up-${graphCalls.length}` });
  if (edge === 'messages' && method === 'POST') {
    if (sendFailure) return json(400, { error: sendFailure });
    // Slow enough that two sends at once overlap.
    await new Promise((resolve) => setTimeout(resolve, 30));
    return json(200, { messaging_product: 'whatsapp', messages: [{ id: `wamid.tpl.${++outCounter}` }] });
  }
  return json(400, { error: { message: `Unexpected ${method} ${url.pathname}`, code: 100 } });
}

const sends = () =>
  graphCalls.filter((call) => call.method === 'POST' && call.url.pathname.endsWith('/messages'));
const uploads = () =>
  graphCalls.filter((call) => call.method === 'POST' && call.url.pathname.endsWith('/media'));

before(async () => {
  server = await startTestServer({
    env: {
      META_APP_SECRET: 'test-main-app-secret',
      META_VERIFY_TOKEN: 'meta-verify-token-1234567890',
      WHATSAPP_VERIFY_TOKEN: 'whatsapp-verify-token-123456',
      WHATSAPP_ACCESS_TOKEN: MAIN_TOKEN,
      WHATSAPP_NUMBER_BRANDS: `${DURFI}=durfi,${SERTA}=serta,${AMORE}=amore`,
      WHATSAPP_WABA_ID: SERTA_WABA,
      WHATSAPP_BRAND_TOKENS: `durfi=${DURFI_TOKEN},amore=${DURFI_TOKEN}`,
      WHATSAPP_BRAND_APP_SECRETS: `durfi=${DURFI_SECRET},amore=${DURFI_SECRET}`,
      WHATSAPP_SENDING_MODES: 'durfi=independent,amore=independent',
      WHATSAPP_OUTBOUND_NUMBERS: `durfi=${DURFI},amore=${AMORE}`,
      WHATSAPP_MESSAGING_ACCOUNTS: `durfi=${DURFI_ACCOUNT},amore=${AMORE_ACCOUNT}`,
    },
  });
  models = {
    ...(await import('#modules/whatsapp/template.model.js')),
    ...(await import('#modules/whatsapp/whatsapp.model.js')),
    ...(await import('#modules/whatsapp/send-status.model.js')),
    ...(await import('#modules/lead/lead.model.js')),
  };
  ({ applyStatuses } = await import('#modules/whatsapp/whatsapp.service.js'));
  ({ sendTemplateToLead } = await import('#modules/whatsapp/template-send.js'));
  await Promise.all(
    ['WhatsAppTemplate', 'WhatsAppTemplateMedia', 'WhatsAppTemplateSendKey', 'WhatsAppMessage'].map((name) =>
      models[name].init(),
    ),
  );
  mock.method(globalThis, 'fetch', fakeGraph);
});

beforeEach(async () => {
  graphCalls = [];
  sendFailure = null;
  await Promise.all(
    [
      'WhatsAppTemplate',
      'WhatsAppTemplateSync',
      'WhatsAppTemplateMedia',
      'WhatsAppTemplateSendKey',
      'WhatsAppTemplateEvent',
      'WhatsAppMessage',
      'WhatsAppConversation',
      'WhatsAppBrandSending',
      'WhatsAppNumberStatus',
    ].map((name) => models[name].deleteMany({})),
  );
});

after(async () => {
  await server?.stop();
});

describe('Template service', () => {
  let admin;
  let exec;
  let otherExec;
  let phone = 0;

  before(async () => {
    admin = await server.signedIn({ role: 'admin', name: 'Admin Person' });
    exec = await server.signedIn({ role: 'sales-exec', name: 'Meera Nair' });
    otherExec = await server.signedIn({ role: 'sales-exec', name: 'Other Exec' });
  });

  /** A lead (never wrote on WhatsApp) owned by `exec`. */
  /** A lead of the sender's; opted in to the brand's marketing (a ticked website form) unless `optIn` is false. */
  async function newLead({ brand = 'durfi', name = 'Asha Verma', city = 'Pune', optIn = true } = {}) {
    const number = `98765${String(10000 + ++phone)}`;
    const res = await admin.api.post('/leads', { name, phone: number, brand, city }).expect(201);
    const id = res.body.data.lead.id;
    if (optIn) {
      const { recordOptIn } = await import('#modules/audience/consent.service.js');
      await recordOptIn({
        brand,
        e164: `+91${number}`,
        source: 'website_form',
        reference: `website:test-${id}`,
        wordingText: 'Yes, send me offers on WhatsApp. Reply STOP to opt out.',
      });
    }
    await models.Lead.updateOne({ _id: id }, { $set: { assignedTo: exec.user._id ?? exec.user.id } });
    return id;
  }
  const list = (user, leadId) => user.api.get(`/whatsapp/leads/${leadId}/templates`);
  const prepare = (user, leadId, body) => user.api.post(`/whatsapp/leads/${leadId}/templates/prepare`, body);
  const sendIt = (user, leadId, body) => user.api.post(`/whatsapp/leads/${leadId}/templates/send`, body);
  const idOf = async (leadId, name) =>
    (await list(exec, leadId).expect(200)).body.data.templates.find((item) => item.name === name).id;
  const confirmFor = (leadId, brand = 'durfi') => ({ leadId, brand });
  async function uploadFor(leadId, buffer, type, filename = 'file') {
    return request(server.app)
      .post(`${API}/whatsapp/leads/${leadId}/template-media`)
      .set('Authorization', `Bearer ${exec.accessToken}`)
      .set('Content-Type', type)
      .set('X-Filename', encodeURIComponent(filename))
      .send(buffer);
  }

  it('marketing templates need valid marketing consent; utility ones never do', async () => {
    const leadId = await newLead({ optIn: false });
    const offer = await prepare(exec, leadId, {
      template: { id: await idOf(leadId, 'brand_hello') },
    }).expect(200);
    assert.equal(offer.body.data.canSend, true, 'brand_hello is a utility template');
    const sale = await prepare(exec, leadId, {
      template: { id: await idOf(leadId, 'named_offer') },
      values: { 'button:0:coupon': 'SAVE10' },
    }).expect(200);
    assert.equal(sale.body.data.canSend, false);
    assert.ok(sale.body.data.problems.some((problem) => problem.code === 'no_consent'));
    const refused = await sendIt(exec, leadId, {
      template: { id: await idOf(leadId, 'named_offer') },
      values: { 'button:0:coupon': 'SAVE10' },
      confirm: confirmFor(leadId),
    });
    assert.equal(refused.status, 409);
    assert.equal(refused.body.code, 'WHATSAPP_NO_MARKETING_CONSENT');
    assert.equal(sends().length, 0);
  });

  it('a contact marked "not on WhatsApp" never gets marketing, with or without an opt-in; utility still goes', async () => {
    const { AudienceContact } = await import('#modules/audience/audience.model.js');
    const { syncPhones } = await import('#modules/audience/audience.sync.js');
    for (const optIn of [false, true]) {
      const leadId = await newLead({ optIn });
      const { phoneHash } = await models.Lead.findById(leadId).lean();
      await syncPhones([phoneHash]);
      const marked = await AudienceContact.updateOne(
        { brand: 'durfi', phoneHash },
        { $set: { whatsappCapable: false } },
      );
      assert.equal(marked.matchedCount, 1);
      const offer = {
        template: { id: await idOf(leadId, 'named_offer') },
        values: { 'button:0:coupon': 'SAVE10' },
      };
      const sale = await prepare(exec, leadId, offer).expect(200);
      assert.equal(sale.body.data.canSend, false, `opted in: ${optIn}`);
      const refused = await sendIt(exec, leadId, { ...offer, confirm: confirmFor(leadId) });
      assert.equal(refused.status, 409);
      assert.equal(refused.body.code, 'WHATSAPP_SEND_BLOCKED');
      const order = await prepare(exec, leadId, {
        template: { id: await idOf(leadId, 'brand_hello') },
      }).expect(200);
      assert.equal(order.body.data.canSend, true, 'utility is not marketing');
    }
    assert.equal(sends().length, 0);
  });

  it('lists the lead’s brand’s approved templates, saying which the CRM can send', async () => {
    const leadId = await newLead();
    const res = await list(exec, leadId).expect(200);
    assert.equal(res.body.data.brand, 'durfi');
    const byName = Object.fromEntries(res.body.data.templates.map((item) => [item.name, item]));
    assert.deepEqual(Object.keys(byName).sort(), [
      'brand_hello',
      'invoice_ready',
      'login_code',
      'named_offer',
      'order_update',
      'summer_sale',
    ]);
    assert.equal(byName.summer_sale.sendable, true);
    assert.equal(byName.summer_sale.media, 'IMAGE');
    assert.equal(byName.login_code.sendable, false);
    assert.match(byName.login_code.problems[0], /sign-in/);
    // Someone else's lead is out of scope.
    await list(otherExec, leadId).expect(404);
  });

  it('fills blanks from CRM records: named blanks by name, the brand by its sample, a saved mapping, and the sender’s own values', async () => {
    const leadId = await newLead();
    const named = await prepare(exec, leadId, {
      template: { id: await idOf(leadId, 'named_offer') },
      values: { 'button:0:coupon': 'SAVE10' },
    }).expect(200);
    const slot = (data, key) => data.slots.find((item) => item.slot === key);
    assert.equal(slot(named.body.data, 'body:customer_name').value, 'Asha Verma');
    assert.equal(slot(named.body.data, 'body:customer_name').sourceLabel, 'Customer name');
    assert.equal(slot(named.body.data, 'body:city').value, 'Pune');
    assert.equal(named.body.data.preview.body, 'Hello Asha Verma, a gift for our friends in Pune!');
    assert.equal(named.body.data.canSend, true);
    assert.equal(named.body.data.recipient.brand, 'durfi');
    assert.equal(named.body.data.recipient.messagingAccountId, DURFI_ACCOUNT);
    assert.equal(named.body.data.estimate.amount, 0.7846, 'marketing rate');

    const hello = await prepare(exec, leadId, { template: { id: await idOf(leadId, 'brand_hello') } }).expect(
      200,
    );
    assert.equal(hello.body.data.preview.body, 'Hello from Durfi!');

    // Positional blanks without a mapping are left for the sender…
    const orderId = await idOf(leadId, 'order_update');
    let order = await prepare(exec, leadId, { template: { id: orderId } }).expect(200);
    assert.equal(order.body.data.canSend, false);
    assert.deepEqual(order.body.data.problems.map((problem) => problem.slot).sort(), ['body:1', 'body:2']);
    assert.equal(order.body.data.estimate.amount, 0.115, 'utility rate, window closed');
    // …until someone with whatsapp.templates maps them.
    await exec.api
      .put(`/whatsapp/templates/library/${orderId}/mapping`, { mapping: { 'body:1': 'lead.first_name' } })
      .expect(403);
    await admin.api
      .put(`/whatsapp/templates/library/${orderId}/mapping`, { mapping: { 'body:9': 'lead.name' } })
      .expect(400);
    await admin.api
      .put(`/whatsapp/templates/library/${orderId}/mapping`, { mapping: { 'body:1': 'lead.phone' } })
      .expect(400);
    await admin.api
      .put(`/whatsapp/templates/library/${orderId}/mapping`, { mapping: { 'body:1': 'lead.first_name' } })
      .expect(200);
    order = await prepare(exec, leadId, { template: { id: orderId }, values: { 'body:2': '#D-778' } }).expect(
      200,
    );
    assert.equal(order.body.data.preview.body, 'Hi Asha, your order #D-778 is on its way.');
    assert.equal(order.body.data.canSend, true);
    // The sender's own value wins.
    order = await prepare(exec, leadId, {
      template: { id: orderId },
      values: { 'body:1': 'Ms Verma', 'body:2': '#D-778' },
    }).expect(200);
    assert.equal(order.body.data.slots[0].overridden, true);
    assert.match(order.body.data.preview.body, /^Hi Ms Verma,/);
    const history = await models.WhatsAppTemplateEvent.find({ action: 'mapping_changed' }).lean();
    assert.equal(history.length, 1);
  });

  it('checks Meta’s rules before sending, and sends nothing while a blank is missing or wrong', async () => {
    const leadId = await newLead();
    const orderId = await idOf(leadId, 'order_update');
    const bad = await prepare(exec, leadId, {
      template: { id: orderId },
      values: { 'body:1': 'Asha\nVerma', 'body:2': 'x     y' },
    }).expect(200);
    assert.deepEqual(
      bad.body.data.problems.map((problem) => problem.code),
      ['format', 'format'],
    );
    const refused = await sendIt(exec, leadId, {
      template: { id: orderId },
      values: { 'body:1': 'Asha' },
      confirm: confirmFor(leadId),
    });
    assert.equal(refused.status, 400);
    assert.equal(refused.body.code, 'WHATSAPP_TEMPLATE_INVALID');
    assert.equal(refused.body.details[0].field, 'body:2');
    const coupon = await prepare(exec, leadId, {
      template: { id: await idOf(leadId, 'named_offer') },
      values: { 'button:0:coupon': 'WAY-TOO-LONG-CODE-123' },
    }).expect(200);
    assert.equal(coupon.body.data.problems[0].code, 'length');
    const auth = await prepare(exec, leadId, {
      template: { id: await idOf(leadId, 'login_code') },
      values: { 'body:1': '1234' },
    }).expect(200);
    assert.equal(auth.body.data.problems[0].code, 'unsupported');
    assert.equal(sends().length, 0);
  });

  it('sends with the confirmed recipient and brand only', async () => {
    const leadId = await newLead();
    const body = { template: { id: await idOf(leadId, 'brand_hello') } };
    assert.equal((await sendIt(exec, leadId, body)).status, 400, 'confirmation is required');
    const wrongBrand = await sendIt(exec, leadId, { ...body, confirm: confirmFor(leadId, 'amore') });
    assert.equal(wrongBrand.status, 409);
    assert.equal(wrongBrand.body.code, 'WHATSAPP_CONFIRM');
    const otherLead = await newLead();
    assert.equal((await sendIt(exec, leadId, { ...body, confirm: confirmFor(otherLead) })).status, 409);
    assert.equal(sends().length, 0);

    const ok = await sendIt(exec, leadId, { ...body, confirm: confirmFor(leadId) }).expect(201);
    assert.equal(ok.body.data.duplicate, false);
    const [call] = sends();
    assert.equal(call.url.pathname.split('/')[2], DURFI, 'from Durfi’s own number');
    assert.equal(call.token, DURFI_TOKEN);
    assert.equal(call.body.messaging_account_id, DURFI_ACCOUNT, 'billed on Durfi’s own Messaging account');
    assert.deepEqual(call.body.template, {
      name: 'brand_hello',
      language: { code: 'en' },
      components: [{ type: 'body', parameters: [{ type: 'text', text: 'Durfi' }] }],
    });
    const stored = await models.WhatsAppMessage.findOne({ type: 'template' }).lean();
    assert.equal(stored.template.origin, 'chat');
    assert.equal(stored.template.metaId, '109');
    assert.equal(stored.template.category, 'UTILITY');
    assert.equal(stored.template.estimate, 0.115);
    assert.equal(String(stored.sentBy), String(exec.user._id ?? exec.user.id));
  });

  it('sends an image header, a dynamic link and keeps quick replies static; the file is uploaded once per number', async () => {
    const leadId = await newLead();
    const saleId = await idOf(leadId, 'summer_sale');
    const disguised = await uploadFor(leadId, PNG_NAMED_JPEG, 'image/jpeg', 'sale.jpg');
    assert.equal(disguised.status, 400, 'a PNG called JPEG is refused');
    const wrongKind = await prepare(exec, leadId, {
      template: { id: saleId },
      values: { 'button:0': 'queen' },
    }).expect(200);
    assert.equal(wrongKind.body.data.problems[0].slot, 'media');

    const up = await uploadFor(leadId, JPEG, 'image/jpeg', 'sale banner.jpg');
    assert.equal(up.status, 201);
    const mediaId = up.body.data.item.id;
    assert.equal(
      (await uploadFor(leadId, JPEG, 'image/jpeg', 'again.jpg')).body.data.item.id,
      mediaId,
      'the same file is kept once',
    );
    assert.equal(uploads().length, 0, 'nothing goes to WhatsApp before a send');

    const body = {
      template: { id: saleId },
      values: { 'button:0': 'queen-ortho' },
      mediaId,
      confirm: confirmFor(leadId),
    };
    const prepared = await prepare(exec, leadId, body).expect(200);
    assert.equal(prepared.body.data.preview.buttons[0].url, 'https://shop.example.com/p/queen-ortho');
    await sendIt(exec, leadId, body).expect(201);
    await sendIt(exec, leadId, body).expect(201);
    assert.equal(uploads().length, 1, 'uploaded once for Durfi’s number, then reused');
    assert.equal(uploads()[0].url.pathname.split('/')[2], DURFI);
    const mediaUploadId = (await models.WhatsAppTemplateMedia.findById(mediaId).lean()).uploads[0].waMediaId;
    assert.deepEqual(sends()[0].body.template.components, [
      { type: 'header', parameters: [{ type: 'image', image: { id: mediaUploadId } }] },
      { type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', text: 'queen-ortho' }] },
    ]);
  });

  it('sends a document header with its file name, and a coupon code with named blanks', async () => {
    const leadId = await newLead();
    const up = await uploadFor(leadId, PDF, 'application/pdf', 'Invoice D-778.pdf');
    assert.equal(up.status, 201);
    await sendIt(exec, leadId, {
      template: { id: await idOf(leadId, 'invoice_ready') },
      values: { 'body:1': 'Asha' },
      mediaId: up.body.data.item.id,
      confirm: confirmFor(leadId),
    }).expect(201);
    assert.equal(sends()[0].body.template.components[0].parameters[0].document.filename, 'Invoice D-778.pdf');

    await sendIt(exec, leadId, {
      template: { id: await idOf(leadId, 'named_offer') },
      values: { 'button:0:coupon': 'SAVE10' },
      confirm: confirmFor(leadId),
    }).expect(201);
    assert.deepEqual(sends()[1].body.template.components, [
      {
        type: 'body',
        parameters: [
          { type: 'text', text: 'Asha Verma', parameter_name: 'customer_name' },
          { type: 'text', text: 'Pune', parameter_name: 'city' },
        ],
      },
      {
        type: 'button',
        sub_type: 'copy_code',
        index: '0',
        parameters: [{ type: 'coupon_code', coupon_code: 'SAVE10' }],
      },
    ]);
  });

  it('keeps brands apart: another brand’s template or file is never found', async () => {
    const durfiLead = await newLead();
    const amoreLead = await newLead({ brand: 'amore' });
    const amoreTemplate = (await list(exec, amoreLead).expect(200)).body.data.templates[0].id;
    const res = await prepare(exec, durfiLead, { template: { id: amoreTemplate } });
    assert.equal(res.status, 404);
    // By name too: Amore's template name is not Durfi's.
    assert.equal(
      (await prepare(exec, durfiLead, { template: { name: 'amore_receipt', language: 'en' } })).status,
      404,
    );
    const amoreFile = (await uploadFor(amoreLead, JPEG, 'image/jpeg')).body.data.item.id;
    const withAmoreFile = await prepare(exec, durfiLead, {
      template: { id: await idOf(durfiLead, 'summer_sale') },
      values: { 'button:0': 'x' },
      mediaId: amoreFile,
    });
    assert.equal(withAmoreFile.status, 404);
    const durfiFiles = await exec.api.get(`/whatsapp/leads/${durfiLead}/template-media`).expect(200);
    assert.equal(durfiFiles.body.data.items.length, 0);
    assert.equal(sends().length, 0);
  });

  it('goes through the same gates as replies: a brand switched off sends nothing, not even the header file', async () => {
    const leadId = await newLead();
    const mediaId = (await uploadFor(leadId, JPEG, 'image/jpeg')).body.data.item.id;
    await models.WhatsAppBrandSending.updateOne(
      { brand: 'durfi' },
      { $set: { enabled: false } },
      { upsert: true },
    );
    const body = {
      template: { id: await idOf(leadId, 'summer_sale') },
      values: { 'button:0': 'q' },
      mediaId,
      confirm: confirmFor(leadId),
    };
    const prepared = await prepare(exec, leadId, body).expect(200);
    assert.equal(prepared.body.data.canSend, false);
    assert.equal(prepared.body.data.problems.at(-1).code, 'blocked');
    const res = await sendIt(exec, leadId, body);
    assert.equal(res.status, 409);
    assert.equal(uploads().length + sends().length, 0);
  });

  it('sends once per key, even when two arrive together, and never retries a refused send', async () => {
    const leadId = await newLead();
    const body = {
      template: { id: await idOf(leadId, 'brand_hello') },
      confirm: confirmFor(leadId),
      sendKey: 'test:durfi:hello:0001',
    };
    const [a, b] = await Promise.all([sendIt(exec, leadId, body), sendIt(exec, leadId, body)]);
    assert.deepEqual([a.status, b.status].sort(), [200, 201]);
    assert.equal(sends().length, 1);
    const again = await sendIt(exec, leadId, body).expect(200);
    assert.equal(again.body.data.duplicate, true);
    assert.equal(again.body.data.state, 'sent');

    sendFailure = { message: 'Template paused', code: 132015 };
    const failKey = { ...body, sendKey: 'test:durfi:hello:0002' };
    const failed = await sendIt(exec, leadId, failKey);
    assert.ok(failed.status >= 400);
    assert.equal(sends().length, 2, 'one try');
    const stored = await models.WhatsAppMessage.findOne({ sendKey: 'test:durfi:hello:0002' }).lean();
    assert.equal(stored.status, 'failed');
    assert.equal(stored.template.name, 'brand_hello');
    sendFailure = null;
    const repeat = await sendIt(exec, leadId, failKey).expect(200);
    assert.equal(repeat.body.data.state, 'failed', 'the key stays used: no second try');
    assert.equal(sends().length, 2);
    // A send refused before Meta (bad values) leaves the key free to use once fixed.
    const order = {
      template: { id: await idOf(leadId, 'order_update') },
      confirm: confirmFor(leadId),
      sendKey: 'test:durfi:order:0003',
    };
    await sendIt(exec, leadId, order).expect(400);
    await sendIt(exec, leadId, { ...order, values: { 'body:1': 'Asha', 'body:2': '#1' } }).expect(201);
  });

  it('keeps what Meta says it charges (pricing), whatever order the statuses come in', async () => {
    const leadId = await newLead();
    await sendIt(exec, leadId, {
      template: { id: await idOf(leadId, 'brand_hello') },
      confirm: confirmFor(leadId),
    }).expect(201);
    const { waMessageId } = await models.WhatsAppMessage.findOne({ type: 'template' }).lean();
    await applyStatuses([
      {
        id: waMessageId,
        status: 'delivered',
        pricing: { billable: true, pricing_model: 'PMP', category: 'utility', type: 'regular' },
      },
      {
        id: waMessageId,
        status: 'sent',
        pricing: { billable: true, pricing_model: 'PMP', category: 'utility', type: 'regular' },
      },
    ]);
    const stored = await models.WhatsAppMessage.findOne({ waMessageId }).lean();
    assert.equal(stored.status, 'delivered');
    assert.deepEqual(stored.pricing, { billable: true, category: 'utility', model: 'PMP', type: 'regular' });
  });

  it('serves Campaigns and Automations: a lead the caller holds, marked with its origin', async () => {
    const leadId = await newLead();
    const lead = await models.Lead.findById(leadId).lean();
    const template = { id: await idOf(leadId, 'brand_hello') };
    await assert.rejects(
      sendTemplateToLead(lead, { template, origin: 'campaign', confirm: { leadId, brand: 'amore' } }),
      /Confirm/,
    );
    const result = await sendTemplateToLead(lead, {
      template,
      origin: 'campaign',
      campaignId: 'cmp-demo-1',
      confirm: { leadId, brand: 'durfi' },
      sendKey: 'campaign:cmp-demo-1:lead-1',
    });
    assert.equal(result.duplicate, false);
    const stored = await models.WhatsAppMessage.findOne({ sendKey: 'campaign:cmp-demo-1:lead-1' }).lean();
    assert.equal(stored.template.origin, 'campaign');
    assert.equal(stored.template.campaignId, 'cmp-demo-1');
    assert.equal(stored.sentBy, null);
  });
});

describe('header files and estimates', () => {
  it('knows a file by its bytes, not its name', async () => {
    const { sniffType } = await import('#modules/whatsapp/template-media.js');
    const pad = (head) => Buffer.concat([Buffer.from(head), Buffer.alloc(16)]);
    assert.equal(sniffType(pad([0xff, 0xd8, 0xff, 0xe0])), 'image/jpeg');
    assert.equal(sniffType(pad([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), 'image/png');
    assert.equal(sniffType(pad(Buffer.from('%PDF-1.4'))), 'application/pdf');
    assert.equal(
      sniffType(Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypisom'), Buffer.alloc(8)])),
      'video/mp4',
    );
    assert.equal(
      sniffType(Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftyp3gp4'), Buffer.alloc(8)])),
      'video/3gpp',
    );
    assert.equal(sniffType(pad(Buffer.from('MZ executable'))), null);
  });

  it('estimates costs: utility is free inside the window; recorded costs follow Meta’s pricing report', async () => {
    const { estimateTemplateCost, recordedCost } = await import('#modules/whatsapp/template-pricing.js');
    assert.equal(estimateTemplateCost('MARKETING').amount, 0.7846);
    assert.equal(estimateTemplateCost('UTILITY').amount, 0.115);
    assert.equal(estimateTemplateCost('UTILITY', { windowOpen: true }).amount, 0);
    assert.equal(estimateTemplateCost('MARKETING', { windowOpen: true }).amount, 0.7846);
    assert.equal(recordedCost({ billable: false, category: 'marketing' }), 0);
    assert.equal(recordedCost({ billable: true, category: 'marketing' }), 0.7846);
    assert.equal(recordedCost({ billable: true, category: 'authentication_international' }), 0.115);
    assert.equal(recordedCost(null), null);
  });
});
