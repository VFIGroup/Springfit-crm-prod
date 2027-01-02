/** Both Bolna agents connected before a phone number is bought: nothing can be switched on. */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { AGENTS, bolnaEnv } from './fake-bolna.js';
import { startTestServer } from './helpers.js';

const { in: incoming, out: outgoing } = AGENTS.durfi;

describe('AI agents without a number', () => {
  let server;
  let boss;
  before(async () => {
    server = await startTestServer({
      env: {
        ...bolnaEnv('live'),
        BOLNA_AGENTS: `durfi=${incoming}||${outgoing.toUpperCase()}`,
        MYOPERATOR_CALL_ACCOUNTS: 'durfi=company-one|key-one-1234|secret-one-1234|ivr-one-1234',
      },
    });
    boss = await server.signedIn({ role: 'super-admin' });
  });
  after(() => server.stop());

  it('knows both agents, and refuses both switches', async () => {
    const { brandForAgent } = await import('#modules/ai-call/bolna.result.js');
    assert.equal(brandForAgent(incoming), 'durfi');
    assert.equal(brandForAgent(outgoing), 'durfi');
    const { data } = (await boss.api.get('/ai-calls/overview').expect(200)).body;
    const durfi = data.brands.find((brand) => brand.key === 'durfi');
    assert.deepEqual(durfi.hasAgents, { incoming: true, outgoing: true });
    assert.equal(durfi.canAnswer || durfi.canCall, false);
    for (const change of [{ incoming: 'backup' }, { outgoing: true }]) {
      const res = await boss.api
        .patch('/ai-calls/settings')
        .send({ brands: { durfi: change } })
        .expect(400);
      assert.equal(res.body.error?.code ?? res.body.code, 'AI_AGENT_MISSING');
    }
  });
});
