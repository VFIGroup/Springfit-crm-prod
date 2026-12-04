/**
 * Data scope: which records a role's permissions apply to.
 * Each role has exactly one scope. Records carry `assignedTo`, `team` and `region`,
 * so every scope becomes a single indexed filter (see utils/access-control.js).
 */
export const SCOPES = Object.freeze({
  OWN: 'own',
  TEAM: 'team',
  REGION: 'region',
  ALL: 'all',
});

/** Wider scopes have higher rank. Used to stop people granting more than they have. */
export const SCOPE_RANK = Object.freeze({
  [SCOPES.OWN]: 0,
  [SCOPES.TEAM]: 1,
  [SCOPES.REGION]: 2,
  [SCOPES.ALL]: 3,
});

export const SCOPE_DESCRIPTIONS = Object.freeze({
  [SCOPES.OWN]: 'Only records assigned to them',
  [SCOPES.TEAM]: "Their team's records",
  [SCOPES.REGION]: "Their region's records",
  [SCOPES.ALL]: 'All records',
});
