/**
 * Who bought: the phone number and name that surely belong to the buyer of a Shopify order, for
 * messages about it. An order can carry the delivery person's number and name too (a gift), and they
 * must never get the buyer's order details.
 *
 *   Buyer's numbers, in this order: the order's own contact phone, the billing phone, the phone of the
 *   Shopify customer. Never the delivery phone, and not the customer's default address (Shopify often
 *   fills it from a delivery).
 *   - The billing phone counts only when the billing name agrees with the customer's name.
 *   - A number that is also on the delivery address counts only when the customer's own name is the
 *     name on the delivery: "billing same as delivery" looks the same for a gift.
 *   - Except at a checkout (`contactTyped`): a guest has no customer name yet. The number they typed as
 *     their own contact counts beside the same delivery number, unless the billing name is someone
 *     else's. The name isn't used then: it may be the receiver's.
 *
 * Whatever is left unclear gets no message: `issue` says why. Pure, for tests.
 */
import { normalizeCustomerPhone } from '#utils/phone.js';

/** Why nobody is messaged about an order (the keys are also automation skip reasons). */
export const BUYER_ISSUES = Object.freeze({ NO_PHONE: 'no_buyer_phone', UNCLEAR: 'buyer_unclear' });

const wordsOf = (name) =>
  String(name ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .split(/[^\p{L}\p{M}\p{N}]+/u)
    .filter(Boolean);

/**
 * "Asha" and "Asha Verma" are the same person, and "Verma Asha" too; "Asha Rao" isn't, and "Verma"
 * alone is only a family name.
 */
export function samePerson(a, b) {
  const [short, long] = [wordsOf(a), wordsOf(b)].sort((x, y) => x.length - y.length);
  return (
    short.length > 0 &&
    (short[0] === long[0] || short.length === long.length) &&
    short.every((word) => long.includes(word)) &&
    (short.length < long.length || long.every((word) => short.includes(word)))
  );
}

const phoneOf = (raw) => (raw ? normalizeCustomerPhone(String(raw).replace(/^'+/, '')) : null);
/** Shopify shows an email or phone number as the name of a customer without one. */
const realName = (name) => (/[@\d]/.test(String(name ?? '')) ? '' : String(name ?? '').trim());

/**
 * Is there a sign that the delivery is for someone else: the customer has another name than the
 * delivery or the billing? No names, no sign.
 */
export function isForSomeoneElse({ customerName, billing = {}, delivery = {} }) {
  const account = realName(customerName);
  return [billing.name, delivery.name]
    .map(realName)
    .some((name) => Boolean(account && name && !samePerson(account, name)));
}

/** Is this buyer's number `number`: the contact they typed, or the Shopify customer's own? */
export const isTheirs = (buyer, number) => Boolean(buyer.phone) && buyer.phone === phoneOf(number);

/**
 * @param {{ orderPhone, customerPhone, customerName, billing: {name, phone}, delivery: {name, phone},
 *   contactTyped: boolean }} from contactTyped: orderPhone is what the shopper typed as their contact
 * @returns {{ phone: string|null, name: string, issue: string|null }} name: '' when it isn't certain
 */
export function buyerOf({
  orderPhone,
  customerPhone,
  customerName,
  billing = {},
  delivery = {},
  contactTyped = false,
}) {
  const account = realName(customerName);
  const payer = realName(billing.name);
  const differ = Boolean(account && payer && !samePerson(account, payer));
  const deliveryPhone = phoneOf(delivery.phone);

  const numbers = [orderPhone, billing.phone, customerPhone].map(phoneOf);
  const valid = numbers.filter(Boolean);
  if (differ) numbers[1] = null;
  const theirOwnDelivery = !differ && samePerson(account, realName(delivery.name));
  const receiver = realName(delivery.name);
  const guestContact =
    contactTyped && !account && !(payer && receiver && !samePerson(payer, receiver)) ? numbers[0] : null;
  if (guestContact && guestContact === deliveryPhone) return { phone: guestContact, name: '', issue: null };
  const phone = numbers.find((number) => number && (number !== deliveryPhone || theirOwnDelivery)) ?? null;
  if (!phone) {
    return { phone: null, name: '', issue: valid.length ? BUYER_ISSUES.UNCLEAR : BUYER_ISSUES.NO_PHONE };
  }
  // Shopify may take a guest's name from the delivery address: such a name counts only beside this number.
  const name = differ ? '' : account || payer;
  const besideIt =
    (phone === phoneOf(billing.phone) && samePerson(name, payer)) ||
    (phone === deliveryPhone && theirOwnDelivery);
  const certain = besideIt || !samePerson(name, realName(delivery.name));
  return { phone, name: certain ? name : '', issue: null };
}
