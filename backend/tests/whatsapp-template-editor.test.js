/**
 * The template editor (template-editor.js): drafts, Meta's rules, submitting new templates and
 * edits to the brand's own account, duplicate, delete, limits, history and permissions. Meta is
 * faked; every id, token, name and number is made up.
 */
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it, mock } from 'node:test';
import request from 'supertest';
import { API, startTestServer } from './helpers.js';

const DURFI_TOKEN = 'durfi-portfolio-token-000000';
const DURFI_SECRET = 'durfi-app-secret-0000000000';
const DURFI = '2220002220002';
const AMORE = '9990009990001';
const DURFI_ACCOUNT = '7770007770007';
const AMORE_ACCOUNT = '7770007770008';
const DURFI_APP = '1110001110001';
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(60, 7)]);

let graphCalls;
let metaTemplates;
let createFailure;
let nextId = 5000;
let server;
let models;
let validateDraft;
let buildDefinition;

const json = (status, body) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const realFetch = globalThis.fetch;

async function fakeGraph(input, init = {}) {
  const url = new URL(input);
  if (url.hostname === '127.0.0.1') return realFetch(input, init);
  const method = init.method ?? 'GET';
  const body =
    typeof init.body === 'string'
      ? JSON.parse(init.body)
      : init.body instanceof URLSearchParams
        ? Object.fromEntries(init.body)
        : init.body;
  graphCalls.push({ url, method, body, token: url.searchParams.get('access_token'), headers: init.headers });
  const [, , id, edge] = url.pathname.split('/');
  if (edge === 'message_templates' && method === 'GET') return json(200, { data: metaTemplates[id] ?? [] });
  if (edge === 'message_templates' && method === 'POST') {
    if (createFailure) return json(400, { error: createFailure });
    await new Promise((resolve) => setTimeout(resolve, 30));
    const created = { id: String(++nextId), status: 'PENDING', category: body.category };
    (metaTemplates[id] ??= []).push({
      ...created,
      name: body.name,
      language: body.language,
      components: body.components,
    });
    return json(200, created);
  }
  if (edge === 'message_templates' && method === 'DELETE') {
    metaTemplates[id] = (metaTemplates[id] ?? []).filter(
      (item) => item.id !== url.searchParams.get('hsm_id'),
    );
    return json(200, { success: true });
  }
  if (edge === 'uploads' && method === 'POST') return json(200, { id: 'upload:session-1' });
  if (id?.startsWith('upload:') && method === 'POST') return json(200, { h: 'sample-handle-1' });
  if (!edge && method === 'POST') {
    for (const list of Object.values(metaTemplates)) {
      const found = list.find((item) => item.id === id);
      if (found) {
        Object.assign(found, { components: body.components, status: 'PENDING' });
        return json(200, { success: true });
      }
    }
    return json(400, { error: { message: 'Unknown template', code: 100 } });
  }
  if (edge === 'phone_numbers') return json(200, { data: [] });
  return json(400, { error: { message: `Unexpected ${method} ${url.pathname}`, code: 100 } });
}
const metaWrites = () => graphCalls.filter((call) => call.method !== 'GET');

before(async () => {
  server = await startTestServer({
    env: {
      META_APP_SECRET: 'test-main-app-secret',
      META_VERIFY_TOKEN: 'meta-verify-token-1234567890',
      WHATSAPP_VERIFY_TOKEN: 'whatsapp-verify-token-123456',
      WHATSAPP_ACCESS_TOKEN: 'main-system-user-token-000000',
      WHATSAPP_NUMBER_BRANDS: `${DURFI}=durfi,${AMORE}=amore`,
      WHATSAPP_BRAND_TOKENS: `durfi=${DURFI_TOKEN},amore=${DURFI_TOKEN}`,
      WHATSAPP_BRAND_APP_SECRETS: `durfi=${DURFI_SECRET},amore=${DURFI_SECRET}`,
      WHATSAPP_SENDING_MODES: 'durfi=independent,amore=independent',
      WHATSAPP_OUTBOUND_NUMBERS: `durfi=${DURFI},amore=${AMORE}`,
      WHATSAPP_MESSAGING_ACCOUNTS: `durfi=${DURFI_ACCOUNT},amore=${AMORE_ACCOUNT}`,
      WHATSAPP_APP_IDS: `durfi=${DURFI_APP}`,
    },
  });
  models = {
    ...(await import('#modules/whatsapp/template.model.js')),
    ...(await import('#modules/whatsapp/send-status.model.js')),
    ...(await import('#modules/audit/audit-log.model.js')),
  };
  ({ validateDraft, buildDefinition } = await import('#modules/whatsapp/template-editor.js'));
  mock.method(globalThis, 'fetch', fakeGraph);
});

beforeEach(async () => {
  graphCalls = [];
  createFailure = null;
  metaTemplates = {
    [DURFI_ACCOUNT]: [
      {
        id: '901',
        name: 'order_update',
        language: 'en',
        status: 'APPROVED',
        category: 'UTILITY',
        components: [
          {
            type: 'BODY',
            text: 'Hi {{1}}, your order {{2}} is on its way.',
            example: { body_text: [['Asha', '#1']] },
          },
          { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'Thanks' }] },
        ],
      },
      {
        id: '902',
        name: 'waiting_one',
        language: 'en',
        status: 'PENDING',
        category: 'UTILITY',
        components: [{ type: 'BODY', text: 'Soon' }],
      },
    ],
    [AMORE_ACCOUNT]: [],
  };
  await Promise.all(
    [
      'WhatsAppTemplate',
      'WhatsAppTemplateSync',
      'WhatsAppTemplateDraft',
      'WhatsAppTemplateEvent',
      'WhatsAppTemplateMedia',
      'WhatsAppBrandSending',
    ].map((name) => models[name].deleteMany({})),
  );
});

after(async () => {
  await server?.stop();
});

const GOOD = {
  brand: 'durfi',
  name: 'winter_sale',
  language: 'en',
  category: 'MARKETING',
  header: { format: 'TEXT', text: 'Hello {{1}}' },
  body: 'Hi {{1}}, our winter sale is live with {{2}} off on every mattress.',
  footer: 'Reply STOP to opt out',
  buttons: [
    { type: 'URL', text: 'Shop now', url: 'https://shop.example.com/sale/{{1}}', example: 'winter' },
    { type: 'COPY_CODE', example: 'SAVE10' },
    { type: 'QUICK_REPLY', text: 'Stop offers' },
  ],
  samples: { 'header:1': 'Asha', 'body:1': 'Asha', 'body:2': '30%' },
};

describe('Meta’s rules for a template', () => {
  const problemsOf = (draft) => validateDraft({ ...GOOD, ...draft }).problems.map((item) => item.field);

  it('accepts a complete template', () => {
    assert.deepEqual(validateDraft(GOOD).problems, []);
  });

  it('checks the name, language and category', () => {
    assert.deepEqual(problemsOf({ name: 'Winter Sale' }), ['name']);
    assert.deepEqual(problemsOf({ name: '' }), ['name']);
    assert.deepEqual(problemsOf({ language: 'xx' }), ['language']);
  });

  it('checks blanks: in order, not at the start or end, not side by side, each with a sample', () => {
    assert.ok(
      problemsOf({
        body: 'Hi {{1}} and {{3}} here',
        samples: { 'header:1': 'A', 'body:1': 'A', 'body:3': 'B' },
      }).includes('body'),
    );
    assert.ok(problemsOf({ body: '{{1}} is here today friend {{2}} ok' }).includes('body'));
    assert.ok(problemsOf({ body: 'Hi there friend {{1}} {{2}} ok' }).includes('body'));
    assert.deepEqual(problemsOf({ samples: { 'header:1': 'A', 'body:1': 'A' } }), ['samples.body:2']);
    assert.deepEqual(problemsOf({ samples: { ...GOOD.samples, 'body:2': 'two\nlines' } }), [
      'samples.body:2',
    ]);
  });

  it('checks the header, footer and lengths', () => {
    assert.deepEqual(problemsOf({ header: { format: 'TEXT', text: 'x'.repeat(61) } }), ['header.text']);
    assert.ok(problemsOf({ header: { format: 'TEXT', text: 'A {{1}} and {{2}}' } }).includes('header.text'));
    assert.deepEqual(problemsOf({ header: { format: 'IMAGE', media: null } }), ['header.media']);
    assert.deepEqual(problemsOf({ footer: 'Bye {{1}}' }), ['footer']);
    assert.deepEqual(problemsOf({ body: `Hi {{1}} ${'y'.repeat(1020)} {{2}} end` }), ['body']);
  });

  it('checks buttons', () => {
    const quick = (text) => ({ type: 'QUICK_REPLY', text });
    const link = (n) => ({ type: 'URL', text: `Link ${n}`, url: `https://e.example.com/${n}` });
    assert.ok(problemsOf({ buttons: [link(1), link(2), link(3)] }).includes('buttons'));
    assert.ok(problemsOf({ buttons: [quick('A'), link(1), quick('B')] }).includes('buttons'));
    assert.ok(problemsOf({ buttons: [quick('Same'), quick('Same')] }).includes('buttons'));
    assert.deepEqual(problemsOf({ buttons: [quick('x'.repeat(26))] }), ['buttons.0.text']);
    assert.deepEqual(problemsOf({ buttons: [{ type: 'URL', text: 'Go', url: 'shop.example.com' }] }), [
      'buttons.0.url',
    ]);
    assert.deepEqual(
      problemsOf({
        buttons: [{ type: 'URL', text: 'Go', url: 'https://e.example.com/{{1}}/x', example: 'a' }],
      }),
      ['buttons.0.url'],
    );
    assert.deepEqual(
      problemsOf({ buttons: [{ type: 'URL', text: 'Go', url: 'https://e.example.com/{{1}}' }] }),
      ['buttons.0.example'],
    );
    assert.deepEqual(problemsOf({ buttons: [{ type: 'PHONE_NUMBER', text: 'Call', phone: '98765' }] }), [
      'buttons.0.phone',
    ]);
    assert.deepEqual(problemsOf({ buttons: [{ type: 'COPY_CODE', example: 'TOO-LONG-CODE-12345' }] }), [
      'buttons.0.example',
    ]);
    assert.ok(
      problemsOf({ category: 'UTILITY', buttons: [{ type: 'COPY_CODE', example: 'SAVE' }] }).includes(
        'buttons',
      ),
    );
  });

  it('keeps an existing template’s name, language and (once approved) category', () => {
    const original = { name: 'winter_sale', language: 'en', category: 'MARKETING', status: 'APPROVED' };
    assert.deepEqual(
      validateDraft({ ...GOOD, category: 'UTILITY', buttons: [] }, { original }).problems.map((p) => p.field),
      ['category'],
    );
    assert.deepEqual(
      validateDraft({ ...GOOD, name: 'other' }, { original }).problems.map((p) => p.field),
      ['name'],
    );
    assert.deepEqual(
      validateDraft(
        { ...GOOD, category: 'UTILITY', buttons: [] },
        { original: { ...original, status: 'REJECTED' } },
      ).problems,
      [],
    );
  });

  it('builds Meta’s definition: positional, named and authentication', () => {
    assert.deepEqual(buildDefinition(GOOD), {
      name: 'winter_sale',
      language: 'en',
      category: 'MARKETING',
      components: [
        { type: 'HEADER', format: 'TEXT', text: 'Hello {{1}}', example: { header_text: ['Asha'] } },
        { type: 'BODY', text: GOOD.body, example: { body_text: [['Asha', '30%']] } },
        { type: 'FOOTER', text: 'Reply STOP to opt out' },
        {
          type: 'BUTTONS',
          buttons: [
            {
              type: 'URL',
              text: 'Shop now',
              url: 'https://shop.example.com/sale/{{1}}',
              example: ['https://shop.example.com/sale/winter'],
            },
            { type: 'COPY_CODE', example: 'SAVE10' },
            { type: 'QUICK_REPLY', text: 'Stop offers' },
          ],
        },
      ],
    });
    const named = buildDefinition({
      ...GOOD,
      parameterFormat: 'NAMED',
      header: { format: 'NONE' },
      body: 'Hi {{first_name}}, your {{product}} is ready.',
      footer: '',
      buttons: [],
      samples: { 'body:first_name': 'Asha', 'body:product': 'mattress' },
    });
    assert.equal(named.parameter_format, 'named');
    assert.deepEqual(named.components, [
      {
        type: 'BODY',
        text: 'Hi {{first_name}}, your {{product}} is ready.',
        example: {
          body_text_named_params: [
            { param_name: 'first_name', example: 'Asha' },
            { param_name: 'product', example: 'mattress' },
          ],
        },
      },
    ]);
    assert.deepEqual(
      buildDefinition({
        ...GOOD,
        category: 'AUTHENTICATION',
        auth: { securityRecommendation: true, codeExpirationMinutes: 10, buttonText: 'Copy code' },
      }).components,
      [
        { type: 'BODY', add_security_recommendation: true },
        { type: 'FOOTER', code_expiration_minutes: 10 },
        { type: 'BUTTONS', buttons: [{ type: 'OTP', otp_type: 'COPY_CODE', text: 'Copy code' }] },
      ],
    );
  });
});

describe('template editor', () => {
  let admin;
  let exec;
  before(async () => {
    admin = await server.signedIn({ role: 'admin', name: 'Template Admin' });
    exec = await server.signedIn({ role: 'sales-exec', name: 'Sales Person' });
  });
  const newDraft = (fields = GOOD) => admin.api.post('/whatsapp/templates/drafts', fields);
  const submit = (id) => admin.api.post(`/whatsapp/templates/drafts/${id}/submit`);
  const libraryRows = async (brand = 'durfi') => {
    if (!(await models.WhatsAppTemplateSync.exists({ brand })))
      await admin.api.post('/whatsapp/templates/library/refresh', { brand }).expect(200);
    const res = await admin.api.get(`/whatsapp/templates/library?brand=${brand}`).expect(200);
    return res.body.data.templates;
  };

  it('is for people with whatsapp.templates only', async () => {
    await exec.api.get('/whatsapp/templates/editor').expect(403);
    await exec.api.post('/whatsapp/templates/drafts', GOOD).expect(403);
    await exec.api.get('/whatsapp/templates/drafts?brand=durfi').expect(403);
    const options = await admin.api.get('/whatsapp/templates/editor').expect(200);
    assert.equal(options.body.data.limits.body, 1024);
    assert.ok(options.body.data.languages.some((language) => language.code === 'hi'));
  });

  it('keeps drafts with their problems, checks without saving, and refuses to submit an invalid one', async () => {
    const check = await admin.api
      .post('/whatsapp/templates/drafts/check', { ...GOOD, name: 'Bad Name' })
      .expect(200);
    assert.deepEqual(
      check.body.data.problems.map((item) => item.field),
      ['name'],
    );
    const created = await newDraft({ brand: 'durfi', name: 'half_done', body: '' }).expect(201);
    const draft = created.body.data.draft;
    assert.equal(draft.status, 'draft');
    assert.ok(draft.problems.some((item) => item.field === 'body'));
    const refused = await submit(draft.id);
    assert.equal(refused.status, 400);
    assert.equal(refused.body.code, 'WHATSAPP_TEMPLATE_INVALID');
    const saved = await admin.api
      .put(`/whatsapp/templates/drafts/${draft.id}`, { body: 'Thanks for visiting our store today.' })
      .expect(200);
    assert.deepEqual(saved.body.data.draft.problems, []);
    const list = await admin.api.get('/whatsapp/templates/drafts?brand=durfi&status=open').expect(200);
    assert.equal(list.body.data.drafts.length, 1);
    await admin.api.delete(`/whatsapp/templates/drafts/${draft.id}`).expect(200);
    assert.equal(metaWrites().length, 0, 'nothing went to Meta');
    const actions = (await models.WhatsAppTemplateEvent.find({}).lean()).map((item) => item.action);
    assert.deepEqual(actions, ['draft_created', 'draft_updated', 'draft_deleted']);
  });

  it('submits to the brand’s own account with its own token, once, and shows it in the library', async () => {
    const draft = (await newDraft().expect(201)).body.data.draft;
    const [first, second] = await Promise.all([submit(draft.id), submit(draft.id)]);
    assert.deepEqual([first.status, second.status].sort(), [200, 409]);
    const creates = metaWrites();
    assert.equal(creates.length, 1, 'one call to Meta');
    assert.equal(creates[0].url.pathname.split('/')[2], DURFI_ACCOUNT);
    assert.equal(creates[0].token, DURFI_TOKEN);
    assert.deepEqual(creates[0].body, buildDefinition(GOOD));
    const sent = (first.status === 200 ? first : second).body.data.draft;
    assert.equal(sent.status, 'submitted');
    assert.equal(sent.library.status, 'PENDING');
    const row = (await libraryRows()).find((item) => item.name === 'winter_sale');
    assert.equal(row.status, 'PENDING');
    const audit = await models.AuditLog.findOne({ action: 'whatsapp.template_submit' }).lean();
    assert.equal(audit.changes.brand, 'durfi');
    // The same name again is refused before Meta.
    const again = (await newDraft().expect(201)).body.data.draft;
    const taken = await submit(again.id);
    assert.equal(taken.status, 409);
    assert.equal(taken.body.code, 'WHATSAPP_TEMPLATE_NAME_TAKEN');
    assert.equal(metaWrites().length, 1);
  });

  it('keeps Meta’s refusal on the draft, without retrying', async () => {
    createFailure = {
      message: 'Invalid parameter',
      code: 100,
      error_subcode: 2388023,
      error_user_msg: 'The name is already being deleted.',
    };
    const draft = (await newDraft().expect(201)).body.data.draft;
    const res = await submit(draft.id);
    assert.equal(res.status, 502);
    assert.equal(res.body.code, 'WHATSAPP_TEMPLATE_META');
    assert.equal(metaWrites().length, 1);
    const failed = (await admin.api.get(`/whatsapp/templates/drafts/${draft.id}`).expect(200)).body.data
      .draft;
    assert.equal(failed.status, 'failed');
    assert.match(failed.lastError.message, /being deleted/);
    const history = await admin.api.get(`/whatsapp/templates/drafts/${draft.id}/history`).expect(200);
    assert.equal(history.body.data.events[0].action, 'submit_failed');
  });

  it('respects Meta’s limit of 100 new templates an hour per account', async () => {
    const at = new Date();
    await models.WhatsAppTemplateEvent.insertMany(
      Array.from({ length: 100 }, () => ({
        brand: 'durfi',
        accountId: DURFI_ACCOUNT,
        action: 'submitted',
        at,
      })),
    );
    const draft = (await newDraft().expect(201)).body.data.draft;
    const res = await submit(draft.id);
    assert.equal(res.status, 429);
    assert.equal(metaWrites().length, 0);
  });

  it('uploads a media header’s sample with the brand’s app, never another brand’s file', async () => {
    const upload = await request(server.app)
      .post(`${API}/whatsapp/templates/media?brand=durfi`)
      .set('Authorization', `Bearer ${admin.accessToken}`)
      .set('Content-Type', 'image/jpeg')
      .set('X-Filename', 'banner.jpg')
      .send(JPEG)
      .expect(201);
    const mediaId = upload.body.data.item.id;
    const amoreFile = await request(server.app)
      .post(`${API}/whatsapp/templates/media?brand=amore`)
      .set('Authorization', `Bearer ${admin.accessToken}`)
      .set('Content-Type', 'image/jpeg')
      .set('X-Filename', 'other.jpg')
      .send(Buffer.concat([JPEG, Buffer.from('amore')]))
      .expect(201);
    const image = { ...GOOD, header: { format: 'IMAGE', media: mediaId } };
    await newDraft({ ...image, header: { format: 'IMAGE', media: amoreFile.body.data.item.id } }).expect(404);
    await newDraft({ ...image, header: { format: 'VIDEO', media: mediaId } }).expect(400);
    const draft = (await newDraft(image).expect(201)).body.data.draft;
    assert.equal(draft.header.media.filename, 'banner.jpg');
    await submit(draft.id).expect(200);
    const [session, bytes, create] = metaWrites();
    assert.equal(session.url.pathname.split('/')[2], DURFI_APP);
    assert.equal(session.body.file_type, 'image/jpeg');
    assert.equal(session.body.access_token, DURFI_TOKEN);
    assert.equal(bytes.headers.Authorization, `OAuth ${DURFI_TOKEN}`);
    assert.deepEqual(create.body.components[0], {
      type: 'HEADER',
      format: 'IMAGE',
      example: { header_handle: ['sample-handle-1'] },
    });
  });

  it('edits an approved template once a day, keeping its category; duplicates and deletes', async () => {
    const order = (await libraryRows()).find((item) => item.name === 'order_update');
    const opened = (await admin.api.post(`/whatsapp/templates/library/${order.id}/edit`).expect(200)).body
      .data.draft;
    assert.equal(opened.editOf.metaId, '901');
    assert.deepEqual(opened.samples, { 'body:1': 'Asha', 'body:2': '#1' });
    assert.deepEqual(opened.buttons, [
      { type: 'QUICK_REPLY', text: 'Thanks', url: null, example: null, phone: null },
    ]);
    const recat = await admin.api
      .put(`/whatsapp/templates/drafts/${opened.id}`, { category: 'MARKETING' })
      .expect(200);
    assert.ok(recat.body.data.draft.problems.some((item) => item.field === 'category'));
    await admin.api
      .put(`/whatsapp/templates/drafts/${opened.id}`, {
        category: 'UTILITY',
        body: 'Hi {{1}}, order {{2}} has shipped today.',
      })
      .expect(200);
    await submit(opened.id).expect(200);
    const edit = metaWrites()[0];
    assert.equal(edit.url.pathname.split('/')[2], '901');
    assert.equal(edit.body.components[0].text, 'Hi {{1}}, order {{2}} has shipped today.');
    assert.equal(edit.body.category, undefined, 'an approved template’s category is not sent');
    // Meta's fake marks it pending after the edit; approve it again, then a second edit today is refused.
    metaTemplates[DURFI_ACCOUNT][0].status = 'APPROVED';
    await admin.api.post('/whatsapp/templates/library/refresh', { brand: 'durfi' });
    await models.WhatsAppTemplateSync.updateMany({}, { $set: { lastAttemptAt: new Date(0) } });
    await admin.api.post('/whatsapp/templates/library/refresh', { brand: 'durfi' }).expect(200);
    const again = (await admin.api.post(`/whatsapp/templates/library/${order.id}/edit`).expect(200)).body.data
      .draft;
    assert.equal((await submit(again.id)).status, 429);
    assert.equal(metaWrites().length, 1);

    // Pending templates can't be edited.
    const waiting = (await libraryRows()).find((item) => item.name === 'waiting_one');
    assert.equal((await admin.api.post(`/whatsapp/templates/library/${waiting.id}/edit`)).status, 409);

    const copy = (await admin.api.post(`/whatsapp/templates/library/${order.id}/duplicate`, {}).expect(201))
      .body.data.draft;
    assert.equal(copy.name, 'order_update_copy');
    assert.equal(copy.editOf, null);

    await admin.api.delete(`/whatsapp/templates/library/${order.id}`, { confirmName: 'wrong' }).expect(400);
    await admin.api
      .delete(`/whatsapp/templates/library/${order.id}`, { confirmName: 'order_update' })
      .expect(200);
    const removal = metaWrites().at(-1);
    assert.equal(removal.method, 'DELETE');
    assert.equal(removal.url.searchParams.get('hsm_id'), '901');
    assert.equal(removal.url.searchParams.get('name'), 'order_update');
    assert.equal(removal.token, DURFI_TOKEN);
    assert.equal(
      (await libraryRows()).some((item) => item.name === 'order_update'),
      false,
    );
    const actions = (await models.WhatsAppTemplateEvent.find({ metaId: '901' }).lean()).map(
      (item) => item.action,
    );
    assert.ok(actions.includes('edited'));
    assert.ok(actions.includes('deleted'));
  });

  it('sends nothing for a brand whose sending is off', async () => {
    await models.WhatsAppBrandSending.updateOne(
      { brand: 'durfi' },
      { $set: { enabled: false } },
      { upsert: true },
    );
    const draft = (await newDraft().expect(201)).body.data.draft;
    const res = await submit(draft.id);
    assert.equal(res.status, 409);
    assert.equal(metaWrites().length, 0);
  });
});
