/** Unit tests for the permission/scope rules. No database needed. */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { PERMISSIONS } from '#constants/permissions.js';
import { canGrantRole, isInScope, phoneForViewer, scopeFilter } from '#utils/access-control.js';
import { maskPhone } from '#utils/mask.js';

const LEAD_FIELDS = { ownerField: 'assignedTo' };

const viewer = (overrides = {}) => ({
  id: 'user1',
  scope: 'own',
  permissions: new Set(),
  teamId: 'teamA',
  regionId: 'north',
  ...overrides,
});

describe('scopeFilter', () => {
  it('builds one filter per scope', () => {
    assert.deepEqual(scopeFilter(viewer({ scope: 'own' }), LEAD_FIELDS), { assignedTo: 'user1' });
    assert.deepEqual(scopeFilter(viewer({ scope: 'team' }), LEAD_FIELDS), { team: 'teamA' });
    assert.deepEqual(scopeFilter(viewer({ scope: 'region' }), LEAD_FIELDS), { region: 'north' });
    assert.deepEqual(scopeFilter(viewer({ scope: 'all' }), LEAD_FIELDS), {});
  });

  it('falls back to "own" (never wider) when the team or region is missing', () => {
    assert.deepEqual(scopeFilter(viewer({ scope: 'team', teamId: null }), LEAD_FIELDS), {
      assignedTo: 'user1',
    });
    assert.deepEqual(scopeFilter(viewer({ scope: 'region', regionId: null }), LEAD_FIELDS), {
      assignedTo: 'user1',
    });
  });
});

describe('isInScope', () => {
  const lead = { assignedTo: 'user2', team: 'teamA', region: 'north' };

  it('checks a single record against the viewer scope', () => {
    assert.equal(isInScope(viewer({ scope: 'own' }), lead, LEAD_FIELDS), false);
    assert.equal(isInScope(viewer({ scope: 'own', id: 'user2' }), lead, LEAD_FIELDS), true);
    assert.equal(isInScope(viewer({ scope: 'team' }), lead, LEAD_FIELDS), true);
    assert.equal(isInScope(viewer({ scope: 'team', teamId: 'teamB' }), lead, LEAD_FIELDS), false);
    assert.equal(isInScope(viewer({ scope: 'region', regionId: 'south' }), lead, LEAD_FIELDS), false);
    assert.equal(isInScope(viewer({ scope: 'all' }), lead, LEAD_FIELDS), true);
  });

  it('never matches records with no team when the viewer has no team either', () => {
    const unassigned = { assignedTo: null, team: null, region: null };
    assert.equal(isInScope(viewer({ scope: 'team', teamId: null }), unassigned, LEAD_FIELDS), false);
  });
});

describe('canGrantRole', () => {
  const actor = viewer({
    scope: 'region',
    permissions: new Set([PERMISSIONS.LEAD_VIEW, PERMISSIONS.LEAD_ASSIGN]),
  });

  it('allows roles with a subset of permissions and an equal or narrower scope', () => {
    assert.equal(canGrantRole(actor, { permissions: [PERMISSIONS.LEAD_VIEW], scope: 'team' }), true);
    assert.equal(canGrantRole(actor, { permissions: [], scope: 'region' }), true);
  });

  it('rejects extra permissions or a wider scope', () => {
    assert.equal(canGrantRole(actor, { permissions: [PERMISSIONS.LEAD_EXPORT], scope: 'own' }), false);
    assert.equal(canGrantRole(actor, { permissions: [PERMISSIONS.LEAD_VIEW], scope: 'all' }), false);
  });
});

describe('phone masking', () => {
  it('keeps only the first two and last two digits', () => {
    assert.equal(maskPhone('9876543210'), '98XXXXXX10');
    assert.equal(maskPhone('+91 98765-43210'), '91XXXXXXXX10');
    assert.equal(maskPhone('123'), 'XXX');
    assert.equal(maskPhone(undefined), undefined);
  });

  it('shows the full number only to roles with lead.phone.view', () => {
    assert.equal(phoneForViewer(viewer(), '9876543210'), '98XXXXXX10');
    assert.equal(
      phoneForViewer(viewer({ permissions: new Set([PERMISSIONS.LEAD_PHONE_VIEW]) }), '9876543210'),
      '9876543210',
    );
  });
});
