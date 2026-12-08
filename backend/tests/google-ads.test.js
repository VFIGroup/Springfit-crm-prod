import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it, mock } from 'node:test';
import { startTestServer } from './helpers.js';

const CUSTOMER = '4589723823';
const REFRESH_TOKEN = '1//refresh-token-from-google';

let server;
let Lead;
let InboundLead;
let GoogleAdsConnection;
let auth;
let reader;
let service;
let processInboundLeadsSoon;

// ---- A pretend Google ----

const google = {
  rows: [],
  tokenError: null,
  searches: [],
  tokenRequests: [],
};

let rowCounter = 0;
let phoneCounter = 0;

/** A lead_form_submission_data row as the Google Ads API (REST) returns it. */
function submission({
  campaignName = 'Serta_Delhi_Search',
  formName = 'Mattress enquiry',
  adGroupName = 'Delhi 25-45',
  submitted = new Date(Date.now() - 60 * 60 * 1000),
  fields,
} = {}) {
  rowCounter += 1;
  const phone = `+9198${String(++phoneCounter).padStart(8, '0')}`;
  return {
    leadFormSubmissionData: {
      resourceName: `customers/${CUSTOMER}/leadFormSubmissionData/lead-${rowCounter}`,
      // Real ids are 224 hex characters.
      id: `${Date.now().toString(16)}${String(rowCounter).padStart(8, '0')}`.padEnd(224, 'ab'),
      campaign: `customers/${CUSTOMER}/campaigns/700${rowCounter}`,
      adGroup: `customers/${CUSTOMER}/adGroups/800${rowCounter}`,
      adGroupAd: `customers/${CUSTOMER}/adGroupAds/800${rowCounter}~900${rowCounter}`,
      asset: `customers/${CUSTOMER}/assets/600${rowCounter}`,
      submissionDateTime: submitted.toISOString().slice(0, 19).replace('T', ' ') + '+00:00',
      leadFormSubmissionFields: fields ?? [
        { fieldType: 'FULL_NAME', fieldValue: 'Neha Verma' },
        { fieldType: 'PHONE_NUMBER', fieldValue: phone },
        { fieldType: 'EMAIL', fieldValue: 'Neha@Example.com' },
        { fieldType: 'CITY', fieldValue: 'Delhi' },
      ],
      customLeadFormSubmissionFields: [
        { questionText: 'Which mattress are you looking for?', fieldValue: 'Queen, memory foam' },
        { questionText: 'WhatsApp number', fieldValue: '+919811111111' },
      ],
    },
    campaign: { resourceName: `customers/${CUSTOMER}/campaigns/700${rowCounter}`, name: campaignName },
    adGroup: { resourceName: `customers/${CUSTOMER}/adGroups/800${rowCounter}`, name: adGroupName },
    asset: { resourceName: `customers/${CUSTOMER}/assets/600${rowCounter}`, name: formName },
    phone,
  };
}

function json(status, body) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

async function fakeFetch(url, init = {}) {
  const href = String(url);
  if (href === 'https://oauth2.googleapis.com/token') {
    const params = new URLSearchParams(String(init.body));
    google.tokenRequests.push(Object.fromEntries(params));
    if (google.tokenError) return json(400, { error: google.tokenError });
    return json(200, {
      access_token: 'access-token',
      expires_in: 3599,
      refresh_token: params.get('grant_type') === 'authorization_code' ? REFRESH_TOKEN : undefined,
      scope: 'https://www.googleapis.com/auth/adwords',
    });
  }
  if (href.startsWith('https://googleads.googleapis.com/')) {
    const { query } = JSON.parse(init.body ?? '{}');
    google.searches.push({ href, headers: init.headers, query });
    // Rows, as the API would return them (without our test-only `phone`).
    return json(200, { results: google.rows.map(({ phone: _phone, ...row }) => row) });
  }
  throw new Error(`Unexpected fetch in test: ${href}`);
}

before(async () => {
  server = await startTestServer({
    env: {
      GOOGLE_ADS_CLIENT_ID: 'client-id.apps.googleusercontent.com',
      GOOGLE_ADS_CLIENT_SECRET: 'client-secret',
      GOOGLE_ADS_CUSTOMER_IDS: '458-972-3823',
      GOOGLE_CAMPAIGN_BRANDS: '424242=durfi',
    },
  });
  mock.method(globalThis, 'fetch', fakeFetch);
  ({ Lead } = await import('#modules/lead/lead.model.js'));
  ({ InboundLead } = await import('#modules/integration/inbound-lead.model.js'));
  ({ GoogleAdsConnection } = await import('#modules/integration/google/google-ads.connection.model.js'));
  ({ processInboundLeadsSoon } = await import('#modules/integration/inbound-lead.worker.js'));
  auth = await import('#modules/integration/google/google-ads.auth.js');
  reader = await import('#modules/integration/google/google-ads.reader.js');
  service = await import('#modules/integration/google/google.service.js');
  await Promise.all([Lead.init(), InboundLead.init(), GoogleAdsConnection.init()]);
});

after(async () => {
  mock.restoreAll();
  await server?.stop();
});

beforeEach(() => {
  google.rows = [];
  google.tokenError = null;
  google.searches = [];
  google.tokenRequests = [];
});

/** Runs a sign-in the way `npm run google -- connect` does. */
async function connect() {
  const link = new URL(await auth.startSignIn({ redirectUri: 'http://127.0.0.1:8765' }));
  const state = link.searchParams.get('state');
  await auth.finishSignIn(auth.readRedirect(`http://127.0.0.1:8765/?state=${state}&code=4/the-code`));
  auth.clearAccessToken();
}

/** One read, then the worker. */
async function pollAndProcess() {
  const result = await reader.pollGoogleAds();
  await processInboundLeadsSoon();
  return result;
}

describe('Google Ads: signing in', () => {
  it('asks only for Google Ads access, offline, with PKCE', async () => {
    const link = new URL(await auth.startSignIn({ redirectUri: 'http://127.0.0.1:8765' }));
    assert.equal(link.origin + link.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
    assert.equal(link.searchParams.get('scope'), 'https://www.googleapis.com/auth/adwords');
    assert.equal(link.searchParams.get('access_type'), 'offline');
    assert.equal(link.searchParams.get('code_challenge_method'), 'S256');
    assert.ok(link.searchParams.get('state').length >= 32);
  });

  it('refuses an address from another sign-in', async () => {
    await auth.startSignIn({ redirectUri: 'http://127.0.0.1:8765' });
    await assert.rejects(
      auth.finishSignIn(auth.readRedirect('http://127.0.0.1:8765/?state=someone-else&code=4/x')),
      (error) => error.code === 'SIGN_IN_MISMATCH',
    );
  });

  it('stores the refresh token encrypted, never as is', async () => {
    await connect();
    const exchange = google.tokenRequests.find((request) => request.grant_type === 'authorization_code');
    assert.ok(exchange.code_verifier, 'PKCE verifier sent');
    const stored = await GoogleAdsConnection.findOne().lean();
    assert.match(stored.refreshTokenEnc, /^v1\./);
    assert.equal(stored.pending, null);
    assert.ok(!JSON.stringify(stored).includes(REFRESH_TOKEN));
  });
});

describe('Google Ads: reading leads', () => {
  before(connect);

  it('turns new submissions into CRM leads, brand from the campaign name, with names', async () => {
    const row = submission({ campaignName: 'Serta_Delhi_Search' });
    google.rows = [row];
    const result = await pollAndProcess();
    assert.equal(result.results[0].queued, 1);

    const item = await InboundLead.findOne({ externalId: row.leadFormSubmissionData.id }).lean();
    assert.equal(item.status, 'done', JSON.stringify(item.error));
    assert.equal(item.dataEnc, null, 'answers deleted from the queue once processed');

    const lead = await Lead.findById(item.lead).lean();
    assert.equal(lead.source, 'google');
    assert.equal(lead.brand, 'serta');
    assert.equal(lead.name, 'Neha Verma');
    assert.equal(lead.city, 'Delhi');
    assert.equal(lead.interest, 'Queen, memory foam');
    assert.equal(lead.campaign.name, 'Serta_Delhi_Search');
    assert.equal(lead.campaign.formName, 'Mattress enquiry');
    assert.equal(lead.campaign.adSetName, 'Delhi 25-45');
    assert.equal(lead.campaign.adId, `900${rowCounter}`);
    assert.match(lead.phoneEnc, /^v1\./);
    assert.equal(lead.emailMasked, 'ne•••@example.com');
    const stored = JSON.stringify(lead);
    assert.ok(!stored.includes(row.phone.slice(3)), 'no phone digits on the lead');
    assert.ok(!stored.includes('9811111111'), 'the WhatsApp answer is not kept');
  });

  it('never puts contact details in the plain queue payload', async () => {
    const row = submission();
    google.rows = [row];
    await reader.pollGoogleAds();
    const waiting = await InboundLead.findOne({ externalId: row.leadFormSubmissionData.id }).lean();
    assert.match(waiting.dataEnc, /^v1\./);
    const plain = JSON.stringify({ ...waiting, dataEnc: undefined });
    assert.ok(!plain.includes(row.phone.slice(3)) && !plain.toLowerCase().includes('neha'));
    await processInboundLeadsSoon();
  });

  it('stores a lead read twice only once', async () => {
    const row = submission();
    google.rows = [row];
    await pollAndProcess();
    const again = await pollAndProcess();
    assert.equal(again.results[0].queued, 0);
    assert.equal(again.results[0].alreadyIn, 1);
    assert.equal(await Lead.countDocuments({ sourceRefs: `google:${row.leadFormSubmissionData.id}` }), 1);
  });

  it('reads from where it stopped, with a day of overlap, and needs no developer token', async () => {
    const before = await GoogleAdsConnection.findOne().lean();
    const lastRead = new Date(before.syncedUntil[CUSTOMER]);
    await reader.pollGoogleAds();
    const [{ href, headers, query }] = google.searches;
    assert.equal(href, `https://googleads.googleapis.com/v26/customers/${CUSTOMER}/googleAds:search`);
    assert.equal(headers.authorization, 'Bearer access-token');
    assert.equal(headers['developer-token'], undefined);
    // Asked from two days before the last read (one day of overlap, one for time zones).
    const asked = query.match(/>= '([^']+)'/)[1];
    const expected = new Date(lastRead.getTime() - 2 * 24 * 60 * 60 * 1000)
      .toISOString()
      .slice(0, 16)
      .replace('T', ' ');
    assert.equal(asked.slice(0, 16), expected);
    const now = await GoogleAdsConnection.findOne().lean();
    assert.ok(new Date(now.syncedUntil[CUSTOMER]) > lastRead);
  });

  it('uses GOOGLE_CAMPAIGN_BRANDS when the name says nothing, and Durfi is a brand', async () => {
    const row = submission({ campaignName: 'Search - Mattress - Generic', formName: 'Enquiry' });
    row.leadFormSubmissionData.campaign = `customers/${CUSTOMER}/campaigns/424242`;
    google.rows = [row];
    await pollAndProcess();
    const item = await InboundLead.findOne({ externalId: row.leadFormSubmissionData.id }).lean();
    assert.equal((await Lead.findById(item.lead).lean()).brand, 'durfi');
  });

  it('holds a lead whose brand it cannot tell, and says how to fix it', async () => {
    const row = submission({
      campaignName: 'Hospitality - B2B',
      formName: 'Contact us',
      adGroupName: 'Hotels',
    });
    google.rows = [row];
    await pollAndProcess();
    const item = await InboundLead.findOne({ externalId: row.leadFormSubmissionData.id }).lean();
    assert.equal(item.status, 'pending');
    assert.equal(item.error.code, 'BRAND_NOT_MAPPED');
    assert.match(item.error.message, /Hospitality - B2B/);
    assert.match(item.error.message, /GOOGLE_CAMPAIGN_BRANDS/);
    assert.match(item.dataEnc, /^v1\./, 'kept (encrypted) so it can be retried');
  });

  it('brings older leads into History with sync --history', async () => {
    const row = submission({ campaignName: 'Amore Launch', submitted: new Date('2026-10-15T10:00:00Z') });
    google.rows = [row];
    const [result] = await reader.syncGoogleAdsLeads({
      since: new Date('2026-10-01T00:00:00Z'),
      until: new Date('2026-11-01T00:00:00Z'),
      history: true,
    });
    assert.equal(result.queued, 1);
    await processInboundLeadsSoon();
    const item = await InboundLead.findOne({ externalId: row.leadFormSubmissionData.id }).lean();
    const lead = await Lead.findById(item.lead).lean();
    assert.equal(lead.brand, 'amore');
    assert.equal(lead.isHistory, true);
    assert.equal(lead.receivedAt.toISOString(), '2026-10-15T10:00:00.000Z');
  });

  it('skips submissions outside the dates asked for', async () => {
    google.rows = [submission({ submitted: new Date('2026-09-01T10:00:00Z') })];
    const [result] = await reader.syncGoogleAdsLeads({
      since: new Date('2026-10-01T00:00:00Z'),
      until: new Date('2026-11-01T00:00:00Z'),
    });
    assert.equal(result.found, 0);
  });

  it('records an expired sign-in instead of crashing, and keeps the read position', async () => {
    const before = await GoogleAdsConnection.findOne().lean();
    auth.clearAccessToken();
    google.tokenError = 'invalid_grant';
    const result = await reader.pollGoogleAds();
    assert.equal(result.error.code, 'SIGN_IN_EXPIRED');
    const now = await GoogleAdsConnection.findOne().lean();
    assert.equal(now.lastPollError.code, 'SIGN_IN_EXPIRED');
    assert.equal(String(now.syncedUntil[CUSTOMER]), String(before.syncedUntil[CUSTOMER]));
    assert.equal(now.pollLockedUntil, null, 'lock released');
  });
});

describe('Google Ads: telling the brand from a name', () => {
  it('finds brand names as words, the first one mentioned wins', () => {
    assert.equal(service.brandInName('SF_Springfit_Search_Delhi'), 'springfit');
    assert.equal(service.brandInName('Serta - Delhi'), 'serta');
    assert.equal(service.brandInName('DURFI | Pune'), 'durfi');
    assert.equal(service.brandInName('Simmons Beautyrest launch'), 'simmons');
    assert.equal(service.brandInName('Amore vs Springfit'), 'amore');
    assert.equal(service.brandInName('Springfield offer'), null);
    assert.equal(service.brandInName(undefined), null);
  });
});
