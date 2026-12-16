/**
 * What the API sends for tickets. Whitelist only; customer contacts are never part of a ticket
 * (the page asks the customer API, which masks them).
 */
import { customerRef } from '#modules/customer/customer.serializer.js';

const idOf = (value) => {
  const id = value?._id ?? value;
  return id ? String(id) : null;
};
const person = (value) => (value?._id ? { id: String(value._id), name: value.name } : null);

export function toTicketDTO(ticket, { actions = null, now = new Date() } = {}) {
  const sla = ticket.sla ?? {};
  const paused = Boolean(sla.pausedAt);
  return {
    id: idOf(ticket),
    number: ticket.number,
    status: ticket.status,
    isOpen: ticket.isOpen,
    escalated: Boolean(ticket.escalated),
    brand: ticket.brand,
    category: ticket.category,
    channel: ticket.channel,
    priority: ticket.priority,
    subject: ticket.subject,
    description: ticket.description ?? '',
    product: ticket.product ?? '',
    source: ticket.source ?? 'customer',
    item: {
      size: ticket.item?.size ?? '',
      quantity: ticket.item?.quantity ?? 1,
      purchaseDay: ticket.item?.purchaseDay ?? null,
      manufactureDay: ticket.item?.manufactureDay ?? null,
      invoiceValue: ticket.item?.invoiceValue ?? null,
      serialNo: ticket.item?.serialNo ?? '',
      dealerName: ticket.item?.dealerName ?? '',
      factory: ticket.item?.factory ?? '',
    },
    fulfilment: {
      solution: ticket.fulfilment?.solution ?? null,
      pickupPartner: ticket.fulfilment?.pickupPartner ?? null,
      pickupDetails: ticket.fulfilment?.pickupDetails ?? '',
      newProductInfo: ticket.fulfilment?.newProductInfo ?? '',
      newSoNumber: ticket.fulfilment?.newSoNumber ?? '',
      dispatchDetails: ticket.fulfilment?.dispatchDetails ?? '',
    },
    payment: {
      paidOn: ticket.payment?.paidOn ?? null,
      mode: ticket.payment?.mode ?? null,
      amount: ticket.payment?.amount ?? null,
    },
    customer: customerRef(ticket.customer) ?? (ticket.customer ? { id: idOf(ticket.customer) } : null),
    warranty: ticket.warranty?._id
      ? {
          id: String(ticket.warranty._id),
          code: ticket.warranty.code,
          product: ticket.warranty.productSnapshot?.name ?? '',
          serialNo: ticket.warranty.serialNo ?? '',
        }
      : ticket.warranty
        ? { id: idOf(ticket.warranty) }
        : null,
    assignedTo: person(ticket.assignedTo),
    assignedAt: ticket.assignedAt ?? null,
    team: ticket.team?._id ? { id: String(ticket.team._id), name: ticket.team.name } : null,
    sla: {
      startedAt: sla.startedAt ?? null,
      dueAt: sla.dueAt ?? null,
      paused,
      pausedAt: sla.pausedAt ?? null,
      overdue: Boolean(ticket.isOpen && !paused && sla.dueAt && new Date(sla.dueAt) < now),
      firstResponseDueAt: sla.firstResponseDueAt ?? null,
      firstResponseAt: sla.firstResponseAt ?? null,
      met: sla.met ?? null,
      breachedAt: sla.breachedAt ?? null,
    },
    resolution: ticket.resolution?.code
      ? {
          code: ticket.resolution.code,
          note: ticket.resolution.note ?? '',
          customerMessage: ticket.resolution.customerMessage ?? '',
          closedAt: ticket.resolution.closedAt,
          closedBy: person(ticket.resolution.closedBy),
        }
      : null,
    reopenCount: ticket.reopenCount ?? 0,
    previousTicket: ticket.previousTicket?._id
      ? { id: String(ticket.previousTicket._id), number: ticket.previousTicket.number }
      : null,
    claim: ticket.claim ? { id: idOf(ticket.claim), code: ticket.claim.code ?? null } : null,
    attachmentCount: ticket.attachments?.length ?? 0,
    createdBy: person(ticket.createdBy),
    createdAt: ticket.createdAt,
    lastActivityAt: ticket.lastActivityAt ?? ticket.updatedAt,
    ...(actions && { actions }),
  };
}
