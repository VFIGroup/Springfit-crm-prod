/**
 * Orbi stays in its lane: a sales exec can't get admin information out of it, the help guide and
 * FAQs follow permissions, a Developer can switch Orbi off per role, and the Help page's bot only
 * knows how-to. The AI is faked: each test scripts the tool calls it makes.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, beforeEach, describe, it, mock } from 'node:test';
import { startTestServer } from './helpers.js';

let server;
let Lead;
let LeadActivity;
let ingestLead;
let resetAiCache;
let aiProviders;
let searchFaq;
let CRM_PAGES;
let admin;
let developer;
let exec;
let other;
let calls;
let script;
let answerText;
let toolOutputs;
let execLead;
let otherLead;

let phoneCounter = 0;
const nextPhone = () => `+91 95${String(++phoneCounter).padStart(8, '0')}`;

async function leadFor(member, name) {
  const { lead } = await ingestLead(
    { name, phone: nextPhone(), brand: 'springfit', source: 'meta', city: 'Pune', interest: 'King mattress' },
    { placement: { assignedTo: member.user._id, team: member.user.team, region: null } },
  );
  return String(lead._id);
}

const ask = (who, text, extra = {}) =>
  who.api.post('/orbi/ask', { messages: [{ role: 'user', text }], page: '/leads', ...extra });

async function withTool(who, tool, input, extra = {}) {
  script = [{ tool, input }];
  toolOutputs = [];
  const res = await ask(who, 'question', extra);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return res.body.data;
}

const toolNames = () => calls.at(-1).tools.map((tool) => tool.name);
const helpTopics = () =>
  calls.at(-1).tools.find((tool) => tool.name === 'crm_help').schema.properties.topics.items.enum;
const note = () => calls.at(-1).history.at(-1).text;

before(async () => {
  server = await startTestServer({ env: { ANTHROPIC_API_KEY: 'sk-ant-test-key-0000000000000000' } });
  ({ Lead } = await import('#modules/lead/lead.model.js'));
  ({ LeadActivity } = await import('#modules/lead/lead-activity.model.js'));
  ({ ingestLead } = await import('#modules/lead/lead-intake.service.js'));
  ({ resetAiCache } = await import('#modules/whatsapp/ai/ai.service.js'));
  ({ aiProviders } = await import('#modules/whatsapp/ai/ai.providers.js'));
  ({ searchFaq } = await import('#modules/help/help-content.js'));
  ({ CRM_PAGES } = await import('#constants/pages.js'));
  await Lead.init();

  mock.method(aiProviders, 'run', async (options) => {
    calls.push(options);
    for (const step of script) toolOutputs.push(await options.executeTool(step.tool, step.input));
    return {
      text: answerText,
      refused: false,
      usage: { input: 900, cachedInput: 0, cacheWrite: 0, output: 40 },
    };
  });

  const team = await server.models.Team.create({
    name: 'Springfit Privacy',
    brand: 'springfit',
    autoAssign: false,
  });
  admin = await server.signedIn({ role: 'admin', name: 'Asha Admin' });
  developer = await server.signedIn({ role: 'developer', name: 'Dev Demo' });
  exec = await server.signedIn({ role: 'sales-exec', team, name: 'Ravi Privacy' });
  other = await server.signedIn({ role: 'sales-exec', team, name: 'Sana Privacy' });
  execLead = await leadFor(exec, 'Priya Customer');
  otherLead = await leadFor(other, 'Other Customer');
  await LeadActivity.create({
    lead: execLead,
    type: 'note',
    actor: exec.user._id,
    data: { text: 'Call her on 98765 43210 or mail priya@example.com after 5' },
  });
});
after(() => server.stop());
beforeEach(() => {
  calls = [];
  script = [];
  toolOutputs = [];
  answerText = 'Done.';
  resetAiCache();
});

describe('Orbi privacy', () => {
  it('offers a sales exec only the help topics and pages that are theirs', async () => {
    await ask(exec, 'how do I add a user?').expect(200);
    const topics = helpTopics();
    for (const adminTopic of ['users', 'activity', 'ai-settings', 'fresh-start', 'distribution']) {
      assert.ok(!topics.includes(adminTopic), `exec must not see ${adminTopic}`);
    }
    assert.ok(topics.includes('leads') && topics.includes('help'));
    assert.match(note(), /Pages they can open: .*Leads/);
    assert.doesNotMatch(note(), /Users and roles|Activity logs|AI assistant|Fresh start|Distribution/);

    // Even asked directly, the admin sections aren't given out.
    await withTool(exec, 'crm_help', { topics: ['users', 'ai-settings'] });
    assert.match(toolOutputs[0], /That's for your admin/);
    assert.doesNotMatch(toolOutputs[0], /Add user|Usage & credit/);
  });

  it('gives admins and developers the sections for their own pages', async () => {
    await ask(admin, 'how do I add a user?').expect(200);
    assert.ok(helpTopics().includes('users'));
    assert.ok(!helpTopics().includes('ai-settings'));
    assert.match(note(), /Users and roles/);
    await ask(developer, 'ai costs?').expect(200);
    assert.ok(helpTopics().includes('ai-settings') && helpTopics().includes('fresh-start'));
  });

  it("counts only the exec's own leads, even grouped by owner", async () => {
    await withTool(exec, 'lead_report', { range: 'all', group_by: 'owner' });
    assert.match(toolOutputs[0], /Ravi Privacy/);
    assert.doesNotMatch(toolOutputs[0], /Sana Privacy/);
  });

  it('shows admin roles as "Management" to staff, by name to people who manage users', async () => {
    let data = await withTool(exec, 'find_people', { name: 'Asha' });
    assert.equal(data.blocks[0].rows[0].role, 'Management');
    assert.doesNotMatch(toolOutputs[0], /\(Admin\)/);
    data = await withTool(admin, 'find_people', { name: 'Asha' });
    assert.match(data.blocks[0].rows[0].role, /^Admin/);
  });

  it('reads the lead open on screen, only if the person can see it, without contact details', async () => {
    await ask(exec, 'summarise').expect(200);
    assert.ok(!toolNames().includes('this_lead'), 'no lead open: no tool');

    await withTool(exec, 'this_lead', {}, { leadId: execLead });
    assert.match(note(), /A lead is open/);
    assert.match(toolOutputs[0], /Priya Customer/);
    assert.match(toolOutputs[0], /King mattress/);
    assert.doesNotMatch(toolOutputs[0], /98765|priya@example\.com/);

    await withTool(exec, 'this_lead', {}, { leadId: otherLead });
    assert.match(toolOutputs[0], /not one this user can see/);
    assert.doesNotMatch(toolOutputs[0], /Other Customer/);
  });

  it('filters the FAQs by permission', async () => {
    const execAnswers = await searchFaq(
      { permissions: new Set(['lead.view', 'lead.update']) },
      'change lead status',
    );
    assert.ok(execAnswers.some((entry) => /status/i.test(entry.question)));
    const fieldAnswers = await searchFaq({ permissions: new Set(['visit.field']) }, 'change lead status');
    assert.ok(fieldAnswers.every((entry) => !/lead's status/i.test(entry.question)));
    assert.ok((await searchFaq({ permissions: new Set(['visit.field']) }, 'check in shop')).length > 0);
  });

  it('lets a Developer switch Orbi off for a role; the Help bot keeps working', async () => {
    const role = await server.models.Role.findOne({ slug: 'sales-exec' }).lean();
    await exec.api.patch('/whatsapp/ai/settings', { orbiOffRoles: [String(role._id)] }).expect(403);
    const view = await developer.api.get('/whatsapp/ai/settings').expect(200);
    assert.ok(view.body.data.roles.some((item) => item.name === role.name));
    await developer.api.patch('/whatsapp/ai/settings', { orbiOffRoles: [String(role._id)] }).expect(200);
    resetAiCache();

    const status = await exec.api.get('/orbi/status').expect(200);
    assert.equal(status.body.data.available, false);
    assert.equal(status.body.data.reason, 'role_off');
    assert.equal(status.body.data.helpBot, true);
    const refused = await ask(exec, 'leads today?').expect(403);
    assert.equal(refused.body.error?.code ?? refused.body.code, 'ORBI_ROLE_OFF');
    await ask(admin, 'leads today?').expect(200);

    // The Help page's bot: how-to tools only, and it says when a person is needed.
    answerText = "I can't help with that. [[NEED_PERSON]]";
    const help = await ask(exec, 'my account is locked', { mode: 'help' }).expect(200);
    assert.deepEqual(toolNames(), ['crm_help', 'help_faq']);
    assert.equal(help.body.data.needPerson, true);
    assert.doesNotMatch(help.body.data.text, /NEED_PERSON/);
    answerText = 'Open the lead and press **Log call**.';
    const answered = await ask(exec, 'how do I log a call', { mode: 'help', leadId: execLead }).expect(200);
    assert.equal(answered.body.data.needPerson, false);
    assert.ok(!toolNames().includes('this_lead'));

    await developer.api.patch('/whatsapp/ai/settings', { orbiOffRoles: [] }).expect(200);
  });

  it("keeps Orbi's page list in step with the sidebar", () => {
    const nav = readFileSync(new URL('../../frontend/src/constants/navigation.js', import.meta.url), 'utf8');
    for (const page of CRM_PAGES) {
      const at = nav.indexOf(`path: '${page.path}'`);
      if (at === -1) continue; // pages outside the sidebar (Messages, Notifications)
      const next = nav.indexOf('label:', at);
      const item = nav.slice(at, next === -1 ? undefined : next);
      const listed = item.match(/permissions: \[([^\]]*)\]/)?.[1];
      if (listed === undefined) continue; // shown by another rule (Dashboard: people who work leads; Help: everyone)
      const permissions = [...listed.matchAll(/'([^']+)'/g)].map((match) => match[1]);
      assert.deepEqual(permissions, page.permissions, `${page.label} (${page.path})`);
    }
  });
});
