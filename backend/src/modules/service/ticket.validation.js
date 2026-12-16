import { z } from 'zod';
import {
  PAYMENT_MODE_KEYS,
  PICKUP_PARTNER_KEYS,
  SERVICE_BRAND_KEYS,
  TICKET_ASSIGN_MODES,
  TICKET_CALL_OUTCOME_KEYS,
  TICKET_CATEGORY_KEYS,
  TICKET_CHANNEL_KEYS,
  TICKET_MANUAL_STATUSES,
  TICKET_PRIORITY_KEYS,
  TICKET_RESOLUTION_KEYS,
  TICKET_SOLUTION_KEYS,
  TICKET_SOURCE_KEYS,
  TICKET_STATUSES,
  TICKET_VIEWS,
} from '#constants/service.js';
import { customerFields } from '#modules/customer/customer.validation.js';
import { atLeastOneField, idParams, objectId, paginationQuery } from '#utils/validation.js';

const text = (max) => z.string().trim().max(max, `Keep it under ${max} characters`);
const fileIds = z.array(objectId('File id')).max(12, 'Up to 12 files');

export const ticketIdSchema = { params: idParams('Ticket id') };

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Pick a date');
const optionalDay = z.union([day, z.null(), z.literal('').transform(() => null)]);
const rupees = z.coerce
  .number({ error: 'Enter an amount' })
  .min(0, 'Can’t be negative')
  .max(10_000_000, 'Check the amount');
const optionalRupees = z.union([rupees, z.null(), z.literal('').transform(() => null)]);
const choice = (keys) => z.union([z.enum(keys), z.null(), z.literal('').transform(() => null)]);

/** The product details. On create, quantity and the purchase date are required. */
const itemFields = {
  size: text(60).optional(),
  quantity: z.coerce
    .number({ error: 'Enter the quantity' })
    .int('Whole numbers only')
    .min(1, 'At least 1')
    .max(999),
  // Required (checked in the service): it can come from the linked warranty instead.
  purchaseDay: day.optional(),
  manufactureDay: optionalDay.optional(),
  invoiceValue: optionalRupees.optional(),
  serialNo: text(60).optional(),
  dealerName: text(160).optional(),
  factory: text(80).optional(),
};
const fulfilmentFields = {
  solution: choice(TICKET_SOLUTION_KEYS).optional(),
  pickupPartner: choice(PICKUP_PARTNER_KEYS).optional(),
  pickupDetails: text(1000).optional(),
  newProductInfo: text(1000).optional(),
  newSoNumber: text(60).optional(),
  dispatchDetails: text(1000).optional(),
};
const paymentFields = {
  paidOn: optionalDay.optional(),
  mode: choice(PAYMENT_MODE_KEYS).optional(),
  amount: optionalRupees.optional(),
};

export const listTicketsSchema = {
  query: z.object({
    ...paginationQuery,
    view: z.enum(TICKET_VIEWS).default('open'),
    q: text(80).optional(),
    brand: z.enum(SERVICE_BRAND_KEYS).optional(),
    category: z.enum(TICKET_CATEGORY_KEYS).optional(),
    status: z.enum(Object.values(TICKET_STATUSES)).optional(),
    customer: objectId('Customer id').optional(),
    assignedTo: objectId('User id').optional(),
  }),
};

export const createTicketSchema = {
  body: z
    .object({
      customerId: objectId('Customer id').optional(),
      customer: z.object(customerFields).optional(),
      brand: z.enum(SERVICE_BRAND_KEYS).optional(),
      warrantyId: objectId('Warranty id').optional(),
      product: text(160).optional(),
      source: z.enum(TICKET_SOURCE_KEYS).default('customer'),
      item: z.object(itemFields, { error: 'Add the product details' }),
      category: z.enum(TICKET_CATEGORY_KEYS, { error: 'Pick the nature of complaint' }),
      channel: z.enum(TICKET_CHANNEL_KEYS),
      priority: z.enum(TICKET_PRIORITY_KEYS).default('normal'),
      subject: text(160).min(3, 'Say in a few words what it’s about'),
      description: text(4000).optional(),
      assign: z.union([z.enum(TICKET_ASSIGN_MODES), objectId('User id')]).default('me'),
      attachments: fileIds.optional(),
      previousTicketId: objectId('Ticket id').optional(),
    })
    .refine((body) => body.customerId || body.customer, {
      message: 'Choose or add the customer',
      path: ['customer'],
    })
    .refine((body) => body.brand || body.warrantyId, { message: 'Choose the brand', path: ['brand'] }),
};

export const updateTicketSchema = {
  params: idParams('Ticket id'),
  body: atLeastOneField(
    z.object({
      priority: z.enum(TICKET_PRIORITY_KEYS).optional(),
      category: z.enum(TICKET_CATEGORY_KEYS).optional(),
      channel: z.enum(TICKET_CHANNEL_KEYS).optional(),
      source: z.enum(TICKET_SOURCE_KEYS).optional(),
      brand: z.enum(SERVICE_BRAND_KEYS).optional(),
      product: text(160).optional(),
      subject: text(160).min(3, 'Say in a few words what it’s about').optional(),
      description: text(4000).optional(),
      warrantyId: z.union([objectId('Warranty id'), z.null()]).optional(),
      item: z.object(itemFields).partial().optional(),
      fulfilment: z.object(fulfilmentFields).optional(),
      payment: z.object(paymentFields).optional(),
    }),
  ),
};

export const assignTicketSchema = {
  params: idParams('Ticket id'),
  body: z.object({ userId: z.union([objectId('User id'), z.null()]) }),
};

export const noteSchema = {
  params: idParams('Ticket id'),
  body: z
    .object({
      kind: z.enum(['note', 'call']).default('note'),
      text: text(2000).default(''),
      outcome: z.enum(TICKET_CALL_OUTCOME_KEYS).optional(),
      contacted: z.boolean().optional(),
    })
    .refine((body) => body.kind === 'call' || body.text.length > 0, {
      message: 'Write the note',
      path: ['text'],
    })
    .refine((body) => body.kind !== 'call' || body.outcome, {
      message: 'How did the call go?',
      path: ['outcome'],
    }),
};

/** Move the ticket to another stage (New, Closed and Reopened are set by their own actions). */
export const statusSchema = {
  params: idParams('Ticket id'),
  body: z.object({
    status: z.enum(TICKET_MANUAL_STATUSES, { error: 'Pick a stage' }),
    note: text(1000).optional(),
    pickupPartner: z.enum(PICKUP_PARTNER_KEYS).optional(),
    pickupDetails: text(1000).optional(),
  }),
};

export const closeSchema = {
  params: idParams('Ticket id'),
  body: z.object({
    resolution: z.enum(TICKET_RESOLUTION_KEYS.filter((key) => key !== 'claim_closed')),
    note: text(2000).min(3, 'Write what was done (for the team)'),
    customerMessage: text(2000).optional(),
  }),
};

export const reopenSchema = {
  params: idParams('Ticket id'),
  body: z.object({ reason: text(1000).min(3, 'Say why it’s being reopened') }),
};

export const attachmentsSchema = {
  params: idParams('Ticket id'),
  body: z.object({ fileIds: fileIds.min(1, 'Add a file') }),
};

// ---- Inspection visits (ticket-visit.service.js) ----

const visitDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Pick a day');

export const sendForVisitSchema = {
  params: idParams('Ticket id'),
  body: z.object({
    assignedTo: objectId('Field executive'),
    plannedDate: visitDay,
    note: z.string().trim().max(500).optional(),
  }),
};

export const changeVisitSchema = {
  params: idParams('Ticket id'),
  body: atLeastOneField(
    z.object({ plannedDate: visitDay.optional(), assignedTo: objectId('Field executive').optional() }),
  ),
};

export const cancelVisitSchema = {
  params: idParams('Ticket id'),
  body: z.object({ reason: z.string().trim().min(3, 'Say why (3 characters or more)').max(300) }),
};
