import { PhoneField } from '../../components/PhoneField'
import { phoneOk } from '../../lib/phone'
import { useMemo, useState } from 'react'
import { useCreateDealer, useFieldPeople, useUpdateDealer } from '../../api/visits'
import { CloseIcon, CrosshairIcon, MapPinIcon, TrashIcon } from '../../components/icons'
import { SearchField } from '../../components/SearchField'
import { useToast } from '../../components/toast/useToast'
import { Alert } from '../../components/ui/Alert'
import { Button } from '../../components/ui/Button'
import { Checkbox } from '../../components/ui/Checkbox'
import { Dialog } from '../../components/ui/Dialog'
import { FormField } from '../../components/ui/FormField'
import { Input } from '../../components/ui/Input'
import { Select } from '../../components/ui/Select'
import { cn } from '../../lib/cn'
import { focusRing } from '../../lib/styles'
import { Textarea } from '../../components/ui/Textarea'
import { MapView } from './MapView'
import { getPosition } from './useLocation'
import { parseCoordinates, useVisitLookups } from './visitFormat'

const EMPTY = {
  name: '',
  code: '',
  type: 'partner',
  status: 'active',
  brands: [],
  contactName: '',
  phone: '',
  email: '',
  gstin: '',
  address: '',
  area: '',
  city: '',
  state: '',
  pincode: '',
  visitFrequency: 'weekly',
  assignedTo: [],
  notes: '',
}

function fromDealer(dealer) {
  if (!dealer) return EMPTY
  return {
    ...EMPTY,
    ...Object.fromEntries(Object.keys(EMPTY).map((key) => [key, dealer[key] ?? EMPTY[key]])),
    phone: dealer.phone ?? '',
    assignedTo: dealer.assignedTo.map((person) => person.id),
  }
}

/** Managers add or edit a dealer: details, who visits it, and where it is (pin on the map). */
export function DealerDialog({ open, onClose, dealer, onSaved }) {
  const { config } = useVisitLookups()
  const people = useFieldPeople()
  const create = useCreateDealer()
  const update = useUpdateDealer()
  const toast = useToast()
  const [form, setForm] = useState(() => fromDealer(dealer))
  const [point, setPoint] = useState(() => (dealer?.lat !== null && dealer?.lat !== undefined ? { lat: dealer.lat, lng: dealer.lng } : null))
  const [paste, setPaste] = useState('')
  const [errors, setErrors] = useState({})
  const [problem, setProblem] = useState(null)
  const [locating, setLocating] = useState(false)
  const set = (key) => (event) => setForm((current) => ({ ...current, [key]: event.target.value }))
  const toggle = (key, value) =>
    setForm((current) => ({
      ...current,
      [key]: current[key].includes(value) ? current[key].filter((item) => item !== value) : [...current[key], value],
    }))
  const busy = create.isPending || update.isPending

  const markers = useMemo(
    () => (point ? [{ id: 'pin', lat: point.lat, lng: point.lng, label: '★', tone: form.status, title: 'Drag to adjust', onDrag: (latLng) => setPoint({ lat: latLng.lat, lng: latLng.lng }) }] : []),
    [point, form.status],
  )

  const useMine = async () => {
    setLocating(true)
    try {
      const fix = await getPosition()
      setPoint({ lat: fix.lat, lng: fix.lng })
    } catch (error) {
      toast.error('No location', error.message)
    } finally {
      setLocating(false)
    }
  }

  const save = (event) => {
    event.preventDefault()
    if (!phoneOk(form.phone, { optional: true })) {
      setErrors({ phone: 'Check the phone number' })
      return
    }
    setErrors({})
    setProblem(null)
    const body = {
      ...form,
      code: form.code.trim() || undefined,
      lat: point?.lat ?? null,
      lng: point?.lng ?? null,
    }
    if (!dealer) {
      if (body.lat === null) {
        delete body.lat
        delete body.lng
      }
    }
    const done = {
      onSuccess: (saved) => {
        toast.success(dealer ? 'Dealer saved' : 'Dealer added', saved.name)
        onSaved?.(saved)
        onClose()
      },
      onError: (error) => {
        setErrors(error.fieldErrors ?? {})
        setProblem(error.message)
      },
    }
    if (dealer) update.mutate({ id: dealer.id, ...body }, done)
    else create.mutate(body, done)
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={dealer ? `Edit ${dealer.name}` : 'Add a dealer'}
      size="xl"
      busy={busy}
      dismissOnBackdrop={false}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" form="dealer-form" loading={busy}>
            {dealer ? 'Save' : 'Add dealer'}
          </Button>
        </>
      }
    >
      <form id="dealer-form" onSubmit={save} className="grid gap-5 lg:grid-cols-2" noValidate>
        <div className="flex flex-col gap-3.5">
          <FormField id="dealer-name" label="Shop name" error={errors.name}>
            <Input id="dealer-name" value={form.name} onChange={set('name')} data-autofocus />
          </FormField>
          <div className="grid grid-cols-2 gap-3">
            <FormField id="dealer-type" label="Type">
              <Select id="dealer-type" value={form.type} onChange={set('type')}>
                {(config?.dealerTypes ?? []).map((item) => (
                  <option key={item.key} value={item.key}>{item.label}</option>
                ))}
              </Select>
            </FormField>
            <FormField id="dealer-status" label="Status">
              <Select id="dealer-status" value={form.status} onChange={set('status')}>
                {(config?.dealerStatuses ?? []).map((item) => (
                  <option key={item.key} value={item.key}>{item.label}</option>
                ))}
              </Select>
            </FormField>
            <FormField id="dealer-code" label="Code" hint={dealer ? undefined : 'Leave empty to number it automatically'} error={errors.code}>
              <Input id="dealer-code" value={form.code} onChange={set('code')} placeholder="D-0001" />
            </FormField>
            <FormField id="dealer-frequency" label="Visit">
              <Select id="dealer-frequency" value={form.visitFrequency} onChange={set('visitFrequency')}>
                {(config?.frequencies ?? ['weekly']).map((item) => (
                  <option key={item} value={item} className="capitalize">{item[0].toUpperCase() + item.slice(1)}</option>
                ))}
              </Select>
            </FormField>
          </div>
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1.5 text-[0.84375rem] font-semibold">Brands they stock</legend>
            <div className="flex flex-wrap gap-x-4 gap-y-2">
              {(config?.brands ?? []).map((brand) => (
                <label key={brand.key} className="flex items-center gap-2 text-sm">
                  <Checkbox checked={form.brands.includes(brand.key)} onChange={() => toggle('brands', brand.key)} />
                  {brand.label}
                </label>
              ))}
            </div>
          </fieldset>
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1.5 text-[0.84375rem] font-semibold">Visited by</legend>
            {(people.data ?? []).length === 0 ? (
              <p className="text-[0.8125rem] text-muted">No field executives in your teams yet.</p>
            ) : (
              <PeopleChecklist people={people.data} selected={form.assignedTo} onToggle={(id) => toggle('assignedTo', id)} />
            )}
            {errors.assignedTo && <span className="text-[0.8125rem] text-rose-ink">{errors.assignedTo}</span>}
          </fieldset>
          <div className="grid grid-cols-2 gap-3">
            <FormField id="dealer-contact" label={<>Owner or contact <span className="font-normal text-muted">(optional)</span></>}>
              <Input id="dealer-contact" value={form.contactName} onChange={set('contactName')} />
            </FormField>
            <PhoneField
              id="dealer-phone"
              label="Phone"
              optional
              hint={null}
              value={form.phone}
              onChange={(value) => setForm((current) => ({ ...current, phone: value }))}
              error={errors.phone}
            />
            <FormField id="dealer-email" label={<>Email <span className="font-normal text-muted">(optional)</span></>} error={errors.email}>
              <Input id="dealer-email" type="email" value={form.email} onChange={set('email')} />
            </FormField>
            <FormField id="dealer-gstin" label={<>GSTIN <span className="font-normal text-muted">(optional)</span></>} error={errors.gstin}>
              <Input id="dealer-gstin" value={form.gstin} onChange={set('gstin')} maxLength={15} />
            </FormField>
          </div>
        </div>

        <div className="flex flex-col gap-3.5">
          <FormField id="dealer-address" label={<>Address <span className="font-normal text-muted">(optional)</span></>}>
            <Textarea id="dealer-address" rows={2} value={form.address} onChange={set('address')} />
          </FormField>
          <div className="grid grid-cols-2 gap-3">
            <FormField id="dealer-area" label={<>Area <span className="font-normal text-muted">(optional)</span></>}>
              <Input id="dealer-area" value={form.area} onChange={set('area')} />
            </FormField>
            <FormField id="dealer-city" label={<>City <span className="font-normal text-muted">(optional)</span></>}>
              <Input id="dealer-city" value={form.city} onChange={set('city')} />
            </FormField>
            <FormField id="dealer-state" label={<>State <span className="font-normal text-muted">(optional)</span></>}>
              <Input id="dealer-state" value={form.state} onChange={set('state')} />
            </FormField>
            <FormField id="dealer-pincode" label={<>PIN code <span className="font-normal text-muted">(optional)</span></>} error={errors.pincode ?? (form.pincode && !/^\d{6}$/.test(form.pincode) ? 'A PIN code has 6 digits' : null)}>
              <Input
                id="dealer-pincode"
                inputMode="numeric"
                maxLength={6}
                value={form.pincode}
                onChange={(event) => setForm((current) => ({ ...current, pincode: event.target.value.replace(/\D/g, '').slice(0, 6) }))}
              />
            </FormField>
          </div>
          <div className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 text-[0.84375rem] font-semibold">
                <MapPinIcon size={16} /> Location {point ? '' : '(not set)'}
              </span>
              <div className="flex gap-1.5">
                <Button size="sm" variant="secondary" onClick={useMine} loading={locating}>
                  <CrosshairIcon size={15} /> Where I am
                </Button>
                {point && (
                  <Button size="sm" variant="ghost" onClick={() => setPoint(null)} aria-label="Remove location">
                    <TrashIcon size={15} />
                  </Button>
                )}
              </div>
            </div>
            <MapView
              cooperative={false}
              markers={markers}
              fitKey={point ? 'set' : 'empty'}
              maxFitZoom={16}
              onMapClick={(latLng) => setPoint(latLng)}
              className="h-64"
              ariaLabel="Pick the shop’s location"
            />
            <div className="flex gap-2">
              <Input
                value={paste}
                onChange={(event) => setPaste(event.target.value)}
                placeholder="Paste a Google Maps link or 28.6315, 77.2167"
                aria-label="Paste coordinates"
              />
              <Button
                variant="secondary"
                disabled={!parseCoordinates(paste)}
                onClick={() => {
                  setPoint(parseCoordinates(paste))
                  setPaste('')
                }}
              >
                Use
              </Button>
            </div>
            <p className="text-[0.75rem] text-muted">Click the map to drop the pin, then drag it to the shop’s door. Without a location, the first check-in there sets it.</p>
          </div>
          <FormField id="dealer-notes" label="Notes">
            <Textarea id="dealer-notes" rows={2} value={form.notes} onChange={set('notes')} />
          </FormField>
          {problem && <Alert>{problem}</Alert>}
        </div>
      </form>
    </Dialog>
  )
}

/** Tick who visits the shop. Picked people show as chips on top; a search box narrows long lists. */
function PeopleChecklist({ people, selected, onToggle }) {
  const [query, setQuery] = useState('')
  const needle = query.trim().toLowerCase()
  const shown = people.filter(
    (person) => !needle || person.name.toLowerCase().includes(needle) || person.team?.name?.toLowerCase().includes(needle),
  )
  const picked = selected.map((id) => people.find((person) => person.id === id)).filter(Boolean)

  return (
    <div className="flex flex-col gap-2.5">
      {picked.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {picked.map((person) => (
            <button
              key={person.id}
              type="button"
              onClick={() => onToggle(person.id)}
              aria-label={`Remove ${person.name}`}
              className={cn('flex cursor-pointer items-center gap-1 rounded-full bg-accent-tint py-1 pr-1.5 pl-2.5 text-[0.78125rem] font-semibold text-accent-ink hover:opacity-80', focusRing)}
            >
              {person.name}
              <CloseIcon size={13} />
            </button>
          ))}
        </div>
      )}
      {people.length > 8 && (
        <SearchField
          label="Find a field executive"
          placeholder={`Find a person (${people.length})`}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => event.key === 'Enter' && event.preventDefault()}
          className="h-10 max-w-none flex-none basis-auto gap-2 px-3.5 [&_input]:text-[0.8125rem]"
        />
      )}
      <div className="grid max-h-44 grid-cols-2 gap-x-4 gap-y-2 overflow-y-auto rounded-lg scrollbar-thin">
        {shown.map((person) => (
          <label key={person.id} className="flex items-center gap-2 truncate text-sm">
            <Checkbox checked={selected.includes(person.id)} onChange={() => onToggle(person.id)} />
            <span className="truncate">{person.name}</span>
          </label>
        ))}
        {shown.length === 0 && <p className="col-span-2 py-2 text-[0.8125rem] text-muted">Nobody matches “{query.trim()}”.</p>}
      </div>
    </div>
  )
}
