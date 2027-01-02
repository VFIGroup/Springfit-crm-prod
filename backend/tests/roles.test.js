import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { ALL_PERMISSIONS, BUILT_IN_PERMISSIONS, DEVELOPER_PERMISSIONS } from '#constants/permissions.js';
import { startTestServer } from './helpers.js';

let server;
let superAdmin;
let admin;
let roleIds;

before(async () => {
  server = await startTestServer();
  superAdmin = await server.signedIn({ role: 'super-admin' });
  admin = await server.signedIn({ role: 'admin' });
  const roles = await server.models.Role.find().lean();
  roleIds = Object.fromEntries(roles.map((role) => [role.slug, String(role._id)]));
});

after(async () => {
  await server?.stop();
});

describe('Default roles', () => {
  it('seeds the standard roles with the right scopes', async () => {
    const res = await admin.api.get('/roles');
    assert.equal(res.status, 200);

    const bySlug = Object.fromEntries(res.body.data.roles.map((role) => [role.slug, role]));
    assert.equal(bySlug['super-admin'].scope, 'all');
    assert.equal(bySlug['super-admin'].isSystem, true);
    // Super Admin: everything but the developer tools; Developer: everything.
    assert.deepEqual(
      [...bySlug['super-admin'].permissions].sort(),
      ALL_PERMISSIONS.filter((key) => !DEVELOPER_PERMISSIONS.includes(key)).sort(),
    );
    assert.deepEqual([...bySlug.developer.permissions].sort(), [...ALL_PERMISSIONS].sort());
    assert.equal(bySlug.developer.isSystem, true);
    assert.equal(bySlug['admin'].scope, 'all');
    assert.equal(bySlug['sales-manager'].scope, 'region');
    assert.equal(bySlug['team-lead'].scope, 'team');
    assert.equal(bySlug['sales-exec'].scope, 'own');
    assert.equal(bySlug['admin'].userCount, 1);
  });

  it('lets Admin assign every default role except Super Admin and Developer', async () => {
    const roles = await server.models.Role.find().lean();
    const adminRole = roles.find((role) => role.slug === 'admin');
    for (const role of roles) {
      // Developer access (the AI assistant's settings) is given out by Super Admin only.
      if (['super-admin', 'admin', 'developer'].includes(role.slug)) continue;
      const missing = role.permissions.filter((p) => !adminRole.permissions.includes(p));
      assert.deepEqual(missing, [], `Admin is missing permissions needed to assign ${role.slug}`);
    }
  });

  it('keeps export and full phone numbers away from lower roles', async () => {
    const roles = await server.models.Role.find().lean();
    for (const role of roles) {
      const isAdmin = ['super-admin', 'developer', 'admin'].includes(role.slug);
      assert.equal(role.permissions.includes('lead.export'), isAdmin, `${role.slug}: lead.export`);
      assert.equal(role.permissions.includes('lead.phone.view'), isAdmin, `${role.slug}: lead.phone.view`);
    }
    const readOnly = roles.filter((role) => ['marketing', 'management'].includes(role.slug));
    assert.ok(readOnly.every((role) => !role.permissions.includes('lead.update')));
  });

  it('serves the permission catalog to anyone who manages or views users', async () => {
    const res = await superAdmin.api.get('/roles/permissions');
    assert.equal(res.status, 200);
    const keys = res.body.data.groups.flatMap((group) => group.permissions.map((p) => p.key));
    // Permissions only the built-in roles have aren't offered in the role editor.
    assert.deepEqual(
      keys.sort(),
      ALL_PERMISSIONS.filter((key) => !BUILT_IN_PERMISSIONS.includes(key)).sort(),
    );

    assert.equal((await admin.api.get('/roles/permissions')).status, 200);
    const caller = await server.signedIn({ role: 'sales-exec' });
    assert.equal((await caller.api.get('/roles/permissions')).status, 403);
  });
});

describe('Managing roles', () => {
  it('creates a new role as a database entry', async () => {
    const res = await superAdmin.api.post('/roles', {
      name: 'Quality Analyst',
      description: 'Reviews lead quality',
      permissions: ['lead.view', 'report.view', 'lead.view'],
      scope: 'all',
    });
    assert.equal(res.status, 201);
    assert.equal(res.body.data.role.slug, 'quality-analyst');
    assert.deepEqual(res.body.data.role.permissions, ['lead.view', 'report.view']);

    const duplicate = await superAdmin.api.post('/roles', {
      name: 'quality analyst',
      permissions: [],
      scope: 'own',
    });
    assert.equal(duplicate.status, 409);
  });

  it('rejects unknown permissions and scopes', async () => {
    const res = await superAdmin.api.post('/roles', {
      name: 'Broken',
      permissions: ['lead.view', 'lead.everything'],
      scope: 'galaxy',
    });
    assert.equal(res.status, 400);
    const messages = res.body.details.map((d) => d.message).join(' ');
    assert.match(messages, /lead\.everything/);
    assert.match(messages, /Scope must be one of/);
  });

  it('applies permission changes immediately, without logging in again', async () => {
    const created = await superAdmin.api.post('/roles', { name: 'Auditor', permissions: [], scope: 'all' });
    const auditor = await server.signedIn({ role: 'auditor' });

    assert.equal((await auditor.api.get('/audit-logs')).status, 403);

    const updated = await superAdmin.api.patch(`/roles/${created.body.data.role.id}`, {
      permissions: ['audit.view'],
    });
    assert.equal(updated.status, 200);

    assert.equal((await auditor.api.get('/audit-logs')).status, 200);

    const logs = await superAdmin.api.get(
      `/audit-logs?targetId=${created.body.data.role.id}&action=role.update`,
    );
    assert.deepEqual(logs.body.data.logs[0].changes.permissions, { from: [], to: ['audit.view'] });
  });

  it('protects the Super Admin role', async () => {
    const id = roleIds['super-admin'];
    const update = await superAdmin.api.patch(`/roles/${id}`, { name: 'Renamed' });
    assert.equal(update.status, 403);
    assert.equal(update.body.code, 'SYSTEM_ROLE');
    assert.equal((await superAdmin.api.delete(`/roles/${id}`)).status, 403);
  });

  it('cannot delete a role that is still assigned', async () => {
    const res = await superAdmin.api.delete(`/roles/${roleIds['admin']}`);
    assert.equal(res.status, 409);
    assert.equal(res.body.code, 'ROLE_IN_USE');

    const unused = await superAdmin.api.post('/roles', { name: 'Temp Role', permissions: [], scope: 'own' });
    assert.equal((await superAdmin.api.delete(`/roles/${unused.body.data.role.id}`)).status, 200);
  });

  it('only role managers can create roles', async () => {
    const res = await admin.api.post('/roles', { name: 'Admin Made', permissions: [], scope: 'own' });
    assert.equal(res.status, 403);
  });
});

describe('Delegated role management cannot escalate', () => {
  let roleManager;

  before(async () => {
    const region = await server.createRegion('Central');
    const team = await server.createTeam('Central Team', region);
    await superAdmin.api.post('/roles', {
      name: 'Team Role Manager',
      permissions: ['role.manage', 'lead.view', 'lead.update'],
      scope: 'team',
    });
    roleManager = await server.signedIn({ role: 'team-role-manager', team });
  });

  it("can't grant permissions they don't have", async () => {
    const res = await roleManager.api.post('/roles', {
      name: 'Exporter',
      permissions: ['lead.view', 'lead.export'],
      scope: 'own',
    });
    assert.equal(res.status, 403);
    assert.equal(res.body.code, 'PERMISSION_NOT_GRANTABLE');
  });

  it("can't grant a wider scope than their own", async () => {
    const res = await roleManager.api.post('/roles', {
      name: 'Wide',
      permissions: ['lead.view'],
      scope: 'all',
    });
    assert.equal(res.status, 403);
    assert.equal(res.body.code, 'SCOPE_NOT_GRANTABLE');
  });

  it('can create roles within their own access', async () => {
    const res = await roleManager.api.post('/roles', {
      name: 'Junior',
      permissions: ['lead.view'],
      scope: 'own',
    });
    assert.equal(res.status, 201);
  });

  it("can't edit their own role or a more powerful one", async () => {
    const ownRole = await roleManager.api.patch(`/roles/${roleManager.user.role}`, {
      permissions: ['role.manage', 'lead.view', 'lead.update', 'lead.export'],
    });
    assert.equal(ownRole.status, 403);
    assert.equal(ownRole.body.code, 'CANNOT_MODIFY_OWN_ROLE');

    const adminRole = await roleManager.api.patch(`/roles/${roleIds['admin']}`, { permissions: [] });
    assert.equal(adminRole.status, 403);
    assert.equal(adminRole.body.code, 'ROLE_NOT_ASSIGNABLE');
  });
});
