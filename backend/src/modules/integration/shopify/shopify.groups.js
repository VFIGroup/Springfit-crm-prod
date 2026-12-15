/**
 * Item codes grouped by product (Products -> Shopify items).
 *
 * The websites give every size its own code ("Memory Foam Mattress · King - 78x72 IN / 6 IN"),
 * and custom sizes come with the size typed into the name ("Memory Foam Mattress, 74.8x69.6x8
 * Inch"). With sizes, units and the brand name taken out of the name, every size of a product
 * lands in one group, so staff set a product's warranty once instead of for each size.
 */

const BRAND_WORDS = /^(?:durfi|springfit|serta|simmons|beautyrest|amore)\b\s*/i;
const NUMBER = String.raw`\d+(?:[.,]\d+)?`;
// "78x72", "74.8 x 69.6 x 8", "72*69*5", "182.88x182.88 CM"
const DIMENSIONS = new RegExp(String.raw`${NUMBER}(?:\s*(?:x|×|\*)\s*${NUMBER})+`, 'gi');
// "8 inch", "6IN", "15.24 CM", '6"'
const MEASURE = new RegExp(String.raw`${NUMBER}\s*(?:inch(?:es)?|in|cm|mm|ft|feet|")(?![a-z])`, 'gi');
const SIZE_WORDS = /\b(?:inch(?:es)?|in|cm|mm|custom(?:ised|ized)?|size[sd]?|made to order)\b/gi;

/** The part of a code's title before the size, without the brand name or a hand-typed size. */
export function productNameOf(title = '') {
  const [name] = String(title).split(' · ');
  return name
    .replace(DIMENSIONS, ' ')
    .replace(MEASURE, ' ')
    .replace(/[([{].*?[)\]}]/g, ' ')
    .replace(BRAND_WORDS, '')
    .replace(SIZE_WORDS, ' ')
    .replace(/[-–,/:|]+\s*$/g, '')
    .replace(/\s+/g, ' ')
    .replace(/^[\s\-–,/:|]+|[\s\-–,/:|]+$/g, '')
    .trim();
}

// "Advance" and "Advanced", "Pillow" and "Pillows" are the same product.
const stem = (word) => {
  let out = word.endsWith('ss') ? word : word.replace(/s$/, '');
  out = out.replace(/ed$/, '').replace(/e$/, '');
  return out;
};

/** The group a code belongs to, e.g. "memory foam mattres". Empty when the title has no words. */
export function groupKeyOf(title) {
  return productNameOf(title)
    .toLowerCase()
    .replace(/[^a-z0-9 ]+/g, ' ')
    .split(' ')
    .filter(Boolean)
    .map(stem)
    .join(' ');
}

const CATEGORY_WORDS = [
  ['protector', /protector/i],
  ['topper', /topper/i],
  ['pillow', /pillow|cushion/i],
  ['sofa', /sofa/i],
  ['bed', /\bbed\b|bedframe|bed frame/i],
  ['mattress', /mattress/i],
];

/** A first guess at the product type from its name; staff can change it. */
export function categoryOf(name) {
  return CATEGORY_WORDS.find(([, pattern]) => pattern.test(name))?.[0] ?? 'other';
}
