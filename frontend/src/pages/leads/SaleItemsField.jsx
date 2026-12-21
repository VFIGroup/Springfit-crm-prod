import { useId } from 'react'
import { useSaleProducts } from '../../api/leads'
import { PlusIcon, TrashIcon } from '../../components/icons'
import { Input, Label } from '../../components/ui/Input'
import { SearchSelect } from '../../components/ui/SearchSelect'
import { Select } from '../../components/ui/Select'
import { cn } from '../../lib/cn'
import { focusRing } from '../../lib/styles'
import { OTHER, SALE_MAX_ITEMS, SALE_MAX_QUANTITY, emptySaleItem, formatRupees, saleTotal } from './saleFormat'

/**
 * What was sold: one row per product (from the brand's catalogue, or typed when it isn't there),
 * with size, quantity and price each, and the total.
 */
export function SaleItemsField({ brand, items, onChange }) {
  const baseId = useId()
  const products = useSaleProducts(brand)
  const byId = new Map((products.data ?? []).map((product) => [product.id, product]))
  const options = [
    ...(products.data ?? []).map((product) => ({
      value: product.id,
      label: product.name,
      hint: product.category || undefined,
    })),
    { value: OTHER, label: 'Not in the list: type the name' },
  ]

  const update = (index, changes) => onChange(items.map((item, at) => (at === index ? { ...item, ...changes } : item)))

  function pickProduct(index, productId) {
    if (productId === OTHER) return update(index, { productId, name: '', size: '' })
    const product = byId.get(productId)
    const sizes = product?.sizes ?? []
    const first = sizes.length === 1 ? sizes[0] : null
    update(index, {
      productId,
      name: product?.name ?? '',
      size: first?.size ?? product?.size ?? '',
      unitPrice: first?.price ? String(first.price) : product?.mrp ? String(product.mrp) : items[index].unitPrice,
    })
  }

  function pickSize(index, size) {
    const product = byId.get(items[index].productId)
    const match = product?.sizes?.find((item) => item.size === size)
    update(index, { size, ...(match?.price ? { unitPrice: String(match.price) } : {}) })
  }

  const total = saleTotal(items)

  return (
    <fieldset className="flex flex-col gap-3">
      <legend className="mb-2 text-[0.8125rem] font-semibold text-ink-2">What did they buy?</legend>
      {items.map((item, index) => {
        const id = `${baseId}-${index}`
        const product = byId.get(item.productId)
        const sizes = product?.sizes ?? []
        return (
          <div key={index} className="flex flex-col gap-3 rounded-xl border border-line bg-field p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[0.78125rem] font-semibold text-muted">
                {items.length > 1 ? `Product ${index + 1}` : 'Product'}
              </span>
              {items.length > 1 && (
                <button
                  type="button"
                  onClick={() => onChange(items.filter((_, at) => at !== index))}
                  className={cn('flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-[0.78125rem] font-semibold text-rose-ink hover:bg-rose', focusRing)}
                >
                  <TrashIcon size={13} />
                  Remove
                </button>
              )}
            </div>
            <SearchSelect
              id={`${id}-product`}
              label="Product"
              value={item.productId}
              onChange={(value) => pickProduct(index, value)}
              options={options}
              placeholder={products.isLoading ? 'Loading products…' : 'Choose the product'}
              searchPlaceholder="Search products"
              searchFrom={1}
            />
            {item.productId === OTHER && (
              <Input
                aria-label="Product name"
                value={item.name}
                maxLength={120}
                onChange={(event) => update(index, { name: event.target.value })}
                placeholder="e.g. Ortho Plus mattress"
              />
            )}
            <div className="grid grid-cols-[1fr_5rem_8rem] gap-2 max-sm:grid-cols-2">
              <div className="flex min-w-0 flex-col gap-1.5 max-sm:col-span-2">
                <Label htmlFor={`${id}-size`}>Size</Label>
                {sizes.length > 0 ? (
                  <Select id={`${id}-size`} value={item.size} onChange={(event) => pickSize(index, event.target.value)}>
                    <option value="">Choose size</option>
                    {sizes.map((option) => (
                      <option key={option.size} value={option.size}>
                        {option.size}
                        {option.price ? ` · ${formatRupees(option.price)}` : ''}
                      </option>
                    ))}
                  </Select>
                ) : (
                  <Input
                    id={`${id}-size`}
                    value={item.size}
                    maxLength={60}
                    onChange={(event) => update(index, { size: event.target.value })}
                    placeholder="e.g. 72×36×6"
                  />
                )}
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={`${id}-qty`}>Qty</Label>
                <Input
                  id={`${id}-qty`}
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={SALE_MAX_QUANTITY}
                  value={item.quantity}
                  onChange={(event) => update(index, { quantity: event.target.value })}
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={`${id}-price`}>Price each (₹)</Label>
                <Input
                  id={`${id}-price`}
                  type="number"
                  inputMode="decimal"
                  min={1}
                  step="any"
                  value={item.unitPrice}
                  onChange={(event) => update(index, { unitPrice: event.target.value })}
                  placeholder="0"
                />
              </div>
            </div>
          </div>
        )
      })}
      <div className="flex flex-wrap items-center justify-between gap-2">
        {items.length < SALE_MAX_ITEMS ? (
          <button
            type="button"
            onClick={() => onChange([...items, emptySaleItem()])}
            className={cn('flex cursor-pointer items-center gap-1.5 rounded-lg px-2 py-1 text-[0.8125rem] font-semibold text-accent-ink hover:bg-accent-tint', focusRing)}
          >
            <PlusIcon size={14} />
            Add another product
          </button>
        ) : (
          <span />
        )}
        <span className="text-[0.875rem] font-semibold text-ink">
          Total <span className="tabular-nums">{formatRupees(total)}</span>
        </span>
      </div>
    </fieldset>
  )
}
