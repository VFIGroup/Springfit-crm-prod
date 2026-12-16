/**
 * Customers: search, add, edit, contact reveal (audited, daily limit), email preference and the
 * service timeline. Contact details are only ever stored encrypted (utils/contact.js).
 */
import { PERMISSIONS as P } from '#constants/permissions.js';
import { AUDIT_ACTIONS } from '#modules/audit/audit-log.model.js';
import { recordAudit } from '#modules/audit/audit.service.js';
import { checkRevealLimit } from '#modules/audit/reveal-limit.js';
import { leadScopeFilter, LEAD_LIST_POPULATE } from '#modules/lead/lead.access.js';
import { Lead } from '#modules/lead/lead.model.js';
import { toLeadDTO } from '#modules/lead/lead.serializer.js';
import { recordServiceEvent, ServiceEvent } from '#modules/service/service-event.model.js';
import { formatCode, nextSequence } from '#modules/system/counter.model.js';
import { hasPermission } from '#utils/access-control.js';
import { ApiError } from '#utils/api-error.js';
import {
  emailFields,
  emailHashFor,
  nameKeysFor,
  normalizeEmail,
  phoneFields,
  phoneHashFor,
} from '#utils/contact.js';
import { encryptField } from '#utils/field-encryption.js';
import { paginationMeta, skipFor } from '#utils/pagination.js';
import { normalizeCustomerPhone, normalizePhone } from '#utils/phone.js';
import { escapeRegex } from '#utils/string.js';
import { canSeeFullContact } from './customer.access.js';
import { Customer } from './customer.model.js';
import { customerContact, toCustomerDTO, toWarrantyDTO } from './customer.serializer.js';
import { Warranty } from './warranty.model.js';

const invalid = (field, message) =>
  ApiError.badRequest('Validation failed', { code: 'VALIDATION_ERROR', details: [{ field, message }] });

/** E.164 from what was typed, or a 400 naming the field. Empty stays null. */
function phoneOrThrow(raw, field) {
  if (raw === undefined || raw === null || String(raw).trim() === '') return null;
  const e164 = normalizeCustomerPhone(raw);
  if (!e164) throw invalid(field, 'Enter a valid phone number');
  return e164;
}

/** The customer with this phone number (as their main or second number), or null. */
export function findCustomerByPhone(e164) {
  const hash = phoneHashFor(e164);
  return Customer.findOne({ $or: [{ phoneHash: hash }, { altPhoneHash: hash }] });
}

function alreadyExists(customer) {
  return ApiError.conflict(`This number belongs to ${customer.name} (${customer.code})`, {
    code: 'CUSTOMER_EXISTS',
    details: [{ field: 'phone', message: 'Already a customer', customerId: String(customer._id) }],
  });
}

/** Mongo filter for a search box: code, phone, email, pincode or the start of a name. */
export function customerSearchFilter(q) {
  const text = String(q ?? '').trim();
  if (!text) return {};
  const code = text.match(/^c-?(\d{1,9})$/i);
  if (code) return { code: formatCode('C', Number(code[1])) };
  if (text.includes('@')) return { emailHash: emailHashFor(normalizeEmail(text)) };
  if (/^\d{6}$/.test(text)) return { pincode: text };
  if (/^[\d\s+()-]{7,}$/.test(text)) {
    const e164 = normalizePhone(text);
    if (!e164) return { _id: null };
    const hash = phoneHashFor(e164);
    return { $or: [{ phoneHash: hash }, { altPhoneHash: hash }] };
  }
  const words = text.toLowerCase().split(/\s+/).filter(Boolean).slice(0, 4);
  return { $and: words.map((word) => ({ nameKeys: { $regex: `^${escapeRegex(word)}` } })) };
}

export async function listCustomers(actor, query) {
  const filter = { $and: [customerSearchFilter(query.q)] };
  if (query.brand) filter.$and.push({ brands: query.brand });
  if (query.city) filter.$and.push({ city: new RegExp(`^${escapeRegex(query.city)}$`, 'i') });

  const [customers, total] = await Promise.all([
    Customer.find(filter).sort({ lastActivityAt: -1 }).skip(skipFor(query)).limit(query.limit).lean(),
    Customer.countDocuments(filter),
  ]);
  const counts = await Warranty.aggregate([
    {
      $match: { customer: { $in: customers.map((customer) => customer._id) }, status: { $ne: 'cancelled' } },
    },
    { $group: { _id: '$customer', count: { $sum: 1 } } },
  ]);
  const warrantyCount = new Map(counts.map((entry) => [String(entry._id), entry.count]));
  return {
    customers: customers.map((customer) => ({
      ...toCustomerDTO(customer, actor),
      warrantyCount: warrantyCount.get(String(customer._id)) ?? 0,
    })),
    pagination: paginationMeta(query, total),
  };
}

/** For "who is calling?": the customer with this number and their warranties, or null. */
export async function lookupByPhone(actor, phone) {
  const e164 = phoneOrThrow(phone, 'phone');
  if (!e164) throw invalid('phone', 'Enter a phone number');
  const customer = await findCustomerByPhone(e164).lean();
  if (!customer) return { customer: null, warranties: [] };
  const warranties = await Warranty.find({ customer: customer._id, status: { $ne: 'cancelled' } })
    .sort({ purchaseDay: -1 })
    .limit(20)
    .lean();
  return {
    customer: toCustomerDTO(customer, actor),
    warranties: warranties.map((warranty) => toWarrantyDTO({ ...warranty, customer })),
  };
}

/**
 * Creates a customer record. Used by the API, warranty registration, tickets and imports.
 * Throws 409 CUSTOMER_EXISTS when the number is already a customer's.
 */
export async function createCustomerRecord(actor, input, { source = 'manual', importBatch = null } = {}) {
  const phone = phoneOrThrow(input.phone, 'phone');
  if (!phone) throw invalid('phone', 'Phone number is required');
  const altPhone = phoneOrThrow(input.altPhone, 'altPhone');
  const existing = await findCustomerByPhone(phone).lean();
  if (existing) throw alreadyExists(existing);

  const code = formatCode('C', await nextSequence('customer'));
  try {
    return await Customer.create({
      code,
      name: input.name.trim().replace(/\s+/g, ' '),
      nameKeys: nameKeysFor(input.name),
      ...phoneFields(phone),
      ...phoneFields(altPhone && altPhone !== phone ? altPhone : null, 'altPhone'),
      ...emailFields(input.email),
      addressEnc: input.address?.trim() ? encryptField(input.address.trim()) : null,
      city: input.city ?? '',
      state: input.state ?? '',
      pincode: input.pincode ?? '',
      brands: input.brands ?? [],
      emailUpdates: input.emailUpdates ?? true,
      source,
      lead: input.leadId ?? null,
      importBatch,
      notes: input.notes ?? '',
      createdBy: actor?.id ?? null,
    });
  } catch (error) {
    if (error?.code === 11000 && error.keyPattern?.phoneHash) {
      throw alreadyExists(
        (await findCustomerByPhone(phone).lean()) ?? { name: 'another customer', code: '' },
      );
    }
    throw error;
  }
}

/**
 * Update for a known customer from an import or an online order: fills empty fields only (email,
 * address, city, state, pincode, second phone) and adds the brand. Never replaces what's there.
 */
export function fillBlanksUpdate(existing, input, brand) {
  const set = {};
  if (!existing.emailEnc && input.email) Object.assign(set, emailFields(input.email));
  if (!existing.addressEnc && input.address) set.addressEnc = encryptField(input.address);
  for (const field of ['city', 'state', 'pincode']) {
    if (!existing[field] && input[field]) set[field] = input[field];
  }
  const alt = input.altPhone ? normalizePhone(input.altPhone) : null;
  if (!existing.altPhoneEnc && alt && phoneHashFor(alt) !== existing.phoneHash) {
    Object.assign(set, phoneFields(alt, 'altPhone'));
  }
  const update = { $set: { ...set, lastActivityAt: new Date() } };
  if (brand) update.$addToSet = { brands: brand };
  return update;
}

export async function createCustomer(actor, input) {
  const customer = await createCustomerRecord(actor, input, { source: 'manual' });
  await recordServiceEvent({ customer: customer._id, type: 'customer_created', actor });
  return toCustomerDTO(customer, actor);
}

async function findCustomer(id) {
  const customer = await Customer.findById(id);
  if (!customer) throw ApiError.notFound('Customer not found');
  return customer;
}

export async function getCustomer(actor, id) {
  const customer = await findCustomer(id);
  const warranties = await Warranty.find({ customer: customer._id })
    .sort({ purchaseDay: -1 })
    .populate([
      { path: 'dealer', select: 'name code city' },
      { path: 'product', select: 'name code' },
    ])
    .lean();
  const plain = customer.toObject();
  return {
    customer: toCustomerDTO(plain, actor),
    warranties: warranties.map((warranty) => toWarrantyDTO({ ...warranty, customer: plain })),
    canReveal: !canSeeFullContact(actor),
  };
}

const CONTACT_FIELDS = ['phone', 'altPhone', 'email', 'address'];
const PLAIN_FIELDS = ['name', 'city', 'state', 'pincode', 'brands', 'notes'];

export async function updateCustomer(actor, id, updates, requestInfo) {
  const customer = await findCustomer(id);
  const changed = [];

  if (updates.phone !== undefined) {
    const phone = phoneOrThrow(updates.phone, 'phone');
    if (!phone) throw invalid('phone', 'Phone number is required');
    if (phoneHashFor(phone) !== customer.phoneHash) {
      const other = await findCustomerByPhone(phone).lean();
      if (other && String(other._id) !== String(customer._id)) throw alreadyExists(other);
      customer.set(phoneFields(phone));
      changed.push('phone');
    }
  }
  if (updates.altPhone !== undefined) {
    const altPhone = phoneOrThrow(updates.altPhone, 'altPhone');
    const hash = altPhone ? phoneHashFor(altPhone) : null;
    if (hash !== customer.altPhoneHash) {
      customer.set(phoneFields(hash === customer.phoneHash ? null : altPhone, 'altPhone'));
      changed.push('altPhone');
    }
  }
  if (updates.email !== undefined) {
    const fields = emailFields(updates.email);
    if (fields.emailHash !== customer.emailHash) {
      customer.set(fields);
      changed.push('email');
    }
  }
  if (updates.address !== undefined) {
    const address = updates.address?.trim() ?? '';
    customer.addressEnc = address ? encryptField(address) : null;
    changed.push('address');
  }
  for (const field of PLAIN_FIELDS) {
    if (updates[field] === undefined) continue;
    const before = JSON.stringify(customer[field]);
    customer[field] = field === 'name' ? updates.name.trim().replace(/\s+/g, ' ') : updates[field];
    if (field === 'name') customer.nameKeys = nameKeysFor(updates.name);
    if (JSON.stringify(customer[field]) !== before) changed.push(field);
  }
  if (changed.length === 0) return toCustomerDTO(customer.toObject(), actor);

  customer.lastActivityAt = new Date();
  await customer.save();
  // Which fields changed, never their values (contact details stay out of the logs).
  await recordAudit({
    actor,
    action: AUDIT_ACTIONS.CUSTOMER_UPDATE,
    target: { type: 'customer', id: customer._id },
    changes: { fields: changed },
    requestInfo,
  });
  await recordServiceEvent({
    customer: customer._id,
    type: 'customer_updated',
    actor,
    data: { fields: changed.map((field) => (CONTACT_FIELDS.includes(field) ? `${field} (changed)` : field)) },
  });
  return toCustomerDTO(customer.toObject(), actor);
}

/**
 * Full phone, email and address for one customer. Logged; without customer.contact.view it
 * counts towards the daily reveal limit shared with lead phone numbers.
 */
export async function revealContact(actor, id, requestInfo) {
  const customer = await Customer.findById(id).lean();
  if (!customer) throw ApiError.notFound('Customer not found');
  const unlimited = canSeeFullContact(actor);
  const limit = unlimited ? null : await checkRevealLimit(actor, customer._id);

  await recordAudit({
    actor,
    action: AUDIT_ACTIONS.CUSTOMER_CONTACT_REVEAL,
    target: { type: 'customer', id: customer._id },
    requestInfo,
  });
  await recordServiceEvent({ customer: customer._id, type: 'contact_revealed', actor });
  return { ...customerContact(customer), remaining: limit?.remaining ?? null, limit: limit?.limit ?? null };
}

/** Turns service emails on or off for a customer (staff can do it on the customer's behalf). */
export async function setEmailPreference(actor, id, emailUpdates) {
  const customer = await findCustomer(id);
  if (customer.emailUpdates === emailUpdates) return toCustomerDTO(customer.toObject(), actor);
  customer.emailUpdates = emailUpdates;
  customer.emailOptOutAt = emailUpdates ? null : new Date();
  await customer.save();
  await recordServiceEvent({
    customer: customer._id,
    type: 'email_preference',
    actor,
    data: { emailUpdates },
  });
  return toCustomerDTO(customer.toObject(), actor);
}

const EVENT_POPULATE = [
  { path: 'actor', select: 'name' },
  { path: 'warranty', select: 'code' },
  { path: 'ticket', select: 'number' },
];

export function toServiceEventDTO(event) {
  return {
    id: String(event._id),
    type: event.type,
    at: event.at,
    actor: event.actor?._id ? { id: String(event.actor._id), name: event.actor.name } : null,
    warranty: event.warranty?._id ? { id: String(event.warranty._id), code: event.warranty.code } : null,
    ticket: event.ticket?._id
      ? { id: String(event.ticket._id), number: event.ticket.number }
      : event.ticket
        ? { id: String(event.ticket) }
        : null,
    claim: event.claim ? String(event.claim._id ?? event.claim) : null,
    data: event.data ?? null,
    note: event.note ?? '',
  };
}

/** The customer's timeline, newest first, 50 at a time (`before` = the last one's time). */
export async function customerTimeline(_actor, id, { before } = {}) {
  const customer = await Customer.exists({ _id: id });
  if (!customer) throw ApiError.notFound('Customer not found');
  const filter = { customer: id };
  if (before) filter.at = { $lt: before };
  const events = await ServiceEvent.find(filter).sort({ at: -1 }).limit(50).populate(EVENT_POPULATE).lean();
  return { events: events.map(toServiceEventDTO), more: events.length === 50 };
}

/** Leads from this customer's numbers that the viewer may see in the Leads tab. */
export async function customerLeads(actor, id) {
  if (!hasPermission(actor, P.LEAD_VIEW)) return { leads: [] };
  const customer = await Customer.findById(id).select('phoneHash altPhoneHash').lean();
  if (!customer) throw ApiError.notFound('Customer not found');
  const hashes = [customer.phoneHash, customer.altPhoneHash].filter(Boolean);
  const leads = await Lead.find({ $and: [{ phoneHash: { $in: hashes } }, leadScopeFilter(actor)] })
    .sort({ receivedAt: -1 })
    .limit(20)
    .populate(LEAD_LIST_POPULATE)
    .lean();
  return { leads: leads.map((lead) => toLeadDTO(lead, actor)) };
}
