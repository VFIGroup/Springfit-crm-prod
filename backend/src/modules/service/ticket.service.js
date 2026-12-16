/**
 * Tickets: log, list, take from the queue, assign, notes and calls, wait / resume (pauses the
 * time to resolve), close (with a separate message for the customer), reopen.
 * Who sees what: ticket.access.js. Escalation of overdue tickets: ticket-jobs.js.
 */
import mongoose from 'mongoose';
import { logger } from '#config/logger.js';
import { PERMISSIONS as P } from '#constants/permissions.js';
import { SCOPES } from '#constants/scopes.js';
import { TICKET_CATEGORIES, TICKET_LIVE_CHANNELS, TICKET_STATUSES } from '#constants/service.js';
import {
  createCustomerRecord,
  customerSearchFilter,
  findCustomerByPhone,
  toServiceEventDTO,
} from '#modules/customer/customer.service.js';
import { Customer } from '#modules/customer/customer.model.js';
import { toCustomerDTO } from '#modules/customer/customer.serializer.js';
import { Warranty } from '#modules/customer/warranty.model.js';
import { NOTIFICATION_TYPES } from '#modules/notification/notification.model.js';
import { notify } from '#modules/notification/notification.service.js';
import { Team } from '#modules/org/team.model.js';
import { Role } from '#modules/role/role.model.js';
import { formatCode, nextSequence } from '#modules/system/counter.model.js';
import { User } from '#modules/user/user.model.js';
import { scopeFilter } from '#utils/access-control.js';
import { ApiError } from '#utils/api-error.js';
import { istDay } from '#utils/days.js';
import { paginationMeta, skipFor } from '#utils/pagination.js';
import { normalizeCustomerPhone } from '#utils/phone.js';
import { emailCustomer } from './customer-emails.js';
import { recordServiceEvent, ServiceEvent } from './service-event.model.js';
import { attachServiceFiles, filesFor, registerFileOwner } from './service-file.service.js';
import { getServiceSettings } from './service-settings.model.js';
import {
  canManageTickets,
  canSeeTicket,
  canWorkTickets,
  ticketActions,
  ticketVisibility,
  withinReopenWindow,
} from './ticket.access.js';
import { Ticket } from './ticket.model.js';
import { toTicketDTO } from './ticket.serializer.js';

const HOUR = 60 * 60 * 1000;
const S = TICKET_STATUSES;

registerFileOwner('ticket', async (actor, id) => {
  const ticket = await Ticket.findById(id).select('assignedTo team region createdBy').lean();
  return Boolean(ticket) && canSeeTicket(actor, ticket);
});

const invalid = (field, message) =>
  ApiError.badRequest('Validation failed', { code: 'VALIDATION_ERROR', details: [{ field, message }] });

const LIST_POPULATE = [
  { path: 'customer', select: 'code name city' },
  { path: 'assignedTo', select: 'name' },
  { path: 'warranty', select: 'code productSnapshot.name serialNo' },
];
const DETAIL_POPULATE = [
  ...LIST_POPULATE,
  { path: 'team', select: 'name' },
  { path: 'createdBy', select: 'name' },
  { path: 'resolution.closedBy', select: 'name' },
  { path: 'previousTicket', select: 'number' },
];

const categoryLabel = (key) => TICKET_CATEGORIES.find((category) => category.key === key)?.label ?? key;
const dueFor = (startedAt, category, settings, pausedMs = 0) =>
  new Date(new Date(startedAt).getTime() + (settings.slaHours[category] ?? 24) * HOUR + pausedMs);

// ---- People ---------------------------------------------------------------------------------

/** Roles whose holders work tickets (Super Admin included: they have every permission). */
async function workerRoleIds() {
  const roles = await Role.find({
    $or: [{ permissions: { $in: [P.SERVICE_WORK, P.SERVICE_MANAGE] } }, { isSystem: true }],
  })
    .select('_id')
    .lean();
  return roles.map((role) => role._id);
}

/** An active person who can work tickets, or a 400. */
async function workerOrThrow(userId) {
  const user = await User.findOne({ _id: userId, isActive: true, role: { $in: await workerRoleIds() } })
    .select('name team region')
    .lean();
  if (!user) throw invalid('assignTo', 'That person can’t work tickets');
  return user;
}

const openCounts = async (userIds) =>
  new Map(
    (
      await Ticket.aggregate([
        { $match: { isOpen: true, assignedTo: { $in: userIds } } },
        { $group: { _id: '$assignedTo', open: { $sum: 1 } } },
      ])
    ).map((row) => [String(row._id), row.open]),
  );

/** People a manager can give tickets to (within their scope), with their open tickets. */
export async function ticketPeople(actor) {
  if (!canManageTickets(actor)) return { people: [] };
  const users = await User.find({
    $and: [
      { isActive: true, role: { $in: await workerRoleIds() } },
      scopeFilter(actor, { ownerField: '_id' }),
    ],
  })
    .select('name team')
    .populate({ path: 'team', select: 'name' })
    .sort({ name: 1 })
    .limit(500)
    .lean();
  const counts = await openCounts(users.map((user) => user._id));
  return {
    people: users.map((user) => ({
      id: String(user._id),
      name: user.name,
      team: user.team?.name ?? null,
      openTickets: counts.get(String(user._id)) ?? 0,
    })),
  };
}

/** The team whose queue gets a brand's tickets: from Service settings, else the brand's sales team. */
async function queueTeamFor(brand, settings) {
  const chosen = settings.brandTeams[brand];
  if (chosen) {
    const team = await Team.findOne({ _id: chosen, isActive: true }).select('region').lean();
    if (team) return team;
  }
  return Team.findOne({ brand, kind: 'brand', isActive: true })
    .sort({ leadType: 1, createdAt: 1 }) // 'hotel' < 'retail': prefer the retail team
    .select('region leadType')
    .lean()
    .then(async (team) => {
      if (team?.leadType !== 'hotel') return team;
      return (
        (await Team.findOne({ brand, kind: 'brand', isActive: true, leadType: { $ne: 'hotel' } })
          .select('region')
          .lean()) ?? team
      );
    });
}

/** Auto-assign: the queue team's ticket worker with the fewest open tickets. */
async function pickAssignee(teamId) {
  if (!teamId) return null;
  const roles = await Role.find({ permissions: P.SERVICE_WORK, isSystem: { $ne: true } })
    .select('_id')
    .lean();
  const members = await User.find({
    team: teamId,
    isActive: true,
    role: { $in: roles.map((role) => role._id) },
  })
    .select('name team region')
    .sort({ _id: 1 })
    .lean();
  if (members.length === 0) return null;
  const counts = await openCounts(members.map((member) => member._id));
  return members.reduce((best, member) =>
    (counts.get(String(member._id)) ?? 0) < (counts.get(String(best._id)) ?? 0) ? member : best,
  );
}

/** Managers who should hear about a ticket: service.manage holders whose scope covers it. */
export async function ticketManagers(ticket) {
  const roles = await Role.find({ permissions: P.SERVICE_MANAGE, isSystem: { $ne: true } }).lean();
  const byScope = (scope) => roles.filter((role) => role.scope === scope).map((role) => role._id);
  const or = [{ role: { $in: byScope(SCOPES.ALL) } }];
  if (ticket.team) or.push({ role: { $in: byScope(SCOPES.TEAM) }, team: ticket.team });
  if (ticket.region) or.push({ role: { $in: byScope(SCOPES.REGION) }, region: ticket.region });
  const users = await User.find({ isActive: true, $or: or }).select('_id').lean();
  return users.map((user) => user._id);
}

/** Notification text for staff: number, customer name and city. Never contacts. */
export function staffLine(ticket, customer) {
  const where = [customer?.name, customer?.city].filter(Boolean).join(', ');
  return `${categoryLabel(ticket.category)}${where ? ` · ${where}` : ''}`;
}

const ticketLink = (ticket) => `/tickets/${ticket._id}`;

function notifyAssigned(actor, ticket, customer, { auto = false } = {}) {
  if (!ticket.assignedTo || String(ticket.assignedTo) === String(actor?.id)) return;
  notify([ticket.assignedTo], {
    type: NOTIFICATION_TYPES.TICKET_ASSIGNED,
    title: `Ticket ${ticket.number} is yours`,
    body: staffLine(ticket, customer) + (auto ? ' · assigned automatically' : ''),
    actor: actor?.id ?? null,
    data: { link: ticketLink(ticket), ticketId: String(ticket._id), number: ticket.number },
  });
}

// ---- Reading --------------------------------------------------------------------------------

async function visibleTicket(actor, id, populate = DETAIL_POPULATE) {
  if (!mongoose.isValidObjectId(id)) throw ApiError.notFound('Ticket not found');
  const ticket = await Ticket.findOne({ $and: [{ _id: id }, ticketVisibility(actor)] }).populate(populate);
  if (!ticket) throw ApiError.notFound('Ticket not found');
  return ticket;
}

const EVENT_POPULATE = [{ path: 'actor', select: 'name' }];

export async function getTicket(actor, id) {
  const [ticket, settings] = await Promise.all([visibleTicket(actor, id), getServiceSettings()]);
  const plain = ticket.toObject();
  const { ticketVisitSummary } = await import('./ticket-visit.service.js');
  const [customer, events, files, related, visit] = await Promise.all([
    Customer.findById(plain.customer._id).lean(),
    ServiceEvent.find({ ticket: plain._id }).sort({ at: -1 }).limit(200).populate(EVENT_POPULATE).lean(),
    filesFor('ticket', plain._id),
    Ticket.find({ customer: plain.customer._id, _id: { $ne: plain._id }, isOpen: true })
      .select('number subject status')
      .limit(10)
      .lean(),
    ticketVisitSummary(plain._id),
  ]);
  return {
    ticket: toTicketDTO(plain, { actions: ticketActions(actor, plain, settings) }),
    customer: customer ? toCustomerDTO(customer, actor) : null,
    events: events.map(toServiceEventDTO),
    files,
    otherOpen: related.map((other) => ({
      id: String(other._id),
      number: other.number,
      subject: other.subject,
      status: other.status,
    })),
    reopenWindowDays: settings.reopenWindowDays,
    visit,
  };
}

/** The filter for one tab of the Tickets page. */
function viewFilter(actor, view, now) {
  switch (view) {
    case 'mine':
      return { assignedTo: actor.id, isOpen: true };
    case 'queue':
      return { assignedTo: null, isOpen: true };
    case 'waiting':
      return { status: S.WAITING };
    case 'overdue':
      return { isOpen: true, 'sla.pausedAt': null, 'sla.dueAt': { $lt: now } };
    case 'open':
      return { isOpen: true };
    case 'closed':
      return { isOpen: false };
    default:
      return {};
  }
}

const VIEWS = ['mine', 'queue', 'waiting', 'overdue', 'open', 'closed', 'all'];

async function searchFilter(q) {
  const text = String(q ?? '').trim();
  if (!text) return {};
  const number = text.match(/^t-?(\d{1,9})$/i);
  if (number) return { number: formatCode('T', Number(number[1])) };
  const customers = await Customer.find(customerSearchFilter(text)).select('_id').limit(200).lean();
  return { customer: { $in: customers.map((customer) => customer._id) } };
}

export async function listTickets(actor, query) {
  const now = new Date();
  const view = VIEWS.includes(query.view) ? query.view : 'open';
  const base = [ticketVisibility(actor)];
  if (query.brand) base.push({ brand: query.brand });
  if (query.category) base.push({ category: query.category });
  if (query.customer) base.push({ customer: query.customer });
  if (query.assignedTo) base.push({ assignedTo: query.assignedTo });
  if (query.q) base.push(await searchFilter(query.q));

  const filter = { $and: [...base, viewFilter(actor, view, now)] };
  const sort =
    view === 'closed'
      ? { 'resolution.closedAt': -1 }
      : view === 'all'
        ? { createdAt: -1 }
        : { 'sla.dueAt': 1 };
  const [tickets, total, counts] = await Promise.all([
    Ticket.find(filter)
      .sort({ ...sort, _id: -1 })
      .skip(skipFor(query))
      .limit(query.limit)
      .populate(LIST_POPULATE)
      .lean(),
    Ticket.countDocuments(filter),
    Promise.all(VIEWS.map((key) => Ticket.countDocuments({ $and: [...base, viewFilter(actor, key, now)] }))),
  ]);
  return {
    tickets: tickets.map((ticket) => toTicketDTO(ticket, { now })),
    counts: Object.fromEntries(VIEWS.map((key, index) => [key, counts[index]])),
    pagination: paginationMeta(query, total),
  };
}

/** Menu badges: my open tickets, tickets waiting in my queue, overdue ones I can see. */
export async function ticketCounts(actor) {
  if (!canWorkTickets(actor)) return { mine: 0, queue: 0, overdue: 0 };
  const visible = ticketVisibility(actor);
  const now = new Date();
  const [mine, queue, overdue] = await Promise.all([
    Ticket.countDocuments({ assignedTo: actor.id, isOpen: true }),
    Ticket.countDocuments({ $and: [visible, { assignedTo: null, isOpen: true }] }),
    Ticket.countDocuments({ $and: [visible, viewFilter(actor, 'overdue', now)] }),
  ]);
  return { mine, queue, overdue };
}

// ---- Logging a ticket -----------------------------------------------------------------------

async function customerFor(actor, body) {
  if (body.customerId) {
    const customer = await Customer.findById(body.customerId).lean();
    if (!customer) throw invalid('customerId', 'Customer not found');
    return customer;
  }
  const e164 = normalizeCustomerPhone(body.customer?.phone ?? '');
  if (!e164) throw invalid('customer.phone', 'Enter a valid phone number');
  const existing = await findCustomerByPhone(e164).lean();
  if (existing) return existing;
  const created = await createCustomerRecord(
    actor,
    { ...body.customer, brands: [body.brand] },
    { source: 'ticket' },
  );
  await recordServiceEvent({
    customer: created._id,
    type: 'customer_created',
    actor,
    data: { source: 'ticket' },
  });
  return created.toObject();
}

/** Who a new ticket goes to: { assignee, auto } (assignee null = the team queue). */
async function resolveAssignee(actor, assign, queueTeam) {
  if (!assign || assign === 'me')
    return { assignee: { _id: actor.id, team: actor.teamId, region: actor.regionId } };
  if (assign === 'queue') return { assignee: null };
  if (assign === 'auto') {
    const picked = await pickAssignee(queueTeam?._id);
    return { assignee: picked, auto: Boolean(picked) };
  }
  if (!canManageTickets(actor))
    throw ApiError.forbidden('Only service managers give tickets to someone else');
  return { assignee: await workerOrThrow(assign) };
}

export async function createTicket(actor, body) {
  const settings = await getServiceSettings();
  const customer = await customerFor(actor, body);

  let warranty = null;
  if (body.warrantyId) {
    warranty = await Warranty.findOne({ _id: body.warrantyId, customer: customer._id }).lean();
    if (!warranty) throw invalid('warrantyId', 'That warranty isn’t this customer’s');
  }
  const brand = body.brand ?? warranty?.brand;
  if (!brand) throw invalid('brand', 'Choose the brand');

  let previousTicket = null;
  if (body.previousTicketId) {
    previousTicket = await Ticket.findOne({ _id: body.previousTicketId, customer: customer._id })
      .select('_id')
      .lean();
    if (!previousTicket) throw invalid('previousTicketId', 'That ticket isn’t this customer’s');
  }

  const queueTeam = await queueTeamFor(brand, settings);
  const { assignee, auto } = await resolveAssignee(actor, body.assign, queueTeam);
  const now = new Date();
  const live = TICKET_LIVE_CHANNELS.includes(body.channel);
  const number = formatCode('T', await nextSequence('ticket'));

  const ticket = await Ticket.create({
    number,
    customer: customer._id,
    brand,
    warranty: warranty?._id ?? null,
    product: warranty?.productSnapshot?.name ?? body.product ?? '',
    category: body.category,
    channel: body.channel,
    priority: body.priority ?? 'normal',
    subject: body.subject,
    description: body.description ?? '',
    status: assignee && String(assignee._id) === String(actor.id) ? S.IN_PROGRESS : S.NEW,
    assignedTo: assignee?._id ?? null,
    team: assignee?.team ?? queueTeam?._id ?? actor.teamId ?? null,
    region: assignee?.region ?? queueTeam?.region ?? actor.regionId ?? null,
    sla: {
      startedAt: now,
      dueAt: dueFor(now, body.category, settings),
      firstResponseDueAt: new Date(now.getTime() + settings.firstResponseHours * HOUR),
      firstResponseAt: live ? now : null,
    },
    previousTicket: previousTicket?._id ?? null,
    createdBy: actor.id,
    lastActivityAt: now,
  });

  if (body.attachments?.length) {
    await attachServiceFiles(actor, body.attachments, { type: 'ticket', id: ticket._id });
    ticket.attachments = body.attachments;
    await ticket.save();
  }

  await recordServiceEvent({
    customer: customer._id,
    ticket: ticket._id,
    warranty: warranty?._id,
    type: 'ticket_created',
    actor,
    data: {
      number,
      category: ticket.category,
      channel: ticket.channel,
      previous: previousTicket ? String(previousTicket._id) : null,
    },
    note: ticket.subject,
  });
  if (ticket.assignedTo && String(ticket.assignedTo) !== String(actor.id)) {
    await recordServiceEvent({
      customer: customer._id,
      ticket: ticket._id,
      type: 'ticket_assigned',
      actor,
      data: { to: assignee.name ?? null, auto: Boolean(auto) },
    });
  }
  await Customer.updateOne(
    { _id: customer._id },
    { $set: { lastActivityAt: now }, $addToSet: { brands: brand } },
  );

  notifyAssigned(actor, ticket, customer, { auto });
  emailCustomer(customer, 'ticket_logged', {
    brand,
    ticket,
    details: { number, topic: categoryLabel(ticket.category), dueDay: formatDay(ticket.sla.dueAt) },
  });

  return getTicket(actor, ticket._id);
}

/** "18 Dec 2026" in IST, for customer emails. */
function formatDay(date) {
  const day = istDay(date);
  const [y, m, d] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

// ---- Working a ticket -----------------------------------------------------------------------

/** Loads a ticket for an action, or throws: 404 if not visible, 409/403 if the action isn't allowed. */
export async function forAction(actor, id, action) {
  const [ticket, settings] = await Promise.all([visibleTicket(actor, id, []), getServiceSettings()]);
  const actions = ticketActions(actor, ticket, settings);
  if (!actions[action]) {
    if (action === 'reopen' && actions.followUp) {
      throw ApiError.conflict('Too long since it closed. Log a new ticket linked to this one.', {
        code: 'REOPEN_WINDOW_PASSED',
      });
    }
    if (!ticket.isOpen && !['reopen', 'note', 'attach'].includes(action)) {
      throw ApiError.conflict('This ticket is closed', { code: 'TICKET_CLOSED' });
    }
    throw ApiError.forbidden('You can’t do that on this ticket', { code: 'TICKET_ACTION_NOT_ALLOWED' });
  }
  return { ticket, settings };
}

/**
 * Records a timeline entry, then lets an inspection visit hear about the change (a field
 * executive on the way gets the update; closing cancels a visit that hasn't started).
 * Imported lazily: ticket-visit.service.js builds on this file.
 */
async function event(ticket, type, actor, data, note) {
  const saved = await recordServiceEvent({
    customer: ticket.customer,
    ticket: ticket._id,
    warranty: ticket.warranty,
    type,
    actor,
    data,
    note,
  });
  try {
    const { onTicketChanged } = await import('./ticket-visit.service.js');
    await onTicketChanged(ticket, type, actor);
  } catch (error) {
    logger.warn({ err: error, ticket: String(ticket._id) }, 'Ticket visit update failed');
  }
  return saved;
}

/** Takes an unassigned ticket from the queue. One winner if two people tap at once. */
export async function takeTicket(actor, id) {
  await forAction(actor, id, 'take');
  const now = new Date();
  const taken = await Ticket.findOneAndUpdate(
    { $and: [{ _id: id, isOpen: true, assignedTo: null }, ticketVisibility(actor)] },
    {
      $set: {
        assignedTo: actor.id,
        lastActivityAt: now,
        ...(actor.teamId && { team: actor.teamId, region: actor.regionId ?? null }),
      },
    },
    { new: true },
  );
  if (!taken) throw ApiError.conflict('Someone else took this ticket', { code: 'TICKET_TAKEN' });
  if (taken.status === S.NEW)
    await Ticket.updateOne({ _id: id, status: S.NEW }, { $set: { status: S.IN_PROGRESS } });
  await event(taken, 'ticket_taken', actor);
  return getTicket(actor, id);
}

/** Managers: give the ticket to someone, or back to the queue (userId null). */
export async function assignTicket(actor, id, { userId }) {
  const { ticket, settings } = await forAction(actor, id, 'assign');
  if (String(ticket.assignedTo ?? '') === String(userId ?? '')) return getTicket(actor, id);
  const now = new Date();
  if (userId) {
    const user = await workerOrThrow(userId);
    ticket.assignedTo = user._id;
    ticket.team = user.team ?? ticket.team;
    ticket.region = user.region ?? ticket.region;
    await event(ticket, 'ticket_assigned', actor, { to: user.name });
  } else {
    const queueTeam = await queueTeamFor(ticket.brand, settings);
    ticket.assignedTo = null;
    ticket.team = queueTeam?._id ?? ticket.team;
    ticket.region = queueTeam?.region ?? ticket.region;
    await event(ticket, 'ticket_assigned', actor, { to: null });
  }
  ticket.lastActivityAt = now;
  await ticket.save();
  const customer = await Customer.findById(ticket.customer).select('name city').lean();
  notifyAssigned(actor, ticket, customer);
  return getTicket(actor, id);
}

/** A note, or a logged call. A call (or a note marked "contacted") is the first response. */
export async function addNote(actor, id, { kind, text, outcome, contacted }) {
  const { ticket } = await forAction(actor, id, 'note');
  const now = new Date();
  const set = { lastActivityAt: now };
  const isResponse = kind === 'call' || contacted;
  if (isResponse && !ticket.sla.firstResponseAt && ticket.isOpen) set['sla.firstResponseAt'] = now;
  if (ticket.status === S.NEW && String(ticket.assignedTo) === String(actor.id)) set.status = S.IN_PROGRESS;
  await Ticket.updateOne({ _id: ticket._id }, { $set: set });
  await event(
    ticket,
    kind === 'call' ? 'ticket_call' : 'ticket_note',
    actor,
    kind === 'call' ? { outcome } : contacted ? { contacted: true } : undefined,
    text,
  );
  return getTicket(actor, id);
}

export async function updateTicket(actor, id, changes) {
  const { ticket, settings } = await forAction(actor, id, 'edit');
  const changed = [];
  for (const field of ['priority', 'subject', 'description', 'category']) {
    if (changes[field] !== undefined && changes[field] !== ticket[field]) {
      ticket[field] = changes[field];
      changed.push(field);
    }
  }
  if (
    changes.warrantyId !== undefined &&
    String(changes.warrantyId ?? '') !== String(ticket.warranty ?? '')
  ) {
    if (changes.warrantyId) {
      const warranty = await Warranty.findOne({ _id: changes.warrantyId, customer: ticket.customer }).lean();
      if (!warranty) throw invalid('warrantyId', 'That warranty isn’t this customer’s');
      ticket.warranty = warranty._id;
      ticket.product = warranty.productSnapshot?.name ?? ticket.product;
    } else {
      ticket.warranty = null;
    }
    changed.push('warranty');
  }
  if (changed.length === 0) return getTicket(actor, id);
  // A new category means a new time to resolve, from when the clock started.
  if (changed.includes('category')) {
    ticket.sla.dueAt = dueFor(ticket.sla.startedAt, ticket.category, settings, ticket.sla.pausedMs);
    ticket.sla.escalatedFor = null;
  }
  ticket.lastActivityAt = new Date();
  await ticket.save();
  await event(ticket, 'ticket_updated', actor, { fields: changed });
  return getTicket(actor, id);
}

/** Waiting on someone: pauses the time to resolve until resumed. */
export async function waitTicket(actor, id, { waitingOn, note }) {
  const { ticket } = await forAction(actor, id, 'wait');
  const now = new Date();
  ticket.status = S.WAITING;
  ticket.waitingOn = waitingOn;
  ticket.sla.pausedAt = now;
  ticket.lastActivityAt = now;
  await ticket.save();
  await event(ticket, 'ticket_waiting', actor, { waitingOn }, note);
  return getTicket(actor, id);
}

/** Ends a wait: the due time moves forward by the time spent waiting. */
function unpause(ticket, now) {
  if (!ticket.sla.pausedAt) return 0;
  const paused = Math.max(0, now - ticket.sla.pausedAt);
  ticket.sla.pausedMs = (ticket.sla.pausedMs ?? 0) + paused;
  ticket.sla.dueAt = new Date(ticket.sla.dueAt.getTime() + paused);
  ticket.sla.pausedAt = null;
  return paused;
}

export async function resumeTicket(actor, id, { note } = {}) {
  const { ticket } = await forAction(actor, id, 'resume');
  const now = new Date();
  const paused = unpause(ticket, now);
  ticket.status = ticket.assignedTo ? S.IN_PROGRESS : S.NEW;
  ticket.waitingOn = null;
  ticket.lastActivityAt = now;
  await ticket.save();
  await event(ticket, 'ticket_resumed', actor, { pausedMinutes: Math.round(paused / 60000) }, note);
  return getTicket(actor, id);
}

/** True while a warranty claim linked to the ticket is still open (claims: stage 3). */
async function claimStillOpen(ticket) {
  if (!ticket.claim) return false;
  const Claim = mongoose.models.WarrantyClaim;
  if (!Claim) return false;
  return Boolean(await Claim.exists({ _id: ticket.claim, isOpen: true }));
}

export async function closeTicket(actor, id, { resolution, note, customerMessage }) {
  const { ticket, settings } = await forAction(actor, id, 'close');
  if (await claimStillOpen(ticket)) {
    throw ApiError.conflict('Its warranty claim is still open. The ticket closes when the claim does.', {
      code: 'CLAIM_OPEN',
    });
  }
  const now = new Date();
  unpause(ticket, now);
  ticket.status = S.CLOSED;
  ticket.isOpen = false;
  ticket.waitingOn = null;
  ticket.sla.met = resolution === 'duplicate' ? null : now <= ticket.sla.dueAt;
  ticket.resolution = {
    code: resolution,
    note: note ?? '',
    customerMessage: customerMessage ?? '',
    closedAt: now,
    closedBy: actor.id,
  };
  ticket.lastActivityAt = now;
  await ticket.save();
  await event(ticket, 'ticket_closed', actor, { resolution, met: ticket.sla.met }, note);
  if (customerMessage?.trim()) {
    emailCustomer(ticket.customer, 'ticket_closed', {
      brand: ticket.brand,
      ticket,
      details: {
        number: ticket.number,
        message: customerMessage.trim(),
        reopenDays: settings.reopenWindowDays,
      },
    });
  }
  return getTicket(actor, id);
}

export async function reopenTicket(actor, id, { reason }) {
  const { ticket, settings } = await forAction(actor, id, 'reopen');
  const now = new Date();
  if (!withinReopenWindow(ticket, settings.reopenWindowDays, now)) {
    throw ApiError.conflict('Too long since it closed. Log a new ticket linked to this one.', {
      code: 'REOPEN_WINDOW_PASSED',
    });
  }
  ticket.isOpen = true;
  ticket.status = ticket.assignedTo ? S.IN_PROGRESS : S.NEW;
  ticket.reopenCount = (ticket.reopenCount ?? 0) + 1;
  ticket.resolution = {};
  ticket.escalated = false;
  ticket.sla.startedAt = now;
  ticket.sla.pausedMs = 0;
  ticket.sla.pausedAt = null;
  ticket.sla.dueAt = dueFor(now, ticket.category, settings);
  ticket.sla.met = null;
  ticket.sla.escalatedFor = null;
  ticket.lastActivityAt = now;
  await ticket.save();
  await event(ticket, 'ticket_reopened', actor, null, reason);
  if (ticket.assignedTo && String(ticket.assignedTo) !== String(actor.id)) {
    const customer = await Customer.findById(ticket.customer).select('name city').lean();
    notify([ticket.assignedTo], {
      type: NOTIFICATION_TYPES.TICKET_REOPENED,
      title: `Ticket ${ticket.number} was reopened`,
      body: staffLine(ticket, customer),
      actor: actor.id,
      data: { link: ticketLink(ticket), ticketId: String(ticket._id), number: ticket.number },
    });
  }
  return getTicket(actor, id);
}

export async function addAttachments(actor, id, { fileIds }) {
  const { ticket } = await forAction(actor, id, 'attach');
  await attachServiceFiles(actor, fileIds, { type: 'ticket', id: ticket._id });
  await Ticket.updateOne(
    { _id: ticket._id },
    { $addToSet: { attachments: { $each: fileIds } }, $set: { lastActivityAt: new Date() } },
  );
  await event(ticket, 'ticket_attachment', actor, { count: fileIds.length });
  return getTicket(actor, id);
}
