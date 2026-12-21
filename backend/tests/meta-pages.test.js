/**
 * Facebook pages connected through Facebook Login (Developer → Integrations), next to the
 * System User pages from META_PAGE_BRANDS.
 */
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { after, before, beforeEach, describe, it, mock } from 'node:test';
import request from 'supertest';
import { API, startTestServer } from './helpers.js';

const APP_ID = '7777777777';
const APP_SECRET = 'test-app-secret';
const VERIFY_TOKEN = 'test-verify-token-1234567890';
const SYSTEM_TOKEN = 'system-user-token';
const SYSTEM_PAGE_TOKEN = 'springfit-page-token';
const SPRINGFIT_PAGE = '1111111111';
const SERTA_PAGE = '489768107700845';
const SPRINGFIT_FORM = '5555555555';
const SERTA_FORM = '6666666666';
const SHORT_USER_TOKEN = 'short-user-token';
const LONG_USER_TOKEN = 'long-user-token';
const WEBHOOK = `${API}/webhooks/meta`;

let server;
let Lead;
let InboundLead;
let MetaPageConnection;
let MetaLoginSession;
let processInboundLeadsSoon;
let resetMetaCaches;
let resetGraphThrottle;
let superAdmin;

// ---- Fake Graph API ----

let sertaPageToken; // what /me/accounts hands out for the Serta page right now
let leads; // leadgen_id -> lead
let subscribed; // pageIds subscribed to our app
let failNext; // (url) => error body or null
let calls;

const json = (status, body, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
const tokenError = () => json(400, { error: { message: 'Error validating access token', code: 190 } });

function pageOfLead(lead) {
  return lead.form_id === SERTA_FORM ? SERTA_PAGE : SPRINGFIT_PAGE;
}

function formLeads(formId, filtering) {
  const rules = JSON.parse(filtering ?? '[]');
  const createdAt = (lead) =>
    Math.floor(new Date(lead.created_time.replace(/(\d{2})(\d{2})$/, '$1:$2')) / 1000);
  return [...leads.values()].filter(
    (lead) =>
      lead.form_id === formId &&
      rules.every((rule) =>
        rule.operator === 'GREATER_THAN' ? createdAt(lead) > rule.value : createdAt(lead) < rule.value,
      ),
  );
}

async function fakeGraph(input, init = {}) {
  const url = new URL(input);
  const method = init.method ?? 'GET';
  const params = method === 'POST' ? new URLSearchParams(init.body) : url.searchParams;
  const token = params.get('access_token');
  calls.push({ method, url, token, params });

  const injected = failNext?.(url, method);
  if (injected) return injected;

  const [, , id, edge] = url.pathname.split('/');
  // Each page only answers to its own token: proves the right token is picked.
  const expectedToken = (pageId) => (pageId === SERTA_PAGE ? sertaPageToken : SYSTEM_PAGE_TOKEN);

  if (id === 'oauth' && edge === 'access_token') {
    assert.equal(url.searchParams.get('client_id'), APP_ID);
    assert.equal(url.searchParams.get('client_secret'), APP_SECRET);
    if (url.searchParams.get('code') === 'good-code') return json(200, { access_token: SHORT_USER_TOKEN });
    if (url.searchParams.get('fb_exchange_token') === SHORT_USER_TOKEN) {
      return json(200, { access_token: LONG_USER_TOKEN, expires_in: 5184000 });
    }
    return json(400, { error: { message: 'Invalid verification code format.', code: 100 } });
  }
  if (id === 'me' && !edge) {
    return token === LONG_USER_TOKEN ? json(200, { id: '42', name: 'Kaushal Springfit' }) : tokenError();
  }
  if (id === 'me' && edge === 'accounts') {
    if (token !== LONG_USER_TOKEN) return tokenError();
    return json(200, {
      data: [
        {
          id: SERTA_PAGE,
          name: 'Serta India',
          tasks: ['MANAGE', 'MANAGE_LEADS'],
          access_token: sertaPageToken,
        },
        { id: SPRINGFIT_PAGE, name: 'Springfit Mattress', tasks: ['MANAGE'], access_token: 'other' },
      ],
    });
  }
  if (id === SPRINGFIT_PAGE && !edge && url.searchParams.get('fields') === 'access_token') {
    return token === SYSTEM_TOKEN ? json(200, { id, access_token: SYSTEM_PAGE_TOKEN }) : tokenError();
  }
  if ([SERTA_PAGE, SPRINGFIT_PAGE].includes(id) && edge) {
    if (token !== expectedToken(id)) return tokenError();
    if (edge === 'subscribed_apps' && method === 'POST') {
      assert.equal(params.get('subscribed_fields'), 'leadgen');
      subscribed.add(id);
      return json(200, { success: true });
    }
    if (edge === 'subscribed_apps') {
      return json(200, { data: subscribed.has(id) ? [{ id: APP_ID, subscribed_fields: ['leadgen'] }] : [] });
    }
    if (edge === 'leadgen_forms') {
      return json(200, {
        data: [{ id: id === SERTA_PAGE ? SERTA_FORM : SPRINGFIT_FORM, name: `${id} form` }],
      });
    }
  }
  if ([SERTA_FORM, SPRINGFIT_FORM].includes(id)) {
    const pageId = id === SERTA_FORM ? SERTA_PAGE : SPRINGFIT_PAGE;
    if (token !== expectedToken(pageId)) return tokenError();
    if (edge === 'leads') return json(200, { data: formLeads(id, url.searchParams.get('filtering')) });
    return json(200, { id, name: 'Serta lead form' });
  }
  if (leads.has(id)) {
    const lead = leads.get(id);
    return token === expectedToken(pageOfLead(lead)) ? json(200, lead) : tokenError();
  }
  return json(400, { error: { message: 'Unsupported get request', code: 100, error_subcode: 33 } });
}

let counter = 0;
function metaLead({ formId = SERTA_FORM, created = '2026-12-09T09:30:00+0000' } = {}) {
  counter += 1;
  const lead = {
    id: String(800000000000 + counter),
    created_time: created,
    form_id: formId,
    campaign_id: '9001',
    campaign_name: 'Serta | LEAD GEN',
    field_data: [
      { name: 'full_name', values: [`Person ${counter}`] },
      { name: 'phone_number', values: [`+9197${String(counter).padStart(8, '0')}`] },
    ],
  };
  leads.set(lead.id, lead);
  return lead;
}

// ---- Calls ----

const sign = (raw) => `sha256=${createHmac('sha256', APP_SECRET).update(raw).digest('hex')}`;

async function deliver(lead) {
  const pageId = pageOfLead(lead);
  const raw = JSON.stringify({
    object: 'page',
    entry: [
      {
        id: pageId,
        changes: [
          { field: 'leadgen', value: { leadgen_id: lead.id, page_id: pageId, form_id: lead.form_id } },
        ],
      },
    ],
  });
  const res = await request(server.app)
    .post(WEBHOOK)
    .set('Content-Type', 'application/json')
    .set('X-Hub-Signature-256', sign(raw))
    .send(raw);
  assert.equal(res.status, 200);
  await processInboundLeadsSoon();
  return InboundLead.findOne({ source: 'meta', externalId: lead.id }).lean();
}

/** Signs in with Facebook as an admin and returns the login session the API sends back. */
async function signInWithFacebook(api = superAdmin.api) {
  const start = await api.post('/integrations/meta/login');
  assert.equal(start.status, 200, JSON.stringify(start.body));
  const state = new URL(start.body.data.url).searchParams.get('state');
  const res = await api.post('/integrations/meta/login/callback', { code: 'good-code', state });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return { session: res.body.data.session, state, res };
}

async function connectSerta() {
  const { session } = await signInWithFacebook();
  const res = await superAdmin.api.post('/integrations/meta/pages', {
    sessionId: session.id,
    pages: [{ pageId: SERTA_PAGE, brand: 'serta' }],
  });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.data.pages[0];
}

/** Makes the next queue attempt due now. */
async function retryNow(item) {
  await InboundLead.updateOne({ _id: item._id }, { $set: { nextAttemptAt: new Date() } });
  await processInboundLeadsSoon();
  return InboundLead.findById(item._id).lean();
}

before(async () => {
  server = await startTestServer({
    env: {
      META_APP_ID: APP_ID,
      META_APP_SECRET: APP_SECRET,
      META_VERIFY_TOKEN: VERIFY_TOKEN,
      META_ACCESS_TOKEN: SYSTEM_TOKEN,
      META_PAGE_BRANDS: `${SPRINGFIT_PAGE}=springfit`,
      CLIENT_URL: 'https://crm.example.com',
    },
  });
  ({ Lead } = await import('#modules/lead/lead.model.js'));
  ({ InboundLead } = await import('#modules/integration/inbound-lead.model.js'));
  ({ MetaPageConnection } = await import('#modules/integration/meta/meta-page-connection.model.js'));
  ({ MetaLoginSession } = await import('#modules/integration/meta/meta-login-session.model.js'));
  ({ processInboundLeadsSoon } = await import('#modules/integration/inbound-lead.worker.js'));
  ({ resetMetaCaches } = await import('#modules/integration/meta/meta.service.js'));
  ({ resetGraphThrottle } = await import('#modules/integration/meta/meta.graph.js'));
  await Promise.all([Lead.init(), InboundLead.init(), MetaPageConnection.init(), MetaLoginSession.init()]);
  mock.method(globalThis, 'fetch', fakeGraph);
  superAdmin = await server.signedIn({ role: 'developer' });
});

beforeEach(async () => {
  sertaPageToken = 'serta-page-token';
  leads = new Map();
  subscribed = new Set();
  failNext = null;
  calls = [];
  await Promise.all([
    MetaPageConnection.deleteMany({}),
    MetaLoginSession.deleteMany({}),
    InboundLead.deleteMany({}),
    Lead.deleteMany({}),
  ]);
  resetMetaCaches();
  resetGraphThrottle();
});

after(async () => {
  await server?.stop();
});

describe('Connecting a page with Facebook Login', () => {
  it('builds the Facebook Login link with our app, redirect URL, permissions and a one-time state', async () => {
    const res = await superAdmin.api.post('/integrations/meta/login');
    const url = new URL(res.body.data.url);
    assert.equal(url.origin + url.pathname, 'https://www.facebook.com/v26.0/dialog/oauth');
    assert.equal(url.searchParams.get('client_id'), APP_ID);
    assert.equal(
      url.searchParams.get('redirect_uri'),
      'https://crm.example.com/admin/integrations/meta/callback',
    );
    assert.match(url.searchParams.get('scope'), /leads_retrieval/);
    assert.match(url.searchParams.get('scope'), /pages_manage_metadata/);
    assert.equal(url.searchParams.get('config_id'), null);
    const state = url.searchParams.get('state');
    assert.ok(state.length >= 32);
    const stored = await MetaLoginSession.findOne().lean();
    assert.notEqual(stored.stateHash, state, 'only a hash of the state is stored');
  });

  it('connects a page: token stored encrypted, app subscribed, access checked, nothing secret returned', async () => {
    const { res: callback } = await signInWithFacebook();
    const session = callback.body.data.session;
    assert.equal(session.facebookUser.name, 'Kaushal Springfit');
    const serta = session.pages.find((page) => page.pageId === SERTA_PAGE);
    assert.deepEqual(serta.tasks, ['MANAGE', 'MANAGE_LEADS']);
    assert.equal(session.pages.find((page) => page.pageId === SPRINGFIT_PAGE).usesSystemUser, true);

    metaLead({ created: '2026-12-01T10:00:00+0000' }); // so the check can read a lead
    const res = await superAdmin.api.post('/integrations/meta/pages', {
      sessionId: session.id,
      pages: [{ pageId: SERTA_PAGE, brand: 'serta' }],
    });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    const page = res.body.data.pages[0];
    assert.equal(page.status, 'active');
    assert.equal(page.brand, 'serta');
    assert.equal(page.facebookUser.name, 'Kaushal Springfit');
    assert.deepEqual(
      {
        subscribed: page.lastCheck.subscribed,
        forms: page.lastCheck.formsReadable,
        leads: page.lastCheck.leadsReadable,
      },
      { subscribed: true, forms: true, leads: true },
    );
    assert.ok(subscribed.has(SERTA_PAGE));

    // Tokens never reach the browser, and are encrypted at rest.
    for (const body of [callback.body, res.body, (await superAdmin.api.get('/integrations/meta')).body]) {
      const text = JSON.stringify(body);
      for (const secret of [SHORT_USER_TOKEN, LONG_USER_TOKEN, sertaPageToken, 'tokenEnc']) {
        assert.ok(!text.includes(secret), `response contains ${secret}`);
      }
    }
    const stored = await MetaPageConnection.findOne({ pageId: SERTA_PAGE }).select('+tokenEnc').lean();
    assert.match(stored.tokenEnc, /^v1\./);
    assert.ok(!stored.tokenEnc.includes(sertaPageToken));
    assert.equal(await MetaLoginSession.countDocuments(), 0, 'the sign-in is used up');

    const { models } = server;
    const audit = await models.AuditLog.findOne({ action: 'integration.meta_page_connect' }).lean();
    assert.equal(audit.changes.pageId.to, SERTA_PAGE);
    assert.ok(!JSON.stringify(audit).includes(sertaPageToken));
  });

  it('refuses a state that was already used, or that belongs to another admin', async () => {
    const { state } = await signInWithFacebook();
    const again = await superAdmin.api.post('/integrations/meta/login/callback', {
      code: 'good-code',
      state,
    });
    assert.equal(again.status, 400);
    assert.equal(again.body.code, 'META_LOGIN_FAILED');

    const start = await superAdmin.api.post('/integrations/meta/login');
    const otherState = new URL(start.body.data.url).searchParams.get('state');
    const other = await server.signedIn({ role: 'developer' });
    const stolen = await other.api.post('/integrations/meta/login/callback', {
      code: 'good-code',
      state: otherState,
    });
    assert.equal(stolen.status, 400);
  });

  it('explains a code Facebook refuses', async () => {
    const start = await superAdmin.api.post('/integrations/meta/login');
    const state = new URL(start.body.data.url).searchParams.get('state');
    const res = await superAdmin.api.post('/integrations/meta/login/callback', { code: 'bad-code', state });
    assert.equal(res.status, 400);
    assert.equal(res.body.code, 'META_LOGIN_FAILED');
    assert.match(res.body.message, /Invalid verification code/);
  });

  it('leaves System User pages alone', async () => {
    const { session } = await signInWithFacebook();
    const res = await superAdmin.api.post('/integrations/meta/pages', {
      sessionId: session.id,
      pages: [{ pageId: SPRINGFIT_PAGE, brand: 'springfit' }],
    });
    assert.equal(res.status, 409);
    assert.equal(res.body.code, 'META_PAGE_USES_SYSTEM_USER');
    assert.equal(await MetaPageConnection.countDocuments(), 0);
  });

  it('is for the Developer only (integration.manage)', async () => {
    for (const role of ['admin', 'super-admin']) {
      const person = await server.signedIn({ role });
      assert.equal((await person.api.get('/integrations/meta')).status, 403, role);
      assert.equal((await person.api.post('/integrations/meta/login')).status, 403, role);
    }
  });
});

describe('Leads from a connected page', () => {
  it("reads the connected page's leads with its own token, and System User pages with theirs", async () => {
    await connectSerta();
    calls = [];

    const sertaItem = await deliver(metaLead());
    assert.equal(sertaItem.status, 'done', JSON.stringify(sertaItem.error));
    const sertaLead = await Lead.findById(sertaItem.lead).lean();
    assert.equal(sertaLead.brand, 'serta');
    assert.equal(sertaLead.campaign.formId, SERTA_FORM);
    assert.equal(sertaLead.campaign.name, 'Serta | LEAD GEN');
    const sertaCall = calls.find((call) => leads.has(call.url.pathname.split('/')[2]));
    assert.equal(sertaCall.token, 'serta-page-token');
    assert.equal(
      sertaCall.params.get('appsecret_proof'),
      createHmac('sha256', APP_SECRET).update('serta-page-token').digest('hex'),
    );

    const springfitItem = await deliver(metaLead({ formId: SPRINGFIT_FORM }));
    assert.equal(springfitItem.status, 'done', JSON.stringify(springfitItem.error));
    assert.equal((await Lead.findById(springfitItem.lead).lean()).brand, 'springfit');
    assert.ok((await MetaPageConnection.findOne({ pageId: SERTA_PAGE }).lean()).lastLeadAt);
  });

  it('never creates a lead twice, whether it comes by webhook or import', async () => {
    const page = await connectSerta();
    const before = metaLead({ created: '2026-12-01T10:00:00+0000' });
    // Delivered live by the webhook too (e.g. right around the connect).
    await deliver(before);

    const res = await superAdmin.api.post(`/integrations/meta/pages/${SERTA_PAGE}/import`, {});
    assert.equal(res.status, 202, JSON.stringify(res.body));
    let doc;
    for (let i = 0; i < 100; i += 1) {
      doc = await MetaPageConnection.findOne({ pageId: SERTA_PAGE }).lean();
      if (doc.lastImport?.status !== 'running') break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.equal(doc.lastImport.status, 'done', doc.lastImport.error);
    assert.equal(doc.lastImport.counts.alreadyIn, 1);
    assert.equal(new Date(doc.lastImport.until).getTime(), new Date(page.connectedAt).getTime());

    // And the webhook delivering it once more changes nothing.
    await deliver(before);
    assert.equal(await Lead.countDocuments({ sourceRefs: `meta:${before.id}` }), 1);
    assert.equal(await InboundLead.countDocuments({ externalId: before.id }), 1);

    const again = await superAdmin.api.post(`/integrations/meta/pages/${SERTA_PAGE}/import`, {});
    assert.equal(again.status, 202);
  });

  it('flags an expired sign-in as "needs reconnect", holds the leads, and fetches them after reconnecting', async () => {
    await connectSerta();
    sertaPageToken = 'serta-page-token-2'; // Meta no longer accepts the stored token

    const first = await deliver(metaLead());
    assert.equal(first.status, 'pending');
    assert.equal(first.error.code, 'META_PAGE_NEEDS_RECONNECT');
    let connection = await MetaPageConnection.findOne({ pageId: SERTA_PAGE }).lean();
    assert.equal(connection.status, 'needs_reconnect');
    assert.equal(connection.problem.graphCode, 190);

    // While it needs reconnecting, leads wait without calling Meta.
    calls = [];
    const second = await deliver(metaLead());
    assert.equal(second.status, 'pending');
    assert.equal(second.error.code, 'META_PAGE_NEEDS_RECONNECT');
    assert.equal(calls.filter((call) => call.url.hostname === 'graph.facebook.com').length, 0);

    const overview = await superAdmin.api.get('/integrations/meta');
    const shown = overview.body.data.pages[0];
    assert.equal(shown.status, 'needs_reconnect');
    assert.equal(shown.heldLeads, 2);

    // Kaushal signs in again: both leads come in.
    await connectSerta();
    connection = await MetaPageConnection.findOne({ pageId: SERTA_PAGE }).lean();
    assert.equal(connection.status, 'active');
    assert.equal(connection.problem, null);
    await processInboundLeadsSoon();
    for (const item of [first, second]) {
      const done = await InboundLead.findById(item._id).lean();
      assert.equal(done.status, 'done', JSON.stringify(done.error));
    }
  });

  it("flags a Leads Access block separately, with Meta's error, and recovers when the owner allows us", async () => {
    await connectSerta();
    const lead = metaLead();
    failNext = (url) =>
      url.pathname.endsWith(`/${lead.id}`)
        ? json(400, {
            error: { message: '(#200) The app does not have leads access for this page', code: 200 },
          })
        : null;

    const item = await deliver(lead);
    assert.equal(item.status, 'pending');
    assert.equal(item.error.code, 'META_LEADS_ACCESS_BLOCKED');
    assert.match(item.error.message, /Meta error 200/);
    const connection = await MetaPageConnection.findOne({ pageId: SERTA_PAGE }).lean();
    assert.equal(connection.status, 'leads_access_blocked');
    assert.equal(connection.problem.graphCode, 200);
    assert.match(connection.problem.message, /leads access/);

    // Still tried (only the page owner can fix it, and we can't tell when they do).
    failNext = null;
    const retried = await retryNow(item);
    assert.equal(retried.status, 'done');
    assert.equal((await MetaPageConnection.findOne({ pageId: SERTA_PAGE }).lean()).status, 'active');
  });

  it('"Check" re-tests the access and fetches held leads once it works', async () => {
    await connectSerta();
    failNext = (url) =>
      url.pathname.endsWith('/leads') || leads.has(url.pathname.split('/')[2])
        ? json(400, { error: { message: '(#10) Leads access is restricted', code: 10 } })
        : null;
    metaLead({ created: '2026-12-01T10:00:00+0000' });
    const item = await deliver(metaLead());
    assert.equal(item.error.code, 'META_LEADS_ACCESS_BLOCKED');

    const blocked = await superAdmin.api.post(`/integrations/meta/pages/${SERTA_PAGE}/check`);
    assert.equal(blocked.body.data.page.status, 'leads_access_blocked');
    assert.equal(blocked.body.data.page.lastCheck.leadsReadable, false);
    assert.match(blocked.body.data.page.problem.message, /^Reading leads: /);

    failNext = null;
    const fixed = await superAdmin.api.post(`/integrations/meta/pages/${SERTA_PAGE}/check`);
    assert.equal(fixed.body.data.page.status, 'active');
    assert.equal(fixed.body.data.page.lastCheck.leadsReadable, true);
    await processInboundLeadsSoon();
    assert.equal((await InboundLead.findById(item._id).lean()).status, 'done');
  });

  it("waits as long as Meta asks when it's throttling us", async () => {
    await connectSerta();
    const lead = metaLead();
    failNext = (url) =>
      url.pathname.endsWith(`/${lead.id}`)
        ? json(
            400,
            { error: { message: 'User request limit reached', code: 80001 } },
            {
              'X-Business-Use-Case-Usage': JSON.stringify({
                [SERTA_PAGE]: [{ call_count: 100, estimated_time_to_regain_access: 30 }],
              }),
            },
          )
        : null;
    const item = await deliver(lead);
    assert.equal(item.status, 'pending');
    assert.equal(item.error.code, 'META_RATE_LIMITED');
    assert.ok(
      item.nextAttemptAt - Date.now() > 29 * 60 * 1000,
      'retried after the 30 minutes Meta asked for',
    );
    assert.equal(
      (await MetaPageConnection.findOne({ pageId: SERTA_PAGE }).lean()).status,
      'active',
      "not the page's fault",
    );
  });

  it('keeps leads for a disconnected page waiting, and fetches them after connecting again', async () => {
    await connectSerta();
    const res = await superAdmin.api.delete(`/integrations/meta/pages/${SERTA_PAGE}`);
    assert.equal(res.status, 200);
    const item = await deliver(metaLead());
    assert.equal(item.status, 'pending');
    assert.equal(item.error.code, 'BRAND_NOT_MAPPED');

    await connectSerta();
    await processInboundLeadsSoon();
    assert.equal((await InboundLead.findById(item._id).lean()).status, 'done');
  });
});
