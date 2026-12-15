import { useState } from 'react'
import { useCreateProduct, useCreateProductForSku, useUpdateProduct } from '../../api/service'
import { useToast } from '../../components/toast/useToast'
import { Alert } from '../../components/ui/Alert'
import { Button } from '../../components/ui/Button'
import { Checkbox } from '../../components/ui/Checkbox'
import { Dialog } from '../../components/ui/Dialog'
import { FormField } from '../../components/ui/FormField'
import { Input } from '../../components/ui/Input'
import { Select } from '../../components/ui/Select'
import { termLabel, useServiceLookups } from './serviceFormat'

const numberOrNull = (value) => (value === '' || value === null || value === undefined ? null : Number(value))

/** "Ortho Plus · 72x36x6" -> { name: 'Ortho Plus', size: '72x36x6' } */
function fromTitle(title = '') {
  const [name, ...rest] = title.split(' · ')
  return { name: name.trim(), size: rest.join(' ').trim() }
}

/**
 * Add or edit a catalog product. Its warranty applies to warranties registered from now on.
 * With `sku` (an item code from online orders), the product is added for that code's brand and the
 * code is linked to it, so its orders get their warranties.
 */
export function ProductDialog({ open, onClose, product, sku }) {
  const { config } = useServiceLookups()
  const create = useCreateProduct()
  const createForSku = useCreateProductForSku()
  const update = useUpdateProduct()
  const toast = useToast()
  const editing = Boolean(product)
  const [form, setForm] = useState(() => ({
    brand: product?.brand ?? sku?.brand ?? 'springfit',
    code: product?.code ?? sku?.sku ?? '',
    name: product?.name ?? fromTitle(sku?.title).name,
    category: product?.category ?? 'mattress',
    size: product?.size ?? fromTitle(sku?.title).size,
    warrantyMonths: product?.warrantyMonths ?? '',
    fullCoverMonths: product?.fullCoverMonths ?? '',
    mrp: product?.mrp ?? '',
    active: product?.active ?? true,
  }))
  const [errors, setErrors] = useState({})
  const [problem, setProblem] = useState(null)
  const busy = create.isPending || update.isPending || createForSku.isPending
  const set = (key) => (event) => setForm((current) => ({ ...current, [key]: event.target.value }))
  const months = Number(form.warrantyMonths) || 0

  const save = (event) => {
    event.preventDefault()
    setErrors({})
    setProblem(null)
    const body = {
      code: form.code.trim(),
      name: form.name,
      category: form.category,
      size: form.size.trim(),
      warrantyMonths: numberOrNull(form.warrantyMonths) ?? undefined,
      fullCoverMonths: numberOrNull(form.fullCoverMonths) ?? undefined,
      mrp: numberOrNull(form.mrp),
      active: form.active,
    }
    if (!editing && !sku) body.brand = form.brand
    if (sku) delete body.active
    const done = {
      onSuccess: (saved) => {
        toast.success(editing ? 'Product saved' : sku ? 'Product added and linked' : 'Product added', saved.name ?? saved.sku?.product?.name)
        onClose()
      },
      onError: (error) => {
        setErrors(error.fieldErrors ?? {})
        if (error.code !== 'VALIDATION_ERROR') setProblem(error.message)
      },
    }
    if (editing) update.mutate({ id: product.id, ...body }, done)
    else if (sku) createForSku.mutate({ id: sku.id, ...body }, done)
    else create.mutate(body, done)
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={editing ? `Edit ${product.name}` : 'Add a product'}
      description={
        editing && !product.warrantyMonths
          ? 'From the Shopify store. Enter its warranty: every online order of it gets its warranty from the purchase date.'
          : editing
          ? 'Changes apply to warranties registered from now on. Existing warranties keep their term.'
          : sku
            ? `Online orders with “${sku.title || sku.sku}” get this product’s warranty.`
            : undefined
      }
      size="md"
      busy={busy}
      dismissOnBackdrop={false}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button type="submit" form="product-form" loading={busy}>{editing ? 'Save' : 'Add product'}</Button></>}
    >
      <form id="product-form" onSubmit={save} noValidate className="flex flex-col gap-4">
        {problem && <Alert>{problem}</Alert>}
        <div className="grid grid-cols-2 gap-4">
          <FormField id="product-brand" label="Brand">
            <Select id="product-brand" value={form.brand} onChange={set('brand')} disabled={editing || Boolean(sku)}>
              {(config?.brands ?? []).map((item) => <option key={item.key} value={item.key}>{item.label}</option>)}
            </Select>
          </FormField>
          <FormField id="product-category" label="Type">
            <Select id="product-category" value={form.category} onChange={set('category')}>
              {(config?.productCategories ?? []).map((item) => <option key={item.key} value={item.key}>{item.label}</option>)}
            </Select>
          </FormField>
        </div>
        <FormField id="product-name" label="Name" error={errors.name}>
          <Input id="product-name" value={form.name} onChange={set('name')} data-autofocus />
        </FormField>
        <div className="grid grid-cols-2 gap-4">
          <FormField id="product-code" label="Code / SKU (optional)" error={errors.code}>
            <Input id="product-code" value={form.code} onChange={set('code')} />
          </FormField>
          <FormField id="product-size" label="Size (optional)" error={errors.size}>
            <Input id="product-size" value={form.size} onChange={set('size')} placeholder="72 x 36 x 6" />
          </FormField>
          <FormField id="product-months" label="Warranty, months" error={errors.warrantyMonths} hint={months ? termLabel(months) : editing && !product.warrantyMonths ? 'Not set yet: its online orders wait for it' : undefined}>
            <Input id="product-months" inputMode="numeric" value={form.warrantyMonths} onChange={(event) => setForm((c) => ({ ...c, warrantyMonths: event.target.value.replace(/\D/g, '').slice(0, 3) }))} />
          </FormField>
          <FormField id="product-cover" label="Free replacement, months" error={errors.fullCoverMonths} hint="After this, replacements are pro-rata. Empty = whole warranty.">
            <Input id="product-cover" inputMode="numeric" value={form.fullCoverMonths} onChange={(event) => setForm((c) => ({ ...c, fullCoverMonths: event.target.value.replace(/\D/g, '').slice(0, 3) }))} />
          </FormField>
          <FormField id="product-mrp" label="MRP, ₹ (optional)" error={errors.mrp}>
            <Input id="product-mrp" inputMode="decimal" value={form.mrp} onChange={(event) => setForm((c) => ({ ...c, mrp: event.target.value.replace(/[^\d.]/g, '') }))} />
          </FormField>
        </div>
        {editing && (
          <label className="flex items-center gap-2 text-sm">
            <Checkbox checked={form.active} onChange={() => setForm((c) => ({ ...c, active: !c.active }))} />
            Still sold (shown when registering warranties)
          </label>
        )}
      </form>
    </Dialog>
  )
}
