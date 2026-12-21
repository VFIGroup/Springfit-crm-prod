/**
 * Sales Team Lead (all teams): leads every sales team and sells too.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { startTestServer } from './helpers.js';

let server;
let ingestLead;
let lead;
let execA;
let execB;
let teamA;
let teamB;

let phoneCounter = 0;
const nextPhone = () => `+91 95${String(++phoneCounter).padStart(8, '0')}`;
const leadFor = async (owner, team) =>
  String(
    (
      await ingestLead(
        { name: 'Team Lead Test', phone: nextPhone(), brand: 'springfit', source: 'meta' },
        { placement: { assignedTo: owner.user._id, team: team._id, region: null } },
      )
    ).lead._id,
  );
const ids = async (person, view) =>
  (await person.api.get(`/leads?view=${view}&limit=100`)).body.data.leads.map((item) => item.id);

before(async () => {
  server = await startTestServer();
  ({ ingestLead } = await import('#modules/lead/lead-intake.service.js'));
  const region = await server.createRegion('All');
  teamA = await server.createTeam('Springfit Sales', region);
  teamB = await server.createTeam('Serta Sales', region);
  lead = await server.signedIn({ role: 'sales-team-lead', team: teamA, name: 'Lakshmi Lead' });
  execA = await server.signedIn({ role: 'sales-exec', team: teamA, name: 'Ravi A' });
  execB = await server.signedIn({ role: 'sales-exec', team: teamB, name: 'Seema B' });
});
after(() => server.stop());

describe('Sales Team Lead (all teams)', () => {
  it('is created once at startup with the right access', async () => {
    const role = await server.models.Role.findOne({ slug: 'sales-team-lead' }).lean();
    assert.equal(role.scope, 'all');
    for (const key of [
      'lead.view',
      'lead.update',
      'lead.assign',
      'lead.transfer',
      'report.view',
      'user.view',
    ]) {
      assert.ok(role.permissions.includes(key), key);
    }
    for (const key of [
      'user.manage',
      'role.manage',
      'lead.export',
      'lead.delete',
      'lead.distribution.manage',
    ]) {
      assert.ok(!role.permissions.includes(key), key);
    }
  });

  it('sees every team’s leads, and her own under Mine', async () => {
    const own = await leadFor(lead, teamA);
    const ravi = await leadFor(execA, teamA);
    const seema = await leadFor(execB, teamB);
    const all = await ids(lead, 'all');
    assert.ok([own, ravi, seema].every((id) => all.includes(id)));
    assert.deepEqual(await ids(lead, 'mine'), [own]);
    // A Sales Exec still sees only their own.
    assert.deepEqual(await ids(execB, 'mine'), [seema]);

    const teams = (await lead.api.get('/leads/teams')).body.data.teams.map((team) => team.name);
    assert.ok(teams.includes('Springfit Sales') && teams.includes('Serta Sales'));
  });

  it('can move leads between people and works her own like a Sales Exec', async () => {
    const seema = await leadFor(execB, teamB);
    const moved = await lead.api.post('/leads/assign', {
      leadIds: [seema],
      assigneeId: String(execA.user._id),
    });
    assert.equal(moved.status, 200, JSON.stringify(moved.body));

    const own = await leadFor(lead, teamA);
    const call = await lead.api.post(`/leads/${own}/calls`, { outcome: 'busy' });
    assert.equal(call.status, 200);
  });

  it('stays in her team’s lead rotation', async () => {
    const { rotationFilter } = await import('#modules/lead/round-robin.service.js');
    const people = await server.models.User.find(await rotationFilter(teamA._id))
      .select('name')
      .lean();
    assert.ok(people.some((person) => person.name === 'Lakshmi Lead'));
  });

  it('an Admin can give this role (it has no more access than Admin)', async () => {
    const admin = await server.signedIn({ role: 'admin' });
    const role = await server.models.Role.findOne({ slug: 'sales-team-lead' }).lean();
    const res = await admin.api.patch(`/users/${execA.user._id}`, { roleId: String(role._id) });
    assert.equal(res.status, 200, JSON.stringify(res.body));
  });
});
