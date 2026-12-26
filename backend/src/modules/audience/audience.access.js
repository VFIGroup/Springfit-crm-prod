/**
 * Who sees which audience contacts. The same rules as leads (lead.access.js), applied to the
 * copy of the latest lead's owner, team and region kept on each contact:
 *   - the role's scope: own / team / region / all
 *   - contacts whose latest lead is still on the IVR desk only for people who use the desk
 *   - after the fresh start, people without lead.old.view only see contacts whose lead belongs to
 *     the new start (or who have no lead at all)
 * Contacts with no owner, team or region (customers, imports, unassigned leads) are in the central
 * queue, visible to all-scope roles only, exactly like unassigned leads.
 *
 * Every contact query must go through audienceScopeFilter(). Combine with $and, never spread.
 */
import { SCOPES } from '#constants/scopes.js';
import { canUseIvrDesk } from '#modules/ivr/ivr-desk.js';
import { freshStartAt } from '#modules/lead/fresh-start.js';
import { PERMISSIONS as P } from '#constants/permissions.js';
import { effectiveScope, hasPermission, scopeFilter } from '#utils/access-control.js';
import { ApiError } from '#utils/api-error.js';

export const CONTACT_SCOPE_FIELDS = Object.freeze({ ownerField: 'assignedTo' });

/** Mongo filter for the contacts this person may see (an empty object for "everything"). */
export function audienceScopeFilter(actor) {
  const parts = [];
  const scope = scopeFilter(actor, CONTACT_SCOPE_FIELDS);
  if (Object.keys(scope).length) parts.push(scope);
  if (!canUseIvrDesk(actor)) parts.push({ ivrDesk: { $ne: true } });
  const since = freshStartAt();
  if (since && !hasPermission(actor, P.LEAD_OLD_VIEW)) {
    parts.push({ $or: [{ lead: null }, { freshAt: { $gte: since } }] });
  }
  if (parts.length === 0) return {};
  return parts.length === 1 ? parts[0] : { $and: parts };
}

/** True when this person sees every contact (stored segment counts are then theirs too). */
export function seesWholeAudience(actor) {
  return Object.keys(audienceScopeFilter(actor)).length === 0 && effectiveScope(actor) === SCOPES.ALL;
}

/** Combines filters with $and, dropping empty ones. */
export function andFilters(...filters) {
  const parts = filters.filter((filter) => filter && Object.keys(filter).length > 0);
  if (parts.length === 0) return {};
  return parts.length === 1 ? parts[0] : { $and: parts };
}

export function requireAudiencePermission(actor, permission) {
  if (!hasPermission(actor, permission)) {
    throw ApiError.forbidden('You do not have permission to perform this action', { code: 'FORBIDDEN' });
  }
}
