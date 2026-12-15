import mongoose from 'mongoose';
import {
  SERVICE_BRAND_KEYS,
  TICKET_CATEGORY_KEYS,
  TICKET_CHANNEL_KEYS,
  TICKET_PRIORITY_KEYS,
  TICKET_RESOLUTION_KEYS,
  TICKET_STATUSES,
  TICKET_WAITING_ON_KEYS,
} from '#constants/service.js';

const { ObjectId } = mongoose.Schema.Types;

/**
 * Time to resolve. `dueAt` moves forward by the time spent waiting (pausedMs). The escalation
 * job escalates once per `dueAt` (escalatedFor), so running it twice changes nothing.
 * `met`: closed on or before dueAt (null while open, and for duplicates).
 */
const slaSchema = new mongoose.Schema(
  {
    // When the clock started: logged, or last reopened. dueAt = startedAt + hours + pausedMs.
    startedAt: { type: Date, required: true },
    dueAt: { type: Date, required: true },
    pausedAt: { type: Date, default: null },
    pausedMs: { type: Number, default: 0 },
    firstResponseDueAt: { type: Date, default: null },
    firstResponseAt: { type: Date, default: null },
    met: { type: Boolean, default: null },
    breachedAt: { type: Date, default: null },
    escalatedFor: { type: Date, default: null },
    escalationCount: { type: Number, default: 0 },
  },
  { _id: false },
);

const resolutionSchema = new mongoose.Schema(
  {
    code: { type: String, enum: [...TICKET_RESOLUTION_KEYS, null], default: null },
    // For staff only. Never sent to the customer.
    note: { type: String, trim: true, maxlength: 2000, default: '' },
    // What the customer is told (closing email).
    customerMessage: { type: String, trim: true, maxlength: 2000, default: '' },
    closedAt: { type: Date, default: null },
    closedBy: { type: ObjectId, ref: 'User', default: null },
  },
  { _id: false },
);

/**
 * A customer's request or complaint. new → in_progress ⇄ waiting → closed (reopen within the
 * window). Unassigned tickets sit in their team's queue until someone takes them.
 */
const ticketSchema = new mongoose.Schema(
  {
    number: { type: String, required: true, unique: true },
    customer: { type: ObjectId, ref: 'Customer', required: true },
    brand: { type: String, enum: SERVICE_BRAND_KEYS, required: true },
    warranty: { type: ObjectId, ref: 'Warranty', default: null },
    product: { type: String, trim: true, maxlength: 160, default: '' },
    category: { type: String, enum: TICKET_CATEGORY_KEYS, required: true },
    channel: { type: String, enum: TICKET_CHANNEL_KEYS, required: true },
    priority: { type: String, enum: TICKET_PRIORITY_KEYS, default: 'normal' },
    subject: { type: String, required: true, trim: true, maxlength: 160 },
    description: { type: String, trim: true, maxlength: 4000, default: '' },

    status: { type: String, enum: Object.values(TICKET_STATUSES), default: TICKET_STATUSES.NEW },
    isOpen: { type: Boolean, default: true },
    waitingOn: { type: String, enum: [...TICKET_WAITING_ON_KEYS, null], default: null },
    escalated: { type: Boolean, default: false },

    assignedTo: { type: ObjectId, ref: 'User', default: null },
    team: { type: ObjectId, ref: 'Team', default: null },
    region: { type: ObjectId, ref: 'Region', default: null },

    sla: { type: slaSchema, required: true },
    resolution: { type: resolutionSchema, default: () => ({}) },
    reopenCount: { type: Number, default: 0 },
    previousTicket: { type: ObjectId, ref: 'Ticket', default: null },
    claim: { type: ObjectId, ref: 'WarrantyClaim', default: null },
    lead: { type: ObjectId, ref: 'Lead', default: null },
    attachments: [{ type: ObjectId, ref: 'ServiceFile' }],

    createdBy: { type: ObjectId, ref: 'User', default: null },
    lastActivityAt: { type: Date, default: Date.now },
  },
  { timestamps: true },
);

ticketSchema.index({ assignedTo: 1, isOpen: 1, 'sla.dueAt': 1 });
ticketSchema.index({ team: 1, assignedTo: 1, isOpen: 1 });
ticketSchema.index({ region: 1, isOpen: 1 });
ticketSchema.index({ customer: 1, createdAt: -1 });
ticketSchema.index({ isOpen: 1, 'sla.pausedAt': 1, 'sla.dueAt': 1 });
ticketSchema.index({ createdAt: -1 });

export const Ticket = mongoose.model('Ticket', ticketSchema);
