/**
 * Products and links for shopping reminders. Names, prices and addresses come from the store's own
 * product list (ShopifyProduct) or its signed checkouts, never from what a browser sent.
 */
import { config } from '#config/env.js';
import { ShopifyProduct } from '../shopify/shopify.models.js';

const bare = (host) =>
  String(host ?? '')
    .toLowerCase()
    .replace(/^www\./, '');
const isStoreDomain = (host) => host.endsWith('.myshopify.com');

/** The brand's own hosts: its websites (WEBSITE_ORIGIN_BRANDS) and its Shopify stores. */
export function hostsOf(brand) {
  const sites = [...config.website.originBrands].filter(([, value]) => value === brand).map(([host]) => host);
  const stores = config.shopify.stores.filter((store) => store.brand === brand).map((store) => store.domain);
  return [...new Set([...sites, ...stores].map(bare))];
}

/** The address customers know: the website, or the store's myshopify.com one without a website. */
export function websiteOf(brand) {
  const hosts = hostsOf(brand);
  return hosts.find((host) => !isStoreDomain(host)) ?? hosts[0] ?? null;
}

/** The link when it is https and on one of the brand's own hosts (or below one), else null. */
export function trustedLink(brand, value) {
  let url;
  try {
    url = new URL(String(value ?? ''));
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;
  const host = bare(url.hostname);
  return hostsOf(brand).some((own) => host === own || host.endsWith(`.${own}`)) ? url.href : null;
}

/**
 * What a template's link button needs added to its fixed start (`base`) to open `link`, or null when
 * the button points somewhere else. "www." makes no difference.
 */
export function linkEnding(base, link) {
  const split = (value) => {
    const match = /^https:\/\/([^/?#]+)(.*)$/i.exec(String(value ?? ''));
    return match ? { host: bare(match[1]), rest: match[2] } : null;
  };
  const start = split(base);
  const full = split(link);
  if (!start || !full || start.host !== full.host || !full.rest.startsWith(start.rest)) return null;
  return full.rest.slice(start.rest.length) || null;
}

/** For screens: the link without the key that opens someone's checkout. */
export const redactLink = (link) => String(link ?? '').replace(/([?&]key=)[^&#]+/gi, '$1…');

const productIds = (line) =>
  [
    line.productId && `gid://shopify/Product/${line.productId}`,
    line.handle && `handle:${line.handle}`,
  ].filter(Boolean);

/**
 * The size's own price. When the size isn't known (an exported product list has no size ids), only a
 * price that every size shares: another size's would be wrong in a message. Without a size named, the
 * lowest one.
 */
function priceOf(product, size, variantId) {
  if (size) return size.price ?? null;
  const prices = (product.variants ?? []).map((item) => item.price).filter((price) => price > 0);
  if (prices.length === 0) return null;
  const lowest = Math.min(...prices);
  return variantId && lowest !== Math.max(...prices) ? null : lowest;
}

/**
 * The lines the brand's store really sells now: [{ title, variant, quantity, price, handle,
 * variantId }]. Unknown, draft and archived products are left out.
 */
export async function knownLines(brand, lines = []) {
  const ids = [...new Set(lines.flatMap(productIds))];
  if (ids.length === 0) return [];
  const products = await ShopifyProduct.find({ brand, shopifyId: { $in: ids }, status: 'active' })
    .select('shopifyId title handle variants')
    .lean();
  const byId = new Map(products.map((product) => [product.shopifyId, product]));
  const out = [];
  for (const line of lines) {
    const product = productIds(line)
      .map((id) => byId.get(id))
      .find(Boolean);
    if (!product) continue;
    const size = (product.variants ?? []).find((item) => item.variantId && item.variantId === line.variantId);
    out.push({
      title: product.title,
      variant: size?.size ?? '',
      quantity: Math.max(1, line.quantity ?? 1),
      price: priceOf(product, size, line.variantId),
      handle: product.handle || (product.shopifyId.startsWith('handle:') ? product.shopifyId.slice(7) : ''),
      variantId: line.variantId ?? null,
    });
  }
  return out;
}

export function productLink(brand, line) {
  const host = websiteOf(brand);
  if (!host || !line?.handle) return null;
  const variant = line.variantId ? `?variant=${line.variantId}` : '';
  return `https://${host}/products/${encodeURIComponent(line.handle)}${variant}`;
}

/** Shopify's cart link: opens the store with these items in the cart (or straight at the checkout). */
export function cartLink(brand, lines, { checkout = false } = {}) {
  const host = websiteOf(brand);
  const items = (lines ?? []).filter((line) => /^\d+$/.test(line.variantId ?? ''));
  if (!host || items.length === 0) return null;
  const list = items.map((line) => `${line.variantId}:${Math.max(1, line.quantity ?? 1)}`).join(',');
  return `https://${host}/cart/${list}${checkout ? '' : '?storefront=true'}`;
}
