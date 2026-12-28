/**
 * Whom a message about an order goes to: the buyer's own number (order.buyer, worked out from the
 * Shopify order in integration/shopify/shopify.buyer.js), never the delivery person's. The number is
 * read from the order's customer, whose main or second number it is.
 *
 * Returns { phoneHash, phoneEnc, phoneMasked, main, named }, or { issue } when nobody may be messaged:
 * no valid number of the buyer, not clear whose number it is, or not one of the customer's numbers.
 */
export function orderPhone(order, customer) {
  const buyer = order.buyer ?? {};
  if (!buyer.phoneHash) return { issue: buyer.issue ?? 'buyer_unclear' };
  const named = Boolean(buyer.named);
  if (customer?.phoneEnc && buyer.phoneHash === customer.phoneHash) {
    const { phoneHash, phoneEnc, phoneMasked } = customer;
    return { phoneHash, phoneEnc, phoneMasked, main: true, named };
  }
  if (customer?.altPhoneEnc && buyer.phoneHash === customer.altPhoneHash) {
    return {
      phoneHash: customer.altPhoneHash,
      phoneEnc: customer.altPhoneEnc,
      phoneMasked: customer.altPhoneMasked,
      main: false,
      named,
    };
  }
  return { issue: 'buyer_not_on_customer' };
}
