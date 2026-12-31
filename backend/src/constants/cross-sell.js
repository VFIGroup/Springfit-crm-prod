/**
 * What the cross-sell message suggests (whatsapp/automation/automation.suggest.js), and how a product's
 * name tells its kind. Names, because that is all an online order, a shop sale and a warranty share.
 */

/** Kinds of product, by words in the name. A name can be of more than one kind (a bundle). */
const KINDS = Object.freeze([
  ['protector', /protector/i],
  ['topper', /topper/i],
  ['pillow', /pillow/i],
  ['cushion', /cushion/i],
  ['quilt', /quilt|duvet|comforter|blanket/i],
  ['mattress', /mattress/i],
]);
// Mattresses sold under their range's name alone ("Reactive Classic", "Gen X (73*42*6)").
const MATTRESS_RANGES =
  /\b(reactive|pro\s?activ|super active|club class|better spine|gen[\s-]?x|i-?sleep|wellness|emporio|autograph|dry cool|visco pro|latech)/i;
const NOT_A_PRODUCT = /gift card|sample/i;

/** The kinds of product a name stands for: a Set, empty when it says nothing we know. */
export function productKinds(name) {
  // A "mattress topper" or "mattress protector" is no mattress.
  const text = String(name ?? '').replace(/mattress(es)?\s+(topper|protector)/gi, '$2');
  if (NOT_A_PRODUCT.test(text)) return new Set();
  const kinds = new Set(KINDS.filter(([, pattern]) => pattern.test(text)).map(([kind]) => kind));
  if (kinds.size === 0 && MATTRESS_RANGES.test(text)) kinds.add('mattress');
  return kinds;
}

/**
 * Per brand, what to suggest: the first kind the person hasn't bought yet.
 *   label  as it reads in "our …"
 *   path   the store's page for it; without one, the product itself (for kinds with one product)
 *   with   only for people who bought one of these
 *   unless not for people who bought one of these
 */
export const CROSS_SELL = Object.freeze({
  springfit: [
    { kind: 'pillow', label: 'pillows', path: 'collections/pillows' },
    { kind: 'protector', label: 'mattress protectors', with: ['mattress', 'topper'] },
    { kind: 'quilt', label: 'quilts', path: 'collections/quilts' },
    { kind: 'topper', label: 'mattress toppers', path: 'collections/toppers', unless: ['mattress'] },
    { kind: 'cushion', label: 'cushions' },
    { kind: 'mattress', label: 'mattresses', path: 'collections/mattress' },
  ],
});

/** The triggers whose messages may suggest something: marketing ones about an order. */
export const SUGGESTING_TRIGGERS = Object.freeze(['repeat_purchase', 'win_back']);
