import mongoose from 'mongoose';

const { ObjectId } = mongoose.Schema.Types;

/**
 * One timeline for customer service: everything that happened to a customer, their warranties,
 * tickets and claims, newest first on each page. `data` holds small facts for the line
 * ("status: waiting → in progress"), never contact details.
 */
export const SERVICE_EVENT_TYPES = Object.freeze([
  'customer_created',
  'customer_updated',
  'customer_imported',
  // Bought through a sales lead (data: { leadId, brand, items, total }).
  'lead_sale',
  'contact_revealed',
  'email_preference',
  'warranty_registered',
  'warranty_updated',
  'warranty_voided',
  'warranty_cancelled',
  'warranty_replaced',
  'ticket_created',
  'ticket_assigned',
  'ticket_taken',
  'ticket_updated',
  'ticket_note',
  'ticket_call',
  // Moved to another stage (data: { from, to, auto?, pickupPartner? }).
  'ticket_status',
  'ticket_escalated',
  'ticket_closed',
  'ticket_reopened',
  'ticket_attachment',
  'visit_scheduled',
  'visit_changed',
  'visit_cancelled',
  'visit_checked_in',
  'visit_reported',
  'visit_missed',
  'email_sent',
  'order_received',
  'order_updated',
  // Claims (stage 3) add their own types here.
]);

const serviceEventSchema = new mongoose.Schema({
  customer: { type: ObjectId, ref: 'Customer', required: true },
  warranty: { type: ObjectId, ref: 'Warranty', default: null },
  ticket: { type: ObjectId, ref: 'Ticket', default: null },
  claim: { type: ObjectId, ref: 'WarrantyClaim', default: null },
  type: { type: String, enum: SERVICE_EVENT_TYPES, required: true },
  actor: { type: ObjectId, ref: 'User', default: null },
  data: { type: mongoose.Schema.Types.Mixed, default: undefined },
  note: { type: String, trim: true, maxlength: 2000, default: '' },
  at: { type: Date, default: Date.now },
});

serviceEventSchema.index({ customer: 1, at: -1 });
serviceEventSchema.index({ warranty: 1, at: -1 });
serviceEventSchema.index({ ticket: 1, at: -1 });
serviceEventSchema.index({ claim: 1, at: -1 });
// Activity logs: everyone's, and one person's, newest first.
serviceEventSchema.index({ at: -1 });
serviceEventSchema.index({ actor: 1, at: -1 });

export const ServiceEvent = mongoose.model('ServiceEvent', serviceEventSchema);

/** A user id from req.user ({ id }), a document id or a string. (An ObjectId has its own `.id`.) */
function actorId(actor) {
  if (!actor) return null;
  if (actor instanceof mongoose.Types.ObjectId || typeof actor === 'string') return actor;
  return actor.id ?? actor._id ?? null;
}

/** Adds one line to the timeline. `actor` is the signed-in user, a user id, or null (system). */
export function recordServiceEvent({ customer, warranty, ticket, claim, type, actor, data, note }) {
  return ServiceEvent.create({
    customer,
    warranty: warranty ?? null,
    ticket: ticket ?? null,
    claim: claim ?? null,
    type,
    actor: actorId(actor),
    data,
    note: note ?? '',
  });
}
