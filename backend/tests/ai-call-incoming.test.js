/** Calls the Bolna AI answers: results, matching with MyOperator's calls, the lead. docs/ai-calls.md */
import assert from 'node:assert/strict';
import { after, afterEach, before, beforeEach, describe, it, mock } from 'node:test';
import request from 'supertest';
import { AGENTS, BOLNA_KEY, WEBHOOK_KEY, bolnaEnv, execution, fakeBolna } from './fake-bolna.js';
import { API, startTestServer } from './helpers.js';

const MINUTE = 60_000;
const OPERATOR_KEY = 'd'.repeat(40);
const SERTA_KEY = 'e'.repeat(40);

let server;
let models;
let results;
let engine;
let bolna;
let boss;
let owner;
let backgroundWorkDone;
let drain;
let counter = 0;
const nextPhone = () => `+9198700${String(++counter).padStart(5, '0')}`;
const ago = (ms) => new Date(Date.now() - ms);

/** MyOperator reports an incoming call the AI's user answered (or `agent` did). */
async function operatorCall({ phone, startedAt, seconds = 70, agent, legs, key = OPERATOR_KEY } = {}) {
  const id = `in.${++counter}`;
  await request(server.app)
    .post(`${API}/webhooks/myoperator`)
    .set('x-crm-key', key)
    .send({
      company_id: 'company-one',
      event_type: 'call.summary',
      direction: 'incoming',
      session_id: id,
      payload: {
        id,
        direction: 'incoming',
        category: 'incoming',
        customer_number: phone,
        status: 'bridged',
        started_at: startedAt.toISOString(),
        ended_at: new Date(startedAt.getTime() + seconds * 1000).toISOString(),
        duration: seconds,
        did: '+911140000000',
        legs: legs ?? [
          {
            type: 'agent',
            result: 'answered',
            agent: agent ?? { uuid: 'ai-user', name: 'Assistant', contact: AGENTS.durfi.number },
          },
        ],
      },
    })
    .expect(200);
  await drain();
}

const webhook = (body, key = WEBHOOK_KEY) =>
  request(server.app).post(`${API}/webhooks/bolna`).set('x-crm-key', key).send(body);

/** Bolna reports a call, and the CRM has read it. */
async function bolnaCall(options) {
  const call = bolna.add(execution(options));
  await webhook(call).expect(200);
  await backgroundWorkDone();
  return models.AiCall.findOne({ executionId: call.id }).lean();
}
const fresh = (call) => models.AiCall.findById(call._id).lean();
const leadOf = async (phone) => models.Lead.findOne({ phoneHash: models.phoneHashFor(phone) }).lean();

describe('Calls the AI answers', () => {
  before(async () => {
    server = await startTestServer({
      env: {
        ...bolnaEnv('off'),
        MYOPERATOR_WEBHOOK_KEYS: `durfi=${OPERATOR_KEY}, serta=${SERTA_KEY}`,
      },
    });
    const [{ Lead }, { LeadActivity }, { IvrCall }, { IvrAgent }, ai, { Notification }, { phoneHashFor }] =
      await Promise.all([
        import('#modules/lead/lead.model.js'),
        import('#modules/lead/lead-activity.model.js'),
        import('#modules/ivr/ivr-call.model.js'),
        import('#modules/ivr/ivr-agent.model.js'),
        import('#modules/ai-call/ai-call.model.js'),
        import('#modules/notification/notification.model.js'),
        import('#utils/contact.js'),
      ]);
    models = { Lead, LeadActivity, IvrCall, IvrAgent, Notification, phoneHashFor, ...ai };
    results = await import('#modules/ai-call/ai-call.results.js');
    engine = await import('#modules/ai-call/ai-call.engine.js');
    ({ backgroundWorkDone } = await import('#utils/background-work.js'));
    const { drainInboundLeads } = await import('#modules/integration/inbound-lead.worker.js');
    const { processInboundLeadsSoon } = await import('#modules/integration/inbound-lead.worker.js');
    drain = async () => {
      await processInboundLeadsSoon();
      await drainInboundLeads();
    };
    await ai.AiCall.init();
    boss = await server.signedIn({ role: 'super-admin', name: 'Boss Demo' });
    owner = await server.signedIn({ role: 'sales-exec', name: 'Owner Demo' });
  });
  after(() => server.stop());

  beforeEach(async () => {
    const { Lead, LeadActivity, IvrCall, IvrAgent, AiCall, AiCallOptOut, Notification } = models;
    await Promise.all(
      [Lead, LeadActivity, IvrCall, IvrAgent, AiCall, AiCallOptOut, Notification].map((m) =>
        m.deleteMany({}),
      ),
    );
    bolna = fakeBolna();
  });
  afterEach(() => mock.restoreAll());

  it('refuses a webhook without our key, and takes nothing from the webhook but the id', async () => {
    const call = bolna.add(execution({ caller: nextPhone() }));
    await webhook(call, 'x'.repeat(40)).expect(401);
    assert.equal(await models.AiCall.countDocuments(), 0);

    await webhook({ ...call, conversation_duration: 9999, summary: 'forged' }).expect(200);
    await backgroundWorkDone();
    const saved = await models.AiCall.findOne().lean();
    assert.equal(saved.duration, 60);
    assert.doesNotMatch(JSON.stringify(results.storedDetails(saved)), /forged/);
    await webhook({ id: '../user/me' }).expect(200);
    assert.ok(bolna.asked.every((ask) => ask.path.startsWith('/executions/')));
  });

  it('puts the call on the customer MyOperator reported, by their number', async () => {
    const phone = nextPhone();
    await operatorCall({ phone, startedAt: ago(5 * MINUTE) });
    const call = await bolnaCall({
      caller: phone,
      startedAt: ago(5 * MINUTE - 15_000),
      answers: { 'Customer name': 'Asha Demo', City: 'Pune', 'Call back': ['tomorrow at 5', 'Yes'] },
    });
    assert.equal(call.matchedBy, 'number');
    const lead = await leadOf(phone);
    assert.equal(String(call.lead), String(lead._id));
    assert.equal(lead.name, 'Asha Demo');
    assert.equal(lead.city, 'Pune');
    assert.equal(lead.assignedTo, null, 'the AI never owns a lead');
    assert.equal(lead.lastIvrCall.byAi, true);
    assert.equal(lead.lastIvrCall.callback, true);
    assert.equal(lead.callAttempts, 0);
    assert.equal(lead.status, 'new');

    const res = await boss.api.get(`/leads/${lead._id}/ivr-calls`).expect(200);
    assert.equal(res.body.data.calls.length, 1, 'one call, not one per system');
    const [shown] = res.body.data.calls;
    assert.equal(shown.ai.callbackRequested, true);
    const opened = await boss.api.get(`/leads/${lead._id}`).expect(200);
    assert.equal(opened.body.data.lead.lastIvrCall.byAi, true);
    assert.equal(opened.body.data.lead.lastIvrCall.callback, true);
    assert.match(shown.ai.summary, /queen mattress/);
    assert.doesNotMatch(JSON.stringify(res.body), /9876543210|98765 43210/);

    const talk = await boss.api.get(`/leads/${lead._id}/ai-calls/${shown.ai.id}/transcript`).expect(200);
    assert.deepEqual(
      talk.body.data.lines.map((line) => line.speaker),
      ['ai', 'customer'],
    );
    assert.doesNotMatch(talk.body.data.lines[1].text, /98765/);
  });

  it('puts a new caller in that brand’s Missed IVR list until someone picks them up', async () => {
    const teams = await Promise.all(
      ['durfi', 'serta'].map(async (brand) => {
        const team = await server.createTeam(
          `${brand} list ${++counter}`,
          await server.createRegion(`R${counter}`),
        );
        team.brand = brand;
        await team.save();
        return server.signedIn({ team, name: `${brand} seller` });
      }),
    );
    const phone = nextPhone();
    await operatorCall({ phone, startedAt: ago(5 * MINUTE) });
    await bolnaCall({ caller: phone, startedAt: ago(5 * MINUTE), answers: { 'Call back': ['', 'Yes'] } });
    const [durfi, serta] = await Promise.all(
      teams.map(({ api }) =>
        api
          .get('/leads/missed-ivr')
          .expect(200)
          .then((res) => res.body.data.leads),
      ),
    );
    assert.equal(serta.length, 0);
    assert.equal(durfi.length, 1);
    assert.equal(durfi[0].lastIvrCall.byAi, true);
    assert.equal(durfi[0].lastIvrCall.callback, true);
    await teams[0].api.post(`/leads/${durfi[0].id}/pick-up`).expect(200);
    assert.equal((await teams[0].api.get('/leads/missed-ivr').expect(200)).body.data.leads.length, 0);
  });

  it('matches when Bolna reports before MyOperator', async () => {
    const phone = nextPhone();
    const call = await bolnaCall({ caller: phone, startedAt: ago(5 * MINUTE) });
    assert.equal(call.lead, null);
    await operatorCall({ phone, startedAt: ago(5 * MINUTE + 15_000) });
    assert.equal(await engine.matchWaiting(), 1);
    assert.equal(String((await fresh(call)).lead), String((await leadOf(phone))._id));
  });

  it('a matching time alone never links a call: it waits for a person', async () => {
    const phone = nextPhone();
    await operatorCall({ phone, startedAt: ago(10 * MINUTE), seconds: 75 });
    const call = await bolnaCall({ caller: null, startedAt: ago(10 * MINUTE - 15_000) });
    await engine.matchWaiting(new Date(Date.now() + 60 * MINUTE));
    assert.equal((await fresh(call)).lead, null);

    const list = await boss.api.get('/ai-calls?view=not_matched').expect(200);
    const [row] = list.body.data.calls;
    assert.equal(row.candidates.length, 1, 'suggested, not decided');
    const [{ ivrCallId }] = row.candidates;
    await boss.api.post(`/ai-calls/${call._id}/match`).send({ ivrCallId }).expect(200);
    const saved = await fresh(call);
    assert.equal(String(saved.lead), String((await leadOf(phone))._id));
    assert.equal(saved.matchedBy, 'hand');
  });

  it('holds a call whose number belongs to nobody we know, even if one call fits the time', async () => {
    await operatorCall({ phone: nextPhone(), startedAt: ago(10 * MINUTE), seconds: 75 });
    const call = await bolnaCall({ caller: nextPhone(), startedAt: ago(10 * MINUTE - 15_000) });
    await engine.matchWaiting(new Date(Date.now() + 60 * MINUTE));
    assert.equal((await fresh(call)).lead, null);
  });

  it('links by the call-back number only if MyOperator says that number was calling then', async () => {
    const [first, second, elsewhere] = [nextPhone(), nextPhone(), nextPhone()];
    await operatorCall({ phone: elsewhere, startedAt: ago(300 * MINUTE) });
    await operatorCall({ phone: first, startedAt: ago(10 * MINUTE), seconds: 75 });
    await operatorCall({ phone: second, startedAt: ago(10 * MINUTE - 5000), seconds: 72 });
    const asked = (phone, ms) =>
      bolnaCall({
        caller: null,
        startedAt: ago(10 * MINUTE - ms),
        answers: { 'Callback Phone Number': phone.slice(3), 'Follow-up Required': ['', 'yes'] },
      });
    const call = await asked(second, 17_000);
    assert.equal(String(call.lead), String((await leadOf(second))._id));
    assert.equal(call.matchedBy, 'number_given');
    // A real customer's number, but they weren't on the phone then.
    assert.equal((await asked(elsewhere, 15_000)).lead, null);
  });

  it('holds a call when its number is the second number of two people', async () => {
    const shared = nextPhone();
    for (const phone of [nextPhone(), nextPhone()]) {
      await operatorCall({ phone, startedAt: ago(300 * MINUTE) });
      await models.Lead.updateOne(
        { phoneHash: models.phoneHashFor(phone) },
        { $set: { altPhones: [{ hash: models.phoneHashFor(shared) }] } },
        { strict: false },
      );
    }
    const call = await bolnaCall({ caller: shared, startedAt: ago(5 * MINUTE) });
    await engine.matchWaiting(new Date(Date.now() + 60 * MINUTE));
    assert.equal((await fresh(call)).lead, null);
  });

  it('reads the Durfi agent’s twelve questions', async () => {
    const phone = nextPhone();
    const other = nextPhone();
    await operatorCall({ phone, startedAt: ago(5 * MINUTE) });
    const call = await bolnaCall({
      caller: phone,
      startedAt: ago(5 * MINUTE),
      summary: '',
      answers: {
        'Customer Name': 'NA',
        City: 'Jaipur',
        'Product Interest': 'Hybrid Pocket Spring, queen',
        Budget: '15000-20000',
        'Preferred Callback Time': `tomorrow 5 pm on ${other.slice(3)}`,
        'Conversation Summary': 'Wants a queen mattress.',
        'Enquiry Type': ['', 'Purchase'],
        'Purchase Intent': ['', 'High'],
        'Customer Sentiment': ['', 'Positive'],
        'Follow-up Required': ['', 'yes'],
        'Callback Phone Number': other.slice(3),
        'Do Not Call': ['', 'No'],
      },
    });
    assert.equal(call.callbackRequested, true);
    assert.equal(call.doNotCall, false);
    assert.equal((await leadOf(phone)).name, 'Phone caller', '"NA" is not a name');
    const res = await boss.api.get(`/leads/${call.lead}/ivr-calls`).expect(200);
    const { ai } = res.body.data.calls[0];
    assert.equal(ai.summary, 'Wants a queen mattress.');
    assert.equal(ai.callbackNumber.same, false);
    assert.deepEqual(
      ai.answers.map((answer) => answer.label),
      [
        'City',
        'Product Interest',
        'Budget',
        'Preferred Callback Time',
        'Enquiry Type',
        'Purchase Intent',
        'Customer Sentiment',
        'Follow-up Required',
        'Do Not Call',
      ],
    );
    assert.equal(ai.answers[2].value, '15000-20000', 'a budget is not a phone number');
    assert.ok(!JSON.stringify(res.body).includes(other.slice(3)));
  });

  it('still asks for a call back when MyOperator doesn’t say who answered', async () => {
    const phone = nextPhone();
    await operatorCall({
      phone,
      startedAt: ago(5 * MINUTE),
      legs: [{ type: 'fallback', result: 'answered' }],
    });
    assert.equal((await leadOf(phone)).lastIvrCall.byAi, undefined);
    await bolnaCall({
      caller: phone,
      startedAt: ago(5 * MINUTE),
      answers: { 'Follow-up Required': ['', 'yes'] },
    });
    const lead = await leadOf(phone);
    assert.equal(lead.lastIvrCall.byAi, true);
    assert.equal(lead.lastIvrCall.callback, true);
  });

  it('keeps two calls at the same moment apart; a person chooses', async () => {
    const [first, second] = [nextPhone(), nextPhone()];
    await operatorCall({ phone: first, startedAt: ago(10 * MINUTE), seconds: 75 });
    await operatorCall({ phone: second, startedAt: ago(10 * MINUTE - 5000), seconds: 72 });
    const a = await bolnaCall({ caller: null, startedAt: ago(10 * MINUTE - 15_000) });
    const b = await bolnaCall({ caller: null, startedAt: ago(10 * MINUTE - 17_000) });
    const list = await boss.api.get('/ai-calls?view=not_matched').expect(200);
    assert.equal(list.body.data.calls.find((item) => item.id === String(a._id)).candidates.length, 2);
    const wanted = await models.IvrCall.findOne({ lead: (await leadOf(first))._id }).lean();
    await boss.api
      .post(`/ai-calls/${a._id}/match`)
      .send({ ivrCallId: String(wanted._id) })
      .expect(200);
    await boss.api
      .post(`/ai-calls/${b._id}/match`)
      .send({ ivrCallId: String(wanted._id) })
      .expect(409);
  });

  it('never suggests another brand’s calls or ones staff answered', async () => {
    await operatorCall({ phone: nextPhone(), startedAt: ago(10 * MINUTE), seconds: 75, key: SERTA_KEY });
    await operatorCall({
      phone: nextPhone(),
      startedAt: ago(10 * MINUTE),
      seconds: 75,
      agent: { uuid: 'person-1', name: 'Ravi MO' },
    });
    await bolnaCall({ caller: null, startedAt: ago(10 * MINUTE - 15_000) });
    const list = await boss.api.get('/ai-calls?view=not_matched').expect(200);
    assert.deepEqual(list.body.data.calls[0].candidates, []);
  });

  it('a second delivery changes nothing', async () => {
    const phone = nextPhone();
    await operatorCall({ phone, startedAt: ago(5 * MINUTE) });
    const call = bolna.add(execution({ caller: phone, startedAt: ago(5 * MINUTE) }));
    await Promise.all([webhook(call), webhook(call), webhook(call)]);
    await backgroundWorkDone();
    await webhook(call).expect(200);
    await backgroundWorkDone();
    assert.equal(await models.AiCall.countDocuments(), 1);
    assert.equal(await models.LeadActivity.countDocuments({ type: 'ai_call' }), 1);
  });

  it('an outage at Bolna loses nothing: the worker reads the result later', async () => {
    const call = execution({ caller: nextPhone(), startedAt: ago(5 * MINUTE) });
    await webhook(call).expect(200); // Bolna doesn't know it yet: 404
    await backgroundWorkDone();
    assert.equal((await models.AiCall.findOne().lean()).state, 'active');
    bolna.add(call);
    await engine.refreshActive(new Date(Date.now() + 15 * MINUTE));
    assert.equal((await models.AiCall.findOne().lean()).result, 'answered');
  });

  it('tells the owner only when the customer needs a call back', async () => {
    const phone = nextPhone();
    await operatorCall({ phone, startedAt: ago(60 * MINUTE) });
    await models.Lead.updateMany({}, { $set: { assignedTo: owner.user._id, name: 'Asha Demo' } });
    await operatorCall({ phone, startedAt: ago(5 * MINUTE) });
    await bolnaCall({
      caller: phone,
      startedAt: ago(5 * MINUTE),
      answers: { 'Call back': ['', 'Yes'], Name: 'Someone Else' },
    });
    const notices = await models.Notification.find({ user: owner.user._id }).lean();
    const ofAi = notices.filter((notice) => notice.type === 'ai_call_result');
    assert.equal(ofAi.length, 1);
    assert.equal(ofAi[0].title, 'Asha Demo needs a call back');
    assert.ok(notices.some((notice) => /Answered by the AI/.test(notice.body)));
    assert.equal((await leadOf(phone)).name, 'Asha Demo', 'a known name is never changed');
  });

  it('a call where the customer never spoke isn’t "answered"', async () => {
    const call = await bolnaCall({ caller: nextPhone(), spoke: false, startedAt: ago(5 * MINUTE) });
    assert.equal(call.result, 'not_answered');
  });

  it('the AI’s MyOperator user is never linked to a person', async () => {
    await operatorCall({
      phone: nextPhone(),
      startedAt: ago(5 * MINUTE),
      agent: { uuid: 'ai-2', name: 'AI – Durfi', email: owner.user.email },
    });
    const agent = await models.IvrAgent.findOne({ uuid: 'ai-2' }).lean();
    assert.equal(agent.isAi, true);
    assert.equal(agent.user, null);
    await boss.api
      .patch(`/ivr/agents/${agent._id}`)
      .send({ userId: String(owner.user._id) })
      .expect(400);
  });

  it('encrypts what was said, and plays the recording with our key only to Bolna', async () => {
    const phone = nextPhone();
    await operatorCall({ phone, startedAt: ago(5 * MINUTE) });
    const call = await bolnaCall({ caller: phone, startedAt: ago(5 * MINUTE) });
    assert.doesNotMatch(JSON.stringify(call), /queen|assistant|recordings|98700/);
    await boss.api.get(`/leads/${call.lead}/ivr-calls/${call._id}/recording`).expect(200);
    assert.equal(bolna.asked.at(-1).authorization, `Bearer ${BOLNA_KEY}`);
    // Someone who can't open the lead gets neither the recording nor the transcript.
    await owner.api.get(`/leads/${call.lead}/ivr-calls/${call._id}/recording`).expect(404);
    await owner.api.get(`/leads/${call.lead}/ai-calls/${call._id}/transcript`).expect(404);
  });

  it('keeps its switches per brand, for Super Admin and Developer only', async () => {
    await owner.api.get('/ai-calls/overview').expect(403);
    const res = await boss.api
      .patch('/ai-calls/settings')
      .send({ brands: { durfi: { incoming: 'all' } } })
      .expect(200);
    const mode = Object.fromEntries(res.body.data.brands.map((brand) => [brand.key, brand.incoming]));
    assert.equal(mode.durfi, 'all');
    assert.equal(mode.serta, 'off');
    await boss.api
      .patch('/ai-calls/settings')
      .send({ brands: { amore: { incoming: 'all' } } })
      .expect(400);
  });
});
