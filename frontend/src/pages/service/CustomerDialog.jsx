import { PhoneField } from '../../components/PhoneField'
import { phoneOk } from '../../lib/phone'
import { useState } from 'react'
import { useCreateCustomer, useUpdateCustomer } from '../../api/service'
import { useToast } from '../../components/toast/useToast'
import { Alert } from '../../components/ui/Alert'
import { Button } from '../../components/ui/Button'
import { Checkbox } from '../../components/ui/Checkbox'
import { Dialog } from '../../components/ui/Dialog'
import { FormField } from '../../components/ui/FormField'
import { Input } from '../../components/ui/Input'
import { Textarea } from '../../components/ui/Textarea'
import { fieldA11y } from '../../lib/forms'
import { useServiceLookups } from './serviceFormat'

const EMPTY = { name: '', phone: '', altPhone: '', email: '', address: '', city: '', state: '', pincode: '', brands: [], notes: '' }

/**
 * Add a customer, or edit one. When editing, contact fields start empty (they are masked for most
 * staff): anything typed there replaces the saved value, empty leaves it as it is.
 */
export function CustomerDialog({ open, onClose, customer, onSaved }) {
  const { config } = useServiceLookups()
  const create = useCreateCustomer()
  const update = useUpdateCustomer()
  const toast = useToast()
  const editing = Boolean(customer)
  const [form, setForm] = useState(() =>
    editing
      ? { ...EMPTY, name: customer.name, city: customer.city, state: customer.state, pincode: customer.pincode, brands: customer.brands, notes: customer.notes }
      : EMPTY,
  )
  const [errors, setErrors] = useState({})
  const [problem, setProblem] = useState(null)
  const [existing, setExisting] = useState(null)
  const [tried, setTried] = useState(false)
  // When editing, an empty phone keeps the saved one.
  const phonesOk =
    phoneOk(form.phone, { optional: editing }) && phoneOk(form.altPhone, { optional: true }) && /^(\d{6})?$/.test(form.pincode.trim())
  const busy = create.isPending || update.isPending
  const set = (key) => (event) => setForm((current) => ({ ...current, [key]: event.target.value }))
  const toggleBrand = (key) =>
    setForm((current) => ({ ...current, brands: current.brands.includes(key) ? current.brands.filter((b) => b !== key) : [...current.brands, key] }))

  const save = (event) => {
    event.preventDefault()
    setTried(true)
    if (!form.name.trim() || !phonesOk) return
    setErrors({})
    setProblem(null)
    setExisting(null)
    const body = Object.fromEntries(
      Object.entries(form).filter(([key, value]) => !editing || !['phone', 'altPhone', 'email', 'address'].includes(key) || value.trim()),
    )
    const done = {
      onSuccess: (saved) => {
        toast.success(editing ? 'Customer saved' : 'Customer added', saved.name)
        onSaved?.(saved)
        onClose()
      },
      onError: (error) => {
        setErrors(error.fieldErrors ?? {})
        if (error.code === 'CUSTOMER_EXISTS') setExisting(error.details?.[0]?.customerId ?? null)
        if (error.code !== 'VALIDATION_ERROR') setProblem(error.message)
      },
    }
    if (editing) update.mutate({ id: customer.id, ...body }, done)
    else create.mutate(body, done)
  }

  const field = (key, label, props = {}) => (
    <FormField id={`customer-${key}`} label={label} error={errors[key]} hint={props.hint}>
      <Input id={`customer-${key}`} value={form[key]} onChange={set(key)} {...fieldA11y(`customer-${key}`, errors[key], { hasHint: Boolean(props.hint) })} {...props.input} />
    </FormField>
  )

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={editing ? `Edit ${customer.name}` : 'Add a customer'}
      size="lg"
      busy={busy}
      dismissOnBackdrop={false}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" form="customer-form" loading={busy}>{editing ? 'Save' : 'Add customer'}</Button>
        </>
      }
    >
      <form id="customer-form" onSubmit={save} noValidate className="flex flex-col gap-4">
        {problem && (
          <Alert>
            {problem}
            {existing && (
              <>
                {' '}
                <a href={`/customers/${existing}`} className="font-semibold underline">Open that customer</a>
              </>
            )}
          </Alert>
        )}
        <FormField id="customer-name" label="Name" error={errors.name ?? (tried && !form.name.trim() ? 'Enter the name' : null)}>
          <Input id="customer-name" value={form.name} onChange={set('name')} data-autofocus autoComplete="off" maxLength={120} />
        </FormField>
        <div className="grid gap-4 sm:grid-cols-2">
          <PhoneField
            id="customer-phone"
            label={editing ? 'New phone number' : 'Phone number'}
            value={form.phone}
            onChange={(value) => setForm((current) => ({ ...current, phone: value }))}
            error={errors.phone}
            optional={editing}
            hint={editing ? 'Leave empty to keep the saved number' : undefined}
            showErrors={tried}
          />
          <PhoneField
            id="customer-altPhone"
            label="Second number"
            value={form.altPhone}
            onChange={(value) => setForm((current) => ({ ...current, altPhone: value }))}
            error={errors.altPhone}
            optional
            hint={null}
            showErrors={tried}
          />
        </div>
        {field('email', editing ? 'New email (optional)' : 'Email (optional)', { input: { type: 'email', autoComplete: 'off' } })}
        <FormField id="customer-address" label={editing ? 'New address (optional)' : 'Address (optional)'} error={errors.address} hint={editing && customer.hasAddress ? 'Leave empty to keep the saved address' : undefined}>
          <Textarea id="customer-address" rows={2} value={form.address} onChange={set('address')} />
        </FormField>
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3">
          {field('city', 'City (optional)')}
          {field('state', 'State (optional)')}
          <FormField
            id="customer-pincode"
            label="Pincode (optional)"
            error={errors.pincode ?? (form.pincode && !/^\d{6}$/.test(form.pincode) && (tried || form.pincode.length >= 6) ? 'A pincode has 6 digits' : null)}
          >
            <Input
              id="customer-pincode"
              inputMode="numeric"
              maxLength={6}
              value={form.pincode}
              onChange={(event) => setForm((current) => ({ ...current, pincode: event.target.value.replace(/\D/g, '').slice(0, 6) }))}
            />
          </FormField>
        </div>
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1.5 text-[0.84375rem] font-semibold">Brands bought</legend>
          <div className="flex flex-wrap gap-x-4 gap-y-2">
            {(config?.brands ?? []).map((brand) => (
              <label key={brand.key} className="flex items-center gap-2 text-sm">
                <Checkbox checked={form.brands.includes(brand.key)} onChange={() => toggleBrand(brand.key)} />
                {brand.label}
              </label>
            ))}
          </div>
        </fieldset>
        <FormField id="customer-notes" label="Notes (optional)" error={errors.notes}>
          <Textarea id="customer-notes" rows={2} value={form.notes} onChange={set('notes')} />
        </FormField>
      </form>
    </Dialog>
  )
}
