/**
 * WhatsApp → Templates (template-library.js): who can see it, reading each brand's templates from
 * its own template account only, statuses, categories, quality, media, buttons and variables,
 * filters, templates that disappear, failed reads that keep the last good copy, and strict brand
 * isolation. Meta is faked and only ever read; every id, token and text here is made up.
 */
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it, mock } from 'node:test';
import request from 'supertest';
import { API, startTestServer } from './helpers.js';

const MAIN_TOKEN = 'main-system-user-token-000000';
const DURFI_TOKEN = 'durfi-portfolio-token-000000';
const DURFI_SECRET = 'durfi-app-secret-0000000000';

const DURFI = '2220002220002';
const SERTA = '4440004440004';
const SIMMONS = '8880008880008';
const AMORE = '9990009990001';
const DURFI_ACCOUNT = '7770007770007'; // Durfi's own (independent) Messaging account
const AMORE_ACCOUNT = '7770007770008';
const SERTA_WABA = '5550005550006'; // Serta is still legacy: found by the number lookup
const OTHER_WABA = '5550005550099';

const t = (id, name, extra = {}) => ({
  id,
  name,
  language: 'en',
  status: 'APPROVED',
  category: 'UTILITY',
  components: [{ type: 'BODY', text: `Body of ${name}` }],
  ...extra,
});

const DURFI_TEMPLATES = () => [
  t('101', 'order_update', {
    quality_score: { score: 'GREEN' },
    components: [
      {
        type: 'BODY',
        text: 'Hi {{1}}, your order {{2}} is on its way.',
        example: { body_text: [['Asha', '#1001']] },
      },
      { type: 'FOOTER', text: 'Team Durfi' },
    ],
  }),
  t('102', 'summer_sale', {
    category: 'MARKETING',
    quality_score: { score: 'YELLOW' },
    components: [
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
  }),
  t('103', 'welcome_named', {
    status: 'PENDING',
    parameter_format: 'NAMED',
    components: [
      {
        type: 'BODY',
        text: 'Hello {{customer_name}}, welcome!',
        example: { body_text_named_params: [{ param_name: 'customer_name', example: 'Ravi' }] },
      },
    ],
  }),
  t('104', 'old_offer', { status: 'REJECTED', category: 'MARKETING', rejected_reason: 'PROMOTIONAL' }),
  t('105', 'paused_reminder', { status: 'PAUSED', category: 'MARKETING', quality_score: { score: 'RED' } }),
  t('106', 'login_code', {
    status: 'DISABLED',
    category: 'AUTHENTICATION',
    components: [
      { type: 'BODY', text: '{{1}} is your code.' },
      { type: 'BUTTONS', buttons: [{ type: 'OTP', otp_type: 'COPY_CODE', text: 'Copy code' }] },
    ],
  }),
];

let templatesByAccount;
let pagesByAccount; // account -> { '' | cursor: page body | Response }: paged answers
let failAccounts;
let graphCalls;
let server;
let WhatsAppTemplate;
let WhatsAppTemplateSync;
let library;

const json = (status, body) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const realFetch = globalThis.fetch;

async function fakeGraph(input, init = {}) {
  const url = new URL(input);
  if (url.hostname === '127.0.0.1') return realFetch(input, init);
  const method = init.method ?? 'GET';
  graphCalls.push({
    url,
    method,
    token: url.searchParams.get('access_token') ?? init.headers?.Authorization,
  });
  const [, , id, edge] = url.pathname.split('/');
  if (method !== 'GET') return json(500, { error: { message: 'The library must never write to Meta' } });
  if (edge === 'message_templates') {
    if (failAccounts.has(id)) {
      return json(400, { error: { message: 'Temporarily unavailable', code: 2, type: 'OAuthException' } });
    }
    const pages = pagesByAccount[id];
    if (pages) {
      const answer = pages[url.searchParams.get('after') ?? ''];
      if (answer instanceof Response) return answer;
      return answer ? json(200, answer) : json(400, { error: { message: 'Unknown cursor', code: 100 } });
    }
    return json(200, { data: templatesByAccount[id] ?? [] });
  }
  if (edge === 'phone_numbers') {
    const numbers = { [SERTA_WABA]: [SERTA], [OTHER_WABA]: [] }[id] ?? [];
    return json(200, { data: numbers.map((n) => ({ id: n })) });
  }
  return json(404, { error: { message: `Unexpected ${url.pathname}` } });
}

before(async () => {
  server = await startTestServer({
    env: {
      META_APP_SECRET: 'test-main-app-secret',
      META_VERIFY_TOKEN: 'meta-verify-token-1234567890',
      WHATSAPP_VERIFY_TOKEN: 'whatsapp-verify-token-123456',
      WHATSAPP_ACCESS_TOKEN: MAIN_TOKEN,
      WHATSAPP_NUMBER_BRANDS: `${DURFI}=durfi,${SERTA}=serta,${SIMMONS}=simmons,${AMORE}=amore`,
      WHATSAPP_WABA_ID: [SERTA_WABA, OTHER_WABA].join(','),
      WHATSAPP_BRAND_TOKENS: `durfi=${DURFI_TOKEN},amore=${DURFI_TOKEN}`,
      WHATSAPP_BRAND_APP_SECRETS: `durfi=${DURFI_SECRET},amore=${DURFI_SECRET}`,
      WHATSAPP_SENDING_MODES: 'durfi=independent,amore=independent,simmons=disabled',
      WHATSAPP_OUTBOUND_NUMBERS: `durfi=${DURFI},amore=${AMORE}`,
      WHATSAPP_MESSAGING_ACCOUNTS: `durfi=${DURFI_ACCOUNT},amore=${AMORE_ACCOUNT}`,
    },
  });
  ({ WhatsAppTemplate, WhatsAppTemplateSync } = await import('#modules/whatsapp/template.model.js'));
  library = await import('#modules/whatsapp/template-library.js');
  await Promise.all([WhatsAppTemplate.init(), WhatsAppTemplateSync.init()]);
  mock.method(globalThis, 'fetch', fakeGraph);
});

beforeEach(async () => {
  templatesByAccount = {
    [DURFI_ACCOUNT]: DURFI_TEMPLATES(),
    [SERTA_WABA]: [t('201', 'serta_delivery')],
    [AMORE_ACCOUNT]: [t('301', 'amore_receipt')],
  };
  failAccounts = new Set();
  pagesByAccount = {};
  graphCalls = [];
  await Promise.all([WhatsAppTemplate.deleteMany({}), WhatsAppTemplateSync.deleteMany({})]);
});

after(async () => {
  await server?.stop();
});

describe('WhatsApp template library', () => {
  let exec;
  let admin;
  let developer;
  let superAdmin;

  before(async () => {
    exec = await server.signedIn({ role: 'sales-exec', name: 'Sales Exec' });
    admin = await server.signedIn({ role: 'admin', name: 'Admin Person' });
    developer = await server.signedIn({ role: 'developer', name: 'Dev Person' });
    superAdmin = await server.signedIn({ role: 'super-admin', name: 'Super Admin' });
  });

  const page = async (user, query = '') =>
    (await user.api.get(`/whatsapp/templates/library${query}`).expect(200)).body.data;
  const refresh = (user, brand) => user.api.post('/whatsapp/templates/library/refresh', { brand });

  it('is for people who run WhatsApp: Admin, Super Admin and Developer, not sales staff', async () => {
    await exec.api.get('/whatsapp/templates/library').expect(403);
    await refresh(exec, 'durfi').expect(403);
    for (const user of [admin, superAdmin, developer])
      await user.api.get('/whatsapp/templates/library').expect(200);
    const res = await request(server.app).get(`${API}/whatsapp/templates/library`);
    assert.equal(res.status, 401);
  });

  it('reads a brand’s templates from its own account only, with every status, quality and part', async () => {
    const res = await refresh(admin, 'durfi').expect(200);
    assert.deepEqual(res.body.data.result, { brand: 'durfi', ok: true, accountId: DURFI_ACCOUNT, count: 6 });

    // One GET, to Durfi's own account, with Durfi's token: nothing written to Meta.
    assert.equal(graphCalls.length, 1);
    assert.equal(graphCalls[0].method, 'GET');
    assert.equal(graphCalls[0].url.pathname.split('/')[2], DURFI_ACCOUNT);
    assert.match(graphCalls[0].url.searchParams.get('fields'), /quality_score/);
    assert.ok(JSON.stringify(graphCalls[0]).includes(DURFI_TOKEN));

    const data = await page(admin, '?brand=durfi');
    const durfi = data.brands.find((brand) => brand.brand === 'durfi');
    assert.equal(durfi.accountId, DURFI_ACCOUNT);
    assert.equal(durfi.total, 6);
    assert.deepEqual(durfi.counts, {
      approved: 2,
      pending: 1,
      rejected: 1,
      paused: 1,
      disabled: 1,
      other: 0,
    });
    assert.ok(durfi.lastSyncedAt);
    assert.equal(durfi.lastError, null);

    const byName = Object.fromEntries(data.templates.map((item) => [item.name, item]));
    const order = byName.order_update;
    assert.equal(order.quality, 'GREEN');
    assert.equal(order.statusGroup, 'approved');
    assert.equal(order.crmSendable, true);
    assert.equal(order.footer, 'Team Durfi');
    assert.deepEqual(
      order.variables.map((v) => [v.part, v.key, v.example]),
      [
        ['body', '1', 'Asha'],
        ['body', '2', '#1001'],
      ],
    );

    const sale = byName.summer_sale;
    assert.equal(sale.header.format, 'IMAGE');
    assert.equal(sale.quality, 'YELLOW');
    assert.equal(sale.crmSendable, true, 'a photo header and a dynamic link can be sent from chats');
    assert.deepEqual(
      sale.slots.map((slot) => [slot.slot, slot.kind]),
      [['button:0', 'url']],
    );
    assert.equal(byName.login_code.crmSendable, false, 'authentication templates are not sent from chats');
    assert.match(byName.login_code.sendProblems.join(' '), /sign-in/);
    assert.deepEqual(sale.buttons[0], {
      type: 'URL',
      text: 'Shop now',
      url: 'https://shop.example.com/p/{{1}}',
      phone: null,
      dynamic: true,
      example: 'https://shop.example.com/p/queen',
    });
    assert.deepEqual(sale.variables, [
      { part: 'button-0', key: '1', example: 'https://shop.example.com/p/queen' },
    ]);
    assert.ok(!JSON.stringify(sale).includes('cdn.example.com'), 'sample media links are not kept');

    assert.deepEqual(byName.welcome_named.variables, [
      { part: 'body', key: 'customer_name', example: 'Ravi' },
    ]);
    assert.equal(byName.welcome_named.statusGroup, 'pending');
    assert.equal(byName.old_offer.rejectedReason, 'PROMOTIONAL');
    assert.equal(byName.paused_reminder.quality, 'RED');
    assert.equal(byName.login_code.category, 'AUTHENTICATION');
    assert.equal(byName.login_code.statusGroup, 'disabled');
  });

  it('filters by status, category, quality, sendable and search', async () => {
    await refresh(admin, 'durfi').expect(200);
    const names = async (query) =>
      (await page(developer, `?brand=durfi${query}`)).templates.map((item) => item.name);
    assert.deepEqual(await names('&status=approved'), ['order_update', 'summer_sale']);
    assert.deepEqual(await names('&status=rejected'), ['old_offer']);
    assert.deepEqual(await names('&category=AUTHENTICATION'), ['login_code']);
    assert.deepEqual(await names('&quality=RED'), ['paused_reminder']);
    assert.deepEqual(await names('&sendable=true'), ['order_update', 'summer_sale']);
    assert.deepEqual(await names('&sendable=true&status=pending'), [], 'usable in chats means approved');
    assert.deepEqual(await names('&q=summer'), ['summer_sale']);
    assert.deepEqual(await names('&q=on%20its%20way'), ['order_update'], 'searches the text too');
    assert.deepEqual(await names('&q=(('), [], 'search text is not a pattern');
    await developer.api.get('/whatsapp/templates/library?status=nope').expect(400);
  });

  it('keeps brands apart: each list has only its own account’s templates', async () => {
    await refresh(admin, 'durfi').expect(200);
    await refresh(admin, 'serta').expect(200);
    // Serta is legacy: its account is found by its number, and it is never Durfi's.
    const serta = await page(admin, '?brand=serta');
    assert.deepEqual(
      serta.templates.map((item) => item.name),
      ['serta_delivery'],
    );
    assert.equal(serta.brands.find((brand) => brand.brand === 'serta').accountId, SERTA_WABA);
    const durfi = await page(admin, '?brand=durfi');
    assert.ok(!durfi.templates.some((item) => item.name === 'serta_delivery'));

    // Rows from an account the brand no longer uses, or filed under another brand, are cleared.
    const now = new Date();
    const stale = { language: 'en', status: 'APPROVED', body: 'x', firstSeenAt: now, syncedAt: now };
    await WhatsAppTemplate.create([
      { ...stale, brand: 'durfi', accountId: '1234500000001', metaId: '901', name: 'from_old_account' },
      { ...stale, brand: 'serta', accountId: DURFI_ACCOUNT, metaId: '902', name: 'wrong_brand' },
    ]);
    await library.syncBrandTemplates('durfi');
    assert.equal(
      await WhatsAppTemplate.countDocuments({ name: { $in: ['from_old_account', 'wrong_brand'] } }),
      0,
    );
    assert.equal(await WhatsAppTemplate.countDocuments({ brand: 'serta', name: 'serta_delivery' }), 1);
  });

  it('removes templates deleted at Meta on the next read, and keeps the first-seen time of the rest', async () => {
    await library.syncBrandTemplates('durfi');
    const first = await WhatsAppTemplate.findOne({ metaId: '101' }).lean();
    templatesByAccount[DURFI_ACCOUNT] = DURFI_TEMPLATES().filter((item) => item.name !== 'old_offer');
    await new Promise((resolve) => setTimeout(resolve, 5));
    await library.syncBrandTemplates('durfi');
    assert.equal(await WhatsAppTemplate.countDocuments({ metaId: '104' }), 0);
    const again = await WhatsAppTemplate.findOne({ metaId: '101' }).lean();
    assert.equal(again.firstSeenAt.getTime(), first.firstSeenAt.getTime());
    assert.ok(again.syncedAt > first.syncedAt);
  });

  it('keeps the last good copy when Meta fails, and says why', async () => {
    await library.syncBrandTemplates('amore');
    const before = (await page(admin, '?brand=amore')).brands.find((brand) => brand.brand === 'amore');
    failAccounts.add(AMORE_ACCOUNT);
    const result = await library.syncBrandTemplates('amore');
    assert.equal(result.ok, false);
    assert.equal(result.code, 'meta_error');
    const data = await page(admin, '?brand=amore');
    const amore = data.brands.find((brand) => brand.brand === 'amore');
    assert.deepEqual(
      data.templates.map((item) => item.name),
      ['amore_receipt'],
    );
    assert.equal(new Date(amore.lastSyncedAt).getTime(), new Date(before.lastSyncedAt).getTime());
    assert.equal(amore.lastError.message, 'Meta error 2: Temporarily unavailable');
    assert.ok(!JSON.stringify(data).includes(DURFI_TOKEN));

    // A good read clears the problem.
    failAccounts.clear();
    await library.syncBrandTemplates('amore');
    assert.equal(
      (await page(admin, '?brand=amore')).brands.find((brand) => brand.brand === 'amore').lastError,
      null,
    );
  });

  it('does not read a brand whose sending is off, and says so', async () => {
    const res = await refresh(admin, 'simmons').expect(200);
    assert.equal(res.body.data.result.code, 'not_configured');
    assert.equal(graphCalls.length, 0);
    const simmons = (await page(admin, '?brand=simmons')).brands.find((brand) => brand.brand === 'simmons');
    assert.match(simmons.lastError.message, /no WhatsApp number with sending on/);
    assert.equal(simmons.total, 0);
    assert.equal(simmons.connected, false);
    // Each brand's own state, whichever brand is chosen.
    const fromDurfi = (await page(admin, '?brand=durfi')).brands;
    assert.equal(fromDurfi.find((brand) => brand.brand === 'simmons').connected, false);
    assert.equal(fromDurfi.find((brand) => brand.brand === 'durfi').connected, true);
  });

  it('does not read again when refreshed twice within a few seconds', async () => {
    await refresh(admin, 'durfi').expect(200);
    const res = await refresh(admin, 'durfi').expect(200);
    assert.equal(res.body.data.result.skipped, true);
    assert.equal(graphCalls.length, 1);
    await refresh(admin, 'nobrand').expect(400);
  });

  it('runs one read per brand at a time', async () => {
    const [a, b] = await Promise.all([
      library.syncBrandTemplates('durfi'),
      library.syncBrandTemplates('durfi'),
    ]);
    assert.deepEqual(a, b);
    assert.equal(graphCalls.length, 1);
  });

  it('polls every brand with sending on, one after the other', async () => {
    const results = await library.syncAllTemplates();
    assert.deepEqual(
      results.map((result) => [result.brand, result.ok]),
      [
        ['serta', true],
        ['amore', true],
        ['durfi', true],
      ],
    );
  });

  describe('paging and incomplete answers', () => {
    const many = (from, count) =>
      Array.from({ length: count }, (_, i) => t(String(from + i), `order_note_${from + i}`));
    const next = (cursor) => ({
      cursors: { after: cursor },
      next: `https://graph.facebook.com/v21.0/${AMORE_ACCOUNT}/message_templates?after=${cursor}`,
    });
    const names = async () => (await page(admin, '?brand=amore')).templates.map((item) => item.name);
    const amoreRows = () => WhatsAppTemplate.countDocuments({ accountId: AMORE_ACCOUNT });

    it('follows every page with Meta’s cursor and keeps them all', async () => {
      pagesByAccount[AMORE_ACCOUNT] = {
        '': { data: many(1000, 100), paging: next('c2') },
        c2: { data: many(1100, 100), paging: next('c3') },
        c3: { data: many(1200, 50), paging: { cursors: { before: 'x', after: 'c4' } } },
      };
      const result = await library.syncBrandTemplates('amore');
      assert.equal(result.ok, true);
      assert.equal(result.count, 250);
      assert.equal(await amoreRows(), 250);
      const calls = graphCalls.filter((call) => call.url.pathname.endsWith('/message_templates'));
      assert.deepEqual(
        calls.map((call) => call.url.searchParams.get('after')),
        [null, 'c2', 'c3'],
      );
      for (const call of calls) {
        assert.equal(call.url.origin, 'https://graph.facebook.com');
        assert.equal(call.url.searchParams.get('limit'), '100');
      }
    });

    for (const [label, secondPage, reason] of [
      ['a page without a template list', { paging: next('c3') }, /page 2 had no template list/],
      ['a template without an id', { data: [{ name: 'no_id', status: 'APPROVED' }] }, /without an id/],
      [
        'a next page without a cursor',
        { data: many(1100, 1), paging: { next: 'https://graph.facebook.com/x' } },
        /without a cursor/,
      ],
      ['a repeated page', { data: many(1100, 1), paging: next('c2') }, /repeated an earlier page/],
    ]) {
      it(`removes nothing when Meta sends ${label}`, async () => {
        await library.syncBrandTemplates('amore'); // the good copy: amore_receipt
        pagesByAccount[AMORE_ACCOUNT] = { '': { data: many(1000, 1), paging: next('c2') }, c2: secondPage };
        const result = await library.syncBrandTemplates('amore');
        assert.equal(result.ok, false);
        assert.equal(result.code, 'incomplete');
        assert.deepEqual(await names(), ['amore_receipt']);
        const amore = (await page(admin, '?brand=amore')).brands.find((brand) => brand.brand === 'amore');
        assert.match(amore.lastError.message, reason);
        assert.match(amore.lastError.message, /nothing was changed/);
        assert.doesNotMatch(amore.lastError.message, /Meta error/);
      });
    }

    it('removes nothing when a later page fails, and does not try it again', async () => {
      await library.syncBrandTemplates('amore');
      graphCalls = [];
      pagesByAccount[AMORE_ACCOUNT] = {
        '': { data: many(1000, 100), paging: next('c2') },
        c2: json(500, { error: { message: 'An unexpected error has occurred', code: 1 } }),
      };
      const result = await library.syncBrandTemplates('amore');
      assert.equal(result.code, 'meta_error');
      assert.deepEqual(await names(), ['amore_receipt']);
      assert.equal(graphCalls.length, 2); // first page, then the failed one once
    });

    it('stops at more pages than an account can have', async () => {
      const pages = { '': { data: many(5000, 1), paging: next('p1') } };
      for (let i = 1; i <= 100; i += 1)
        pages[`p${i}`] = { data: many(5000 + i, 1), paging: next(`p${i + 1}`) };
      pagesByAccount[AMORE_ACCOUNT] = pages;
      const result = await library.syncBrandTemplates('amore');
      assert.equal(result.code, 'incomplete');
      assert.equal(await amoreRows(), 0);
      assert.equal(graphCalls.filter((call) => call.url.pathname.endsWith('/message_templates')).length, 100);
    });

    it('keeps the stored copy of a template Meta still lists but sent without its usual parts', async () => {
      await library.syncBrandTemplates('amore');
      templatesByAccount[AMORE_ACCOUNT] = [{ id: '301', name: 'amore_receipt' }]; // no status or language
      const result = await library.syncBrandTemplates('amore');
      assert.equal(result.ok, true);
      assert.deepEqual(await names(), ['amore_receipt']);
    });
  });
});
