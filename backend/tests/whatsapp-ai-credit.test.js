/**
 * AI usage and credit (WhatsApp → AI assistant → Usage and credit): the estimated balance from
 * recorded credit and tracked cost, the low-credit emails to Developers and Super Admins, the
 * provider's own "no credit" error, and the usage report. Anthropic and email are faked; data is made up.
 */
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it, mock } from 'node:test';
import { startTestServer, waitFor } from './helpers.js';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

let server;
let credit;
let providers;
let WhatsAppAiRun;
let WhatsAppAiCredit;
let WhatsAppAiSettings;
let ai;
let developer;
let superAdmin;
let sales;

const noCreditAnswer = {
  type: 'error',
  error: {
    type: 'invalid_request_error',
    message: 'Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing.',
  },
};
let anthropicCalls;
const fake = async (input) => {
  const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
  if (url.hostname === 'api.anthropic.com') {
    anthropicCalls += 1;
    return new Response(JSON.stringify(noCreditAnswer), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }
  throw new Error(`Unexpected fetch in test: ${url.origin}`);
};

/** A run that cost `costUsd`, made `ago` milliseconds ago. */
const run = ({
  costUsd = 0,
  ago = 0,
  kind = 'auto',
  brand = 'springfit',
  model = 'claude-haiku-5-5',
  by = null,
  usage = {},
  extra = {},
} = {}) =>
  WhatsAppAiRun.create({
    kind,
    brand,
    model,
    provider: model.startsWith('claude') ? 'anthropic' : 'openai',
    costUsd,
    by,
    replied: true,
    usage: { input: 1000, cachedInput: 3000, cacheWrite: 0, output: 200, calls: 1, ...usage },
    createdAt: new Date(Date.now() - ago),
    ...extra,
  });

const notices = (pattern = /credit/i) =>
  server.outbox.filter((mail) => mail.type === 'notice' && pattern.test(mail.heading));
const recipientsOf = (mails) => mails.map((mail) => mail.to).sort();

before(async () => {
  server = await startTestServer({
    env: { ANTHROPIC_API_KEY: 'sk-ant-test-key-0000000000000000' },
  });
  ({ WhatsAppAiRun, WhatsAppAiCredit, WhatsAppAiSettings } =
    await import('#modules/whatsapp/ai/ai.model.js'));
  credit = await import('#modules/whatsapp/ai/ai.credit.js');
  providers = await import('#modules/whatsapp/ai/ai.providers.js');
  ai = await import('#modules/whatsapp/ai/ai.service.js');
  // A check only runs when a test asks for it.
  credit.creditTiming.checkDelayMs = 10 * 60 * 1000;
  mock.method(globalThis, 'fetch', fake);
  developer = await server.signedIn({ role: 'developer', name: 'Dev One' });
  superAdmin = await server.signedIn({ role: 'super-admin', name: 'Boss One' });
  sales = await server.signedIn({ role: 'sales-exec', name: 'Sales One' });
});

beforeEach(async () => {
  anthropicCalls = 0;
  server.outbox.length = 0;
  providers.resetAiClients();
  ai.resetAiCache();
  await Promise.all([
    WhatsAppAiRun.deleteMany({}),
    WhatsAppAiCredit.deleteMany({}),
    WhatsAppAiSettings.deleteMany({}),
  ]);
});

after(async () => {
  credit?.stopCreditChecks();
  ai?.stopWhatsAppAi();
  await server?.stop();
});

const addCredit = (body) => developer.api.post('/whatsapp/ai/credit', { provider: 'anthropic', ...body });
const overview = async () => (await developer.api.get('/whatsapp/ai/credit').expect(200)).body.data;
const anthropic = async () =>
  (await overview()).providers.find((provider) => provider.provider === 'anthropic');

describe('AI credit: the estimated balance', () => {
  it('is only for Developers', async () => {
    for (const person of [superAdmin, sales]) {
      await person.api.get('/whatsapp/ai/credit').expect(403);
      await person.api.get('/whatsapp/ai/usage').expect(403);
      await person.api
        .post('/whatsapp/ai/credit', { provider: 'anthropic', type: 'topup', amountUsd: 5 })
        .expect(403);
    }
    await developer.api.get('/whatsapp/ai/credit').expect(200);
  });

  it('shows nothing to compare until credit is recorded', async () => {
    await run({ costUsd: 1 });
    const state = await anthropic();
    assert.equal(state.configured, false);
    assert.equal(state.level, 'unset');
  });

  it('is the credit added minus what the AI has cost, with the pace and days left', async () => {
    await addCredit({ type: 'topup', amountUsd: 10 }).then((res) => assert.equal(res.status, 201));
    await run({ costUsd: 1.5, ago: 2 * HOUR });
    await run({ costUsd: 0.5, ago: 1 * HOUR });
    const state = await anthropic();
    assert.equal(state.configured, true);
    assert.equal(state.addedUsd, 10);
    assert.equal(state.spentUsd, 2);
    assert.equal(state.balanceUsd, 8);
    assert.equal(state.balanceInr, 680);
    assert.equal(state.level, 'ok');
    // Tracked for about a day so far: $2 a day, so about 4 days left.
    assert.equal(state.daysLeft, 4);
  });

  it('starts again from the console figure when synced, then counts what came after', async () => {
    await addCredit({ type: 'topup', amountUsd: 10, at: new Date(Date.now() - 5 * DAY).toISOString() });
    await run({ costUsd: 3, ago: 4 * DAY });
    await run({ costUsd: 2, ago: 2 * DAY }); // before the sync: already inside the console figure
    await addCredit({ type: 'sync', amountUsd: 4.2, at: new Date(Date.now() - DAY).toISOString() });
    await run({ costUsd: 0.7, ago: 6 * HOUR }); // after the sync
    await addCredit({ type: 'topup', amountUsd: 5, at: new Date(Date.now() - HOUR).toISOString() });

    const state = await anthropic();
    assert.equal(state.baseUsd, 4.2);
    assert.equal(state.addedUsd, 5);
    assert.equal(state.spentUsd, 0.7);
    assert.equal(state.balanceUsd, 8.5);
  });

  it('can have a mistaken entry removed', async () => {
    await addCredit({ type: 'topup', amountUsd: 10 });
    const bad = (await addCredit({ type: 'topup', amountUsd: 500 })).body.data.history[0];
    assert.equal((await anthropic()).balanceUsd, 510);
    const res = await developer.api.delete(`/whatsapp/ai/credit/${bad.id}`);
    assert.equal(res.status, 200);
    assert.equal((await anthropic()).balanceUsd, 10);
    await developer.api.delete(`/whatsapp/ai/credit/${bad.id}`).expect(404);
  });

  it('checks what is entered', async () => {
    const check = async (body, field) => {
      const res = await addCredit(body);
      assert.equal(res.status, 400, JSON.stringify(body));
      if (field) assert.ok(res.body.details.some((detail) => detail.field === field));
    };
    await check({ type: 'topup', amountUsd: 0 }, 'amountUsd');
    await check({ type: 'topup', amountUsd: -5 }, 'amountUsd');
    await check({ type: 'topup', amountUsd: 'lots' }, 'amountUsd');
    await check({ type: 'topup', amountUsd: 5, at: new Date(Date.now() + 5 * DAY).toISOString() });
    await check({ type: 'loan', amountUsd: 5 }, 'type');
    assert.equal((await addCredit({ provider: 'someone', type: 'topup', amountUsd: 5 })).status, 400);
    // A sync can be $0: the console says it is empty.
    assert.equal((await addCredit({ type: 'sync', amountUsd: 0 })).status, 201);
  });

  it('sets the level from the warning amount: low, a third of it, then empty', () => {
    const { levelFor } = credit;
    assert.equal(levelFor(3.01, 3), 'ok');
    assert.equal(levelFor(3, 3), 'low');
    assert.equal(levelFor(1.01, 3), 'low');
    assert.equal(levelFor(1, 3), 'critical');
    assert.equal(levelFor(0.01, 3), 'critical');
    assert.equal(levelFor(0, 3), 'empty');
    assert.equal(levelFor(-2, 3), 'empty');
  });

  it('keeps the warning amount to at least 50 cents', async () => {
    await developer.api.patch('/whatsapp/ai/settings', { lowBalanceUsd: 0.1 }).expect(400);
    await developer.api.patch('/whatsapp/ai/settings', { lowBalanceUsd: 5 }).expect(200);
    assert.equal((await overview()).lowBalanceUsd, 5);
  });
});

describe('AI credit: low-credit emails', () => {
  it('emails Developers and Super Admins (nobody else) once per level as credit falls', async () => {
    await addCredit({ type: 'topup', amountUsd: 10 });
    await credit.checkCredit();
    assert.equal(notices().length, 0, 'plenty left: nothing to say');

    await run({ costUsd: 7.5 }); // $2.50 left: low (3)
    await credit.checkCredit();
    const low = notices();
    assert.equal(low.length, 2);
    assert.deepEqual(recipientsOf(low), [developer.user.email, superAdmin.user.email].sort());
    assert.match(low[0].heading, /Anthropic \(Claude\) credit is running low/);
    assert.match(low[0].lines.join(' '), /Estimated credit left: \$2\.50 \(about ₹213\)/);
    assert.match(low[0].lines.join(' '), /platform\.claude\.com\/settings\/billing/);
    assert.match(low[0].link, /\/whatsapp\/ai\?tab=usage$/);
    assert.ok(!notices().some((mail) => mail.to === sales.user.email));

    await credit.checkCredit();
    assert.equal(notices().length, 2, 'the same level is not emailed again');

    await run({ costUsd: 1.7 }); // $0.80 left: critical (1)
    await credit.checkCredit();
    assert.equal(notices(/almost gone/).length, 2);

    await run({ costUsd: 1 }); // out
    await credit.checkCredit();
    const empty = notices(/has run out/);
    assert.equal(empty.length, 2);
    assert.match(empty[0].lines.join(' '), /can't reply to customers until credit is added/);
    assert.equal(notices().length, 6);
  });

  it('says nothing for a provider with no credit recorded', async () => {
    await run({ costUsd: 50 });
    await credit.checkCredit();
    assert.equal(notices().length, 0);
  });

  it('skips people who are deactivated or whose address cannot receive email', async () => {
    const gone = await server.createUser({ role: 'developer', isActive: false });
    const placeholder = await server.createUser({ role: 'developer', email: 'dev@company.test' });
    await addCredit({ type: 'topup', amountUsd: 2 });
    await credit.checkCredit();
    const to = recipientsOf(notices());
    assert.ok(!to.includes(gone.email));
    assert.ok(!to.includes(placeholder.email));
    assert.ok(to.includes(developer.user.email));
  });

  it('reminds every 24 hours while the AI is on and credit is still short, and not when it is off', async () => {
    await addCredit({ type: 'topup', amountUsd: 2 }); // already low
    const start = Date.now();
    await credit.checkCredit({ now: start });
    assert.equal(notices().length, 2);

    // The AI is off for every brand: no daily reminders.
    await credit.checkCredit({ now: start + 25 * HOUR });
    assert.equal(notices().length, 2);

    // Switch a brand on: the reminder is due.
    await developer.api
      .patch('/whatsapp/ai/settings', { brands: [{ brand: 'springfit', mode: 'suggest' }] })
      .expect(200);
    await credit.checkCredit({ now: start + 25 * HOUR });
    assert.equal(notices().length, 4);
    await credit.checkCredit({ now: start + 26 * HOUR });
    assert.equal(notices().length, 4, 'not again within the day');
    await credit.checkCredit({ now: start + 50 * HOUR });
    assert.equal(notices().length, 6);
  });

  it('stops after a top-up, and warns again at the next dip', async () => {
    await addCredit({ type: 'topup', amountUsd: 2 });
    await credit.checkCredit();
    assert.equal(notices().length, 2);

    await addCredit({ type: 'topup', amountUsd: 20 }); // back to plenty
    assert.equal(notices().length, 2, 'a top-up sends nothing');

    await run({ costUsd: 20 }); // $2 left again
    await credit.checkCredit();
    assert.equal(notices().length, 4, 'a new episode is emailed afresh');
  });

  it('does not repeat itself after a top-up that is still low, but warns if it gets worse', async () => {
    await addCredit({ type: 'topup', amountUsd: 0.5 }); // $0.50: critical (1)
    await credit.checkCredit();
    assert.equal(notices(/almost gone/).length, 2);

    await addCredit({ type: 'topup', amountUsd: 2 }); // $2.50: low, better than before
    assert.equal(notices().length, 2);

    await run({ costUsd: 2.4 }); // $0.10: critical again
    await credit.checkCredit();
    assert.equal(notices(/almost gone/).length, 4, 'worse than the level it recovered to');
  });

  it('uses the warning amount that was set', async () => {
    await developer.api.patch('/whatsapp/ai/settings', { lowBalanceUsd: 20 }).expect(200);
    await addCredit({ type: 'topup', amountUsd: 15 });
    await credit.checkCredit();
    assert.equal(notices(/running low/).length, 2);
  });

  it('never sends twice when two checks run at once', async () => {
    await addCredit({ type: 'topup', amountUsd: 2 });
    await Promise.all([credit.checkCredit(), credit.checkCredit(), credit.checkCredit()]);
    assert.equal(notices().length, 2);
  });

  it('recognises the provider saying there is no credit, and emails at once, at most every 12 hours', async () => {
    // No credit recorded at all: the provider's own word is enough.
    const res = await developer.api.post('/whatsapp/ai/test', {
      brand: 'springfit',
      model: 'claude-haiku-5-5',
      messages: [{ from: 'customer', text: 'Hi' }],
    });
    assert.equal(res.status, 409);
    assert.equal(res.body.code, 'AI_NO_CREDIT');
    assert.match(res.body.message, /credit has run out/);
    assert.equal(anthropicCalls, 1, 'a 400 is not retried');

    await waitFor(() => notices(/has run out/).length === 2);
    assert.match(notices(/has run out/)[0].lines.join(' '), /reported that the account has no credit left/);

    await developer.api.post('/whatsapp/ai/test', {
      brand: 'springfit',
      model: 'claude-haiku-5-5',
      messages: [{ from: 'customer', text: 'Hi again' }],
    });
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.equal(notices(/has run out/).length, 2, 'not again within 12 hours');

    // The failed run is recorded, with no cost.
    const failed = await WhatsAppAiRun.find({ error: { $ne: null } }).lean();
    assert.equal(failed.length, 2);
    assert.equal(failed[0].costUsd, 0);
  });
});

describe('AI usage report', () => {
  it('adds up tokens and cost per day, purpose, brand, model and person', async () => {
    await run({ costUsd: 0.01, ago: 0, kind: 'auto' });
    await run({ costUsd: 0.02, ago: 0, kind: 'auto', brand: 'durfi' });
    await run({ costUsd: 0.04, ago: 0, kind: 'suggest', by: developer.user._id });
    await run({ costUsd: 0.5, ago: 3 * DAY, kind: 'test', by: developer.user._id, model: 'claude-opus-5-5' });
    await run({ costUsd: 9, ago: 40 * DAY }); // outside a 30-day period

    const res = await developer.api.get('/whatsapp/ai/usage?days=30').expect(200);
    const report = res.body.data;
    assert.equal(report.days, 30);
    assert.equal(report.byDay.length, 30);
    // Today and the 3 days before it, and the other 25 days are empty but present.
    assert.equal(report.totals.today.costUsd, 0.07);
    assert.equal(report.totals.today.costInr, 5.95);
    assert.equal(report.totals.today.runs, 3);
    assert.equal(report.totals.week.costUsd, 0.57);
    assert.equal(report.totals.period.costUsd, 0.57);
    assert.equal(report.totals.period.runs, 4);
    assert.equal(report.totals.period.tokensIn, 4 * 4000);
    assert.equal(report.totals.period.tokensOut, 4 * 200);
    assert.equal(report.totals.period.cachedShare, 0.75);
    assert.equal(report.byDay.filter((day) => day.runs === 0).length, 28);
    assert.equal(report.byDay.at(-1).costUsd, 0.07);
    assert.equal(report.byDay.at(-1).tokens, 3 * 4200);

    const purpose = Object.fromEntries(report.byPurpose.map((row) => [row.key, row]));
    assert.equal(purpose.auto.runs, 2);
    assert.equal(purpose.suggest.label, 'Suggested replies (staff)');
    assert.equal(purpose.test.costUsd, 0.5);
    assert.deepEqual(
      report.byBrand.map((row) => row.label),
      ['Springfit', 'Durfi'],
    );
    assert.deepEqual(
      report.byModel.map((row) => row.label),
      ['Claude Opus 5.5', 'Claude Haiku 5.5'],
    );
    const people = Object.fromEntries(report.byPerson.map((row) => [row.label, row.runs]));
    assert.deepEqual(people, { 'Dev One': 2, 'Automatic (no person)': 2 });
    // Sorted by cost, biggest first.
    assert.equal(report.byPerson[0].label, 'Dev One');
  });

  it('shows the last 30 runs with the person and result, and no message text or phone numbers', async () => {
    await run({ costUsd: 0.01, ago: 2 * HOUR, by: developer.user._id, kind: 'suggest' });
    await run({
      costUsd: 0,
      ago: HOUR,
      extra: { replied: false, error: 'Anthropic refused the API key (check ANTHROPIC_API_KEY).' },
    });
    const { recent } = (await developer.api.get('/whatsapp/ai/usage').expect(200)).body.data;
    assert.equal(recent.length, 2);
    assert.equal(recent[0].error, 'Anthropic refused the API key (check ANTHROPIC_API_KEY).');
    assert.equal(recent[0].by, null);
    assert.equal(recent[1].by, 'Dev One');
    assert.equal(recent[1].purpose, 'Suggested replies (staff)');
    assert.equal(recent[1].tokensIn, 4000);
    assert.deepEqual(
      Object.keys(recent[1]).sort(),
      [
        'at',
        'brand',
        'by',
        'costInr',
        'costUsd',
        'error',
        'handedOver',
        'id',
        'kind',
        'model',
        'purpose',
        'replied',
        'seconds',
        'tokensIn',
        'tokensOut',
      ].sort(),
    );
  });

  it('answers for an empty history, and limits the period', async () => {
    const report = (await developer.api.get('/whatsapp/ai/usage?days=7').expect(200)).body.data;
    assert.equal(report.byDay.length, 7);
    assert.equal(report.totals.period.runs, 0);
    assert.deepEqual(report.byModel, []);
    await developer.api.get('/whatsapp/ai/usage?days=500').expect(400);
  });
});
