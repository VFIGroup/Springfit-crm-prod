/**
 * Link previews: when a CRM link (a ticket or a customer) is pasted in a chat, the viewer's browser
 * asks for a small card. Nothing is stored in the message; every viewer is checked on their own,
 * with the same rules as the pages themselves (ticket visibility, customer access). Someone who
 * could not open the page gets the same answer as for a link that does not exist, so a card never
 * tells a person that a record exists. Cards carry a title and a line of context only: never a
 * phone number, email or address.
 */
import mongoose from 'mongoose';
import { LEAD_BRANDS } from '#constants/leads.js';
import { TICKET_STATUS_INFO } from '#constants/service.js';
import { canReadCustomers } from '#modules/customer/customer.access.js';
import { Customer } from '#modules/customer/customer.model.js';
import { ticketVisibility } from '#modules/service/ticket.access.js';
import { Ticket } from '#modules/service/ticket.model.js';
import { ApiError } from '#utils/api-error.js';

const notFound = () => ApiError.notFound('Nothing to preview', { code: 'LINK_NOT_AVAILABLE' });
const brandLabel = (key) => LEAD_BRANDS.find((brand) => brand.key === key)?.label ?? key;

async function ticketCard(actor, id) {
  const ticket = await Ticket.findOne({ $and: [{ _id: id }, ticketVisibility(actor)] })
    .select('number subject status customer')
    .populate('customer', 'name')
    .lean();
  if (!ticket) throw notFound();
  const status = TICKET_STATUS_INFO.find((item) => item.key === ticket.status);
  return {
    type: 'ticket',
    id: String(ticket._id),
    path: `/tickets/${ticket._id}`,
    kind: 'Ticket',
    title: `${ticket.number} · ${ticket.subject}`,
    subtitle: ticket.customer?.name ?? '',
    badge: status ? { label: status.label, tone: status.tone } : null,
  };
}

async function customerCard(actor, id) {
  if (!canReadCustomers(actor)) throw notFound();
  const customer = await Customer.findById(id).select('name city state brands').lean();
  if (!customer) throw notFound();
  const place = [customer.city, customer.state].filter(Boolean).join(', ');
  const brands = (customer.brands ?? []).map(brandLabel).join(', ');
  return {
    type: 'customer',
    id: String(customer._id),
    path: `/customers/${customer._id}`,
    kind: 'Customer',
    title: customer.name,
    subtitle: [place, brands].filter(Boolean).join(' · '),
    badge: null,
  };
}

const CARDS = { ticket: ticketCard, customer: customerCard };

export async function linkPreview(actor, { type, id }) {
  if (!mongoose.isValidObjectId(id)) throw notFound();
  return CARDS[type](actor, id);
}
