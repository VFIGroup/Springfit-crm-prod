/** Without Bolna's settings, as on the day of the release: nothing AI runs, nobody is called. */
import assert from 'node:assert/strict';
import { after, before, describe, it, mock } from 'node:test';
import request from 'supertest';
import { API, startTestServer } from './helpers.js';

describe('AI calls, not set up', () => {
  let server;
  let boss;
  let fetched;
  before(async () => {
    server = await startTestServer();
    boss = await server.signedIn({ role: 'super-admin' });
    fetched = mock.method(globalThis, 'fetch', async () => {
      throw new Error('nothing may be fetched');
    });
  });
  after(() => server.stop());

  it('shows everything as off, and refuses to switch a brand on', async () => {
    const { data } = (await boss.api.get('/ai-calls/overview').expect(200)).body;
    assert.equal(data.configured, false);
    assert.equal(data.mode, 'off');
    assert.ok(data.brands.every((brand) => brand.incoming === 'off' && !brand.outgoing && !brand.canAnswer));
    for (const change of [{ incoming: 'all' }, { outgoing: true }]) {
      await boss.api
        .patch('/ai-calls/settings')
        .send({ brands: { durfi: change } })
        .expect(400);
    }
  });

  it('refuses Bolna’s webhook, with or without a key', async () => {
    const id = '11111111-1111-4111-8111-111111111111';
    for (const key of ['', 'x'.repeat(40)]) {
      const res = await request(server.app).post(`${API}/webhooks/bolna`).set('x-crm-key', key).send({ id });
      assert.ok(res.status >= 400, String(res.status));
    }
  });

  it('has no worker, no alerts, and never contacts Bolna', async () => {
    const { startAiCallWorker, aiCallRound, callNewEnquiries } =
      await import('#modules/ai-call/ai-call.engine.js');
    const { aiCallProblems } = await import('#modules/ai-call/ai-call.service.js');
    const timers = mock.method(globalThis, 'setInterval');
    startAiCallWorker();
    assert.equal(timers.mock.callCount(), 0);
    assert.equal(await callNewEnquiries(), 0);
    await aiCallRound?.();
    assert.deepEqual(await aiCallProblems(), []);
    assert.equal(fetched.mock.callCount(), 0);
  });
});
