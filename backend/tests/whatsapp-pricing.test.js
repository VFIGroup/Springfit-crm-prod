/**
 * What WhatsApp messages cost (whatsapp/pricing): Meta's rate cards by date and country, the
 * business's own rates, unknown rates that must never look free, what delivery reports say, amounts
 * Meta reports itself, and the live test of 27 December 2026 replayed (made-up ids and numbers).
 * Meta is faked; nothing leaves this process.
 */
import assert from 'node:assert/strict';
import { after, afterEach, before, beforeEach, describe, it, mock } from 'node:test';
import { startTestServer } from './helpers.js';

const DURFI = '2220002220002';
const AMORE = '3330003330003';
const DURFI_ACCOUNT = '8880008880008';
const AMORE_ACCOUNT = '8880008880009';

let server;
let config;
let pricing;
let cards;
let admin;
let models;
let resetMetaCosts;
let resetSettingsCache;
let encryptField;
let calls;
let answer; // (accountId, fields) => [status, body]

const realFetch = globalThis.fetch;
async function fakeGraph(input, init = {}) {
  const url = new URL(input);
  if (url.hostname === '127.0.0.1') return realFetch(input, init);
  const account = url.pathname.split('/')[2];
  calls.push({ account, method: init.method ?? 'GET', fields: url.searchParams.get('fields') });
  const [status, body] = answer(account);
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const at = (iso) => new Date(iso);
const TEST_DAY = at('2026-12-27T06:00:00Z');
const india = (category, day = TEST_DAY, settings = null) =>
  pricing.rateAt({ category, market: 'India', at: day }, settings);

before(async () => {
  server = await startTestServer({
    env: {
      META_APP_SECRET: 'test-main-app-secret',
      META_VERIFY_TOKEN: 'meta-verify-token-1234567890',
      WHATSAPP_VERIFY_TOKEN: 'whatsapp-verify-token-123456',
      WHATSAPP_ACCESS_TOKEN: 'main-system-user-token-000000',
      WHATSAPP_NUMBER_BRANDS: `${DURFI}=durfi,${AMORE}=amore`,
      WHATSAPP_BRAND_TOKENS: 'durfi=durfi-portfolio-token-000000,amore=amore-portfolio-token-000000',
      WHATSAPP_BRAND_APP_SECRETS: 'durfi=durfi-app-secret-0000000000,amore=amore-app-secret-0000000000',
      WHATSAPP_SENDING_MODES: 'durfi=independent,amore=independent',
      WHATSAPP_OUTBOUND_NUMBERS: `durfi=${DURFI},amore=${AMORE}`,
      WHATSAPP_MESSAGING_ACCOUNTS: `durfi=${DURFI_ACCOUNT},amore=${AMORE_ACCOUNT}`,
    },
  });
  ({ config } = await import('#config/env.js'));
  pricing = await import('#modules/whatsapp/pricing/pricing.service.js');
  cards = await import('#modules/whatsapp/pricing/rate-cards.js');
  ({ resetMetaCosts } = await import('#modules/whatsapp/pricing/meta-costs.js'));
  ({ resetSettingsCache } = await import('#modules/whatsapp/campaign/campaign.settings.js'));
  ({ encryptField } = await import('#utils/field-encryption.js'));
  models = {
    ...(await import('#modules/whatsapp/whatsapp.model.js')),
    ...(await import('#modules/whatsapp/campaign/campaign.model.js')),
  };
  admin = await server.signedIn({ role: 'admin', name: 'Report Admin' });
  mock.method(globalThis, 'fetch', fakeGraph);
});

beforeEach(async () => {
  calls = [];
  answer = () => [500, { error: { message: 'No answer set', code: 1 } }];
  resetMetaCosts();
  await Promise.all([
    models.WhatsAppMessage.deleteMany({}),
    models.WhatsAppConversation.deleteMany({}),
    models.WhatsAppCampaignSettings.deleteMany({}),
  ]);
  resetSettingsCache();
});
afterEach(() => {
  config.whatsapp.templateRates = '';
  pricing.resetPricing();
});
after(async () => {
  mock.restoreAll();
  await server?.stop();
});

describe('Meta’s rate cards', () => {
  it('have India’s published rates, and the same on 1 January 2027', () => {
    for (const day of ['2026-12-27T06:00:00Z', '2027-01-02T06:00:00Z']) {
      const rates = ['marketing', 'utility', 'authentication', 'authentication_international', 'service'].map(
        (category) => india(category, at(day)).inr,
      );
      assert.deepEqual(rates, [0.8631, 0.115, 0.115, 2.4971, 0.115]);
    }
  });

  it('are complete: every market in every card, every country in a market', () => {
    const [first] = cards.RATE_CARDS;
    const days = cards.RATE_CARDS.map((card) => card.effectiveFrom);
    assert.deepEqual(days, [...days].sort(), 'oldest first');
    assert.ok(cards.RATES_CHECKED_UNTIL > days.at(-1));
    for (const card of cards.RATE_CARDS) {
      assert.deepEqual(Object.keys(card.markets).sort(), Object.keys(first.markets).sort());
      for (const [market, rates] of Object.entries(card.markets)) {
        assert.equal(rates.length, cards.RATE_COLUMNS.length, market);
        // Only authentication-international is missing for some markets.
        rates.forEach((rate, i) => assert.ok(pricing.isRate(rate) || (i === 3 && rate === null), market));
      }
    }
    for (const market of Object.values(cards.MARKET_BY_COUNTRY)) assert.ok(first.markets[market], market);
  });

  it('change at midnight in India; before the first known card there is no rate', () => {
    const uae = (iso) =>
      pricing.rateAt({ category: 'marketing', market: 'United Arab Emirates', at: at(iso) })?.inr ?? null;
    assert.equal(uae('2026-12-31T18:29:59Z'), 4.2114);
    assert.equal(uae('2026-12-31T18:30:00Z'), 5.5279);
    assert.equal(uae('2026-09-30T18:29:59Z'), null);
  });

  it('know the market of a number, also where countries share a code', () => {
    const market = pricing.marketOfPhone;
    assert.equal(market('+919810000010'), 'India');
    assert.equal(market('+971501234567'), 'United Arab Emirates');
    assert.equal(market('+12025550123'), 'North America');
    assert.equal(market('+18762100000'), 'Rest of Latin America', 'Jamaica, also +1');
    assert.equal(market('+35699123456'), 'Other', 'Malta isn’t listed');
    assert.equal(market('nonsense'), null);
    assert.equal(market(null), null);
    // The masked number is enough for India; others are read from the encrypted one.
    assert.equal(pricing.marketOfContact({ phoneMasked: '+91 98XXXXXX10' }), 'India');
    assert.equal(
      pricing.marketOfContact({
        phoneMasked: '+971 50XXXXX67',
        phoneEnc: encryptField('+971501234567'),
      }),
      'United Arab Emirates',
    );
    assert.equal(pricing.marketOfContact({ phoneMasked: '+971 50XXXXX67' }), null);
  });
});

describe('which rate counts', () => {
  const set = (inr, updatedAt) => ({ rates: { MARKETING: { inr, note: 'Agreed', updatedAt } } });

  it('the business’s own first, from when it was set, for India only', () => {
    const settings = set(0.9, at('2026-12-20T00:00:00Z'));
    assert.deepEqual(
      [india('marketing', TEST_DAY, settings).inr, india('marketing', TEST_DAY, settings).source],
      [0.9, 'manual'],
    );
    assert.equal(india('marketing', at('2026-12-19T00:00:00Z'), settings).inr, 0.8631, 'not backwards');
    assert.equal(india('utility', TEST_DAY, settings).inr, 0.115);
    const uae = pricing.rateAt(
      { category: 'marketing', market: 'United Arab Emirates', at: TEST_DAY },
      settings,
    );
    assert.equal(uae.source, 'meta_rate_card');
  });

  it('then the server’s, from its date if it has one; unusable values are left out', () => {
    config.whatsapp.templateRates = 'from=2027-04-01,marketing=0.95,utility=free,service=-1';
    pricing.resetPricing();
    assert.equal(india('marketing').inr, 0.8631);
    assert.equal(india('marketing', at('2027-04-02T00:00:00Z')).source, 'server');
    assert.equal(india('marketing', at('2027-04-02T00:00:00Z')).inr, 0.95);
    assert.equal(india('utility', at('2027-04-02T00:00:00Z')).inr, 0.115);
    for (const bad of ['marketing=', 'marketing=0', 'marketing', 'marketing=101', ',,=']) {
      config.whatsapp.templateRates = bad;
      pricing.resetPricing();
      assert.equal(india('marketing').inr, 0.8631, bad);
    }
  });

  it('says when a rate differs from Meta’s, and when Meta may have changed its card', () => {
    const now = pricing.rateOverview(set(0.7846, at('2026-12-20T00:00:00Z')), { at: TEST_DAY });
    assert.deepEqual(now.rates.MARKETING, { inr: 0.7846, source: 'manual', card: 0.8631, differs: true });
    assert.equal(now.rates.UTILITY.differs, false);
    assert.equal(now.needsCheck, false);
    assert.equal(pricing.rateOverview(null, { at: at('2027-04-01T00:00:00Z') }).needsCheck, true);
  });
});

describe('unknown is not free', () => {
  it('no rate gives null and says why, never 0', () => {
    const estimate = (query) => pricing.estimateMessage({ at: TEST_DAY, ...query });
    assert.equal(estimate({ category: 'SOMETHING_NEW', market: 'India' }).amount, null);
    assert.match(estimate({ category: 'SOMETHING_NEW', market: 'India' }).note, /kind of message/);
    assert.equal(estimate({ category: 'marketing', market: null }).amount, null);
    assert.equal(estimate({ category: 'authentication_international', market: 'Brazil' }).amount, null);
    for (const inr of [0, -1, NaN, Infinity, '0.9', null]) {
      const settings = { rates: { MARKETING: { inr } } };
      assert.equal(india('marketing', TEST_DAY, settings).source, 'meta_rate_card', String(inr));
    }
    pricing.resetPricing({ rateCards: [] });
    assert.equal(estimate({ category: 'marketing', market: 'India' }).amount, null);
  });

  it('one person without a rate leaves the whole estimate open', () => {
    const sum = (counts) => pricing.estimateAudience({ counts, category: 'marketing', at: TEST_DAY });
    assert.equal(sum({ India: 1000 }).estimate, 863.1);
    assert.equal(sum({ India: 10, 'United Arab Emirates': 1 }).estimate, 12.84);
    const open = sum({ India: 1000, [pricing.UNKNOWN_MARKET]: 1 });
    assert.deepEqual([open.estimate, open.unpriced], [null, 1]);
    assert.equal(sum({}).estimate, null);
  });

  it('a delivery report without a usable word is "not reported", and `type` wins over `billable`', () => {
    const { chargeOf } = pricing;
    assert.equal(chargeOf({ type: 'regular' }), 'charged', 'billable is being retired');
    assert.equal(chargeOf({ type: 'free_customer_service' }), 'free');
    assert.equal(chargeOf({ type: 'free_entry_point', billable: true }), 'free');
    assert.equal(chargeOf({ billable: true }), 'charged');
    assert.equal(chargeOf({ billable: false }), 'free');
    assert.equal(chargeOf({ type: 'something_new' }), null);
    assert.equal(chargeOf({}), null);
    assert.equal(chargeOf(null), null);
  });

  it('prices the category Meta charged, and keeps the rate of the day', () => {
    const cost = (more) =>
      pricing.calculatedCost({
        pricing: { type: 'regular', category: 'marketing' },
        category: 'MARKETING',
        market: 'India',
        at: TEST_DAY,
        ...more,
      });
    assert.equal(cost({ rate: 0.7 }), 0.7, 'the rate kept with the message');
    assert.equal(cost({ rate: 0.7, category: 'UTILITY' }), 0.8631, 'charged as marketing');
    assert.equal(cost({ pricing: { type: 'regular', category: 'authentication-international' } }), 2.4971);
    assert.equal(cost({ pricing: { type: 'regular', category: 'brand_new' }, rate: 0.7 }), null);
    assert.equal(cost({ pricing: { type: 'free_entry_point', category: 'marketing' }, rate: 0.7 }), 0);
    assert.equal(cost({ pricing: null }), null);
    assert.equal(cost({ market: null }), null);
  });
});

describe('the live test of 27 December 2026', () => {
  // As stored by the CRM that day, before prices were kept: utility estimated ₹0, marketing ₹0.7846.
  const REGULAR = (category) => ({ billable: true, category, model: 'PMP', type: 'regular' });
  async function seed() {
    const chat = await models.WhatsAppConversation.create({
      phoneNumberId: DURFI,
      brand: 'durfi',
      phoneEnc: encryptField('+919810000010'),
      phoneHash: 'hash-live-test',
    });
    const template = (name, category, estimate, sentAt) => ({
      conversation: chat._id,
      direction: 'out',
      type: 'template',
      status: 'read',
      at: at(sentAt),
      template: { name, language: 'en', category, origin: 'chat', estimate },
      pricing: REGULAR(category.toLowerCase()),
    });
    await models.WhatsAppMessage.collection.insertMany([
      template('order_created', 'UTILITY', 0, '2026-12-27T05:33:43Z'),
      template('product_query', 'MARKETING', 0.7846, '2026-12-27T05:49:09Z'),
      {
        conversation: chat._id,
        direction: 'out',
        type: 'interactive',
        status: 'read',
        at: at('2026-12-27T05:43:10Z'),
        pricing: { billable: false, category: 'service', model: 'PMP', type: 'free_customer_service' },
      },
    ]);
  }
  const META_ANSWER = {
    currency: 'INR',
    pricing_analytics: {
      data: [
        {
          data_points: [
            { pricing_type: 'REGULAR', pricing_category: 'UTILITY', volume: 1, cost: 0.115 },
            { pricing_type: 'REGULAR', pricing_category: 'MARKETING', volume: 1, cost: 0.8631 },
            { pricing_type: 'FREE_CUSTOMER_SERVICE', pricing_category: 'SERVICE', volume: 1, cost: 0 },
          ],
        },
      ],
    },
    id: DURFI_ACCOUNT,
  };
  const period = 'brand=durfi&from=2026-12-27&to=2026-12-27';

  it('a utility template is no longer free in the open window (P29-1), marketing is ₹0.8631 (P29-2)', () => {
    const estimate = (category) => pricing.estimateMessage({ category, market: 'India', at: TEST_DAY });
    assert.equal(estimate('UTILITY').amount, 0.115);
    assert.equal(estimate('MARKETING').amount, 0.8631);
  });

  it('the calculated cost equals what Meta reported, and the stored records stay as they were', async () => {
    await seed();
    const before = await models.WhatsAppMessage.find({}).sort({ _id: 1 }).lean();
    answer = () => [200, META_ANSWER];
    const report = (await admin.api.get(`/whatsapp/templates/analytics?${period}`).expect(200)).body.data;
    const meta = (await admin.api.get(`/whatsapp/templates/analytics/meta-costs?${period}`).expect(200)).body
      .data;
    const calculated = Object.fromEntries(report.templates.map((item) => [item.name, item.recorded]));
    assert.deepEqual(calculated, { order_created: 0.12, product_query: 0.86 });
    assert.equal(report.costs.recorded, 0.98);
    assert.equal(meta.total, 0.9781);
    assert.equal(report.costs.recorded, Math.round(meta.total * 100) / 100);
    assert.equal(report.costs.estimated, 0.78, 'what was estimated then, not corrected afterwards');
    assert.deepEqual([report.costs.recordedUnknown, report.costs.unreported], [0, 0]);
    // A new rate changes nothing about the past either.
    await models.WhatsAppCampaignSettings.updateOne(
      { key: 'default' },
      { $set: { 'rates.MARKETING': { inr: 50, updatedAt: at('2026-12-27T12:00:00Z') } } },
      { upsert: true },
    );
    resetSettingsCache();
    const later = (await admin.api.get(`/whatsapp/templates/analytics?${period}`).expect(200)).body.data;
    assert.equal(later.costs.recorded, 0.98);
    assert.deepEqual(await models.WhatsAppMessage.find({}).sort({ _id: 1 }).lean(), before);
  });

  it('Meta’s own amounts: per category, read only, asked once, from the brand’s own account', async () => {
    answer = () => [200, META_ANSWER];
    const get = async () =>
      (await admin.api.get(`/whatsapp/templates/analytics/meta-costs?${period}`).expect(200)).body.data;
    const meta = await get();
    await get();
    assert.equal(calls.length, 1, 'kept for a few minutes');
    assert.equal(calls[0].method, 'GET');
    assert.equal(calls[0].account, DURFI_ACCOUNT);
    const [start, end] = /start\((\d+)\)\.end\((\d+)\)/.exec(calls[0].fields).slice(1).map(Number);
    assert.equal(new Date(start * 1000).toISOString(), '2026-12-26T18:30:00.000Z', 'midnight in India');
    assert.ok(end > start && end * 1000 <= Date.now());
    assert.equal(meta.kind, 'meta_reported');
    assert.deepEqual(
      meta.brands[0].categories.map((row) => [row.category, row.messages, row.charged, row.cost]),
      [
        ['utility', 1, 1, 0.115],
        ['marketing', 1, 1, 0.8631],
        ['service', 1, 0, 0],
      ],
    );
  });

  it('an amount Meta doesn’t give is missing, not ₹0', async () => {
    const get = async (query) => {
      resetMetaCosts();
      return (await admin.api.get(`/whatsapp/templates/analytics/meta-costs?${query}`).expect(200)).body.data;
    };
    const cases = {
      not_reported: [
        [200, { currency: 'INR', id: DURFI_ACCOUNT }],
        [
          200,
          {
            currency: 'INR',
            pricing_analytics: {
              data: [{ data_points: [{ pricing_category: 'UTILITY', pricing_type: 'REGULAR', volume: 3 }] }],
            },
          },
        ],
      ],
      currency: [[200, { ...META_ANSWER, currency: 'USD' }]],
      failed: [[400, { error: { message: 'Unsupported', code: 100 } }]],
    };
    for (const [reason, answers] of Object.entries(cases)) {
      for (const each of answers) {
        answer = () => each;
        const { total, brands } = await get(period);
        assert.deepEqual(
          [total, brands[0].available, brands[0].total, brands[0].reason],
          [null, false, null, reason],
        );
      }
    }
    // All brands: one that can't be read leaves the sum open.
    answer = (account) =>
      account === DURFI_ACCOUNT ? [200, META_ANSWER] : [400, { error: { message: 'x', code: 100 } }];
    const all = await get('from=2026-12-27&to=2026-12-27');
    assert.equal(all.total, null);
    assert.equal(all.brands.find((item) => item.brand === 'durfi').total, 0.9781);
    // Nothing sent at all really is ₹0.
    answer = () => [200, { currency: 'INR', pricing_analytics: { data: [] } }];
    assert.equal((await get(period)).total, 0);
  });
});
