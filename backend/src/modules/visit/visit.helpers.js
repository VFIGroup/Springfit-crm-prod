/**
 * Shared pieces for visit management: IST days, distances, scope rules and "who is field staff".
 */
import { PERMISSIONS } from '#constants/permissions.js';
import { SCOPES } from '#constants/scopes.js';
import { MAX_USABLE_ACCURACY_M, WEEKDAYS } from '#constants/visits.js';
import { Role } from '#modules/role/role.model.js';
import { User } from '#modules/user/user.model.js';
import { hasPermission, isInScope, scopeFilter } from '#utils/access-control.js';
import { ApiError } from '#utils/api-error.js';

const IST_OFFSET_MS = 330 * 60 * 1000;

/** "2026-12-14": the IST calendar day `date` falls on. */
export const istDay = (date = new Date()) =>
  new Date(date.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);

/** "2026-12-14" + 3 -> "2026-12-17" */
export function addDays(day, count) {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + count);
  return date.toISOString().slice(0, 10);
}

/** "2026-12-14" -> "mon" */
export const weekdayOf = (day) => WEEKDAYS[(new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7];

/** The last moment of an IST day, as a Date (23:59:59.999 IST). */
export const endOfIstDay = (day) =>
  new Date(new Date(`${day}T00:00:00Z`).getTime() - IST_OFFSET_MS + 86_400_000 - 1);

/** Metres between two { lat, lng } points (haversine). */
export function distanceM(a, b) {
  const toRad = (deg) => (deg * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * 6_371_000 * Math.asin(Math.sqrt(h));
}

const MIN_STEP_M = 25; // smaller moves are GPS jitter, not travel
const MAX_SPEED_MPS = 55; // ~200 km/h: anything faster is a bad reading

/**
 * Kilometres along a GPS trail (points sorted by time). Inaccurate points, jitter and impossible
 * jumps are ignored, so a phone lying still doesn't add distance.
 */
export function trailKm(points, from = null) {
  let previous = from;
  let metres = 0;
  for (const point of points) {
    if (Number.isFinite(point.accuracyM) && point.accuracyM > MAX_USABLE_ACCURACY_M) continue;
    if (!previous) {
      previous = point;
      continue;
    }
    const step = distanceM(previous, point);
    if (step < MIN_STEP_M) continue;
    const seconds = Math.max(1, (new Date(point.at) - new Date(previous.at)) / 1000);
    if (step / seconds > MAX_SPEED_MPS) continue;
    metres += step;
    previous = point;
  }
  return { km: metres / 1000, last: previous };
}

/** Records (visits, plans, photos) carry assignedTo/team/region like leads. */
export const VISIT_SCOPE_FIELDS = Object.freeze({ ownerField: 'assignedTo' });

/** `{ $and: [scope, filter] }`: always combine with $and, never spread (keys would collide). */
export const inScope = (actor, filter = {}) => ({ $and: [scopeFilter(actor, VISIT_SCOPE_FIELDS), filter] });

/** Throws "not found" (not "forbidden") for records outside the actor's scope, so ids don't leak. */
export function assertInScope(actor, record, what = 'Record') {
  if (!record) throw ApiError.notFound(`${what} not found`);
  if (Array.isArray(record.assignedTo)) {
    if (!dealerInScope(actor, record)) throw ApiError.notFound(`${what} not found`);
    return record;
  }
  if (!isInScope(actor, record, VISIT_SCOPE_FIELDS)) throw ApiError.notFound(`${what} not found`);
  return record;
}

/** Dealers list several executives in `assignedTo`, so "own" means "I am one of them". */
export function dealerInScope(actor, dealer) {
  if (actor.scope === SCOPES.ALL) return true;
  const idOf = (ref) => String(ref?._id ?? ref);
  const mine = (dealer.assignedTo ?? []).some((ref) => idOf(ref) === String(actor.id));
  if (actor.scope === SCOPES.REGION && actor.regionId)
    return mine || idOf(dealer.region) === String(actor.regionId);
  if (actor.scope === SCOPES.TEAM && actor.teamId) return mine || idOf(dealer.team) === String(actor.teamId);
  return mine;
}

/** Dealers this actor may see: their scope, plus any shop they visit themselves. */
export function dealerScopeFilter(actor) {
  const scope = scopeFilter(actor, VISIT_SCOPE_FIELDS);
  if (Object.keys(scope).length === 0 || 'assignedTo' in scope) return scope;
  return { $or: [scope, { assignedTo: actor.id }] };
}

export const canManage = (actor) => hasPermission(actor, PERMISSIONS.VISIT_MANAGE);
export const canDoField = (actor) => hasPermission(actor, PERMISSIONS.VISIT_FIELD);

/** Roles whose people go on field visits (Super Admin has every permission, so it is left out). */
async function fieldRoleIds() {
  const roles = await Role.find(
    { permissions: PERMISSIONS.VISIT_FIELD, isSystem: { $ne: true } },
    '_id',
  ).lean();
  return roles.map((role) => role._id);
}

/** Active field staff inside the actor's scope, A to Z. */
export async function listFieldPeople(actor, { ids } = {}) {
  const filter = { role: { $in: await fieldRoleIds() }, isActive: true };
  if (ids) filter._id = { $in: ids };
  return User.find({ $and: [scopeFilter(actor, { ownerField: '_id' }), filter] })
    .select('name title team region')
    .populate('team', 'name')
    .sort({ name: 1 })
    .lean();
}

/**
 * The person a record is for, checked: themselves (needs visit.field), or someone in their scope
 * (needs visit.manage). Returns the user with team and region.
 */
export async function resolveAssignee(actor, assigneeId) {
  const id = assigneeId ?? actor.id;
  if (String(id) === String(actor.id)) {
    if (!canDoField(actor) && !canManage(actor)) throw ApiError.forbidden();
  } else if (!canManage(actor)) {
    throw ApiError.forbidden('You can only plan visits for yourself');
  }
  const user = await User.findOne({ $and: [scopeFilter(actor, { ownerField: '_id' }), { _id: id }] })
    .select('name team region isActive')
    .lean();
  if (!user && String(id) === String(actor.id)) {
    return User.findById(id).select('name team region isActive').lean();
  }
  if (!user) throw ApiError.badRequest('That person is not in your teams', { code: 'ASSIGNEE_OUT_OF_SCOPE' });
  if (!user.isActive)
    throw ApiError.badRequest(`${user.name}'s account is switched off`, { code: 'ASSIGNEE_INACTIVE' });
  return user;
}

/** People with visit.manage whose scope covers `person` (who approves their beat plan). */
export async function approversFor(person) {
  const roles = await Role.find({ permissions: PERMISSIONS.VISIT_MANAGE, isSystem: { $ne: true } }).lean();
  const byScope = (scope) => roles.filter((role) => role.scope === scope).map((role) => role._id);
  const or = [{ role: { $in: byScope(SCOPES.ALL) } }];
  if (person.team) or.push({ role: { $in: byScope(SCOPES.TEAM) }, team: person.team });
  if (person.region) or.push({ role: { $in: byScope(SCOPES.REGION) }, region: person.region });
  const approvers = await User.find({ isActive: true, _id: { $ne: person._id }, $or: or }, '_id').lean();
  if (approvers.length > 0) return approvers.map((user) => user._id);
  // Nobody set up to approve yet: Super Admins get it.
  const superRoles = await Role.find({ isSystem: true }, '_id').lean();
  const supers = await User.find(
    { isActive: true, role: { $in: superRoles.map((role) => role._id) } },
    '_id',
  ).lean();
  return supers.map((user) => user._id);
}

/** A { lat, lng, accuracyM } from the request, rounded to ~1 m. */
export function cleanFix({ lat, lng, accuracyM } = {}) {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  const round = (value) => Math.round(value * 1e6) / 1e6;
  return {
    lat: round(lat),
    lng: round(lng),
    accuracyM: Number.isFinite(accuracyM) ? Math.round(accuracyM) : null,
  };
}

/** Name for display, from a populated ref. */
export const nameOf = (ref) => (ref && typeof ref === 'object' && 'name' in ref ? ref.name : null);

/** { id, name } from a populated ref (or just the id). */
export function personRef(ref) {
  if (!ref) return null;
  if (typeof ref === 'object' && 'name' in ref) return { id: String(ref._id), name: ref.name };
  return { id: String(ref), name: null };
}
