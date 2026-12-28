/**
 * Stopping the server (a deploy, `pm2 reload`): the real process is started, stopped while it is
 * busy, and started again on the same in-memory database. Live streams must not hold it up,
 * requests in progress must be answered, and nothing queued may be lost or done twice.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHmac } from 'node:crypto';
import http from 'node:http';
import { createServer } from 'node:net';
import { after, afterEach, before, describe, it } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { backgroundWorkDone, inBackground } from '#utils/background-work.js';
import { API, startTestServer } from './helpers.js';

const APP_SECRET = 'test-app-secret';
const NUMBER = '1110001110001';
const BACKEND = fileURLToPath(new URL('..', import.meta.url));
// Well under the 10 s after which the process is forced to exit (with code 1).
const QUICK_MS = 5_000;
// The child process can't use the test's mocks, so it may only call this computer.
const LOCAL_ONLY = `data:text/javascript,${encodeURIComponent(`
  const real = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    const { hostname } = new URL(input.url ?? input);
    if (hostname !== '127.0.0.1') return Promise.reject(new Error('blocked in tests: ' + hostname));
    return real(input, init);
  };`)}`;

let db;
let InboundLead;
let Lead;
let WhatsAppMessage;
let port;
let child;
let agent;

const freePort = () =>
  new Promise((resolve) => {
    const probe = createServer().listen(0, '127.0.0.1', () => {
      const { port: free } = probe.address();
      probe.close(() => resolve(free));
    });
  });

async function startProcess() {
  child = spawn(process.execPath, ['--import', LOCAL_ONLY, 'src/server.js'], {
    cwd: BACKEND,
    env: { ...process.env, PORT: String(port) },
    stdio: 'ignore',
  });
  child.exited = new Promise((resolve) => child.once('exit', (code) => resolve(code)));
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    const up = await fetch(`http://127.0.0.1:${port}/health`).then(
      (res) => res.ok,
      () => false,
    );
    if (up) return;
    await sleep(50);
  }
  throw new Error('The server did not start');
}

/** Sends the stop signal; resolves with the exit code and how long it took. */
async function stopProcess(signal = 'SIGTERM') {
  const from = Date.now();
  child.kill(signal);
  const code = await child.exited;
  return { code, ms: Date.now() - from };
}

const signature = (body) => `sha256=${createHmac('sha256', APP_SECRET).update(body).digest('hex')}`;

const messageBody = (n) =>
  JSON.stringify({
    object: 'whatsapp_business_account',
    entry: [
      {
        id: '9990009990009',
        changes: [
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              metadata: { display_phone_number: '15550000000', phone_number_id: NUMBER },
              contacts: [{ profile: { name: `Customer ${n}` }, wa_id: `9198765${String(43000 + n)}` }],
              messages: [
                {
                  from: `9198765${String(43000 + n)}`,
                  id: `wamid.shutdown.${n}`,
                  timestamp: String(Math.floor(Date.now() / 1000)),
                  type: 'text',
                  text: { body: 'Hi, I want a mattress' },
                },
              ],
            },
          },
        ],
      },
    ],
  });

/** Opens a webhook call over a kept-open connection (as nginx does). `finish()` sends the body's end. */
function openWebhook(n) {
  const body = messageBody(n);
  const half = Math.floor(body.length / 2);
  const req = http.request({
    host: '127.0.0.1',
    port,
    agent,
    method: 'POST',
    path: `${API}/webhooks/whatsapp`,
    headers: {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(body),
      'X-Hub-Signature-256': signature(body),
    },
  });
  const status = new Promise((resolve, reject) => {
    req.once('error', reject);
    req.once('response', (res) => {
      res.resume();
      res.once('end', () => resolve(res.statusCode));
    });
  });
  req.write(body.slice(0, half));
  return {
    status,
    finish() {
      req.end(body.slice(half));
      return status;
    },
  };
}
const sendWebhook = (n) => openWebhook(n).finish();

/** Opens a live stream and resolves once it is ready; `ended` resolves when the server closes it. */
async function openStream(accessToken, path) {
  const res = await fetch(`http://127.0.0.1:${port}${API}${path}`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  assert.equal(res.status, 200);
  const reader = res.body.getReader();
  let text = '';
  while (!text.includes('"ready"')) {
    const { value, done } = await reader.read();
    assert.ok(!done, 'stream ended before it was ready');
    text += Buffer.from(value).toString();
  }
  const ended = (async () => {
    while (!(await reader.read()).done);
    return 'ended';
  })().catch((error) => `broken: ${error.message}`);
  return { ended };
}

before(async () => {
  db = await startTestServer({
    env: {
      META_APP_SECRET: APP_SECRET,
      META_VERIFY_TOKEN: 'meta-verify-token-1234567890',
      WHATSAPP_ACCESS_TOKEN: 'test-token',
      WHATSAPP_VERIFY_TOKEN: 'whatsapp-verify-token-123456',
      WHATSAPP_NUMBER_BRANDS: `${NUMBER}=springfit`,
    },
  });
  ({ InboundLead } = await import('#modules/integration/inbound-lead.model.js'));
  ({ Lead } = await import('#modules/lead/lead.model.js'));
  ({ WhatsAppMessage } = await import('#modules/whatsapp/whatsapp.model.js'));
  port = await freePort();
  agent = new http.Agent({ keepAlive: true, maxSockets: 16 });
});

afterEach(async () => {
  if (child && child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  await child?.exited;
  await Promise.all([InboundLead.deleteMany({}), Lead.deleteMany({}), WhatsAppMessage.deleteMany({})]);
});

after(async () => {
  agent?.destroy();
  await db?.stop();
});

describe('graceful shutdown', () => {
  it('closes live streams cleanly and stops quickly; they open again on the new process', async () => {
    const { accessToken } = await db.signedIn({ role: 'super-admin' });
    const paths = ['/notifications/stream', '/whatsapp/stream', '/distribution/stream', '/ivr/stream'];
    for (const signal of ['SIGTERM', 'SIGINT']) {
      await startProcess();
      const streams = await Promise.all(paths.map((path) => openStream(accessToken, path)));
      const { code, ms } = await stopProcess(signal);
      assert.equal(code, 0, 'a clean exit, not the forced one');
      assert.ok(ms < QUICK_MS, `took ${ms} ms`);
      // Ended, not cut off: the browser reconnects at once instead of counting an error.
      assert.deepEqual(
        await Promise.all(streams.map((stream) => stream.ended)),
        paths.map(() => 'ended'),
      );
    }
    await startProcess();
    await Promise.all(paths.map((path) => openStream(accessToken, path)));
    assert.equal((await stopProcess()).code, 0);
  });

  it('answers a request that is half-way in, and the next process handles what it queued', async () => {
    const { accessToken } = await db.signedIn({ role: 'super-admin' });
    await startProcess();
    await sendWebhook(1); // leaves a kept-open connection behind
    const stream = await openStream(accessToken, '/notifications/stream');
    const webhook = openWebhook(2);
    await sleep(200);

    const stopped = stopProcess();
    await stream.ended; // shutting down now
    await sleep(300);
    assert.equal(child.exitCode, null, 'waits for the request');
    await assert.rejects(fetch(`http://127.0.0.1:${port}/health`), 'takes no new connections');
    assert.equal(await webhook.finish(), 200);

    const { code, ms } = await stopped;
    assert.equal(code, 0);
    assert.ok(ms < QUICK_MS, `took ${ms} ms`);
    assert.equal(await InboundLead.countDocuments({ externalId: 'wamid.shutdown.2' }), 1);

    await startProcess();
    await allDone(2);
    assert.equal(await Lead.countDocuments(), 2);
  });

  it('finishes the message in hand, leaves the rest queued, and never handles one twice', async () => {
    const COUNT = 60;
    const numbers = Array.from({ length: COUNT }, (_, i) => i + 1);
    await startProcess();
    assert.deepEqual(new Set(await Promise.all(numbers.map(sendWebhook))), new Set([200]));
    assert.equal((await stopProcess()).code, 0);

    const left = await InboundLead.countDocuments({ status: 'pending' });
    assert.ok(left > 0, 'stopped while there was work left (otherwise this tests nothing)');
    assert.equal(await InboundLead.countDocuments({ status: 'processing' }), 0, 'none abandoned half-way');
    assert.equal(await WhatsAppMessage.countDocuments(), COUNT - left);

    await startProcess();
    // Meta delivers again whatever it isn't sure about.
    assert.deepEqual(new Set(await Promise.all(numbers.map(sendWebhook))), new Set([200]));
    await allDone(COUNT);
    assert.equal(await InboundLead.countDocuments(), COUNT);
    assert.equal(await InboundLead.countDocuments({ attempts: { $ne: 1 } }), 0, 'each handled once');
    assert.equal(await WhatsAppMessage.countDocuments(), COUNT);
    assert.equal(await Lead.countDocuments(), COUNT);
    assert.equal((await stopProcess()).code, 0);
  });

  it('waits for background work, including work it starts, and ignores its failures', async () => {
    const finished = [];
    const later = async (name, ms) => {
      await sleep(ms);
      finished.push(name);
    };
    inBackground(later('email', 30).then(() => void inBackground(later('follow-on', 30))));
    inBackground(sleep(5).then(() => Promise.reject(new Error('failed')))).catch(() => {});
    await backgroundWorkDone();
    assert.deepEqual(finished, ['email', 'follow-on']);
  });
});

async function allDone(count) {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    if ((await InboundLead.countDocuments({ status: 'done' })) === count) return;
    await sleep(50);
  }
  throw new Error(`Not all processed: ${JSON.stringify(await InboundLead.distinct('status'))}`);
}
