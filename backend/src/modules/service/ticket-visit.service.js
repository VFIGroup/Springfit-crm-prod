/**
 * Inspection visits: the service team sends a field executive to the customer's home to check a
 * ticket's issue. The visit is a Visit with `kind: 'ticket'`, so it appears in the executive's
 * My day and goes through the usual check-in (live photo + GPS); instead of dealer feedback the
 * executive reports an outcome, findings and photos, and the ticket hears about each step.
 *
 * Who does what:
 *   - Service managers (the ticket action `inspect`): send, move or cancel a ticket's visit.
 *   - The executive: only their own ticket visits, through /visits (never /tickets): the ticket's
 *     details and updates, the customer's address, and an audited reveal of the phone while the
 *     visit is planned or under way.
 * Messages (in the app and by email) carry the ticket number, customer name and city, never
 * contact details.
 */
import { AUDIT_ACTIONS } from '#modules/audit/audit-log.model.js';
import { recordAudit } from '#modules/audit/audit.service.js';
import { Customer } from '#modules/customer/customer.model.js';
import { customerContact } from '#modules/customer/customer.serializer.js';
import { toServiceEventDTO } from '#modules/customer/customer.service.js';
import { NOTIFICATION_TYPES } from '#modules/notification/notification.model.js';
import { notify } from '#modules/notification/notification.service.js';
import { User } from '#modules/user/user.model.js';
import { addDays, istDay, listFieldPeople } from '#modules/visit/visit.helpers.js';
import { Visit } from '#modules/visit/visit.model.js';
import { INSPECTION_OUTCOMES, SCHEDULE_AHEAD_DAYS, VISIT_KINDS, VISIT_STATUSES } from '#constants/visits.js';
import { TICKET_CATEGORIES, TICKET_STATUS_INFO, TICKET_STATUSES } from '#constants/service.js';
import { fileLink } from '#services/file-storage.js';
import { ApiError } from '#utils/api-error.js';
import { recordServiceEvent, ServiceEvent } from './service-event.model.js';
import { ServiceFile } from './service-file.model.js';
import { attachServiceFiles, saveServiceFile, toServiceFileDTO } from './service-file.service.js';
import { Ticket } from './ticket.model.js';
import { autoStatus, forAction, getTicket, staffLine, ticketManagers } from './ticket.service.js';

const OPEN = [VISIT_STATUSES.PLANNED, VISIT_STATUSES.IN_PROGRESS];
const dayLabel = new Intl.DateTimeFormat('en-GB', {
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  timeZone: 'UTC',
});
const prettyDay = (day) => (day === istDay() ? 'today' : dayLabel.format(new Date(`${day}T00:00:00Z`)));
const outcomeLabel = (key) => INSPECTION_OUTCOMES.find((outcome) => outcome.key === key)?.label ?? key;
const categoryLabel = (key) => TICKET_CATEGORIES.find((category) => category.key === key)?.label ?? key;
const visitLink = (visitId) => `/field/tickets/${visitId}`;
const ticketLink = (ticket) => `/tickets/${ticket._id}`;

const ticketEvent = (ticket, type, actor, data, note) =>
  recordServiceEvent({
    customer: ticket.customer,
    ticket: ticket._id,
    warranty: ticket.warranty ?? null,
    type,
    actor: actor ?? null,
    data,
    note,
  });

function checkDay(plannedDate) {
  const today = istDay();
  if (!plannedDate || plannedDate < today)
    throw ApiError.badRequest('Pick today or a later day', { code: 'DATE_PAST' });
  if (plannedDate > addDays(today, SCHEDULE_AHEAD_DAYS)) {
    throw ApiError.badRequest(`Pick a day within ${SCHEDULE_AHEAD_DAYS} days`, { code: 'DATE_TOO_FAR' });
  }
}

/** Field executives the manager may send (active, `visit.field`, in their scope). */
export async function fieldPeopleForTickets(actor) {
  const people = await listFieldPeople(actor);
  const busy = await Visit.aggregate([
    {
      $match: {
        kind: VISIT_KINDS.TICKET,
        assignedTo: { $in: people.map((person) => person._id) },
        status: { $in: OPEN },
      },
    },
    { $group: { _id: '$assignedTo', count: { $sum: 1 } } },
  ]);
  const counts = new Map(busy.map((row) => [String(row._id), row.count]));
  return people.map((person) => ({
    id: String(person._id),
    name: person.name,
    team: person.team?.name ?? null,
    openTicketVisits: counts.get(String(person._id)) ?? 0,
  }));
}

async function fieldPersonOrThrow(actor, userId) {
  const [person] = await listFieldPeople(actor, { ids: [userId] });
  if (!person) {
    throw ApiError.badRequest('Pick a field executive from your teams', { code: 'NOT_FIELD_PERSON' });
  }
  return person;
}

const openVisitOf = (ticketId) =>
  Visit.findOne({ ticket: ticketId, kind: VISIT_KINDS.TICKET, status: { $in: OPEN } });

/** The ticket's latest inspection visit for the ticket page (null when it never had one). */
export async function ticketVisitSummary(ticketId) {
  const visit = await Visit.findOne({ ticket: ticketId, kind: VISIT_KINDS.TICKET })
    .sort({ createdAt: -1 })
    .populate('assignedTo', 'name')
    .lean();
  if (!visit) return null;
  return {
    id: String(visit._id),
    status: visit.status,
    plannedDate: visit.plannedDate,
    note: visit.note ?? '',
    assignedTo: visit.assignedTo ? { id: String(visit.assignedTo._id), name: visit.assignedTo.name } : null,
    checkedInAt: visit.checkIn?.at ?? null,
    finishedAt: visit.checkOut?.at ?? null,
    outcome: visit.inspection?.outcome ?? null,
    findings: visit.inspection?.findings ?? '',
    reportedAt: visit.inspection?.reportedAt ?? null,
    photoCount: visit.inspection?.files?.length ?? 0,
    cancelledReason: visit.cancelledReason ?? '',
  };
}

// ---- The service team ------------------------------------------------------------------------

/** Sends a field executive to the customer. One open visit per ticket. */
export async function sendTicketForVisit(actor, ticketId, { assignedTo, plannedDate, note }) {
  const { ticket } = await forAction(actor, ticketId, 'inspect');
  if (await openVisitOf(ticket._id)) {
    throw ApiError.conflict('This ticket already has a visit planned. Move or cancel it instead.', {
      code: 'VISIT_EXISTS',
    });
  }
  checkDay(plannedDate);
  const person = await fieldPersonOrThrow(actor, assignedTo);
  const visit = await Visit.create({
    kind: VISIT_KINDS.TICKET,
    ticket: ticket._id,
    customer: ticket.customer,
    assignedTo: person._id,
    team: person.team?._id ?? person.team ?? null,
    region: person.region ?? null,
    plannedDate,
    source: 'ticket',
    purpose: 'complaint',
    note: note ?? '',
    order: 2000, // after the day's shops
    createdBy: actor.id,
  });
  await Ticket.updateOne({ _id: ticket._id }, { $set: { lastActivityAt: new Date() } });
  await ticketEvent(ticket, 'visit_scheduled', actor, { to: person.name, day: plannedDate }, note);
  await autoStatus(ticket._id, TICKET_STATUSES.ASSIGNED, actor);
  const customer = await Customer.findById(ticket.customer).select('name city').lean();
  await notify([person._id], {
    type: NOTIFICATION_TYPES.TICKET_VISIT_ASSIGNED,
    title: `Visit for ticket ${ticket.number}, ${prettyDay(plannedDate)}`,
    body: `${staffLine(ticket, customer)}${note ? ` · ${note}` : ''}`,
    actor: actor.id,
    data: { link: visitLink(visit._id), visitId: String(visit._id), ticketId: String(ticket._id) },
  });
  return getTicket(actor, ticketId);
}

/** Moves the ticket's planned (or missed) visit to another day, or to another executive. */
export async function changeTicketVisit(actor, ticketId, { plannedDate, assignedTo }) {
  const { ticket } = await forAction(actor, ticketId, 'inspect');
  const visit = await Visit.findOne({
    ticket: ticket._id,
    kind: VISIT_KINDS.TICKET,
    status: { $in: [VISIT_STATUSES.PLANNED, VISIT_STATUSES.MISSED] },
  }).sort({ createdAt: -1 });
  if (!visit) {
    throw ApiError.conflict('There is no planned or missed visit to move', { code: 'VISIT_STATUS' });
  }
  const day = plannedDate ?? visit.plannedDate;
  checkDay(day);
  const person = assignedTo ? await fieldPersonOrThrow(actor, assignedTo) : null;
  const before = { assignedTo: visit.assignedTo, plannedDate: visit.plannedDate };
  const sameDay = day === visit.plannedDate;
  const samePerson = !person || String(person._id) === String(visit.assignedTo);
  if (sameDay && samePerson && visit.status === VISIT_STATUSES.PLANNED) return getTicket(actor, ticketId);

  visit.plannedDate = day;
  visit.status = VISIT_STATUSES.PLANNED;
  if (person) {
    visit.assignedTo = person._id;
    visit.team = person.team?._id ?? person.team ?? null;
    visit.region = person.region ?? null;
  }
  await visit.save();
  const name = person?.name ?? (await User.findById(visit.assignedTo).select('name').lean())?.name;
  await ticketEvent(ticket, 'visit_changed', actor, { to: name, day });
  const customer = await Customer.findById(ticket.customer).select('name city').lean();
  const data = { link: visitLink(visit._id), visitId: String(visit._id), ticketId: String(ticket._id) };
  if (!samePerson) {
    await notify([before.assignedTo], {
      type: NOTIFICATION_TYPES.TICKET_VISIT_CHANGED,
      title: `Visit for ticket ${ticket.number} given to someone else`,
      body: staffLine(ticket, customer),
      actor: actor.id,
      data: { link: '/field/tickets', ticketId: String(ticket._id) },
    });
    await notify([visit.assignedTo], {
      type: NOTIFICATION_TYPES.TICKET_VISIT_ASSIGNED,
      title: `Visit for ticket ${ticket.number}, ${prettyDay(day)}`,
      body: staffLine(ticket, customer),
      actor: actor.id,
      data,
    });
  } else {
    await notify([visit.assignedTo], {
      type: NOTIFICATION_TYPES.TICKET_VISIT_CHANGED,
      title: `Visit for ticket ${ticket.number} moved`,
      body: `${prettyDay(before.plannedDate)} → ${prettyDay(day)} · ${staffLine(ticket, customer)}`,
      actor: actor.id,
      data,
    });
  }
  return getTicket(actor, ticketId);
}

async function cancelOpenVisit(ticket, actor, reason) {
  const visit = await Visit.findOneAndUpdate(
    { ticket: ticket._id, kind: VISIT_KINDS.TICKET, status: VISIT_STATUSES.PLANNED },
    {
      $set: {
        status: VISIT_STATUSES.CANCELLED,
        cancelledReason: reason ?? '',
        cancelledBy: actor?.id ?? null,
        cancelledAt: new Date(),
      },
    },
    { returnDocument: 'after' },
  );
  if (!visit) return null;
  await ticketEvent(ticket, 'visit_cancelled', actor, null, reason);
  const customer = await Customer.findById(ticket.customer).select('name city').lean();
  await notify([visit.assignedTo], {
    type: NOTIFICATION_TYPES.TICKET_VISIT_CHANGED,
    title: `Visit for ticket ${ticket.number} cancelled`,
    body: `${prettyDay(visit.plannedDate)} · ${staffLine(ticket, customer)}${reason ? ` · ${reason}` : ''}`,
    actor: actor?.id ?? null,
    data: { link: '/field/tickets', ticketId: String(ticket._id) },
  });
  return visit;
}

/** Cancels the ticket's planned visit (one already under way can't be cancelled). */
export async function cancelTicketVisit(actor, ticketId, { reason }) {
  const { ticket } = await forAction(actor, ticketId, 'inspect');
  const cancelled = await cancelOpenVisit(ticket, actor, reason);
  if (!cancelled) {
    throw ApiError.conflict('Only a visit that hasn’t started can be cancelled', { code: 'VISIT_STATUS' });
  }
  return getTicket(actor, ticketId);
}

const UPDATE_LABELS = {
  ticket_note: 'New note',
  ticket_call: 'Call logged',
  ticket_updated: 'Ticket details changed',
  ticket_status: 'Stage changed',
  ticket_assigned: 'Ticket reassigned',
  ticket_attachment: 'New files',
  ticket_reopened: 'Reopened',
  ticket_closed: 'Closed',
};

/**
 * Called after each change to a ticket (ticket.service.js): the executive with an open visit for
 * it hears about it, and closing the ticket cancels a visit that hasn't started.
 */
export async function onTicketChanged(ticket, type, actor) {
  if (!UPDATE_LABELS[type]) return;
  if (type === 'ticket_closed') {
    await cancelOpenVisit(ticket, actor, 'The ticket was closed');
  }
  const visit = await openVisitOf(ticket._id).lean();
  if (!visit || String(visit.assignedTo) === String(actor?.id)) return;
  const customer = await Customer.findById(ticket.customer).select('name city').lean();
  await notify([visit.assignedTo], {
    type: NOTIFICATION_TYPES.TICKET_VISIT_UPDATE,
    title: `Ticket ${ticket.number}: ${UPDATE_LABELS[type].toLowerCase()}`,
    body: staffLine(ticket, customer),
    actor: actor?.id ?? null,
    data: { link: visitLink(visit._id), visitId: String(visit._id), ticketId: String(ticket._id) },
  });
}

/** Visits the midnight job just marked missed: the ticket people hear about it. */
export async function onTicketVisitsMissed(visitIds) {
  const visits = await Visit.find({ _id: { $in: visitIds }, kind: VISIT_KINDS.TICKET })
    .populate('assignedTo', 'name')
    .lean();
  for (const visit of visits) {
    const ticket = await Ticket.findById(visit.ticket).lean();
    if (!ticket) continue;
    await ticketEvent(ticket, 'visit_missed', null, {
      who: visit.assignedTo?.name ?? null,
      day: visit.plannedDate,
    });
    const customer = await Customer.findById(ticket.customer).select('name city').lean();
    const people = [ticket.assignedTo, ...(await ticketManagers(ticket))].filter(Boolean);
    await notify(unique(people), {
      type: NOTIFICATION_TYPES.TICKET_VISIT_MISSED,
      title: `Visit for ticket ${ticket.number} was missed`,
      body: `${visit.assignedTo?.name ?? 'The field executive'} · ${prettyDay(visit.plannedDate)} · ${staffLine(ticket, customer)}`,
      actor: null,
      data: { link: ticketLink(ticket), ticketId: String(ticket._id), number: ticket.number },
    });
  }
}

const unique = (ids) => [...new Map(ids.map((id) => [String(id), id])).values()];

// ---- The field executive ---------------------------------------------------------------------

/** The executive's own ticket visit, or 404. */
async function myTicketVisit(actor, visitId) {
  const visit = await Visit.findOne({ _id: visitId, kind: VISIT_KINDS.TICKET }).lean();
  if (!visit || String(visit.assignedTo) !== String(actor.id)) throw ApiError.notFound('Visit not found');
  return visit;
}

function visitShape(visit, ticket, customer) {
  return {
    id: String(visit._id),
    status: visit.status,
    plannedDate: visit.plannedDate,
    note: visit.note ?? '',
    ticket: ticket ? { id: String(ticket._id), number: ticket.number, category: ticket.category } : null,
    customer: customer ? { name: customer.name, city: customer.city ?? '' } : null,
    checkedInAt: visit.checkIn?.at ?? null,
    outcome: visit.inspection?.outcome ?? null,
    reportedAt: visit.inspection?.reportedAt ?? null,
  };
}

/** The executive's ticket visits: today's, upcoming ones, and the last 30 days' finished ones. */
export async function myTicketVisits(actor) {
  const today = istDay();
  const visits = await Visit.find({
    assignedTo: actor.id,
    kind: VISIT_KINDS.TICKET,
    plannedDate: { $gte: addDays(today, -30) },
  })
    .sort({ plannedDate: 1, createdAt: 1 })
    .limit(300)
    .lean();
  const [tickets, customers] = await Promise.all([
    Ticket.find({ _id: { $in: visits.map((visit) => visit.ticket) } })
      .select('number category')
      .lean(),
    Customer.find({ _id: { $in: visits.map((visit) => visit.customer) } })
      .select('name city')
      .lean(),
  ]);
  const byId = (list) => new Map(list.map((item) => [String(item._id), item]));
  const ticketMap = byId(tickets);
  const customerMap = byId(customers);
  const shaped = visits.map((visit) =>
    visitShape(visit, ticketMap.get(String(visit.ticket)), customerMap.get(String(visit.customer))),
  );
  return {
    today: shaped.filter((visit) => visit.plannedDate === today && visit.status !== VISIT_STATUSES.CANCELLED),
    upcoming: shaped.filter((visit) => visit.plannedDate > today && visit.status === VISIT_STATUSES.PLANNED),
    done: shaped
      .filter((visit) => visit.plannedDate < today && visit.status !== VISIT_STATUSES.PLANNED)
      .reverse(),
  };
}

/** What the executive needs at the customer's door: the ticket, the address, the updates. */
export async function ticketForVisit(actor, visitId) {
  const visit = await myTicketVisit(actor, visitId);
  const [ticket, customer, events, files] = await Promise.all([
    Ticket.findById(visit.ticket).lean(),
    Customer.findById(visit.customer).lean(),
    ServiceEvent.find({ ticket: visit.ticket, type: { $ne: 'contact_revealed' } })
      .sort({ at: -1 })
      .limit(30)
      .populate({ path: 'actor', select: 'name' })
      .lean(),
    ServiceFile.find({ _id: { $in: visit.inspection?.files ?? [] } })
      .sort({ createdAt: 1 })
      .lean(),
  ]);
  const open = OPEN.includes(visit.status);
  return {
    visit: visitShape(visit, ticket, customer),
    ticket: ticket
      ? {
          id: String(ticket._id),
          number: ticket.number,
          category: ticket.category,
          categoryLabel: categoryLabel(ticket.category),
          subject: ticket.subject,
          description: ticket.description ?? '',
          product: ticket.product ?? '',
          size: ticket.item?.size ?? '',
          quantity: ticket.item?.quantity ?? 1,
          purchaseDay: ticket.item?.purchaseDay ?? null,
          serialNo: ticket.item?.serialNo ?? '',
          priority: ticket.priority,
          status: ticket.status,
          statusLabel: TICKET_STATUS_INFO.find((info) => info.key === ticket.status)?.label ?? ticket.status,
          isOpen: ticket.isOpen,
        }
      : null,
    customer: customer
      ? {
          name: customer.name,
          city: customer.city ?? '',
          state: customer.state ?? '',
          pincode: customer.pincode ?? '',
          // The address is how the executive finds the home: shown only while the visit is open.
          address: open && customer.addressEnc ? customerContact(customer).address : null,
          canCall: open && Boolean(customer.phoneEnc),
        }
      : null,
    inspection: {
      outcome: visit.inspection?.outcome ?? null,
      findings: visit.inspection?.findings ?? '',
      updatedAt: visit.inspection?.updatedAt ?? null,
      reportedAt: visit.inspection?.reportedAt ?? null,
      files: files.map(toServiceFileDTO),
    },
    updates: events.map(toServiceEventDTO),
  };
}

/** The customer's phone for the executive's open visit; each reveal is audited on the ticket. */
export async function revealVisitContact(actor, visitId, requestInfo) {
  const visit = await myTicketVisit(actor, visitId);
  if (!OPEN.includes(visit.status)) {
    throw ApiError.conflict('The customer’s phone is only shown while the visit is open', {
      code: 'VISIT_STATUS',
    });
  }
  const customer = await Customer.findById(visit.customer).lean();
  if (!customer) throw ApiError.notFound('Customer not found');
  await recordAudit({
    actor,
    action: AUDIT_ACTIONS.CUSTOMER_CONTACT_REVEAL,
    target: { type: 'customer', id: customer._id },
    requestInfo,
  });
  await recordServiceEvent({
    customer: customer._id,
    ticket: visit.ticket,
    type: 'contact_revealed',
    actor,
    data: { via: 'ticket_visit' },
  });
  const { phone, phoneDial, altPhone, altPhoneDial } = customerContact(customer);
  return { phone, phoneDial, altPhone, altPhoneDial };
}

const REPORTABLE = [VISIT_STATUSES.IN_PROGRESS, VISIT_STATUSES.COMPLETED];

/** The outcome and findings, saved as the executive types (only after checking in). */
export async function saveInspection(actor, visitId, { outcome, findings }) {
  const visit = await myTicketVisit(actor, visitId);
  if (!REPORTABLE.includes(visit.status) || visit.inspection?.reportedAt) {
    throw ApiError.conflict(
      visit.inspection?.reportedAt ? 'This report is already sent' : 'Check in at the customer first',
      { code: 'VISIT_STATUS' },
    );
  }
  const set = { 'inspection.updatedAt': new Date() };
  if (outcome !== undefined) set['inspection.outcome'] = outcome;
  if (findings !== undefined) set['inspection.findings'] = findings;
  await Visit.updateOne({ _id: visit._id }, { $set: set });
  return ticketForVisit(actor, visitId);
}

const MAX_INSPECTION_PHOTOS = 10;

/** A photo of the problem: saved as a file of the ticket, so the service team sees it too. */
export async function addInspectionPhoto(actor, visitId, buffer) {
  const visit = await myTicketVisit(actor, visitId);
  if (visit.status !== VISIT_STATUSES.IN_PROGRESS) {
    throw ApiError.conflict('Add photos while you are at the customer', { code: 'VISIT_STATUS' });
  }
  if ((visit.inspection?.files?.length ?? 0) >= MAX_INSPECTION_PHOTOS) {
    throw ApiError.badRequest(`${MAX_INSPECTION_PHOTOS} photos at most`, { code: 'TOO_MANY_PHOTOS' });
  }
  const file = await saveServiceFile(actor, buffer, { kind: 'photo', name: 'Inspection photo' });
  await attachServiceFiles(actor, [file.id], { type: 'ticket', id: visit.ticket });
  await Promise.all([
    Visit.updateOne({ _id: visit._id }, { $push: { 'inspection.files': file.id } }),
    Ticket.updateOne(
      { _id: visit.ticket },
      { $addToSet: { attachments: file.id }, $set: { lastActivityAt: new Date() } },
    ),
  ]);
  return ticketForVisit(actor, visitId);
}

/** A short-lived link to one of the visit's photos. */
export async function inspectionPhotoLink(actor, visitId, fileId) {
  const visit = await myTicketVisit(actor, visitId);
  if (!(visit.inspection?.files ?? []).some((id) => String(id) === String(fileId))) {
    throw ApiError.notFound('File not found');
  }
  const doc = await ServiceFile.findById(fileId).lean();
  if (!doc) throw ApiError.notFound('File not found');
  const { url, expiresAt } = await fileLink(doc.file, { contentType: doc.mime });
  return { id: String(doc._id), url, expiresAt, mime: doc.mime, name: doc.name };
}

// ---- Hooks from the visit flow (visit.service.js) ---------------------------------------------

/** After check-in at the customer. */
export async function afterTicketCheckIn(visit, actor) {
  const ticket = await Ticket.findById(visit.ticket).lean();
  if (ticket) await ticketEvent(ticket, 'visit_checked_in', actor);
}

/** Before check-out: the report must be complete (a photo when the issue is confirmed). */
export function assertInspectionReady(visit) {
  const { outcome, findings, files } = visit.inspection ?? {};
  if (!outcome) throw ApiError.badRequest('Choose what you found', { code: 'INSPECTION_OUTCOME' });
  if (!findings || findings.trim().length < 5) {
    throw ApiError.badRequest('Write what you saw (a few words at least)', { code: 'INSPECTION_FINDINGS' });
  }
  if (outcome === 'confirmed' && !(files?.length > 0)) {
    throw ApiError.badRequest('Add a photo of the problem', { code: 'INSPECTION_PHOTO' });
  }
}

/** After check-out: the report goes on the ticket and to its assignee and the service managers. */
export async function afterTicketReported(visit, actor) {
  const now = new Date();
  await Visit.updateOne({ _id: visit._id }, { $set: { 'inspection.reportedAt': now } });
  const ticket = await Ticket.findById(visit.ticket).lean();
  if (!ticket) return;
  const { outcome, findings, files } = visit.inspection ?? {};
  await Ticket.updateOne({ _id: ticket._id }, { $set: { lastActivityAt: now } });
  await ticketEvent(
    ticket,
    'visit_reported',
    actor,
    { outcome, outcomeLabel: outcomeLabel(outcome), photos: files?.length ?? 0 },
    findings,
  );
  await autoStatus(ticket._id, TICKET_STATUSES.VISITED, actor);
  const customer = await Customer.findById(ticket.customer).select('name city').lean();
  const people = unique([ticket.assignedTo, ...(await ticketManagers(ticket))].filter(Boolean)).filter(
    (id) => String(id) !== String(actor.id),
  );
  await notify(people, {
    type: NOTIFICATION_TYPES.TICKET_VISIT_REPORTED,
    title: `Visit report for ticket ${ticket.number}: ${outcomeLabel(outcome)}`,
    body: `${actor.name} · ${staffLine(ticket, customer)}`,
    actor: actor.id,
    data: { link: ticketLink(ticket), ticketId: String(ticket._id), number: ticket.number },
  });
}
