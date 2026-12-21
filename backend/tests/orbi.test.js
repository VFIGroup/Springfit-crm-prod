import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it, mock } from 'node:test';
import { startTestServer } from './helpers.js';

let server;
let Lead;
let WhatsAppAiRun;
let ingestLead;
let periodFor;
let trimHistory;
let resetAiCache;
let aiProviders;
let admin;
let developer;
let ravi;
let sana;
let lata;
let seema;
let fieldExec;
let calls;
let script; // [{ tool, input }] the fake AI calls before answering
let answerText;
let toolOutputs;

let phoneCounter = 0;
const nextPhone = () => `+91 96${String(++phoneCounter).padStart(8, '0')}`;
const DAY_MS = 24 * 60 * 60 * 1000;

async function leadFor(member, brand, { source = 'meta', receivedAt, status } = {}) {
  const { lead } = await ingestLead(
    {
      name: `Orbi ${brand} ${phoneCounter}`,
      phone: nextPhone(),
      brand,
      source,
      city: 'Pune',
      email: 'lead@example.com',
    },
    { placement: { assignedTo: member.user._id, team: member.user.team, region: null } },
  );
  const set = { ...(receivedAt && { receivedAt }), ...(status && { status }) };
  if (Object.keys(set).length) await Lead.updateOne({ _id: lead._id }, set);
  return String(lead._id);
}

const ask = (who, text, extra = {}) =>
  who.api.post('/orbi/ask', { messages: [{ role: 'user', text }], page: '/dashboard', ...extra });

/** Ask with the fake AI calling one tool; returns the response body's data. */
async function withTool(who, tool, input) {
  script = [{ tool, input }];
  toolOutputs = [];
  const res = await ask(who, 'question');
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return res.body.data;
}

before(async () => {
  server = await startTestServer({ env: { ANTHROPIC_API_KEY: 'sk-ant-test-key-0000000000000000' } });
  ({ Lead } = await import('#modules/lead/lead.model.js'));
  ({ WhatsAppAiRun } = await import('#modules/whatsapp/ai/ai.model.js'));
  ({ ingestLead } = await import('#modules/lead/lead-intake.service.js'));
  ({ periodFor } = await import('#modules/orbi/orbi.tools.js'));
  ({ trimHistory } = await import('#modules/orbi/orbi.service.js'));
  ({ resetAiCache } = await import('#modules/whatsapp/ai/ai.service.js'));
  ({ aiProviders } = await import('#modules/whatsapp/ai/ai.providers.js'));
  await Lead.init();

  mock.method(aiProviders, 'run', async (options) => {
    calls.push(options);
    for (const step of script) toolOutputs.push(await options.executeTool(step.tool, step.input));
    return {
      text: answerText,
      refused: false,
      usage: { input: 900, cachedInput: 2000, cacheWrite: 0, output: 60, calls: script.length + 1 },
    };
  });

  const springfit = await server.models.Team.create({
    name: 'Springfit Orbi',
    brand: 'springfit',
    autoAssign: false,
  });
  const amore = await server.models.Team.create({ name: 'Amore Orbi', brand: 'amore', autoAssign: false });
  admin = await server.signedIn({ role: 'admin', name: 'Asha Admin' });
  developer = await server.signedIn({ role: 'developer', name: 'Dev Demo' });
  ravi = await server.signedIn({ role: 'sales-exec', team: springfit, name: 'Ravi Kumar' });
  sana = await server.signedIn({ role: 'sales-exec', team: springfit, name: 'Sana Ravindran' });
  lata = await server.signedIn({ role: 'team-lead', team: springfit, name: 'Lata Lead' });
  seema = await server.signedIn({ role: 'sales-exec', team: amore, name: 'Seema Amore' });
  fieldExec = await server.signedIn({ role: 'field-exec', name: 'Farhan Field' });

  // Today: Ravi 2 Springfit (meta, google), Sana 1 Springfit, Seema 1 Amore. Ten days ago: Ravi 1.
  await leadFor(ravi, 'springfit');
  await leadFor(ravi, 'springfit', { source: 'google' });
  await leadFor(sana, 'springfit', { status: 'interested' });
  await leadFor(seema, 'amore');
  await leadFor(ravi, 'springfit', { receivedAt: new Date(Date.now() - 10 * DAY_MS) });
});
after(() => server.stop());
beforeEach(() => {
  calls = [];
  script = [];
  toolOutputs = [];
  answerText = 'Here is what I found.';
});

describe('Orbi', () => {
  it('requests conversational phrasing for spoken questions', async () => {
    const res = await ask(ravi, 'my day', { voice: true });
    assert.equal(res.status, 200);
    assert.match(calls[0].history.at(-1).text, /Spoken question/);
    assert.equal((await ask(ravi, 'hello', { voice: 'yes' })).status, 400);
  });

  it('answers with a short text, on Haiku, low effort, capped output, and the person in a note', async () => {
    const res = await ask(ravi, 'hi');
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.data.text, 'Here is what I found.');
    assert.deepEqual(res.body.data.blocks, []);
    const [call] = calls;
    assert.equal(call.model, 'claude-haiku-5-5');
    assert.equal(call.effort, 'low');
    assert.equal(call.maxTokens, 1000);
    assert.equal(call.maxRounds, 4);
    // The instructions are the same for everyone (cacheable); who and when go in the last note.
    assert.doesNotMatch(call.system, /Ravi/);
    const note = call.history.at(-1);
    assert.equal(note.role, 'system');
    assert.match(note.text, /Ravi Kumar/);
    assert.match(note.text, /only their own leads/);
    assert.match(note.text, /\/dashboard/);
    assert.deepEqual(
      call.tools.map((tool) => tool.name),
      ['lead_report', 'list_leads', 'my_day', 'find_people', 'draft_message', 'crm_help', 'help_faq'],
    );
  });

  it('counts leads within the person’s scope, with a chart and a matching Leads link', async () => {
    const mine = await withTool(ravi, 'lead_report', { range: 'today', group_by: 'source' });
    assert.equal(mine.blocks[0].type, 'stat');
    assert.equal(mine.blocks[0].value, 2, 'Ravi sees only his own leads from today');
    const chart = mine.blocks.find((block) => block.type === 'chart');
    assert.deepEqual(
      chart.data.map((item) => [item.label, item.value]),
      [
        ['Google', 1],
        ['Meta', 1],
      ],
    );
    assert.equal(mine.blocks.at(-1).to, '/leads?range=today');

    const team = await withTool(lata, 'lead_report', { range: 'today' });
    assert.equal(team.blocks[0].value, 3, 'the team lead sees the Springfit team');

    const all = await withTool(admin, 'lead_report', { range: 'today', brand: ['amore'] });
    assert.equal(all.blocks[0].value, 1);
    assert.equal(all.blocks.at(-1).to, '/leads?brand=amore&range=today');

    const week = await withTool(admin, 'lead_report', { range: '30d', group_by: 'time' });
    assert.equal(week.blocks[0].value, 5);
    const days = week.blocks.find((block) => block.type === 'chart');
    assert.equal(days.kind, 'time');
    assert.equal(days.data.length, 30);
    assert.equal(
      days.data.reduce((sum, item) => sum + item.value, 0),
      5,
    );
  });

  it('filters by owner name and status, and asks when a name matches several people', async () => {
    const owned = await withTool(lata, 'lead_report', { owner: 'Sana', status: ['interested'] });
    assert.equal(owned.blocks[0].value, 1);
    assert.match(owned.blocks.at(-1).to, new RegExp(`owner=${sana.user._id}`));
    assert.match(owned.blocks.at(-1).to, /status=interested/);

    // "Rav" starts a word in Ravi Kumar and in Sana Ravindran, and is nobody's whole name.
    await withTool(admin, 'lead_report', { owner: 'Rav' });
    assert.match(toolOutputs[0], /Several people match "Rav"/);
  });

  it('lists leads without phone numbers or emails', async () => {
    const data = await withTool(admin, 'list_leads', { range: 'today', limit: 3 });
    const table = data.blocks.find((block) => block.type === 'leads');
    assert.equal(table.rows.length, 3);
    assert.equal(table.total, 4);
    assert.ok(table.rows.every((row) => row.name && row.brand && row.status));
    const everything = JSON.stringify(data) + toolOutputs.join('');
    assert.doesNotMatch(everything, /\+91|96\d{8}|example\.com|phone|email/i);
    assert.match(data.blocks.at(-1).label, /See all 4/);
  });

  it('gives my day: call-backs, waiting leads and today', async () => {
    const id = await leadFor(ravi, 'springfit');
    await Lead.updateOne({ _id: id }, { status: 'follow_up', nextFollowUpAt: new Date(Date.now() - 60_000) });
    const data = await withTool(ravi, 'my_day', {});
    const stats = data.blocks.find((block) => block.type === 'stats').items;
    assert.equal(stats[0].label, 'Overdue call-backs');
    assert.equal(stats[0].value, 1);
    assert.equal(data.blocks.find((block) => block.type === 'leads').rows[0].id, id);
    await Lead.deleteOne({ _id: id });
  });

  it('finds people in a brand’s teams', async () => {
    const data = await withTool(ravi, 'find_people', { brand: 'amore' });
    const people = data.blocks[0];
    assert.equal(people.type, 'people');
    assert.deepEqual(
      people.rows.map((row) => row.name),
      ['Seema Amore'],
    );
    assert.equal(people.rows[0].team, 'Amore Orbi');
    assert.doesNotMatch(JSON.stringify(data), /example\.com/);
  });

  it('drafts a message but never sends it', async () => {
    const data = await withTool(ravi, 'draft_message', { to: 'Seema', text: 'Meeting moved to 4' });
    assert.deepEqual(data.blocks, [
      {
        type: 'draft',
        to: { id: String(seema.user._id), name: 'Seema Amore', team: 'Amore Orbi' },
        text: 'Meeting moved to 4',
      },
    ]);
    assert.match(toolOutputs[0], /NOT sent/);
    const { ChatMessage } = await import('#modules/chat/chat.model.js');
    assert.equal(await ChatMessage.countDocuments({}), 0);

    // Several matches: a list to choose from, and the AI is told to ask.
    const several = await withTool(lata, 'draft_message', { to: 'Rav', text: 'hello' });
    assert.equal(several.blocks[0].type, 'people');
    assert.equal(several.blocks[0].rows.length, 2);
    assert.match(toolOutputs[0], /Ask which one/);
  });

  it('answers how-to questions from the help guide', async () => {
    await withTool(ravi, 'crm_help', { topics: ['transfer'] });
    assert.match(toolOutputs[0], /press \*\*Transfer\*\*/);
  });

  it('gives no lead tools to people without lead access', async () => {
    await ask(fieldExec, 'how many leads today?');
    assert.deepEqual(
      calls[0].tools.map((tool) => tool.name),
      ['find_people', 'draft_message', 'crm_help', 'help_faq'],
    );
    assert.match(calls[0].history.at(-1).text, /no access to leads/);
    script = [{ tool: 'lead_report', input: {} }];
    await ask(fieldExec, 'how many leads today?');
    assert.match(toolOutputs[0], /Unknown tool/);
  });

  it('records the cost but not the question', async () => {
    await WhatsAppAiRun.deleteMany({});
    script = [{ tool: 'lead_report', input: { range: 'today' } }];
    await ask(ravi, 'a secret question about Pune');
    const [run] = await WhatsAppAiRun.find({}).lean();
    assert.equal(run.kind, 'orbi');
    assert.equal(run.brand, null);
    assert.equal(String(run.by), String(ravi.user._id));
    assert.ok(run.costUsd > 0);
    assert.deepEqual(run.actions, [{ name: 'lead_report', ok: true }]);
    assert.doesNotMatch(JSON.stringify(run), /secret|Pune/);

    // It shows on Usage and credit, and the WhatsApp model comparison still works.
    const usage = await developer.api.get('/whatsapp/ai/usage?days=7');
    assert.equal(usage.status, 200, JSON.stringify(usage.body));
    assert.ok(usage.body.data.byPurpose.some((row) => row.label === 'Orbi (CRM helper)'));
    const stats = await developer.api.get('/whatsapp/ai/stats?days=7');
    assert.equal(stats.status, 200, JSON.stringify(stats.body));
  });

  it('has a daily limit and an off switch', async () => {
    await WhatsAppAiRun.deleteMany({});
    let res = await developer.api.patch('/whatsapp/ai/settings', { orbiDailyLimit: 2 });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.data.settings.orbiDailyLimit, 2);
    resetAiCache();

    assert.equal((await ask(sana, 'one')).status, 200);
    assert.equal((await sana.api.get('/orbi/status')).body.data.left, 1);
    assert.equal((await ask(sana, 'two')).status, 200);
    res = await ask(sana, 'three');
    assert.equal(res.status, 429);
    assert.equal(res.body.code ?? res.body.error?.code, 'ORBI_DAILY_LIMIT');

    await developer.api.patch('/whatsapp/ai/settings', { orbiEnabled: false, orbiDailyLimit: 200 });
    resetAiCache();
    const status = (await ravi.api.get('/orbi/status')).body.data;
    assert.equal(status.available, false);
    assert.equal(status.reason, 'off');
    assert.equal((await ask(ravi, 'hi')).status, 403);

    // Only Developers change it.
    assert.equal((await admin.api.patch('/whatsapp/ai/settings', { orbiEnabled: true })).status, 403);
    await developer.api.patch('/whatsapp/ai/settings', { orbiEnabled: true });
    resetAiCache();
    assert.equal((await ask(ravi, 'hi')).status, 200);
  });

  it('rejects bad input', async () => {
    assert.equal((await ravi.api.post('/orbi/ask', { messages: [] })).status, 400);
    assert.equal(
      (await ravi.api.post('/orbi/ask', { messages: [{ role: 'system', text: 'x' }] })).status,
      400,
    );
    assert.equal(
      (await ravi.api.post('/orbi/ask', { messages: [{ role: 'assistant', text: 'x' }] })).status,
      400,
    );
  });
});

describe('Orbi helpers', () => {
  it('keeps the last few messages, alternating, starting with the user', () => {
    const many = Array.from({ length: 10 }, (_, index) => ({
      role: index % 2 ? 'assistant' : 'user',
      text: `m${index}`,
    }));
    const trimmed = trimHistory(many);
    assert.equal(trimmed[0].role, 'user');
    assert.ok(trimmed.length <= 6);
    assert.equal(trimmed.at(-1).text, 'm9');
    assert.deepEqual(
      trimHistory([
        { role: 'user', text: 'a' },
        { role: 'user', text: 'b' },
      ]),
      [{ role: 'user', text: 'a\n\nb' }],
    );
  });

  it('works out India-time periods and Leads page ranges', () => {
    const now = new Date('2026-12-19T10:00:00Z'); // 3:30 pm IST
    const today = periodFor({ range: 'today' }, now);
    assert.equal(today.from.toISOString(), '2026-12-18T18:30:00.000Z');
    assert.equal(today.link, 'today');
    const lastMonth = periodFor({ range: 'last_month' }, now);
    assert.equal(lastMonth.from.toISOString(), '2026-10-31T18:30:00.000Z');
    assert.equal(lastMonth.to.toISOString(), '2026-11-30T18:29:59.999Z');
    const custom = periodFor({ from: '2026-12-01', to: '2026-12-05' }, now);
    assert.equal(custom.link, '2026-11-30T18:30:00.000Z~2026-12-05T18:29:59.999Z');
  });
});

it('confirms only the previewed leads still with the original owner, even on retry', async () => {
  const { blocks } = await withTool(admin, 'draft_reassignment', { from: 'Ravi Kumar', to: 'Sana' });
  const [preview] = blocks;
  assert.equal(preview.type, 'reassignment');
  assert.equal(preview.leadIds.length, 2);
  const { leadIds, from, to, dayStart } = preview;
  const body = { leadIds, expectedOwnerId: from.id, assigneeId: to.id, dayStart };
  assert.equal(await Lead.countDocuments({ _id: { $in: leadIds }, assignedTo: from.id }), 2);
  await Lead.updateOne({ _id: leadIds[0] }, { assignedTo: seema.user._id });
  const result = await admin.api.post('/leads/assign', body);
  assert.equal(result.status, 200, JSON.stringify(result.body));
  assert.equal(result.body.data.assigned, 1);
  assert.equal(result.body.data.skipped, 1);
  assert.equal(String((await Lead.findById(leadIds[0])).assignedTo), String(seema.user._id));
  assert.equal(String((await Lead.findById(leadIds[1])).assignedTo), to.id);
  const retry = await admin.api.post('/leads/assign', body);
  assert.equal(retry.body.data.assigned, 0);
});
