/**
 * Scope rules for leads, in one place. Every lead query must go through leadScopeFilter()
 * (lists, counts, exports, bulk actions) or leadAccessFilter() (opening and working one lead).
 *
 * IVR leads are never part of the Leads tab, for anyone, until the IVR desk hands them over to
 * sales: they are listed by the IVR desk (modules/ivr). People who can use the desk may still open and work them through
 * the ordinary lead endpoints, via leadAccessFilter().
 *
 * After the fresh start (fresh-start.js), people without `lead.old.view` only get leads that belong
 * to the new start, in both filters.
 */
import { notOnIvrDesk, onIvrDesk } from '#constants/leads.js';
import { SCOPES } from '#constants/scopes.js';
import { canUseIvrDesk } from '#modules/ivr/ivr-desk.js';
import { scopeFilter } from '#utils/access-control.js';
import { ApiError } from '#utils/api-error.js';
import { freshStartLimitFor } from './fresh-start.js';
import { Lead } from './lead.model.js';

export const LEAD_SCOPE_FIELDS = Object.freeze({ ownerField: 'assignedTo' });

/** Mongo filter for the Leads-tab leads this user may see. Combine with `$and`, never spread. */
export function leadScopeFilter(actor) {
  const fresh = freshStartLimitFor(actor);
  return { $and: [scopeFilter(actor, LEAD_SCOPE_FIELDS), notOnIvrDesk(), ...(fresh ? [fresh] : [])] };
}

/** Leads this user may open and work: their Leads-tab scope, plus the IVR desk if they use it. */
export function leadAccessFilter(actor) {
  if (!canUseIvrDesk(actor)) return leadScopeFilter(actor);
  const fresh = freshStartLimitFor(actor);
  const either = { $or: [leadScopeFilter(actor), onIvrDesk()] };
  return fresh ? { $and: [either, fresh] } : either;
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
  { path: 'handedOverBy', select: 'name' },
];

/** A lead inside the actor's scope. Out-of-scope leads look exactly like missing ones (404). */
export async function findLeadInScope(actor, leadId, { populate } = {}) {
  let query = Lead.findOne({ $and: [{ _id: leadId }, leadAccessFilter(actor)] });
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
