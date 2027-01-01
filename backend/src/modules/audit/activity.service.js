/**
 * Activity logs (Admin → Activity logs): one newest-first feed over the audit log, lead timelines,
 * the customer service timeline and field visit check-ins, plus a summary, a person's view,
 * live sessions and a spreadsheet download. Needs audit.view; signing people out needs user.manage.
 *
 * The feed pages with a cursor ("<ms>_<id>" of the last entry shown), because entries come from
 * several collections: each is read up to the cursor, merged by time, and cut to one page.
 */
import mongoose from 'mongoose';
import { CALL_OUTCOMES, LEAD_SOURCE_INFO, LEAD_STATUS_INFO } from '#constants/leads.js';
import { PERMISSIONS } from '#constants/permissions.js';
import { Session } from '#modules/auth/session.model.js';
import { Customer } from '#modules/customer/customer.model.js';
import { Lead } from '#modules/lead/lead.model.js';
import { LeadActivity } from '#modules/lead/lead-activity.model.js';
import { csvCell } from '#modules/lead/lead.export.js';
import { Region } from '#modules/org/region.model.js';
import { Team } from '#modules/org/team.model.js';
import { Role } from '#modules/role/role.model.js';
import { ServiceEvent } from '#modules/service/service-event.model.js';
import { Ticket } from '#modules/service/ticket.model.js';
import { assertCanManageUser } from '#modules/user/user.service.js';
import { User } from '#modules/user/user.model.js';
import { Dealer } from '#modules/visit/dealer.model.js';
import { Visit } from '#modules/visit/visit.model.js';
import { ApiError } from '#utils/api-error.js';
import { describeDevice } from '#utils/user-agent.js';
import {
  ACTIVITY_CATALOG,
  activityCatalogForClient,
  activityEntry,
  auditActionsIn,
  humanize,
} from './activity.catalog.js';
import { AUDIT_ACTIONS, AuditLog } from './audit-log.model.js';
import { recordAudit } from './audit.service.js';

const { ObjectId } = mongoose.Types;

/** A session used within this long counts as "online now". */
export const ONLINE_WINDOW_MINUTES = 30;
export const EXPORT_MAX_ROWS = 5000;
const DAY_MS = 24 * 60 * 60 * 1000;

// ---------------------------------------------------------------------------
// Which records to read for a set of filters

/**
 * { audit, lead, service, visit }: each null (skip) or { types: [...] | null (all) }.
 * `visit` types are 'check_in' / 'check_out'.
 */
function sourcePlan({ category, action, ip }) {
  if (action) {
    const entry = ACTIVITY_CATALOG[action];
    const plan = { audit: null, lead: null, service: null, visit: null };
    if (entry) plan[entry.source] = { types: [entry.type] };
    return plan;
  }
  if (ip) {
    // Only the audit log knows where a request came from.
    return {
      audit: { types: category ? auditActionsIn(category) : null },
      lead: null,
      service: null,
      visit: null,
    };
  }
  if (!category)
    return {
      audit: { types: null },
      lead: { types: null },
      service: { types: null },
      visit: { types: null },
    };

  const typesOf = (source) =>
    Object.values(ACTIVITY_CATALOG)
      .filter((entry) => entry.source === source && entry.category === category)
      .map((entry) => entry.type);
  const pick = (source) => {
    const types = typesOf(source);
    return types.length ? { types } : null;
  };
  return { audit: pick('audit'), lead: pick('lead'), service: pick('service'), visit: pick('visit') };
}

const range = ({ from, to }) => {
  if (!from && !to) return null;
  return { ...(from && { $gte: from }), ...(to && { $lte: to }) };
};

function parseCursor(cursor) {
  if (!cursor) return null;
  const [ms, id] = cursor.split('_');
  return { at: new Date(Number(ms)), id: new ObjectId(id) };
}

const beforeCursor = (field, cursor) =>
  cursor ? { $or: [{ [field]: { $lt: cursor.at } }, { [field]: cursor.at, _id: { $lt: cursor.id } }] } : null;

const and = (...parts) => {
  const list = parts.filter(Boolean);
  return list.length === 0 ? {} : list.length === 1 ? list[0] : { $and: list };
};

/** One query per record kind: { key, model, field (time), filter, kind } */
function buildQueries(filters, cursor) {
  const plan = sourcePlan(filters);
  const window = range(filters);
  const userId = filters.userId ? new ObjectId(filters.userId) : null;
  const queries = [];

  if (plan.audit) {
    queries.push({
      key: 'audit',
      model: AuditLog,
      field: 'createdAt',
      filter: and(
        plan.audit.types && { action: { $in: plan.audit.types } },
        // A person's log: what they did, and what was done to their account (failed sign-ins too).
        userId && { $or: [{ actor: userId }, { targetType: 'user', targetId: userId }] },
        filters.ip && { ip: filters.ip },
        window && { createdAt: window },
        beforeCursor('createdAt', cursor),
      ),
    });
  }
  if (plan.lead) {
    queries.push({
      key: 'lead',
      model: LeadActivity,
      field: 'createdAt',
      filter: and(
        plan.lead.types && { type: { $in: plan.lead.types } },
        userId && { actor: userId },
        window && { createdAt: window },
        beforeCursor('createdAt', cursor),
      ),
    });
  }
  if (plan.service) {
    queries.push({
      key: 'service',
      model: ServiceEvent,
      field: 'at',
      filter: and(
        plan.service.types && { type: { $in: plan.service.types } },
        userId && { actor: userId },
        window && { at: window },
        beforeCursor('at', cursor),
      ),
    });
  }
  for (const [type, field] of [
    ['check_in', 'checkIn.at'],
    ['check_out', 'checkOut.at'],
  ]) {
    if (!plan.visit || (plan.visit.types && !plan.visit.types.includes(type))) continue;
    queries.push({
      key: `visit:${type}`,
      kind: type,
      model: Visit,
      field,
      filter: and(
        { [field]: { $type: 'date', ...(window ?? {}) } },
        userId && { assignedTo: userId },
        beforeCursor(field, cursor),
      ),
    });
  }
  return queries;
}

const timeOf = (doc, field) => field.split('.').reduce((value, part) => value?.[part], doc);

async function readFeed(filters, { limit, cursor }) {
  const queries = buildQueries(filters, parseCursor(cursor));
  const batches = await Promise.all(
    queries.map(async (query) => {
      const docs = await query.model
        .find(query.filter)
        .sort({ [query.field]: -1, _id: -1 })
        .limit(limit + 1)
        .lean();
      return docs.map((doc) => ({ query, doc, at: timeOf(doc, query.field), id: String(doc._id) }));
    }),
  );
  const merged = batches.flat().sort((a, b) => b.at - a.at || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
  const page = merged.slice(0, limit);
  const last = page.at(-1);
  return {
    rows: page,
    nextCursor: merged.length > limit && last ? `${last.at.getTime()}_${last.id}` : null,
  };
}

async function countFeed(filters) {
  const counts = await Promise.all(
    buildQueries(filters, null).map((query) => query.model.countDocuments(query.filter)),
  );
  return counts.reduce((sum, count) => sum + count, 0);
}

// ---------------------------------------------------------------------------
// Turning records into entries

const idOf = (value) => (value ? String(value._id ?? value) : null);
const labelFrom = (list) => Object.fromEntries(list.map((item) => [item.key, item.label]));
const STATUS_LABEL = labelFrom(LEAD_STATUS_INFO);
const OUTCOME_LABEL = labelFrom(CALL_OUTCOMES);
const SOURCE_LABEL = labelFrom(LEAD_SOURCE_INFO);
const statusLabel = (key) => STATUS_LABEL[key] ?? (key ? humanize(key) : '—');

const FAILED_REASONS = {
  wrong_password: 'Wrong password',
  unknown_email: 'No account with this email',
  wrong_code: 'Wrong code',
  expired_code: 'Code expired or already used',
  account_disabled: 'Account is deactivated',
};
const METHOD_LABEL = { password: 'password', email_code: 'email code' };
const SWITCH_LABEL = {
  passwordChangeCode: 'Code for password changes',
  emailSignIn: 'Sign in with an email code',
};
const USER_FIELDS = {
  name: 'name',
  email: 'email',
  phone: 'phone',
  team: 'team',
  otherTeams: 'other teams',
  region: 'region',
};

const clip = (text, length = 160) => {
  const value = String(text ?? '').trim();
  return value.length > length ? `${value.slice(0, length - 1)}…` : value;
};
const joinList = (items) =>
  items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;

/** Short "from → to" lines for a changes object, for entries without a hand-written line. */
function summarizeChanges(changes) {
  if (!changes || typeof changes !== 'object') return '';
  const parts = [];
  for (const [field, value] of Object.entries(changes)) {
    if (value && typeof value === 'object' && 'from' in value && 'to' in value) {
      const show = (side) => (typeof side === 'object' && side !== null ? '…' : String(side ?? '—'));
      parts.push(`${humanize(field)}: ${show(value.from)} → ${show(value.to)}`);
    } else if (['string', 'number', 'boolean'].includes(typeof value) && value !== '') {
      parts.push(`${humanize(field)}: ${value}`);
    }
    if (parts.length >= 3) break;
  }
  return parts.join(' · ');
}

function auditDetail(log, names) {
  const changes = log.changes ?? {};
  switch (log.action) {
    case AUDIT_ACTIONS.AUTH_LOGIN:
      return `With ${METHOD_LABEL[changes.method] ?? 'password'}${changes.remember ? ' · kept signed in' : ''}`;
    case AUDIT_ACTIONS.AUTH_LOGIN_FAILED: {
      const reason = FAILED_REASONS[changes.reason] ?? 'Not accepted';
      const who = changes.email ? ` (${changes.email})` : '';
      return `${reason}${who} · ${METHOD_LABEL[changes.method] ?? 'password'}`;
    }
    case AUDIT_ACTIONS.AUTH_SESSION_REVOKE:
      return changes.all ? 'All devices' : [changes.device, changes.ip].filter(Boolean).join(' · ');
    case AUDIT_ACTIONS.USER_UPDATE: {
      const parts = [];
      if (changes.isActive) parts.push(changes.isActive.to ? 'Reactivated' : 'Deactivated');
      if (changes.role) {
        parts.push(`Role: ${names.role(changes.role.from) ?? '—'} → ${names.role(changes.role.to) ?? '—'}`);
      }
      const fields = Object.keys(changes).filter((field) => USER_FIELDS[field]);
      if (fields.length) parts.push(`Updated ${joinList(fields.map((field) => USER_FIELDS[field]))}`);
      return parts.join(' · ');
    }
    case AUDIT_ACTIONS.SECURITY_SETTINGS_UPDATE:
      return Object.entries(changes)
        .map(
          ([field, value]) => `${SWITCH_LABEL[field] ?? humanize(field)} turned ${value?.to ? 'on' : 'off'}`,
        )
        .join(' · ');
    case AUDIT_ACTIONS.LEAD_EXPORT:
      return [
        changes.rowCount !== undefined && `${changes.rowCount} rows`,
        changes.truncated && 'cut at the limit',
        changes.reason && `Reason: ${clip(changes.reason, 80)}`,
      ]
        .filter(Boolean)
        .join(' · ');
    case AUDIT_ACTIONS.AUDIT_EXPORT:
      return changes.rowCount !== undefined ? `${changes.rowCount} rows` : '';
    case AUDIT_ACTIONS.CUSTOMER_IMPORT:
      return [changes.fileName, changes.totalRows !== undefined && `${changes.totalRows} rows`]
        .filter(Boolean)
        .join(' · ');
    case AUDIT_ACTIONS.CUSTOMER_UPDATE:
      return Array.isArray(changes.fields) ? `Updated ${joinList(changes.fields.map(String))}` : '';
    case AUDIT_ACTIONS.WARRANTY_VOID:
    case AUDIT_ACTIONS.WARRANTY_CANCEL:
      return [changes.code, changes.note && clip(changes.note, 80)].filter(Boolean).join(' · ');
    case AUDIT_ACTIONS.LEAD_BULK_ASSIGN:
      return changes.assigned !== undefined ? `${changes.assigned} leads` : summarizeChanges(changes);
    default:
      return summarizeChanges(changes);
  }
}

function leadDetail(activity) {
  const data = activity.data ?? {};
  switch (activity.type) {
    case 'status_changed':
      return `${statusLabel(data.from)} → ${statusLabel(data.to)}`;
    case 'call_logged':
      return [
        data.attempt && `Call ${data.attempt}`,
        OUTCOME_LABEL[data.outcome] ?? data.outcome,
        data.note && clip(data.note, 100),
      ]
        .filter(Boolean)
        .join(' · ');
    case 'note':
      return clip(data.text);
    case 'assigned': {
      const to = data.to?.user?.name ?? data.to?.team?.name;
      return [to && `To ${to}`, data.via === 'round_robin' && 'by rotation'].filter(Boolean).join(' · ');
    }
    case 'received':
    case 're_enquired':
      return [SOURCE_LABEL[data.source] ?? data.source, data.campaignName].filter(Boolean).join(' · ');
    default:
      if (data.from?.name || data.to?.name) return `${data.from?.name ?? '—'} → ${data.to?.name ?? '—'}`;
      return data.reason ? clip(data.reason, 100) : '';
  }
}

function serviceDetail(event) {
  const data = event.data ?? {};
  if (data.from !== undefined && data.to !== undefined && typeof data.to !== 'object') {
    return `${humanize(String(data.from ?? '—'))} → ${humanize(String(data.to ?? '—'))}`;
  }
  if (event.note) return clip(event.note);
  if (typeof data.to === 'string') return `To ${data.to}`;
  return data.number ? String(data.number) : '';
}

/** Loads the names an entry shows (people, leads, customers, tickets, shops, roles…) in one go. */
async function loadNames(rows) {
  const ids = {
    user: new Set(),
    lead: new Set(),
    customer: new Set(),
    ticket: new Set(),
    dealer: new Set(),
    role: new Set(),
    team: new Set(),
    region: new Set(),
  };
  const add = (kind, value) => value && ObjectId.isValid(String(value)) && ids[kind].add(String(value));

  for (const { query, doc } of rows) {
    if (query.key === 'audit') {
      add('user', doc.actor);
      if (ids[doc.targetType]) add(doc.targetType, doc.targetId);
      if (doc.changes?.role) {
        add('role', doc.changes.role.from);
        add('role', doc.changes.role.to);
      }
    } else if (query.key === 'lead') {
      add('user', doc.actor);
      add('lead', doc.lead);
    } else if (query.key === 'service') {
      add('user', doc.actor);
      add('customer', doc.customer);
      add('ticket', doc.ticket);
    } else {
      add('user', doc.assignedTo);
      add('dealer', doc.dealer);
      add('ticket', doc.ticket);
      add('customer', doc.customer);
    }
  }
  const find = (model, kind, select) =>
    ids[kind].size
      ? model
          .find({ _id: { $in: [...ids[kind]] } })
          .select(select)
          .lean()
      : [];
  const [users, leads, customers, tickets, dealers, roles, teams, regions] = await Promise.all([
    ids.user.size
      ? User.find({ _id: { $in: [...ids.user] } })
          .select('name email role isActive')
          .populate('role', 'name')
          .lean()
      : [],
    find(Lead, 'lead', 'name'),
    find(Customer, 'customer', 'name'),
    find(Ticket, 'ticket', 'number'),
    find(Dealer, 'dealer', 'name'),
    find(Role, 'role', 'name'),
    find(Team, 'team', 'name'),
    find(Region, 'region', 'name'),
  ]);
  const byId = (list) => new Map(list.map((item) => [String(item._id), item]));
  const maps = {
    user: byId(users),
    lead: byId(leads),
    customer: byId(customers),
    ticket: byId(tickets),
    dealer: byId(dealers),
    role: byId(roles),
    team: byId(teams),
    region: byId(regions),
  };
  return {
    person: (id) => {
      const user = id && maps.user.get(String(id));
      return user
        ? {
            id: String(user._id),
            name: user.name,
            email: user.email,
            role: user.role?.name ?? null,
            isActive: user.isActive,
          }
        : null;
    },
    label: (kind, id) => {
      const item = id && maps[kind]?.get(String(id));
      if (!item) return null;
      return kind === 'ticket' ? item.number : item.name;
    },
    role: (id) => (id ? (maps.role.get(String(id))?.name ?? null) : null),
  };
}

function toEntry({ query, doc, at }, names) {
  const base = { at, ip: null, device: '' };
  if (query.key === 'audit') {
    const entry = activityEntry(doc.action);
    const target = doc.targetType
      ? { type: doc.targetType, id: idOf(doc.targetId), label: names.label(doc.targetType, doc.targetId) }
      : null;
    if (target?.type === 'user' && !target.label) target.label = names.person(doc.targetId)?.name ?? null;
    return {
      ...base,
      id: `audit:${doc._id}`,
      source: 'audit',
      action: doc.action,
      label: entry.label,
      category: entry.category,
      tone: entry.tone,
      detail: auditDetail(doc, names),
      actor: names.person(doc.actor),
      target,
      changes: doc.changes ?? null,
      ip: doc.ip ?? null,
      device: describeDevice(doc.userAgent),
      userAgent: doc.userAgent ?? null,
    };
  }
  if (query.key === 'lead') {
    const entry = activityEntry(`lead.${doc.type}`);
    return {
      ...base,
      id: `lead:${doc._id}`,
      source: 'lead',
      action: entry.action,
      label: entry.label,
      category: entry.category,
      tone: entry.tone,
      detail: leadDetail(doc),
      actor: names.person(doc.actor),
      target: { type: 'lead', id: idOf(doc.lead), label: names.label('lead', doc.lead) },
    };
  }
  if (query.key === 'service') {
    const entry = activityEntry(`service.${doc.type}`);
    const target = doc.ticket
      ? { type: 'ticket', id: idOf(doc.ticket), label: names.label('ticket', doc.ticket) }
      : { type: 'customer', id: idOf(doc.customer), label: names.label('customer', doc.customer) };
    return {
      ...base,
      id: `service:${doc._id}`,
      source: 'service',
      action: entry.action,
      label: entry.label,
      category: entry.category,
      tone: entry.tone,
      detail: serviceDetail(doc),
      actor: names.person(doc.actor),
      target,
      customer:
        target.type === 'ticket'
          ? { id: idOf(doc.customer), name: names.label('customer', doc.customer) }
          : null,
    };
  }

  // Field visits: one entry for the check-in, one for the check-out.
  const isIn = query.kind === 'check_in';
  const entry = activityEntry(`visit.${query.kind}`);
  const ticketVisit = doc.kind === 'ticket';
  const place = ticketVisit
    ? { type: 'ticket', id: idOf(doc.ticket), label: names.label('ticket', doc.ticket) }
    : doc.dealer
      ? { type: 'dealer', id: idOf(doc.dealer), label: names.label('dealer', doc.dealer) }
      : { type: 'shop', id: null, label: doc.store?.name ?? 'New shop' };
  const fix = isIn ? doc.checkIn : doc.checkOut;
  let detail = ticketVisit ? `Customer: ${names.label('customer', doc.customer) ?? '—'}` : '';
  if (isIn && doc.checkIn?.far && doc.checkIn?.distanceM)
    detail = `${Math.round(doc.checkIn.distanceM)} m from the shop`;
  if (!isIn && doc.checkOut?.auto) detail = 'Closed automatically at midnight';
  return {
    ...base,
    id: `visit:${doc._id}:${query.kind}`,
    source: 'visit',
    action: entry.action,
    label: ticketVisit ? (isIn ? 'Arrived at a customer’s home' : 'Finished an inspection') : entry.label,
    category: 'visits',
    tone: !isIn && doc.checkOut?.auto ? 'sun' : isIn && doc.checkIn?.far ? 'sun' : 'neutral',
    detail,
    actor: names.person(doc.assignedTo),
    target: place,
    visitId: idOf(doc._id),
    location:
      typeof fix?.lat === 'number' && typeof fix?.lng === 'number' ? { lat: fix.lat, lng: fix.lng } : null,
  };
}

async function toEntries(rows) {
  const names = await loadNames(rows);
  return rows.map((row) => toEntry(row, names));
}

// ---------------------------------------------------------------------------
// Public API

export function catalog() {
  return { categories: activityCatalogForClient(), onlineWindowMinutes: ONLINE_WINDOW_MINUTES };
}

/** One page of the feed. `total` only on the first page (no cursor): it costs a count per record. */
export async function listActivity(filters) {
  const [{ rows, nextCursor }, total] = await Promise.all([
    readFeed(filters, { limit: filters.limit, cursor: filters.cursor }),
    filters.cursor ? null : countFeed(filters),
  ]);
  return { entries: await toEntries(rows), nextCursor, total };
}

/** Counts for the tiles above the feed, for the same person and dates. */
export async function activitySummary({ userId, from, to }) {
  const window = range({ from, to });
  const user = userId ? new ObjectId(userId) : null;
  const auditMatch = and(
    window && { createdAt: window },
    user && { $or: [{ actor: user }, { targetType: 'user', targetId: user }] },
  );
  const actorMatch = (field) => and(window && { [field]: window }, user && { actor: user });

  const [auditByAction, failedIps, leadByActor, serviceByActor, auditByActor, visitByPerson] =
    await Promise.all([
      AuditLog.aggregate([{ $match: auditMatch }, { $group: { _id: '$action', count: { $sum: 1 } } }]),
      AuditLog.aggregate([
        { $match: and(auditMatch, { action: AUDIT_ACTIONS.AUTH_LOGIN_FAILED }) },
        { $group: { _id: '$ip', count: { $sum: 1 }, last: { $max: '$createdAt' } } },
        { $sort: { count: -1 } },
        { $limit: 5 },
      ]),
      LeadActivity.aggregate([
        { $match: and(actorMatch('createdAt'), { actor: { $ne: null } }) },
        { $group: { _id: '$actor', count: { $sum: 1 } } },
      ]),
      ServiceEvent.aggregate([
        { $match: and(actorMatch('at'), { actor: { $ne: null } }) },
        { $group: { _id: '$actor', count: { $sum: 1 } } },
      ]),
      AuditLog.aggregate([
        { $match: and(auditMatch, { actor: { $ne: null } }) },
        { $group: { _id: '$actor', count: { $sum: 1 } } },
      ]),
      Visit.aggregate([
        {
          $match: and({ 'checkIn.at': { $type: 'date', ...(window ?? {}) } }, user && { assignedTo: user }),
        },
        { $group: { _id: '$assignedTo', count: { $sum: 1 } } },
      ]),
    ]);

  const actionCount = Object.fromEntries(auditByAction.map((row) => [row._id, row.count]));
  const sum = (list) => list.reduce((total, row) => total + row.count, 0);
  const byCategory = Object.fromEntries(activityCatalogForClient().map((category) => [category.key, 0]));
  for (const [action, count] of Object.entries(actionCount))
    byCategory[activityEntry(action).category] += count;

  // Lead and service timelines split into their categories by type, so count those per type too.
  const [leadTotal, serviceByType] = await Promise.all([
    LeadActivity.countDocuments(actorMatch('createdAt')),
    ServiceEvent.aggregate([{ $match: actorMatch('at') }, { $group: { _id: '$type', count: { $sum: 1 } } }]),
  ]);
  byCategory.leads += leadTotal;
  for (const row of serviceByType) byCategory[activityEntry(`service.${row._id}`).category] += row.count;
  const checkIns = sum(visitByPerson);
  byCategory.visits += checkIns;

  const perPerson = new Map();
  for (const row of [...leadByActor, ...serviceByActor, ...auditByActor, ...visitByPerson]) {
    if (!row._id) continue;
    const key = String(row._id);
    perPerson.set(key, (perPerson.get(key) ?? 0) + row.count);
  }
  const top = [...perPerson.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8);
  const people = top.length
    ? await User.find({ _id: { $in: top.map(([id]) => id) } })
        .select('name role')
        .populate('role', 'name')
        .lean()
    : [];
  const personById = new Map(people.map((person) => [String(person._id), person]));

  const data = auditActionsIn('data').reduce((total, action) => total + (actionCount[action] ?? 0), 0);
  return {
    totals: {
      events: Object.values(byCategory).reduce((total, count) => total + count, 0),
      people: perPerson.size,
      signIns: actionCount[AUDIT_ACTIONS.AUTH_LOGIN] ?? 0,
      failedSignIns: actionCount[AUDIT_ACTIONS.AUTH_LOGIN_FAILED] ?? 0,
      dataAccess: data,
      checkIns,
    },
    byCategory: activityCatalogForClient().map(({ key, label }) => ({ key, label, count: byCategory[key] })),
    topPeople: top
      .filter(([id]) => personById.has(id))
      .map(([id, count]) => ({
        id,
        name: personById.get(id).name,
        role: personById.get(id).role?.name ?? null,
        count,
      })),
    failedSignInsByIp: failedIps.map((row) => ({
      ip: row._id ?? 'unknown',
      count: row.count,
      last: row.last,
    })),
  };
}

function sessionDTO(session) {
  const lastUsedAt = session.lastUsedAt ?? session.createdAt;
  return {
    id: String(session._id),
    device: describeDevice(session.userAgent),
    userAgent: session.userAgent ?? null,
    ip: session.ip ?? null,
    method: session.method ?? 'password',
    persistent: Boolean(session.persistent),
    signedInAt: session.createdAt,
    lastUsedAt,
    expiresAt: session.expiresAt,
    online: Date.now() - new Date(lastUsedAt).getTime() < ONLINE_WINDOW_MINUTES * 60 * 1000,
  };
}

const canManageUsers = (actor) => actor.permissions.has(PERMISSIONS.USER_MANAGE);

async function mayManage(actor, userId) {
  if (!canManageUsers(actor) || String(userId) === actor.id) return false;
  try {
    await assertCanManageUser(actor, userId);
    return true;
  } catch {
    return false;
  }
}

/** Everyone, for the page's person picker (deactivated people too: their history matters). */
export async function listPeople() {
  const users = await User.find({})
    .select('name email role isActive')
    .populate('role', 'name')
    .sort({ name: 1 })
    .lean();
  return users.map((user) => ({
    id: String(user._id),
    name: user.name,
    email: user.email,
    role: user.role?.name ?? null,
    isActive: user.isActive,
  }));
}

/** One person: account, devices signed in now, last sign-in and recent failed tries. */
export async function personActivity(actor, userId) {
  const user = await User.findById(userId)
    .select('name email role team region isActive lastLoginAt createdAt mustChangePassword')
    .populate('role', 'name')
    .populate('team', 'name')
    .populate('region', 'name')
    .lean();
  if (!user) throw ApiError.notFound('User not found');

  const userObjectId = new ObjectId(userId);
  const [sessions, lastSignIn, failedWeek, canManage] = await Promise.all([
    Session.find({ user: userObjectId, expiresAt: { $gt: new Date() } })
      .sort({ lastUsedAt: -1 })
      .lean(),
    AuditLog.findOne({ action: AUDIT_ACTIONS.AUTH_LOGIN, actor: userObjectId })
      .sort({ createdAt: -1 })
      .lean(),
    AuditLog.countDocuments({
      action: AUDIT_ACTIONS.AUTH_LOGIN_FAILED,
      targetId: userObjectId,
      createdAt: { $gte: new Date(Date.now() - 7 * DAY_MS) },
    }),
    mayManage(actor, userId),
  ]);

  return {
    user: {
      id: String(user._id),
      name: user.name,
      email: user.email,
      role: user.role?.name ?? null,
      team: user.team?.name ?? null,
      region: user.region?.name ?? null,
      isActive: user.isActive,
      mustChangePassword: Boolean(user.mustChangePassword),
      lastLoginAt: user.lastLoginAt ?? null,
      createdAt: user.createdAt,
    },
    sessions: sessions.map(sessionDTO),
    lastSignIn: lastSignIn
      ? {
          at: lastSignIn.createdAt,
          ip: lastSignIn.ip ?? null,
          device: describeDevice(lastSignIn.userAgent),
          method: lastSignIn.changes?.method ?? 'password',
        }
      : null,
    failedSignInsWeek: failedWeek,
    canManage,
  };
}

/** Every device signed in right now, newest use first, with whose it is. */
export async function liveSessions(actor) {
  const sessions = await Session.find({ expiresAt: { $gt: new Date() } })
    .sort({ lastUsedAt: -1 })
    .limit(1000)
    .populate({
      path: 'user',
      select: 'name email role isActive',
      populate: { path: 'role', select: 'name' },
    })
    .lean();
  const list = sessions
    .filter((session) => session.user)
    .map((session) => ({
      ...sessionDTO(session),
      user: {
        id: String(session.user._id),
        name: session.user.name,
        email: session.user.email,
        role: session.user.role?.name ?? null,
        isActive: session.user.isActive,
      },
    }));
  return {
    sessions: list,
    onlineNow: new Set(list.filter((session) => session.online).map((session) => session.user.id)).size,
    canManage: canManageUsers(actor),
    onlineWindowMinutes: ONLINE_WINDOW_MINUTES,
  };
}

/** The checks before signing someone out: user.manage, and not someone with more access. */
async function assertMaySignOut(actor, userId) {
  if (!canManageUsers(actor)) throw ApiError.forbidden('You need permission to manage users');
  if (String(userId) === actor.id) {
    throw ApiError.forbidden('Sign yourself out from the menu at the bottom of the sidebar.', {
      code: 'CANNOT_MODIFY_SELF',
    });
  }
  await assertCanManageUser(actor, userId);
}

/**
 * Signs one device out. Bumping tokenVersion also ends that device's current access token at once;
 * the person's other devices quietly get a new one on their next request.
 */
export async function revokeSession(actor, sessionId, requestInfo) {
  const session = await Session.findById(sessionId).lean();
  if (!session) throw ApiError.notFound('This device is already signed out', { code: 'SESSION_NOT_FOUND' });
  await assertMaySignOut(actor, session.user);

  await Promise.all([
    Session.deleteOne({ _id: session._id }),
    User.updateOne({ _id: session.user }, { $inc: { tokenVersion: 1 } }),
  ]);
  await recordAudit({
    actor,
    action: AUDIT_ACTIONS.AUTH_SESSION_REVOKE,
    target: { type: 'user', id: session.user },
    changes: { all: false, device: describeDevice(session.userAgent), ip: session.ip ?? null },
    requestInfo,
  });
}

/** Signs a person out of every device. */
export async function signOutEverywhere(actor, userId, requestInfo) {
  await assertMaySignOut(actor, userId);
  const [{ deletedCount }] = await Promise.all([
    Session.deleteMany({ user: userId }),
    User.updateOne({ _id: userId }, { $inc: { tokenVersion: 1 } }),
  ]);
  await recordAudit({
    actor,
    action: AUDIT_ACTIONS.AUTH_SESSION_REVOKE,
    target: { type: 'user', id: userId },
    changes: { all: true, devices: deletedCount },
    requestInfo,
  });
  return { devices: deletedCount };
}

// ---------------------------------------------------------------------------
// Spreadsheet download

// Excel needs the byte-order mark to read the file as UTF-8.
const BOM = String.fromCharCode(0xfeff);
const csvRow = (cells) => `${cells.map(csvCell).join(',')}\r\n`;
const COLUMNS = [
  ['Time (UTC)', (entry) => new Date(entry.at).toISOString()],
  ['Person', (entry) => entry.actor?.name ?? (entry.source === 'audit' ? 'Not signed in' : 'System')],
  ['Person email', (entry) => entry.actor?.email ?? ''],
  ['Role', (entry) => entry.actor?.role ?? ''],
  ['Activity', (entry) => entry.label],
  ['Category', (entry) => entry.category],
  [
    'On',
    (entry) =>
      entry.target ? `${humanize(entry.target.type)}: ${entry.target.label ?? entry.target.id ?? ''}` : '',
  ],
  ['Details', (entry) => entry.detail],
  ['IP address', (entry) => entry.ip ?? ''],
  ['Device', (entry) => entry.device ?? ''],
];

/** The feed for these filters as CSV text (up to EXPORT_MAX_ROWS rows). The download is logged. */
export async function exportActivity(actor, filters, requestInfo) {
  const entries = [];
  let cursor = null;
  do {
    const limit = Math.min(500, EXPORT_MAX_ROWS - entries.length);
    const page = await readFeed(filters, { limit, cursor });
    entries.push(...(await toEntries(page.rows)));
    cursor = page.nextCursor;
  } while (cursor && entries.length < EXPORT_MAX_ROWS);

  await recordAudit({
    actor,
    action: AUDIT_ACTIONS.AUDIT_EXPORT,
    target: filters.userId ? { type: 'user', id: filters.userId } : undefined,
    changes: {
      rowCount: entries.length,
      truncated: Boolean(cursor),
      filters: JSON.parse(JSON.stringify({ ...filters, limit: undefined, cursor: undefined })),
    },
    requestInfo,
  });

  const csv = `${BOM}${csvRow(COLUMNS.map(([header]) => header))}${entries
    .map((entry) => csvRow(COLUMNS.map(([, read]) => read(entry))))
    .join('')}`;
  return { csv, rowCount: entries.length, truncated: Boolean(cursor) };
}
