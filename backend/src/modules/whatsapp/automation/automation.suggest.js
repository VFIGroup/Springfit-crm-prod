/**
 * What to suggest to someone who bought from a brand: the first kind of product in the brand's list
 * (constants/cross-sell.js) that they haven't bought yet and the store sells now. Fills the template
 * fields suggest.category ("pillows") and suggest.link (its page on the brand's website).
 *
 * "Bought" is everything the CRM knows for the brand: online orders (of the customer or the buyer's own
 * number, not cancelled or fully refunded), sales staff recorded on their lead, and warranties.
 */
import { CROSS_SELL, productKinds, SUGGESTING_TRIGGERS } from '#constants/cross-sell.js';
import { WARRANTY_STATUSES } from '#constants/service.js';
import { Order } from '#modules/customer/order.model.js';
import { Warranty } from '#modules/customer/warranty.model.js';
import { ShopifyProduct } from '#modules/integration/shopify/shopify.models.js';
import { productLink, websiteOf } from '#modules/integration/storefront/storefront.links.js';
import { Lead } from '#modules/lead/lead.model.js';
import { SUGGESTION_SOURCES } from '../template-fields.js';

const KEYS = SUGGESTION_SOURCES.map((source) => source.key);
export const isSuggestion = (source) => KEYS.includes(source);

/** May this automation's messages suggest something? */
export const canSuggest = (automation) =>
  SUGGESTING_TRIGGERS.includes(automation.trigger.type) && Boolean(CROSS_SELL[automation.brand]);

const kindsOf = (names) => new Set(names.flatMap((name) => [...productKinds(name)]));

/** The brand's list with the link of each, without what its store doesn't sell now. */
export async function suggestionsOf(brand) {
  const host = websiteOf(brand);
  if (!host || !CROSS_SELL[brand]) return [];
  const products = await ShopifyProduct.find({ brand, status: 'active' })
    .select('title handle')
    .sort({ _id: 1 })
    .lean();
  return CROSS_SELL[brand].flatMap((entry) => {
    const product = products.find((item) => {
      const kinds = productKinds(item.title);
      return kinds.size === 1 && kinds.has(entry.kind) && (entry.path || item.handle);
    });
    if (!product) return [];
    return [{ ...entry, link: entry.path ? `https://${host}/${entry.path}` : productLink(brand, product) }];
  });
}

/** Every kind of product this order's buyer has bought from the brand. */
async function boughtKinds({ order, customer }) {
  const { brand } = order;
  const buyer = order.buyer?.phoneHash;
  const phones = [...new Set([buyer, customer?.phoneHash].filter(Boolean))];
  const [orders, leads, warranties] = await Promise.all([
    Order.find({
      $or: [
        { _id: order._id },
        ...(customer ? [{ customer: customer._id }] : []),
        ...(buyer ? [{ 'buyer.phoneHash': buyer }] : []),
      ],
      brand,
      cancelledAt: null,
      financialStatus: { $nin: ['refunded', 'voided'] },
    })
      .select('items.title')
      .lean(),
    phones.length
      ? Lead.find({ phoneHash: { $in: phones }, brand, 'sale.at': { $ne: null } })
          .select('sale.items.name')
          .lean()
      : [],
    customer
      ? Warranty.find({ customer: customer._id, brand, status: { $ne: WARRANTY_STATUSES.CANCELLED } })
          .select('productSnapshot.name productSnapshot.category')
          .lean()
      : [],
  ]);
  const kinds = kindsOf([
    ...orders.flatMap((item) => (item.items ?? []).map((line) => line.title)),
    ...leads.flatMap((lead) => (lead.sale?.items ?? []).map((line) => line.name)),
    ...warranties.map((item) => item.productSnapshot?.name),
  ]);
  for (const item of warranties) kinds.add(item.productSnapshot?.category);
  return kinds;
}

/** What to suggest to this order's buyer: { kind, label, link }, or null when they have it all. */
export async function suggestFor(subject) {
  if (subject?.kind !== 'order') return null;
  const [offers, bought] = await Promise.all([suggestionsOf(subject.brand), boughtKinds(subject)]);
  const has = (kind) => bought.has(kind);
  return (
    offers.find(
      (offer) => !has(offer.kind) && !(offer.unless ?? []).some(has) && (!offer.with || offer.with.some(has)),
    ) ?? null
  );
}

/** The template fields' values for a suggestion (empty without one). */
export const suggestionValues = (offer) => ({
  'suggest.category': offer?.label ?? '',
  'suggest.link': offer?.link ?? '',
});
