import { checkPhone, phoneInput } from '../../lib/phone'
import { useId, useState } from 'react'
import { useCreateLead } from '../../api/leads'
import { useToast } from '../../components/toast/useToast'
import { Alert } from '../../components/ui/Alert'
import { Button } from '../../components/ui/Button'
import { Dialog } from '../../components/ui/Dialog'
import { FormField } from '../../components/ui/FormField'
import { Input } from '../../components/ui/Input'
import { Select } from '../../components/ui/Select'
import { Textarea } from '../../components/ui/Textarea'
import { fieldA11y, formErrorsFrom } from '../../lib/forms'

const EMPTY = { name: '', phone: '', email: '', brand: '', interest: '', city: '', pincode: '', note: '' }
const NO_ERRORS = { formError: '', fieldErrors: {} }

function validate(values) {
  const errors = {}
  if (values.name.trim().length < 2) errors.name = 'Enter their name'
  const phone = checkPhone(values.phone)
  if (phone.state !== 'valid') errors.phone = phone.message ?? 'Enter their phone number'
  if (values.email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(values.email.trim())) {
    errors.email = 'Enter a valid email or leave it empty'
  }
  if (!values.brand) errors.brand = 'Choose a brand'
  if (values.pincode.trim() && !/^[A-Za-z0-9 -]{3,10}$/.test(values.pincode.trim())) {
    errors.pincode = 'Enter a valid pincode'
  }
  return errors
}

/** Only send fields that have something in them. */
function payloadFrom(values) {
  return Object.fromEntries(
    Object.entries(values)
      .map(([key, value]) => [key, value.trim()])
      .filter(([, value]) => value),
  )
}

/**
 * Add a lead by hand (walk-in, phone call, referral). The server checks whether this person
 * already has an open lead for the brand and merges into it instead of creating a duplicate.
 *
 * @param {(leadId) => void} onOpenLead  Opens a lead's details after saving
 */
export function AddLeadDialog({ lookups, onClose, onOpenLead }) {
  const formId = useId()
  const toast = useToast()
  const createLead = useCreateLead()
  const [values, setValues] = useState(EMPTY)
  const [errors, setErrors] = useState(NO_ERRORS)

  const brands = lookups.config?.brands ?? []
  const fieldId = (name) => `${formId}-${name}`

  function update(patch) {
    setValues((current) => ({ ...current, ...patch }))
    setErrors((current) => {
      const fieldErrors = { ...current.fieldErrors }
      for (const field of Object.keys(patch)) delete fieldErrors[field]
      return { ...current, fieldErrors }
    })
  }

  async function handleSubmit(event) {
    event.preventDefault()
    const fieldErrors = validate(values)
    if (Object.keys(fieldErrors).length > 0) {
      setErrors({ formError: '', fieldErrors })
      return
    }

    try {
      const result = await createLead.mutateAsync(payloadFrom(values))
      if (result.outcome === 'created') {
        toast.success('Lead added', `${result.lead.name} · ${lookups.brand(result.lead.brand)}`)
      } else if (result.lead) {
        toast.success('Already a lead', 'This person had an open lead for this brand. Your enquiry was added to it.')
      } else {
        toast.success('Added to an existing lead', result.message)
      }
      onClose()
      if (result.lead) onOpenLead(result.lead.id)
    } catch (error) {
      setErrors(formErrorsFrom(error))
    }
  }

  const field = (name, label, control, { hint } = {}) => (
    <FormField id={fieldId(name)} label={label} error={errors.fieldErrors[name]} hint={hint}>
      {control}
    </FormField>
  )

  return (
    <Dialog
      open
      onClose={onClose}
      title="Add lead"
      description="For walk-ins, calls and referrals. Leads from Meta, Google and the website arrive on their own."
      size="lg"
      dismissOnBackdrop={false}
      busy={createLead.isPending}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={createLead.isPending}>
            Cancel
          </Button>
          <Button type="submit" form={formId} loading={createLead.isPending}>
            Add lead
          </Button>
        </>
      }
    >
      <form id={formId} onSubmit={handleSubmit} noValidate className="flex flex-col gap-5">
        {errors.formError && <Alert>{errors.formError}</Alert>}

        <div className="grid gap-5 sm:grid-cols-2">
          {field(
            'name',
            'Name',
            <Input
              id={fieldId('name')}
              data-autofocus
              autoComplete="off"
              value={values.name}
              onChange={(event) => update({ name: event.target.value })}
              placeholder="Priya Sharma"
              maxLength={100}
              {...fieldA11y(fieldId('name'), errors.fieldErrors.name)}
            />,
          )}
          {field(
            'phone',
            'Mobile number',
            <Input
              id={fieldId('phone')}
              type="tel"
              inputMode="tel"
              autoComplete="off"
              value={values.phone}
              onChange={(event) => update({ phone: phoneInput(event.target.value) })}
              placeholder="98765 43210"
              maxLength={20}
              {...fieldA11y(fieldId('phone'), errors.fieldErrors.phone, { hasHint: true })}
            />,
            { hint: 'Without a country code, +91 is assumed.' },
          )}
          {field(
            'brand',
            'Brand',
            <Select
              id={fieldId('brand')}
              value={values.brand}
              onChange={(event) => update({ brand: event.target.value })}
              {...fieldA11y(fieldId('brand'), errors.fieldErrors.brand)}
            >
              <option value="">Choose a brand</option>
              {brands.map((brand) => (
                <option key={brand.key} value={brand.key}>
                  {brand.label}
                </option>
              ))}
            </Select>,
          )}
          {field(
            'email',
            'Email (optional)',
            <Input
              id={fieldId('email')}
              type="email"
              autoComplete="off"
              value={values.email}
              onChange={(event) => update({ email: event.target.value })}
              placeholder="name@example.com"
              maxLength={254}
              {...fieldA11y(fieldId('email'), errors.fieldErrors.email)}
            />,
          )}
          {field(
            'interest',
            'Interested in',
            <Input
              id={fieldId('interest')}
              value={values.interest}
              onChange={(event) => update({ interest: event.target.value })}
              placeholder="Queen, orthopedic"
              maxLength={200}
              {...fieldA11y(fieldId('interest'), errors.fieldErrors.interest)}
            />,
          )}
          <div className="grid grid-cols-[1fr_8rem] gap-3">
            {field(
              'city',
              'City',
              <Input
                id={fieldId('city')}
                value={values.city}
                onChange={(event) => update({ city: event.target.value })}
                placeholder="Noida"
                maxLength={60}
                {...fieldA11y(fieldId('city'), errors.fieldErrors.city)}
              />,
            )}
            {field(
              'pincode',
              'Pincode',
              <Input
                id={fieldId('pincode')}
                inputMode="numeric"
                value={values.pincode}
                onChange={(event) => update({ pincode: event.target.value })}
                placeholder="201301"
                maxLength={10}
                {...fieldA11y(fieldId('pincode'), errors.fieldErrors.pincode)}
              />,
            )}
          </div>
        </div>

        {field(
          'note',
          'Note (optional)',
          <Textarea
            id={fieldId('note')}
            rows={3}
            value={values.note}
            onChange={(event) => update({ note: event.target.value })}
            placeholder="Walked into the Sector 18 store, wants a callback after 6 pm"
            maxLength={lookups.config?.limits.note ?? 2000}
            {...fieldA11y(fieldId('note'), errors.fieldErrors.note)}
          />,
        )}
      </form>
    </Dialog>
  )
}
