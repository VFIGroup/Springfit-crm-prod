/**
 * Every 5 minutes: open tickets past their time to resolve (and not waiting) are escalated once
 * per due time. The assignee and the service managers who cover the ticket hear about it, in the
 * CRM and by email. Safe to run again and again: the update only wins once per due time.
 */
import { logger } from '#config/logger.js';
import { TICKET_CATEGORIES } from '#constants/service.js';
import { Customer } from '#modules/customer/customer.model.js';
import { NOTIFICATION_TYPES } from '#modules/notification/notification.model.js';
import { notify } from '#modules/notification/notification.service.js';
import { inBackground } from '#utils/background-work.js';
import { recordServiceEvent } from './service-event.model.js';
import { Ticket } from './ticket.model.js';
import { ticketManagers } from './ticket.service.js';

const MINUTE = 60 * 1000;
const categoryLabel = (key) => TICKET_CATEGORIES.find((category) => category.key === key)?.label ?? key;

/** @returns number of tickets escalated */
export async function escalateOverdueTickets(now = new Date()) {
  const overdue = await Ticket.find({
    isOpen: true,
    'sla.pausedAt': null,
    'sla.dueAt': { $lte: now },
    $expr: { $ne: ['$sla.escalatedFor', '$sla.dueAt'] },
  })
    .select('number customer category assignedTo team region sla warranty')
    .limit(500)
    .lean();

  let escalated = 0;
  for (const ticket of overdue) {
    const won = await Ticket.updateOne(
      { _id: ticket._id, 'sla.dueAt': ticket.sla.dueAt, 'sla.escalatedFor': ticket.sla.escalatedFor ?? null },
      {
        $set: {
          escalated: true,
          'sla.escalatedFor': ticket.sla.dueAt,
          'sla.breachedAt': ticket.sla.breachedAt ?? now,
        },
        $inc: { 'sla.escalationCount': 1 },
      },
    );
    if (won.modifiedCount === 0) continue;
    escalated += 1;

    await recordServiceEvent({
      customer: ticket.customer,
      ticket: ticket._id,
      type: 'ticket_escalated',
      actor: null,
      data: { dueAt: ticket.sla.dueAt },
    });
    const [managers, customer] = await Promise.all([
      ticketManagers(ticket),
      Customer.findById(ticket.customer).select('name city').lean(),
    ]);
    const where = [customer?.name, customer?.city].filter(Boolean).join(', ');
    notify([ticket.assignedTo, ...managers], {
      type: NOTIFICATION_TYPES.TICKET_ESCALATED,
      title: `Ticket ${ticket.number} is overdue`,
      body: `${categoryLabel(ticket.category)}${where ? ` · ${where}` : ''}${ticket.assignedTo ? '' : ' · nobody has taken it yet'}`,
      data: { link: `/tickets/${ticket._id}`, ticketId: String(ticket._id), number: ticket.number },
    });
  }
  return escalated;
}

let timer = null;

export function startTicketJobs() {
  const run = () =>
    inBackground(escalateOverdueTickets())
      .then((count) => {
        if (count > 0) logger.info(`Tickets: ${count} overdue ticket(s) escalated`);
      })
      .catch((error) => logger.error({ err: error }, 'Ticket jobs failed'));
  const first = setTimeout(run, MINUTE);
  first.unref();
  timer = setInterval(run, 5 * MINUTE);
  timer.unref();
}

export function stopTicketJobs() {
  if (timer) clearInterval(timer);
  timer = null;
}
