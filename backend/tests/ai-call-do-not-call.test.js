/** "Don't call me again", said to the Bolna AI: no AI call may follow, from that moment. docs/ai-calls.md */
import assert from 'node:assert/strict';
import { after, afterEach, before, beforeEach, describe, it, mock } from 'node:test';
import { AGENTS, bolnaEnv, execution, fakeBolna } from './fake-bolna.js';
import { startTestServer } from './helpers.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const NO_CALLS = /not to be called/;

let server;
let m;
let engine;
let results;
let parseExecution;
let phoneHashFor;
let ingestLead;
let bolna;
let boss;
let counter = 0;
const nextPhone = () => `+9198500${String(++counter).padStart(5, '0')}`;
const ago = (ms) => new Date(Date.now() - ms);

async function enquiry({ brand = 'durfi', phone = nextPhone(), ...rest } = {}) {
  const { lead } = await ingestLead({
    name: 'Asha Demo',
    phone,
    brand,
    source: 'meta',
    receivedAt: ago(2 * HOUR),
    ...rest,
  });
  return m.Lead.findById(lead._id).lean();
}
/** Bolna reports a call and the CRM reads it. */
async function reported(options) {
  const call = bolna.add(execution(options));
  await results.syncExecution(call.id);
  return m.AiCall.findOne({ executionId: call.id }).lean();
}
const asked = { 'Do Not Call': ['', 'Yes'] };
const didNotAsk = { 'Do Not Call': ['', 'No'] };
const blocked = (lead) => engine.leadBlocked(lead, new Date(), { byHand: true });

describe('"Don’t call me again"', () => {
  before(async () => {
    server = await startTestServer({
      env: {
        ...bolnaEnv('live'),
        MYOPERATOR_CALL_ACCOUNTS: 'durfi=company-one|key-one-1234|secret-one-1234|ivr-one-1234',
      },
    });
    const [lead, activity, ivr, ai, notification] = await Promise.all([
      import('#modules/lead/lead.model.js'),
      import('#modules/lead/lead-activity.model.js'),
      import('#modules/ivr/ivr-call.model.js'),
      import('#modules/ai-call/ai-call.model.js'),
      import('#modules/notification/notification.model.js'),
    ]);
    m = { ...lead, ...activity, ...ivr, ...ai, ...notification };
    engine = await import('#modules/ai-call/ai-call.engine.js');
    results = await import('#modules/ai-call/ai-call.results.js');
    ({ parseExecution } = await import('#modules/ai-call/bolna.result.js'));
    ({ phoneHashFor } = await import('#utils/contact.js'));
    ({ ingestLead } = await import('#modules/lead/lead-intake.service.js'));
    await m.AiCall.init();
    boss = await server.signedIn({ role: 'super-admin', name: 'Boss Demo' });
  });
  after(() => server.stop());

  beforeEach(async () => {
    await Promise.all(
      [m.Lead, m.LeadActivity, m.IvrCall, m.AiCall, m.AiCallOptOut, m.Notification].map((model) =>
        model.deleteMany({}),
      ),
    );
    bolna = fakeBolna();
  });
  afterEach(() => mock.restoreAll());

  it('understands the answer, and only a clear no counts as no', () => {
    const read = (value) => parseExecution(execution({ answers: { 'Do Not Call': value } })).doNotCall;
    for (const yes of [
      ['', 'Yes'],
      ['Customer asked to stop calls', 'Yes'],
      'yes',
      'true',
      'Haan, call mat karna',
      'Customer said do not call again',
      'No more calls please',
      'No, and please stop calling',
      ['Said never to call again', 'No'],
      'Unclear',
    ]) {
      assert.equal(read(yes), true, JSON.stringify(yes));
    }
    for (const no of [
      ['', 'No'],
      'No',
      'false',
      'NA',
      '',
      'Not requested',
      'The customer did not ask to stop calls',
      'No, they want a call back tomorrow',
      'No such request was made',
    ]) {
      assert.equal(read(no), false, JSON.stringify(no));
    }
    for (const name of ['Do not call', 'do_not_call', 'Do-Not-Call Requested', 'DNC']) {
      assert.equal(parseExecution(execution({ answers: { [name]: 'yes' } })).doNotCall, true, name);
    }
    assert.equal(parseExecution(execution()).doNotCall, null, 'the question is missing');
    const failed = execution({ extracted_data: { 'Lead Details': {} } });
    assert.equal(parseExecution(failed).doNotCall, null, 'Bolna’s extraction failed');
  });

  it('counts at once for a caller not matched to anyone yet, for every brand', async () => {
    const phone = nextPhone();
    const call = await reported({ caller: phone, answers: asked });
    assert.equal(call.lead, null, 'nobody knows them yet');
    assert.match(await blocked(await enquiry({ phone })), NO_CALLS);
    assert.match(await blocked(await enquiry({ phone, brand: 'serta' })), NO_CALLS);
  });

  it('counts before the call is over, and without a transcript', async () => {
    const [early, silent] = [nextPhone(), nextPhone()];
    await reported({ caller: early, status: 'call-disconnected', answers: asked });
    await reported({ caller: silent, spoke: false, seconds: 0, answers: asked });
    for (const phone of [early, silent]) assert.match(await blocked(await enquiry({ phone })), NO_CALLS);
  });

  it('counts for the outgoing agent too, also on a call started by hand in Bolna', async () => {
    const lead = await enquiry();
    const { executionId } = await engine.callLead(lead);
    const result = execution({ incoming: false, answers: asked });
    bolna.calls.set(executionId, { ...result, id: executionId });
    await results.syncExecution(executionId);
    assert.match(await blocked(lead), NO_CALLS);
    const activity = await m.LeadActivity.findOne({ lead: lead._id, type: 'ai_call' }).lean();
    assert.equal(activity.data.doNotCall, true);

    const byHand = nextPhone();
    assert.equal(await reported({ incoming: false, caller: byHand, answers: asked }), null);
    assert.match(await blocked(await enquiry({ phone: byHand })), NO_CALLS);
  });

  it('counts when the answer comes with a later delivery', async () => {
    const lead = await enquiry();
    const { executionId } = await engine.callLead(lead);
    const first = { ...execution({ incoming: false, extracted_data: {} }), id: executionId };
    bolna.calls.set(executionId, first);
    await results.syncExecution(executionId);
    assert.match(await blocked(lead), /didn’t report/, 'held until it is known');
    bolna.calls.set(executionId, {
      ...first,
      extracted_data: execution({ answers: asked }).extracted_data,
    });
    await results.syncExecution(executionId);
    assert.match(await blocked(lead), NO_CALLS);
  });

  it('doesn’t try again after a call whose result never came', async () => {
    const lead = await enquiry();
    const { _id, executionId } = await engine.callLead(lead);
    bolna.calls.delete(executionId);
    await m.AiCall.updateOne({ _id }, { $set: { startedAt: ago(HOUR) } });
    await engine.refreshActive();
    assert.equal((await m.AiCall.findById(_id).lean()).result, 'failed');
    assert.match(await blocked(lead), /didn’t report/);
  });

  it('takes a call to them that is still waiting out of Bolna’s queue', async () => {
    const phone = nextPhone();
    const { executionId } = await engine.callLead(await enquiry({ phone }));
    await reported({ caller: phone, answers: asked });
    assert.ok(bolna.asked.some(({ path }) => path === `/call/${executionId}/stop`));
  });

  it('takes back a call if they say no while it is being placed', async () => {
    const lead = await enquiry();
    bolna.place = async (body, json) => {
      await m.AiCallOptOut.create({ phoneHash: lead.phoneHash });
      return json({ execution_id: 'aaaaaaaa-0000-4000-8000-999999999999' });
    };
    await engine.callLead(lead);
    assert.ok(bolna.asked.some(({ path }) => path.endsWith('999999999999/stop')));
  });

  it('calls a person once at a time, also with leads for two brands', async () => {
    const phone = nextPhone();
    const [durfi, serta] = [await enquiry({ phone }), await enquiry({ phone, brand: 'serta' })];
    await engine.callLead(durfi);
    assert.match(await blocked(serta), /already on a call/);
    assert.equal(await engine.callLead(serta), null);
    assert.equal(bolna.placed.length, 1);
  });

  it('knows them by their second number', async () => {
    const second = nextPhone();
    await reported({ caller: second, answers: asked });
    const lead = await enquiry();
    await m.Lead.updateOne(
      { _id: lead._id },
      { $set: { altPhones: [{ enc: 'x', hash: phoneHashFor(second), masked: 'x' }] } },
    );
    assert.match(await blocked(await m.Lead.findById(lead._id)), NO_CALLS);
  });

  it('nobody knows who asked: the AI calls none of the possible callers until someone decides', async () => {
    const [caller, other, elsewhere] = [await enquiry(), await enquiry(), await enquiry()];
    const startedAt = ago(20 * MINUTE);
    const [ivrCall] = await Promise.all(
      [caller, other].map((lead, index) =>
        m.IvrCall.create({
          callId: `in.dnc.${index}`,
          lead: lead._id,
          brand: 'durfi',
          status: 'answered',
          byAi: true,
          startedAt,
        }),
      ),
    );
    const call = await reported({ caller: null, startedAt: ago(19 * MINUTE), answers: asked });
    assert.equal(call.lead, null);
    for (const lead of [caller, other]) assert.match(await blocked(lead), /Not matched/);
    assert.equal(await blocked(elsewhere), null);

    const list = await boss.api.get('/ai-calls?view=not_matched').expect(200);
    assert.equal(list.body.data.calls[0].doNotCall, true);
    await boss.api
      .post(`/ai-calls/${call._id}/match`)
      .send({ ivrCallId: String(ivrCall._id) })
      .expect(200);
    assert.match(await blocked(caller), NO_CALLS);
    assert.equal(await blocked(other), null, 'the other one may be called');
  });

  it('an ordinary call blocks nobody, and the monitor warns when the question is missing', async () => {
    const { aiCallProblems } = await import('#modules/ai-call/ai-call.service.js');
    const keys = async () => (await aiCallProblems()).map((problem) => problem.key);
    const phone = nextPhone();
    await reported({ caller: phone, answers: didNotAsk });
    assert.equal(await blocked(await enquiry({ phone })), null);
    assert.ok(!(await keys()).includes('bolna-do-not-call'));
    await reported({ caller: nextPhone() });
    assert.ok((await keys()).includes('bolna-do-not-call'));
  });

  it('forgets a call Bolna doesn’t have (its "Send test")', async () => {
    await m.AiCall.create({
      direction: 'incoming',
      brand: 'durfi',
      agentId: AGENTS.durfi.in,
      executionId: 'aaaaaaaa-0000-4000-8000-888888888888',
      state: 'active',
      startedAt: ago(HOUR),
    });
    await engine.refreshActive();
    assert.equal(await m.AiCall.countDocuments(), 0);
  });
});
