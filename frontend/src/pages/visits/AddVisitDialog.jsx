import { PhoneField } from '../../components/PhoneField'
import { phoneOk } from '../../lib/phone'
import { useMemo, useState } from 'react'
import { useNavigate } from 'react-router'
import { uploadPhoto, useCreateDealer, useCreateVisit, useDealers } from '../../api/visits'
import { CameraIcon, CheckIcon, MapPinIcon, PlusIcon, StoreIcon } from '../../components/icons'
import { SearchField } from '../../components/SearchField'
import { useToast } from '../../components/toast/useToast'
import { Alert } from '../../components/ui/Alert'
import { Button } from '../../components/ui/Button'
import { Dialog } from '../../components/ui/Dialog'
import { FormField } from '../../components/ui/FormField'
import { Input } from '../../components/ui/Input'
import { Select } from '../../components/ui/Select'
import { Skeleton } from '../../components/ui/Skeleton'
import { useDebouncedValue } from '../../hooks/useDebouncedValue'
import { cn } from '../../lib/cn'
import { focusRing } from '../../lib/styles'
import { CameraCapture } from './CameraCapture'
import { getPosition } from './useLocation'
import { formatDistance, placeLine, useVisitLookups } from './visitFormat'

/**
 * Field app: add a visit for today. Pick one of your shops (nearest first), or add a new shop
 * you're standing in (it's saved at your location) and visit it straight away.
 */
export function AddVisitDialog({ open, onClose, position }) {
  const [tab, setTab] = useState('mine')
  return (
    <Dialog open={open} onClose={onClose} title="Add a visit for today" size="lg">
      <div className="mb-4 grid grid-cols-2 gap-1 rounded-control bg-page p-1">
        {[
          { key: 'mine', label: 'My shops', icon: StoreIcon },
          { key: 'new', label: 'New shop here', icon: PlusIcon },
        ].map((item) => (
          <button
            key={item.key}
            type="button"
            onClick={() => setTab(item.key)}
            aria-pressed={tab === item.key}
            className={cn(
              'flex h-10 cursor-pointer items-center justify-center gap-2 rounded-[0.7rem] text-sm font-semibold transition-colors',
              tab === item.key ? 'bg-surface text-ink shadow-card' : 'text-muted hover:text-ink',
              focusRing,
            )}
          >
            <item.icon size={16} /> {item.label}
          </button>
        ))}
      </div>
      {tab === 'mine' ? <PickShop position={position} onDone={onClose} /> : <NewShopForm onDone={onClose} />}
    </Dialog>
  )
}

function PickShop({ position, onDone }) {
  const [search, setSearch] = useState('')
  const query = useDebouncedValue(search, 250)
  const dealers = useDealers({ view: 'map', q: query || undefined, lat: position?.lat, lng: position?.lng })
  const create = useCreateVisit()
  const toast = useToast()
  const navigate = useNavigate()
  const { today } = useVisitLookups()

  const add = (dealer) =>
    create.mutate(
      { dealerId: dealer.id, plannedDate: today },
      {
        onSuccess: (visit) => {
          toast.success('Visit added', dealer.name)
          onDone()
          navigate(`/field/visits/${visit.id}`)
        },
        onError: (error) => toast.error('Could not add the visit', error.message),
      },
    )

  const list = dealers.data?.dealers ?? []
  return (
    <div className="flex flex-col gap-3">
      <SearchField value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search your shops" label="Search shops" className="max-w-none flex-none" />
      <div className="-mx-2 flex max-h-[50dvh] flex-col overflow-y-auto">
        {dealers.isPending ? (
          Array.from({ length: 4 }, (_, index) => <Skeleton key={index} className="mx-2 my-1.5 h-14 rounded-xl" />)
        ) : list.length === 0 ? (
          <p className="px-2 py-8 text-center text-sm text-muted">
            {query ? 'No shop matches that.' : 'No shops are assigned to you yet. Add a new shop instead.'}
          </p>
        ) : (
          list.map((dealer) => (
            <button
              key={dealer.id}
              type="button"
              disabled={create.isPending}
              onClick={() => add(dealer)}
              className={cn(
                'flex cursor-pointer items-center gap-3 rounded-xl px-3 py-2.5 text-left transition-colors hover:bg-page disabled:opacity-50',
                focusRing,
              )}
            >
              <span className="flex size-10 flex-none items-center justify-center rounded-xl bg-accent-tint text-accent-ink">
                <StoreIcon size={18} />
              </span>
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate font-semibold">{dealer.name}</span>
                <span className="truncate text-[0.8125rem] text-muted">{placeLine(dealer) || dealer.code}</span>
              </span>
              {dealer.distanceM !== null && dealer.distanceM !== undefined && (
                <span className="text-[0.8125rem] font-semibold text-ink-2 tabular-nums">{formatDistance(dealer.distanceM)}</span>
              )}
              <PlusIcon size={18} className="text-muted" />
            </button>
          ))
        )}
      </div>
    </div>
  )
}

function NewShopForm({ onDone }) {
  const create = useCreateDealer()
  const addVisit = useCreateVisit()
  const toast = useToast()
  const navigate = useNavigate()
  const { config, today } = useVisitLookups()
  const [form, setForm] = useState({ name: '', contactName: '', phone: '', area: '', city: '', type: 'partner' })
  const [photo, setPhoto] = useState(null) // { blob, url }
  const [camera, setCamera] = useState(false)
  const [errors, setErrors] = useState({})
  const [problem, setProblem] = useState(null)
  const [busy, setBusy] = useState(false)
  const set = (key) => (event) => setForm((current) => ({ ...current, [key]: event.target.value }))
  const photoUrl = useMemo(() => photo?.url, [photo])

  const save = async (event) => {
    event.preventDefault()
    setProblem(null)
    setErrors({})
    setBusy(true)
    try {
      const fix = await getPosition({ timeout: 15_000 })
      const photoId = photo ? await uploadPhoto(photo.blob) : undefined
      const dealer = await create.mutateAsync({ ...form, lat: fix.lat, lng: fix.lng, photoId })
      const visit = await addVisit.mutateAsync({ dealerId: dealer.id, plannedDate: today, purpose: 'new_shop' })
      toast.success('Shop added', `${dealer.name} is saved at your location.`)
      onDone()
      navigate(`/field/visits/${visit.id}`)
    } catch (error) {
      if (error.fieldErrors) setErrors(error.fieldErrors)
      setProblem(error.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <form onSubmit={save} className="flex flex-col gap-3.5" noValidate>
      <Alert tone="info" className="flex items-start gap-2">
        <MapPinIcon size={18} className="mt-0.5 flex-none" />
        Stand inside the shop: it’s saved at your current location. Your manager sees it as a new shop.
      </Alert>
      <FormField id="shop-name" label="Shop name" error={errors.name}>
        <Input id="shop-name" data-autofocus value={form.name} onChange={set('name')} placeholder="e.g. Sharma Furniture" required />
      </FormField>
      <div className="grid gap-3.5 sm:grid-cols-2">
        <FormField id="shop-contact" label={<>Owner or contact <span className="font-normal text-muted">(optional)</span></>}>
          <Input id="shop-contact" value={form.contactName} onChange={set('contactName')} />
        </FormField>
        <PhoneField
          id="shop-phone"
          label="Phone"
          optional
          hint={null}
          value={form.phone}
          onChange={(value) => setForm((current) => ({ ...current, phone: value }))}
          error={errors.phone}
        />
        <FormField id="shop-area" label={<>Area <span className="font-normal text-muted">(optional)</span></>}>
          <Input id="shop-area" value={form.area} onChange={set('area')} />
        </FormField>
        <FormField id="shop-city" label={<>City <span className="font-normal text-muted">(optional)</span></>}>
          <Input id="shop-city" value={form.city} onChange={set('city')} />
        </FormField>
      </div>
      <FormField id="shop-type" label="Type">
        <Select id="shop-type" value={form.type} onChange={set('type')}>
          {(config?.dealerTypes ?? [{ key: 'partner', label: 'Partner' }, { key: 'exclusive', label: 'Exclusive partner' }]).map((type) => (
            <option key={type.key} value={type.key}>{type.label}</option>
          ))}
        </Select>
      </FormField>
      <div className="flex items-center gap-3">
        {photoUrl ? (
          <img src={photoUrl} alt="Shop" className="size-16 rounded-xl object-cover" />
        ) : (
          <span className="flex size-16 items-center justify-center rounded-xl bg-page text-muted">
            <CameraIcon />
          </span>
        )}
        <Button variant="secondary" onClick={() => setCamera(true)}>
          {photo ? <CheckIcon size={18} /> : <CameraIcon size={18} />} {photo ? 'Retake shop photo' : 'Photo of the shop (optional)'}
        </Button>
      </div>
      {problem && <Alert>{problem}</Alert>}
      <Button type="submit" size="lg" loading={busy} disabled={form.name.trim().length < 2 || !phoneOk(form.phone, { optional: true })}>
        Add shop and visit now
      </Button>
      <CameraCapture
        open={camera}
        title="Photo of the shop"
        stamp={form.name || 'New shop'}
        onClose={() => setCamera(false)}
        onCapture={(blob) => {
          setPhoto({ blob, url: URL.createObjectURL(blob) })
          setCamera(false)
        }}
      />
    </form>
  )
}
