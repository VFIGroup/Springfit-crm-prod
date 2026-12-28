/**
 * Which of the customer's numbers belongs to an order. A customer has a main and a second number,
 * and the second one may be somebody else's (a gift's delivery address). When that person orders for
 * themselves, the order lands on the same customer, but a message about it must go to them.
 *
 * Returns { phoneHash, phoneEnc, phoneMasked, main } or null when the customer has none of the
 * order's numbers (then nobody is messaged: never a number that isn't on the order). Orders saved
 * without `phoneHashes` use the main number, as before.
 */
export function orderPhone(order, customer) {
  if (!customer?.phoneHash) return null;
  const main = {
    phoneHash: customer.phoneHash,
    phoneEnc: customer.phoneEnc,
    phoneMasked: customer.phoneMasked,
    main: true,
  };
  if (!order.phoneHashes?.length) return main;
  for (const hash of order.phoneHashes) {
    if (hash === customer.phoneHash) return main;
    if (hash === customer.altPhoneHash) {
      return {
        phoneHash: customer.altPhoneHash,
        phoneEnc: customer.altPhoneEnc,
        phoneMasked: customer.altPhoneMasked,
        main: false,
      };
    }
  }
  return null;
}
