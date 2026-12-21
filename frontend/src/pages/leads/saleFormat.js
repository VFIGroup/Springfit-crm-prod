const rupees = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 2, minimumFractionDigits: 0 })

/** ₹18,500 (paise only when there are some). */
export const formatRupees = (value) => rupees.format(Number(value) || 0)

/** "Cloud Comfort Mattress (72x36x6) × 2" */
export const saleItemLabel = (item) =>
  `${item.name}${item.size ? ` (${item.size})` : ''}${item.quantity > 1 ? ` × ${item.quantity}` : ''}`

/** A recorded sale can be corrected by its owner for this long; managers any time (backend rule). */
export const SALE_CORRECTION_HOURS = 24

// ---- The Sale form's product rows (SaleItemsField.jsx) ----

export const OTHER = '__other__'
export const SALE_MAX_ITEMS = 10
export const SALE_MAX_QUANTITY = 50

export const emptySaleItem = () => ({ productId: '', name: '', size: '', quantity: '1', unitPrice: '' })

/** The lead's recorded sale as form rows (for "Edit sale"). */
export const saleItemsFrom = (sale) =>
  sale?.items?.length
    ? sale.items.map((item) => ({
        productId: item.productId ?? (item.name ? OTHER : ''),
        name: item.name,
        size: item.size ?? '',
        quantity: String(item.quantity ?? 1),
        unitPrice: String(item.unitPrice ?? ''),
      }))
    : [emptySaleItem()]

const lineTotal = (item) => (Number(item.quantity) || 0) * (Number(item.unitPrice) || 0)
export const saleTotal = (items) => items.reduce((sum, item) => sum + lineTotal(item), 0)

/** Checks the rows; returns an error message or ''. */
export function saleItemsError(items) {
  if (!items.length) return 'Add the product sold.'
  for (const [index, item] of items.entries()) {
    const which = items.length > 1 ? ` (product ${index + 1})` : ''
    if (!item.productId) return `Choose the product sold${which}.`
    if (!item.name.trim()) return `Write the product name${which}.`
    const quantity = Number(item.quantity)
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > SALE_MAX_QUANTITY) {
      return `Quantity must be 1 to ${SALE_MAX_QUANTITY}${which}.`
    }
    if (!(Number(item.unitPrice) > 0)) return `Write the price${which}.`
  }
  return ''
}

/** The rows as the API wants them. */
export const saleBody = (items) => ({
  items: items.map((item) => ({
    ...(item.productId && item.productId !== OTHER ? { productId: item.productId } : {}),
    name: item.name.trim(),
    size: item.size.trim(),
    quantity: Number(item.quantity),
    unitPrice: Number(item.unitPrice),
  })),
})

