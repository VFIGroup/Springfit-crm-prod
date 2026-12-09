import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import request from 'supertest';
import { API, startTestServer, uniqueEmail } from './helpers.js';

let server;
let admin;
let caller;

before(async () => {
  server = await startTestServer();
  admin = await server.signedIn({ role: 'admin' });
  caller = await server.signedIn({ role: 'sales-exec' });
});

after(async () => {
  await server?.stop();
});

describe('Regions and teams', () => {
  it('admin creates regions and teams; anyone logged in can list them', async () => {
    const region = await admin.api.post('/org/regions', { name: 'West' });
    assert.equal(region.status, 201);

    const team = await admin.api.post('/org/teams', {
      name: 'Inbound',
      regionId: region.body.data.region.id,
    });
    assert.equal(team.status, 201);
    assert.equal(team.body.data.team.region.name, 'West');

    const regions = await caller.api.get('/org/regions');
    assert.equal(regions.status, 200);
    assert.ok(regions.body.data.regions.some((r) => r.name === 'West'));

    const teams = await caller.api.get(`/org/teams?regionId=${region.body.data.region.id}`);
    assert.deepEqual(
      teams.body.data.teams.map((t) => t.name),
      ['Inbound'],
    );
  });

  it('reports how many teams and active members each region and team has', async () => {
    const region = (await admin.api.post('/org/regions', { name: 'Counted' })).body.data.region;
    const team = (await admin.api.post('/org/teams', { name: 'Counted Team', regionId: region.id })).body.data
      .team;
    const teamDoc = await server.models.Team.findById(team.id);
    await server.createUser({ team: teamDoc });
    await server.createUser({ team: teamDoc });
    await server.createUser({ team: teamDoc, isActive: false });

    const regions = (await admin.api.get('/org/regions')).body.data.regions;
    const counted = regions.find((r) => r.id === region.id);
    assert.equal(counted.teamCount, 1);
    assert.equal(counted.userCount, 2);

    const teams = (await admin.api.get(`/org/teams?regionId=${region.id}`)).body.data.teams;
    assert.equal(teams[0].userCount, 2);
  });

  it('requires org.manage to change the structure, and login to read it', async () => {
    assert.equal((await caller.api.post('/org/regions', { name: 'Nope' })).status, 403);
    assert.equal((await request(server.app).get(`${API}/org/regions`)).status, 401);
  });

  it('team names are unique within a region (case-insensitive) but can repeat across regions', async () => {
    const east = (await admin.api.post('/org/regions', { name: 'East' })).body.data.region;
    const north = (await admin.api.post('/org/regions', { name: 'North East' })).body.data.region;

    assert.equal((await admin.api.post('/org/teams', { name: 'Outbound', regionId: east.id })).status, 201);
    assert.equal((await admin.api.post('/org/teams', { name: 'outbound', regionId: east.id })).status, 409);
    assert.equal((await admin.api.post('/org/teams', { name: 'Outbound', regionId: north.id })).status, 201);
  });

  it("can't add teams to an inactive region, or new users to an inactive team", async () => {
    const region = (await admin.api.post('/org/regions', { name: 'Closed Region' })).body.data.region;
    const team = (await admin.api.post('/org/teams', { name: 'Old Team', regionId: region.id })).body.data
      .team;

    await admin.api.patch(`/org/teams/${team.id}`, { isActive: false });
    const roles = await admin.api.get('/roles');
    const salesExec = roles.body.data.roles.find((r) => r.slug === 'sales-exec');
    const user = await admin.api.post('/users', {
      name: 'Late Joiner',
      email: uniqueEmail(),
      password: 'TempPass123',
      roleId: salesExec.id,
      teamId: team.id,
    });
    assert.equal(user.status, 400);
    assert.equal(user.body.code, 'INVALID_TEAM');

    await admin.api.patch(`/org/regions/${region.id}`, { isActive: false });
    const newTeam = await admin.api.post('/org/teams', { name: 'Another', regionId: region.id });
    assert.equal(newTeam.status, 400);
    assert.equal(newTeam.body.code, 'INVALID_REGION');
  });
});

describe('Brand teams (no region)', () => {
  it('creates a team without a region, with a brand, and lists its members', async () => {
    const res = await admin.api.post('/org/teams', { name: 'Springfit Sales', brand: 'springfit' });
    assert.equal(res.status, 201);
    const team = res.body.data.team;
    assert.equal(team.region, null);
    assert.equal(team.brand, 'springfit');
    assert.equal((await admin.api.post('/org/teams', { name: 'springfit sales' })).status, 409);

    // Putting someone in the team works without a region.
    const exec = await server.createUser({ role: 'sales-exec', name: 'Zoya Member' });
    const placed = await admin.api.patch(`/users/${exec._id}`, { teamId: team.id });
    assert.equal(placed.status, 200);
    assert.equal(placed.body.data.user.team.name, 'Springfit Sales');
    assert.equal(placed.body.data.user.region, null);

    const listed = (await admin.api.get('/org/teams')).body.data.teams.find((t) => t.id === team.id);
    assert.equal(listed.userCount, 1);
    assert.deepEqual(
      listed.members.map((member) => member.name),
      ['Zoya Member'],
    );
    assert.equal(listed.members[0].role.name, 'Sales Exec / Telecaller');

    // People who can't view users get the teams, but not who is in them.
    const forCaller = (await caller.api.get('/org/teams')).body.data.teams.find((t) => t.id === team.id);
    assert.equal(forCaller.members, undefined);
  });

  it('can change or remove the brand', async () => {
    const team = (await admin.api.post('/org/teams', { name: 'Brand Swap', brand: 'serta' })).body.data.team;
    assert.equal(
      (await admin.api.patch(`/org/teams/${team.id}`, { brand: 'simmons' })).body.data.team.brand,
      'simmons',
    );
    assert.equal(
      (await admin.api.patch(`/org/teams/${team.id}`, { brand: null })).body.data.team.brand,
      null,
    );
    assert.equal((await admin.api.patch(`/org/teams/${team.id}`, { brand: 'nope' })).status, 400);
  });
});
