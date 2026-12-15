/**
 * Who sees which tickets and what they may do with them. One rule (ticketVisibility) is used for
 * lists, details, files and actions, so they can never disagree.
 *
 *  - service.manage: tickets in their scope (Service Manager: all), plus their team's queue.
 *  - service.work:   tickets in their scope (a CCE: their own), the ones they logged, and the
 *                    unassigned tickets in their team's queue (to take).
 */
import { PERMISSIONS as P } from '#constants/permissions.js';
import { SCOPES } from '#constants/scopes.js';
import { hasPermission, isInScope, scopeFilter } from '#utils/access-control.js';

export const TICKET_WORKERS = Object.freeze([P.SERVICE_WORK, P.SERVICE_MANAGE]);

export const canWorkTickets = (actor) => TICKET_WORKERS.some((key) => hasPermission(actor, key));
export const canManageTickets = (actor) => hasPermission(actor, P.SERVICE_MANAGE);

const SCOPE_FIELDS = { ownerField: 'assignedTo' };
const isSet = (value) => value !== null && value !== undefined;
const sameId = (a, b) => isSet(a) && isSet(b) && String(a?._id ?? a) === String(b?._id ?? b);

/** MongoDB filter for the tickets this person may see. Combine with $and. */
export function ticketVisibility(actor) {
  if (!canWorkTickets(actor)) return { _id: null };
  const scoped = scopeFilter(actor, SCOPE_FIELDS);
  if (Object.keys(scoped).length === 0) return {};
  const or = [scoped, { createdBy: actor.id }];
  if (actor.teamId) or.push({ assignedTo: null, team: actor.teamId });
  return { $or: or };
}

/** Same rule for one loaded ticket. */
export function canSeeTicket(actor, ticket) {
  if (!canWorkTickets(actor)) return false;
  if (actor.scope === SCOPES.ALL) return true;
  if (isInScope(actor, ticket, SCOPE_FIELDS)) return true;
  if (sameId(ticket.createdBy, actor.id)) return true;
  return !ticket.assignedTo && isSet(actor.teamId) && sameId(ticket.team, actor.teamId);
}

const DAY = 24 * 60 * 60 * 1000;

/** Whether a closed ticket can still be reopened (else a new one is linked to it). */
export function withinReopenWindow(ticket, reopenWindowDays, now = new Date()) {
  const closedAt = ticket.resolution?.closedAt;
  return Boolean(closedAt) && now - new Date(closedAt) <= reopenWindowDays * DAY;
}

/**
 * What the viewer can do with this ticket; the page shows only these buttons, and every action
 * checks again on the server.
 */
export function ticketActions(actor, ticket, { reopenWindowDays, now = new Date() }) {
  const visible = canSeeTicket(actor, ticket);
  const manager = canManageTickets(actor);
  const mine = sameId(ticket.assignedTo, actor.id);
  const open = ticket.isOpen;
  const handles = open && (mine || manager);
  const reopenable =
    !open &&
    (mine || manager || sameId(ticket.createdBy, actor.id)) &&
    withinReopenWindow(ticket, reopenWindowDays, now);
  return {
    take: visible && open && !ticket.assignedTo,
    assign: visible && open && manager,
    note: visible,
    attach: visible,
    edit: visible && handles,
    wait: visible && handles && ticket.status !== 'waiting',
    resume: visible && handles && ticket.status === 'waiting' && ticket.waitingOn !== 'claim',
    close: visible && handles,
    reopen: visible && reopenable,
    followUp: visible && !open && !reopenable,
    // Send a field executive to the customer to check the issue (ticket-visit.service.js).
    inspect: visible && open && manager,
  };
}
