/**
 * Filling a template's blanks from CRM records: the fields a blank can take its value from, a
 * guess for blanks nobody mapped, and the values for one lead.
 *
 * Only these fields are used, never a phone number or an email address. A template's own mapping
 * (set on WhatsApp → Templates) wins over the guess; whoever sends can always change a value.
 */
import { LEAD_BRANDS } from '#constants/leads.js';
import { Order } from '#modules/customer/order.model.js';
import { User } from '#modules/user/user.model.js';

export const VARIABLE_SOURCES = Object.freeze([
  { key: 'lead.name', label: 'Customer name', group: 'Customer' },
  { key: 'lead.first_name', label: 'Customer first name', group: 'Customer' },
  { key: 'lead.city', label: 'City', group: 'Customer' },
  { key: 'lead.pincode', label: 'PIN code', group: 'Customer' },
  { key: 'lead.interest', label: 'Interested in', group: 'Customer' },
  { key: 'brand.name', label: 'Brand name', group: 'Brand' },
  { key: 'staff.name', label: 'Lead owner’s name', group: 'Team' },
  { key: 'staff.first_name', label: 'Lead owner’s first name', group: 'Team' },
  { key: 'sender.name', label: 'Sender’s name', group: 'Team' },
  { key: 'sender.first_name', label: 'Sender’s first name', group: 'Team' },
  { key: 'order.number', label: 'Latest order number', group: 'Order' },
  { key: 'order.total', label: 'Latest order total', group: 'Order' },
  { key: 'order.items', label: 'Latest order items', group: 'Order' },
  { key: 'order.date', label: 'Latest order date', group: 'Order' },
  { key: 'sale.total', label: 'Recorded sale total', group: 'Order' },
  { key: 'sale.items', label: 'Recorded sale items', group: 'Order' },
]);
/** Only for shopping reminders (automation.shopping.js): never known when staff send a template. */
export const SHOPPING_SOURCES = Object.freeze([
  { key: 'shop.product', label: 'Product (the first one)', group: 'Shopping' },
  { key: 'shop.items', label: 'Products left behind', group: 'Shopping' },
  { key: 'shop.price', label: 'Price of the product', group: 'Shopping' },
  { key: 'shop.total', label: 'Cart or checkout total', group: 'Shopping' },
  { key: 'shop.link', label: 'Link back to it', group: 'Shopping' },
]);
/** Only for messages about an order that may suggest something else (automation.suggest.js). */
export const SUGGESTION_SOURCES = Object.freeze([
  { key: 'suggest.category', label: 'What they haven’t bought yet', group: 'Suggestion' },
  { key: 'suggest.link', label: 'Link to it', group: 'Suggestion' },
]);
const FILLABLE = [...VARIABLE_SOURCES, ...SHOPPING_SOURCES, ...SUGGESTION_SOURCES];
export const VARIABLE_SOURCE_KEYS = Object.freeze(VARIABLE_SOURCES.map((source) => source.key));

const brandLabel = (key) => LEAD_BRANDS.find((brand) => brand.key === key)?.label ?? key ?? '';
const firstName = (name) =>
  String(name ?? '')
    .trim()
    .split(/\s+/)[0] ?? '';
const rupees = (amount) => (Number.isFinite(amount) ? `₹${Math.round(amount).toLocaleString('en-IN')}` : '');
const day = (date) =>
  date
    ? new Date(date).toLocaleDateString('en-IN', {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
        timeZone: 'Asia/Kolkata',
      })
    : '';
// A filled-in value can't have new lines, tabs or long runs of spaces (Meta's rule).
const oneLine = (value, max = 300) =>
  String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);

// Named blanks: their name says what they are.
const NAME_GUESSES = [
  [/^(customer_?)?first_?name$|^fname$/, 'lead.first_name'],
  [/^(customer|client|lead|user)?_?name$|^full_?name$/, 'lead.name'],
  [/city|town/, 'lead.city'],
  [/pin_?code|postal|zip/, 'lead.pincode'],
  [/brand|store|shop|company/, 'brand.name'],
  [/(agent|executive|staff|owner|advisor|consultant)(_?name)?$/, 'staff.name'],
  [/order_?(no|number|id)?$/, 'order.number'],
  [/amount|total|price/, 'order.total'],
  [/items|products/, 'order.items'],
  [/order_?date|date/, 'order.date'],
];

/**
 * The field a blank most likely is, or null: by its name (named blanks), else by the sample given
 * to Meta (a sample that is the brand's name is the brand).
 */
export function guessSource({ key, example }, brand) {
  if (!/^\d+$/.test(key)) {
    const name = key.toLowerCase();
    for (const [pattern, source] of NAME_GUESSES) if (pattern.test(name)) return source;
  }
  const sample = String(example ?? '')
    .trim()
    .toLowerCase();
  if (sample && sample === brandLabel(brand).toLowerCase()) return 'brand.name';
  return null;
}

/** Each field's value for one lead (and the person sending): '' when the CRM doesn't know it. */
export async function sourceValues(lead, actor) {
  const [owner, sender, order] = await Promise.all([
    lead.assignedTo ? User.findById(lead.assignedTo).select('name').lean() : null,
    actor?.id ? User.findById(actor.id).select('name').lean() : null,
    lead.customer
      ? Order.findOne({ customer: lead.customer, cancelledAt: null })
          .sort({ placedAt: -1 })
          .select('number total items.title items.quantity placedAt')
          .lean()
      : null,
  ]);
  const saleItems = (lead.sale?.items ?? []).map(
    (item) => `${item.name}${item.quantity > 1 ? ` x${item.quantity}` : ''}`,
  );
  const orderItems = (order?.items ?? []).map(
    (item) => `${item.title}${item.quantity > 1 ? ` x${item.quantity}` : ''}`,
  );
  return {
    'lead.name': oneLine(lead.name, 100),
    'lead.first_name': oneLine(firstName(lead.name), 60),
    'lead.city': oneLine(lead.city, 60),
    'lead.pincode': oneLine(lead.pincode, 10),
    'lead.interest': oneLine(lead.interest, 120),
    'brand.name': brandLabel(lead.brand),
    'staff.name': oneLine(owner?.name, 100),
    'staff.first_name': oneLine(firstName(owner?.name), 60),
    'sender.name': oneLine(sender?.name, 100),
    'sender.first_name': oneLine(firstName(sender?.name), 60),
    'order.number': oneLine(order?.number, 40),
    'order.total': order ? rupees(order.total) : '',
    'order.items': oneLine(orderItems.join(', ')),
    'order.date': order ? day(order.placedAt) : '',
    'sale.total': lead.sale ? rupees(lead.sale.total) : '',
    'sale.items': oneLine(saleItems.join(', ')),
  };
}

/**
 * The value of each slot: the sender's own value, else the mapped (or guessed) field's value.
 * Returns [{ slot, label, kind, example, source, sourceLabel, auto, value }].
 */
export function resolveSlots(analysis, { brand, mapping = {}, sources = {}, overrides = {} }) {
  return analysis.slots.map((slot) => {
    const source =
      FILLABLE.find((item) => item.key === mapping[slot.slot])?.key ||
      (slot.kind === 'text' ? guessSource(slot, brand) : null);
    const auto = source ? String(sources[source] ?? '') : '';
    const own = overrides[slot.slot];
    const overridden = String(own ?? '').trim() !== '';
    return {
      slot: slot.slot,
      label: slot.label,
      kind: slot.kind,
      example: slot.example ?? null,
      // A dynamic link's fixed start (the value is its ending).
      ...(slot.kind === 'url' && { base: slot.base ?? '' }),
      source,
      sourceLabel: FILLABLE.find((item) => item.key === source)?.label ?? null,
      auto,
      overridden,
      value: overridden ? String(own).trim() : auto,
    };
  });
}
