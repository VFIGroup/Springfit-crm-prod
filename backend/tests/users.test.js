import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import request from 'supertest';
import { API, PASSWORD, startTestServer, uniqueEmail, waitFor } from './helpers.js';

const TEMP_PASSWORD = 'TempPass123';

let server;
let roleIds;
let north;
let south;
let teamA;
let teamB;
let teamC;
let superAdmin;
let admin;

before(async () => {
  server = await startTestServer();

  const roles = await server.models.Role.find().lean();
  roleIds = Object.fromEntries(roles.map((role) => [role.slug, String(role._id)]));

  north = await server.createRegion('North');
  south = await server.createRegion('South');
  teamA = await server.createTeam('Team A', north);
  teamB = await server.createTeam('Team B', north);
  teamC = await server.createTeam('Team C', south);

  superAdmin = await server.signedIn({ role: 'super-admin', name: 'Root' });
  admin = await server.signedIn({ role: 'admin', name: 'Asha Admin' });
});

after(async () => {
  await server?.stop();
});

const newUserBody = (overrides = {}) => ({
  name: 'Ravi Caller',
  email: uniqueEmail(),
  password: TEMP_PASSWORD,
  roleId: roleIds['sales-exec'],
  teamId: String(teamA._id),
  ...overrides,
});

describe('Onboarding users', () => {
  it('admin creates a user with a temporary password, which the user must replace at first sign-in', async () => {
    const body = newUserBody({ phone: '+91 98765 43210' });
    const res = await admin.api.post('/users', body);

    assert.equal(res.status, 201);
    const { user } = res.body.data;
    assert.equal(user.status, 'active');
    assert.equal(user.mustChangePassword, true);
    assert.equal(user.role.slug, 'sales-exec');
    assert.equal(user.team.name, 'Team A');
    assert.equal(user.region.id, String(north._id), 'region is taken from the team');
    assert.equal(user.password, undefined);

    const firstLogin = await server.login(body.email, TEMP_PASSWORD);
    assert.equal(firstLogin.res.status, 200);
    assert.equal(firstLogin.res.body.data.user.mustChangePassword, true);

    const api = server.authedApi(firstLogin.accessToken, firstLogin.refreshCookie);
    const changed = await api.patch('/auth/change-password', {
      currentPassword: TEMP_PASSWORD,
      newPassword: 'MyOwnPass99',
    });
    assert.equal(changed.status, 200);

    assert.equal((await server.login(body.email, TEMP_PASSWORD)).res.status, 401);
    assert.equal((await server.login(body.email, 'MyOwnPass99')).res.status, 200);

    const actions = (await server.models.AuditLog.find({ targetId: user.id }).lean()).map((l) => l.action);
    assert.ok(actions.includes('user.create'));
    assert.ok(actions.includes('auth.password_change'));
  });

  it('rejects weak temporary passwords', async () => {
    const res = await admin.api.post('/users', newUserBody({ password: 'short' }));
    assert.equal(res.status, 400);
    assert.ok(res.body.details.some((d) => d.field === 'password'));
  });

  it('requires a team for team-scoped roles and a region for region-scoped roles', async () => {
    const teamLead = await admin.api.post(
      '/users',
      newUserBody({ roleId: roleIds['team-lead'], teamId: undefined }),
    );
    assert.equal(teamLead.status, 400);
    assert.equal(teamLead.body.code, 'TEAM_REQUIRED');

    const salesManager = await admin.api.post(
      '/users',
      newUserBody({ roleId: roleIds['sales-manager'], teamId: undefined }),
    );
    assert.equal(salesManager.status, 400);
    assert.equal(salesManager.body.code, 'REGION_REQUIRED');
  });

  it('rejects a team that belongs to a different region', async () => {
    const res = await admin.api.post(
      '/users',
      newUserBody({ teamId: String(teamC._id), regionId: String(north._id) }),
    );
    assert.equal(res.status, 400);
    assert.equal(res.body.code, 'TEAM_REGION_MISMATCH');
  });

  it('rejects duplicate emails', async () => {
    const existing = await server.createUser();
    const res = await admin.api.post('/users', newUserBody({ email: existing.email.toUpperCase() }));
    assert.equal(res.status, 409);
    assert.equal(res.body.code, 'EMAIL_TAKEN');
  });

  it("admin can clear a user's phone number", async () => {
    const user = await server.createUser();
    await admin.api.patch(`/users/${user._id}`, { phone: '+91 98765 43210' });
    const res = await admin.api.patch(`/users/${user._id}`, { phone: '' });
    assert.equal(res.status, 200);
    assert.equal(res.body.data.user.phone, undefined);
  });

  it("admin can fix a user's email", async () => {
    const user = await server.createUser();
    const newEmail = uniqueEmail();
    const res = await admin.api.patch(`/users/${user._id}`, { email: newEmail });
    assert.equal(res.status, 200);
    assert.equal(res.body.data.user.email, newEmail);
  });
});

describe('Admin password reset', () => {
  it("asks for the admin's own password first, and changes nothing if it's wrong", async () => {
    const caller = await server.signedIn({ team: teamA });

    const missing = await admin.api.post(`/users/${caller.user._id}/reset-password`, {
      password: 'FreshTemp456',
    });
    assert.equal(missing.status, 400);
    assert.ok(missing.body.details.some((d) => d.field === 'adminPassword'));

    const wrong = await admin.api.post(`/users/${caller.user._id}/reset-password`, {
      adminPassword: 'NotMyPassword1',
      password: 'FreshTemp456',
    });
    assert.equal(wrong.status, 400);
    assert.equal(wrong.body.code, 'INVALID_ADMIN_PASSWORD');

    // The user's password and sessions are untouched, and nothing was logged as a reset.
    assert.equal((await caller.api.get('/users/me')).status, 200);
    assert.equal((await server.login(caller.user.email, PASSWORD)).res.status, 200);
    const log = await server.models.AuditLog.findOne({
      targetId: caller.user._id,
      action: 'user.password_reset',
    });
    assert.equal(log, null);
  });

  it('sets a new temporary password and signs the user out everywhere', async () => {
    const caller = await server.signedIn({ team: teamA });

    const res = await admin.api.post(`/users/${caller.user._id}/reset-password`, {
      adminPassword: PASSWORD,
      password: 'FreshTemp456',
    });
    assert.equal(res.status, 200);

    assert.equal((await caller.api.get('/users/me')).status, 401);
    assert.equal((await server.login(caller.user.email)).res.status, 401);

    const { res: loginRes } = await server.login(caller.user.email, 'FreshTemp456');
    assert.equal(loginRes.status, 200);
    assert.equal(loginRes.body.data.user.mustChangePassword, true);

    const log = await server.models.AuditLog.findOne({
      targetId: caller.user._id,
      action: 'user.password_reset',
    });
    assert.ok(log);
    // They're told by email, without the password.
    const notice = await waitFor(() =>
      server.outbox.find((mail) => mail.type === 'reset-by-admin' && mail.to === caller.user.email),
    );
    assert.equal(notice.adminName, 'Asha Admin');
  });

  it("can't be used on yourself or on someone with more access", async () => {
    const self = await admin.api.post(`/users/${admin.user._id}/reset-password`, {
      adminPassword: PASSWORD,
      password: 'FreshTemp456',
    });
    assert.equal(self.status, 403);
    assert.equal(self.body.code, 'CANNOT_MODIFY_SELF');

    const higher = await admin.api.post(`/users/${superAdmin.user._id}/reset-password`, {
      adminPassword: PASSWORD,
      password: 'FreshTemp456',
    });
    assert.equal(higher.status, 403);
    assert.equal(higher.body.code, 'USER_NOT_MANAGEABLE');
  });
});

describe('No privilege escalation', () => {
  it('admin cannot create a Super Admin', async () => {
    const res = await admin.api.post(
      '/users',
      newUserBody({ roleId: roleIds['super-admin'], teamId: undefined }),
    );
    assert.equal(res.status, 403);
    assert.equal(res.body.code, 'ROLE_NOT_ASSIGNABLE');
  });

  it('admin cannot modify a Super Admin', async () => {
    const res = await admin.api.patch(`/users/${superAdmin.user._id}`, { isActive: false });
    assert.equal(res.status, 403);
    assert.equal(res.body.code, 'USER_NOT_MANAGEABLE');
  });

  it('nobody can change their own role or status', async () => {
    const res = await superAdmin.api.patch(`/users/${superAdmin.user._id}`, {
      roleId: roleIds['sales-exec'],
    });
    assert.equal(res.status, 403);
    assert.equal(res.body.code, 'CANNOT_MODIFY_SELF');
  });

  it('users without user.manage cannot create users', async () => {
    const teamLead = await server.signedIn({ role: 'team-lead', team: teamA });
    const res = await teamLead.api.post('/users', newUserBody());
    assert.equal(res.status, 403);
    assert.equal(res.body.code, 'FORBIDDEN');
  });
});

describe('Data scope on the user list', () => {
  let teamLead;
  let salesManager;
  let callerA;
  let callerB;
  let callerC;

  before(async () => {
    teamLead = await server.signedIn({ role: 'team-lead', team: teamA });
    salesManager = await server.signedIn({ role: 'sales-manager', region: north });
    callerA = await server.createUser({ team: teamA });
    callerB = await server.createUser({ team: teamB });
    callerC = await server.createUser({ team: teamC });
  });

  const list = async (session) => {
    const res = await session.api.get('/users?limit=100');
    assert.equal(res.status, 200);
    return res.body.data;
  };

  it('team lead sees only their team', async () => {
    const { users } = await list(teamLead);
    const ids = users.map((u) => u.id);
    assert.ok(ids.includes(String(callerA._id)));
    assert.ok(!ids.includes(String(callerB._id)));
    assert.ok(users.every((u) => u.team?.id === String(teamA._id)));
  });

  it('sales manager sees their whole region, not other regions', async () => {
    const { users } = await list(salesManager);
    const ids = users.map((u) => u.id);
    assert.ok(ids.includes(String(callerA._id)));
    assert.ok(ids.includes(String(callerB._id)));
    assert.ok(!ids.includes(String(callerC._id)));
    assert.ok(users.every((u) => u.region?.id === String(north._id)));
  });

  it('admin sees everyone, with filters and pagination', async () => {
    const all = await list(admin);
    assert.ok(all.users.some((u) => u.id === String(callerC._id)));

    const res = await admin.api.get(`/users?teamId=${teamB._id}&limit=1&page=1`);
    assert.equal(res.status, 200);
    assert.equal(res.body.data.users.length, 1);
    assert.equal(res.body.data.pagination.limit, 1);
    assert.equal(res.body.data.users[0].team.id, String(teamB._id));
  });

  it('out-of-scope users look like they do not exist', async () => {
    const res = await teamLead.api.get(`/users/${callerC._id}`);
    assert.equal(res.status, 404);
    assert.equal((await teamLead.api.get(`/users/${callerA._id}`)).status, 200);
  });

  it('roles without user.view cannot list users', async () => {
    const caller = await server.signedIn({ team: teamA });
    assert.equal((await caller.api.get('/users')).status, 403);
  });
});

describe('Changing a user', () => {
  it('moving to a team in another region updates the region too', async () => {
    const user = await server.createUser({ team: teamA });
    const res = await admin.api.patch(`/users/${user._id}`, { teamId: String(teamC._id) });
    assert.equal(res.status, 200);
    assert.equal(res.body.data.user.team.id, String(teamC._id));
    assert.equal(res.body.data.user.region.id, String(south._id));
  });

  it('deactivating a user signs them out everywhere immediately and is audited', async () => {
    const caller = await server.signedIn({ team: teamA });

    const res = await admin.api.patch(`/users/${caller.user._id}`, { isActive: false });
    assert.equal(res.status, 200);
    assert.equal(res.body.data.user.status, 'deactivated');

    assert.equal((await caller.api.get('/users/me')).status, 401);
    const refresh = await request(server.app).post(`${API}/auth/refresh`).set('Cookie', caller.refreshCookie);
    assert.equal(refresh.status, 401);

    const logs = await admin.api.get(`/audit-logs?targetId=${caller.user._id}&action=user.update`);
    assert.equal(logs.status, 200);
    const [entry] = logs.body.data.logs;
    assert.deepEqual(entry.changes.isActive, { from: true, to: false });
    assert.equal(entry.actor.name, 'Asha Admin');
  });

  it('only roles with audit.view can read the audit log', async () => {
    const caller = await server.signedIn({ team: teamA });
    assert.equal((await caller.api.get('/audit-logs')).status, 403);
  });
});

describe('Welcome emails', () => {
  it('a new person gets a "set your password" link that works once', async () => {
    const body = newUserBody();
    const res = await admin.api.post('/users', body);
    assert.equal(res.status, 201);
    assert.equal(res.body.data.welcomeEmail, 'sent');

    const mail = server.outbox.find((item) => item.type === 'welcome' && item.to === body.email);
    assert.ok(mail?.token);
    assert.equal(mail.invitedBy, 'Asha Admin');

    const set = await request(server.app)
      .post(`${API}/auth/reset-password`)
      .send({ token: mail.token, password: 'MyOwnPass789' });
    assert.equal(set.status, 200);
    const { res: loginRes } = await server.login(body.email, 'MyOwnPass789');
    assert.equal(loginRes.status, 200);
    assert.equal(loginRes.body.data.user.mustChangePassword, false);

    const again = await request(server.app)
      .post(`${API}/auth/reset-password`)
      .send({ token: mail.token, password: 'Another123' });
    assert.equal(again.status, 400);
  });

  it('can be skipped, and sent again later with a fresh link', async () => {
    const body = newUserBody();
    const res = await admin.api.post('/users', { ...body, sendWelcome: false });
    assert.equal(res.body.data.welcomeEmail, 'not_asked');
    assert.ok(!server.outbox.some((item) => item.type === 'welcome' && item.to === body.email));

    const id = res.body.data.user.id;
    assert.equal((await admin.api.post(`/users/${id}/welcome-email`)).status, 200);
    assert.equal((await admin.api.post(`/users/${id}/welcome-email`)).status, 200);
    const links = server.outbox.filter((item) => item.type === 'welcome' && item.to === body.email);
    assert.equal(links.length, 2);

    // Only the newest link works.
    const old = await request(server.app)
      .post(`${API}/auth/reset-password`)
      .send({ token: links[0].token, password: 'MyOwnPass789' });
    assert.equal(old.status, 400);

    const exec = await server.signedIn({ team: teamA });
    assert.equal((await exec.api.post(`/users/${id}/welcome-email`)).status, 403);
    const log = await server.models.AuditLog.findOne({ targetId: id, action: 'user.welcome_email' });
    assert.ok(log);
  });

  it('the sign-in pages know whether forgot-password emails work', async () => {
    const res = await request(server.app).get(`${API}/auth/options`);
    assert.equal(res.status, 200);
    assert.equal(res.body.data.passwordResetByEmail, true);

    // Developer → Integrations → Email is for the Developer only.
    const developer = await server.signedIn({ role: 'developer' });
    const status = await developer.api.get('/integrations/email');
    assert.equal(status.status, 200);
    assert.equal(status.body.data.email.enabled, false);
    assert.equal((await developer.api.post('/integrations/email/test')).body.code, 'EMAIL_OFF');
    assert.equal((await admin.api.get('/integrations/email')).status, 403);
    assert.equal((await superAdmin.api.get('/integrations/email')).status, 403);
  });
});
