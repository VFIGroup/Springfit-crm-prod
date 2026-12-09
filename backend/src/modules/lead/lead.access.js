/**
 * Scope rules for leads, in one place. Every lead query must go through leadScopeFilter().
 */
import { SCOPES } from '#constants/scopes.js';
import { scopeFilter } from '#utils/access-control.js';
import { ApiError } from '#utils/api-error.js';
import { Lead } from './lead.model.js';

export const LEAD_SCOPE_FIELDS = Object.freeze({ ownerField: 'assignedTo' });

/** Mongo filter for the leads this user may see. Combine with `$and`, never spread. */
export function leadScopeFilter(actor) {
  return scopeFilter(actor, LEAD_SCOPE_FIELDS);
}

/** Populate before serializing, so owner/team/region carry their names. */
export const LEAD_LIST_POPULATE = [
  { path: 'assignedTo', select: 'name' },
  { path: 'team', select: 'name' },
  { path: 'region', select: 'name' },
];

export const LEAD_DETAIL_POPULATE = [
  ...LEAD_LIST_POPULATE,
  { path: 'createdBy', select: 'name' },
  { path: 'assignedBy', select: 'name' },
  { path: 'closedBy', select: 'name' },
];

/** A lead inside the actor's scope. Out-of-scope leads look exactly like missing ones (404). */
export async function findLeadInScope(actor, leadId, { populate } = {}) {
  let query = Lead.findOne({ $and: [{ _id: leadId }, leadScopeFilter(actor)] });
  if (populate) query = query.populate(populate);
  const lead = await query;
  if (!lead) throw ApiError.notFound('Lead not found');
  return lead;
}

/**
 * Where a lead added by hand lands, so the person who added it can still see it:
 *   own scope    -> assigned to them
 *   team scope   -> their team's queue (no owner yet)
 *   region scope -> their region's queue
 *   all scope    -> the central queue
 * Mirrors effectiveScope() in access-control.js: missing team/region falls back to "own".
 */
export function manualPlacementFor(actor) {
  const own = { assignedTo: actor.id, team: actor.teamId, region: actor.regionId };
  switch (actor.scope) {
    case SCOPES.ALL:
      return { assignedTo: null, team: null, region: null };
    case SCOPES.REGION:
      return actor.regionId ? { assignedTo: null, team: null, region: actor.regionId } : own;
    case SCOPES.TEAM:
      return actor.teamId ? { assignedTo: null, team: actor.teamId, region: actor.regionId } : own;
    default:
      return own;
  }
}
