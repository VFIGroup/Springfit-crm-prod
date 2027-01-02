/**
 * MyOperator (IVR) calls: Webhooks v2 "call.summary" events posted to /webhooks/myoperator.
 */
import assert from 'node:assert/strict';
import { after, afterEach, before, beforeEach, describe, it, mock } from 'node:test';
import request from 'supertest';
import { API, startTestServer } from './helpers.js';

const URL_ = `${API}/webhooks/myoperator`;
const AMORE_KEY = 'a'.repeat(40);
const SERTA_KEY = 'b'.repeat(40);
// Amore has two MyOperator accounts: the recording is in the second one.
const OTHER_ACCOUNT_TOKEN = 'o'.repeat(32);
const AMORE_TOKEN = 't'.repeat(32);
const RECORDING = '7b8aff8e25f29185454c0692961dab47-v2.mp3';
const AUDIO_URL = 'https://recordings.example/amore/7b8aff8e.mp3';
const AUDIO = Buffer.from('ID3-fake-mp3-bytes');

let server;
let Lead;
let LeadActivity;
let InboundLead;
let IvrCall;
let processInboundLeadsSoon;
let counter = 0;

function summary({
  status = 'bridged',
  direction = 'incoming',
  category = 'incoming',
  number = '9876543210',
  eventType = 'call.summary',
  id,
  recording,
} = {}) {
  const callId = id ?? `15.17761444${counter++}.2922`;
  return {
    company_id: '6836cad944e39380',
    event_id: `event-${callId}`,
    event_type: eventType,
    event_sequence: 1,
    timestamp: '2026-12-09T05:29:28.838Z',
    channel: 'call',
    direction,
    session_id: callId,
    system_identifier: '',
    customer_identifier: number,
    payload: {
      id: callId,
      direction,
      customer_number: number,
      status,
      started_at: '2026-12-09T05:28:04+00:00',
      ended_at: '2026-12-09T05:29:26+00:00',
      category,
      location: 'KA, IN',
      duration: 82,
      ...(recording && { recording_filename: recording }),
      legs: [
        {
          leg_index: 1,
          agent: null,
          result: 'connected',
          type: 'customer',
          department: { id: 'd1', name: 'Sales' },
        },
        {
          leg_index: 2,
          agent: { name: 'Agent One' },
          dial_status: 'BUSY',
          result: 'not_answered',
          type: 'agent',
          department: { id: 'd1', name: 'Sales' },
        },
        ...(status === 'bridged'
          ? [
              {
                leg_index: 3,
                agent: { name: 'Rekha' },
                dial_status: 'ANSWER',
                result: 'answered',
                type: 'agent',
                department: { id: 'd1', name: 'Sales' },
              },
            ]
          : []),
      ],
      comments: [{ content: 'Wants a queen size' }],
    },
  };
}

const send = (body, key = AMORE_KEY) => request(server.app).post(URL_).set('x-crm-key', key).send(body);

// Generous: the whole suite may be running on a busy machine.
const WAIT_MS = 15_000;

/** Nothing queued is due or being worked on, so everything about each call is written. */
const queueIdle = async () =>
  !(await InboundLead.exists({
    $or: [{ status: 'processing' }, { status: 'pending', nextAttemptAt: { $lte: new Date() } }],
  }));

async function waitForLeads(count = 1) {
  const deadline = Date.now() + WAIT_MS;
  while (Date.now() < deadline) {
    processInboundLeadsSoon();
    const leads = await Lead.find({}).lean();
    // The lead is there before its call result is: wait for the whole notification.
    if (leads.length >= count && (await queueIdle())) return Lead.find({}).lean();
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  throw new Error('leads not created');
}

async function waitForCalls(leadId, count) {
  const deadline = Date.now() + WAIT_MS;
  while (Date.now() < deadline) {
    processInboundLeadsSoon();
    const calls = await IvrCall.find({ lead: leadId }).sort({ startedAt: 1, _id: 1 }).lean();
    if (calls.length >= count && (await queueIdle())) return calls;
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  throw new Error('calls not stored');
}

describe('MyOperator calls', () => {
  before(async () => {
    server = await startTestServer({
      env: {
        MYOPERATOR_WEBHOOK_KEYS: `amore=${AMORE_KEY}, serta=${SERTA_KEY}`,
        MYOPERATOR_API_TOKENS: `amore=${OTHER_ACCOUNT_TOKEN}, amore=${AMORE_TOKEN}`,
      },
    });
    ({ Lead } = await import('#modules/lead/lead.model.js'));
    ({ LeadActivity } = await import('#modules/lead/lead-activity.model.js'));
    ({ InboundLead } = await import('#modules/integration/inbound-lead.model.js'));
    ({ IvrCall } = await import('#modules/ivr/ivr-call.model.js'));
    ({ processInboundLeadsSoon } = await import('#modules/integration/inbound-lead.worker.js'));
  });
  after(() => server.stop());
  beforeEach(async () => {
    // A notification of the test before, still being worked on, would land in this one.
    for (let tries = 0; tries < 500 && !(await queueIdle()); tries += 1) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    await Promise.all([
      Lead.deleteMany({}),
      InboundLead.deleteMany({}),
      LeadActivity.deleteMany({}),
      IvrCall.deleteMany({}),
    ]);
  });

  it('turns an incoming call into a lead for the account’s brand', async () => {
    await send(summary()).expect(200);
    const [lead] = await waitForLeads();
    assert.equal(lead.brand, 'amore');
    assert.equal(lead.source, 'ivr');
    assert.equal(lead.name, 'Phone caller');
    assert.equal(lead.campaign.formName, 'Phone call');
    assert.equal(lead.campaign.name, 'Sales');
    assert.equal(new Date(lead.receivedAt).toISOString(), '2026-12-09T05:28:04.000Z');
    const answers = Object.fromEntries(lead.formAnswers.map((a) => [a.question, a.answer]));
    assert.equal(answers.Call, 'Answered');
    assert.equal(answers['Answered by'], 'Rekha');
    assert.equal(answers['Talk time'], '1 min 22 s');
    assert.equal(answers['Call note'], 'Wants a queen size');
    assert.ok(!lead.formAnswers.some((a) => a.answer.includes('9876543210')));
  });

  it('records missed calls, and uses the key to pick the brand', async () => {
    await send(summary({ status: 'missed' }), SERTA_KEY).expect(200);
    const [lead] = await waitForLeads();
    assert.equal(lead.brand, 'serta');
    assert.equal(lead.campaign.formName, 'Missed call');
    assert.ok(!lead.formAnswers.some((a) => a.question === 'Answered by'));
  });

  it('merges a second call from the same number, and stores a redelivered event once', async () => {
    const first = summary();
    await send(first).expect(200);
    await send(first).expect(200); // MyOperator retry
    await waitForLeads();
    await send(summary({ status: 'missed' })).expect(200);
    const deadline = Date.now() + WAIT_MS;
    let lead;
    while (Date.now() < deadline) {
      processInboundLeadsSoon();
      lead = await Lead.findOne({}).lean();
      if (lead.enquiryCount === 2 && (await queueIdle())) break;
      await new Promise((resolve) => setTimeout(resolve, 30));
    }
    assert.equal(await Lead.countDocuments({}), 1);
    assert.equal(lead.enquiryCount, 2);
    assert.equal(await InboundLead.countDocuments({}), 2);
  });

  it('makes no lead from outgoing calls, campaigns or other events', async () => {
    for (const body of [
      summary({ direction: 'outgoing', category: 'oneway' }),
      summary({ category: 'obd' }),
      summary({ eventType: 'call.end' }),
      summary({ eventType: 'call.initiated' }),
    ]) {
      const res = await send(body).expect(200);
      assert.ok(res.body.ignored);
    }
    assert.equal(await InboundLead.countDocuments({}), 0);
  });

  it('keeps nothing of outgoing calls while calling from the CRM is not set up', async () => {
    await send(summary({ number: '9876500001' })).expect(200);
    const [lead] = await waitForLeads();
    const { OutboundCall } = await import('#modules/ivr/outbound-call.model.js');
    const res = await send(
      summary({ number: '9876500001', direction: 'outgoing', category: 'outgoing' }),
    ).expect(200);
    assert.equal(res.body.ignored, 'direction outgoing');
    assert.equal(await OutboundCall.countDocuments({}), 0);

    const { api } = await server.signedIn({ role: 'super-admin' });
    assert.deepEqual((await api.get('/leads/calling').expect(200)).body.data, {
      brands: [],
      linked: false,
      callable: [],
    });
    const call = await api.post(`/leads/${lead._id}/call`).expect(409);
    assert.equal(call.body.error?.code ?? call.body.code, 'CALLING_NOT_SET_UP');
    assert.equal(await OutboundCall.countDocuments({}), 0);
  });

  it('puts calls on the IVR desk (not the Leads tab), filterable by call result and department', async () => {
    await send(summary({ number: '9876500001' })).expect(200);
    await send(summary({ number: '9876500002', status: 'missed' })).expect(200);
    await waitForLeads(2);
    const { api } = await server.signedIn({ role: 'super-admin' });
    assert.equal((await api.get('/leads?view=all')).body.data.pagination.total, 0);

    const list = async (query) => (await api.get(`/ivr/leads?${query}`)).body.data.leads.length;
    assert.equal(await list('call=missed'), 1);
    assert.equal(await list('call=answered'), 1);
    assert.equal(await list('department=Sales'), 2);
    assert.equal(await list('department=Nope'), 0);
    assert.equal((await api.get('/ivr/leads?call=bogus')).status, 400);
    const config = (await api.get('/leads/config')).body.data;
    assert.deepEqual(config.ivr.departments, ['Sales']);
    assert.equal(config.ivr.callResults[0].key, 'missed');
  });

  it('stores each call with the agents the IVR rang', async () => {
    const first = summary();
    await send(first).expect(200);
    await send(first).expect(200); // MyOperator retry: still one call
    const [lead] = await waitForLeads();
    const calls = await waitForCalls(lead._id, 1);
    assert.equal(calls[0].status, 'answered');
    assert.equal(calls[0].answeredBy, 'Rekha');
    assert.equal(calls[0].duration, 82);
    assert.equal(calls[0].department, 'Sales');
    assert.equal(new Date(calls[0].endedAt).toISOString(), '2026-12-09T05:29:26.000Z');
    assert.deepEqual(
      calls[0].agentsTried.map(({ name, result }) => ({ name, result })),
      [
        { name: 'Agent One', result: 'not_answered' },
        { name: 'Rekha', result: 'answered' },
      ],
    );

    await send(summary({ status: 'missed' })).expect(200);
    const both = await waitForCalls(lead._id, 2);
    assert.equal(both.length, 2);
    // The lead's count and latest call are updated just after the call is stored: wait for them.
    let updated = await Lead.findById(lead._id).lean();
    const caughtUp = () => updated.ivrCallCount >= 2 && updated.lastIvrCall?.status === 'missed';
    for (let tries = 0; !caughtUp() && tries < 50; tries += 1) {
      await new Promise((resolve) => setTimeout(resolve, 20));
      updated = await Lead.findById(lead._id).lean();
    }
    assert.equal(updated.ivrCallCount, 2);
    assert.equal(updated.lastIvrCall.status, 'missed');
  });

  describe('recordings', () => {
    let linkRequests;
    /** Stands in for MyOperator: the recording-link API and the recording host. */
    function fakeMyOperator({ link = 'ok', audio = 'ok' } = {}) {
      linkRequests = [];
      mock.method(globalThis, 'fetch', async (input) => {
        const url = new globalThis.URL(String(input));
        if (url.href.startsWith('https://developers.myoperator.co/recordings/link')) {
          linkRequests.push({ token: url.searchParams.get('token'), file: url.searchParams.get('file') });
          if (link === 'down') return new Response('Bad gateway', { status: 502 });
          if (
            link === 'ok' &&
            url.searchParams.get('token') === AMORE_TOKEN &&
            url.searchParams.get('file') === RECORDING
          ) {
            return Response.json({ status: 'success', code: 200, url: AUDIO_URL });
          }
          return Response.json(
            { status: 'error', code: 404, message: 'no voice file found' },
            { status: 400 },
          );
        }
        if (url.href === AUDIO_URL) {
          if (audio !== 'ok') return new Response('Forbidden', { status: 403 });
          return new Response(AUDIO, {
            headers: { 'Content-Type': 'audio/mpeg', 'Content-Length': String(AUDIO.length) },
          });
        }
        throw new Error(`Unexpected fetch in test: ${url.origin}`);
      });
    }
    afterEach(() => mock.restoreAll());

    const binary = (res, done) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => done(null, Buffer.concat(chunks)));
    };

    async function recordedCall() {
      await send(summary({ recording: RECORDING })).expect(200);
      const [lead] = await waitForLeads();
      const [call] = await waitForCalls(lead._id, 1);
      return { lead, call };
    }

    it('plays a call recording through the CRM, without showing the token or the file name', async () => {
      const { lead, call } = await recordedCall();
      assert.equal(call.recordingFile, RECORDING);
      const { api } = await server.signedIn({ role: 'super-admin' });

      const history = await api.get(`/leads/${lead._id}/ivr-calls`).expect(200);
      assert.equal(history.body.data.calls[0].hasRecording, true);
      assert.ok(!JSON.stringify(history.body).includes(RECORDING));
      const desk = (await api.get('/ivr/leads').expect(200)).body.data.leads;
      assert.equal(desk[0].lastIvrCall.recordingCallId, String(call._id));

      fakeMyOperator();
      const played = await api
        .get(`/leads/${lead._id}/ivr-calls/${call._id}/recording`)
        .buffer(true)
        .parse(binary)
        .expect(200);
      assert.equal(played.headers['content-type'], 'audio/mpeg');
      assert.equal(played.headers['cache-control'], 'private, no-store');
      assert.deepEqual(played.body, AUDIO);
      // Tried the first account (no such file there), then the one that has it.
      assert.deepEqual(
        linkRequests.map((attempt) => attempt.token),
        [OTHER_ACCOUNT_TOKEN, AMORE_TOKEN],
      );
      assert.ok(linkRequests.every((attempt) => attempt.file === RECORDING));
    });

    it("only for people who can open the lead, and explains when it can't play", async () => {
      const { lead, call } = await recordedCall();
      const path = `/leads/${lead._id}/ivr-calls/${call._id}/recording`;
      const { api } = await server.signedIn({ role: 'super-admin' });
      const outsider = await server.signedIn({ role: 'sales-exec' });

      fakeMyOperator();
      assert.equal((await outsider.api.get(path)).status, 404);
      assert.equal(linkRequests.length, 0);

      mock.restoreAll();
      fakeMyOperator({ link: 'gone' });
      assert.equal((await api.get(path)).body.code, 'RECORDING_NOT_FOUND');

      mock.restoreAll();
      fakeMyOperator({ link: 'down' });
      assert.equal((await api.get(path)).body.code, 'RECORDING_UNAVAILABLE');

      mock.restoreAll();
      fakeMyOperator({ audio: 'refused' });
      assert.equal((await api.get(path)).body.code, 'RECORDING_UNAVAILABLE');

      // A missed call has nothing to play.
      await send(summary({ status: 'missed' })).expect(200);
      const calls = await waitForCalls(lead._id, 2);
      const missed = calls.find((stored) => stored.status === 'missed');
      assert.equal(
        (await api.get(`/leads/${lead._id}/ivr-calls/${missed._id}/recording`)).body.code,
        'NO_RECORDING',
      );
      const history = (await api.get(`/leads/${lead._id}/ivr-calls`)).body.data.calls;
      assert.deepEqual(history.map((item) => item.hasRecording).sort(), [false, true]);
    });

    it('shows no recording for a brand whose MyOperator token is not set', async () => {
      await send(summary({ recording: RECORDING }), SERTA_KEY).expect(200);
      const [lead] = await waitForLeads();
      const [call] = await waitForCalls(lead._id, 1);
      const { api } = await server.signedIn({ role: 'super-admin' });
      assert.equal((await api.get(`/leads/${lead._id}/ivr-calls`)).body.data.calls[0].hasRecording, false);
      assert.equal((await api.get('/ivr/leads')).body.data.leads[0].lastIvrCall.recordingCallId, null);
      assert.equal(
        (await api.get(`/leads/${lead._id}/ivr-calls/${call._id}/recording`)).body.code,
        'RECORDINGS_NOT_CONFIGURED',
      );
    });
  });

  it('refuses a missing or wrong key', async () => {
    assert.equal((await request(server.app).post(URL_).send(summary())).status, 401);
    assert.equal((await send(summary(), 'c'.repeat(40))).status, 401);
    assert.equal(await InboundLead.countDocuments({}), 0);
  });
});
