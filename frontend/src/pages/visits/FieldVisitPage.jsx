import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, Navigate, useParams } from 'react-router'
import { useCancelVisit, useCheckIn, useCheckOut, useSaveFeedback, useVisit } from '../../api/visits'
import {
  AlertIcon,
  CameraIcon,
  CheckCircleIcon,
  ChevronLeftIcon,
  FlagIcon,
  MapPinIcon,
  NavigationIcon,
  PhoneIcon,
  StoreIcon,
  TimerIcon,
} from '../../components/icons'
import { useToast } from '../../components/toast/useToast'
import { Alert } from '../../components/ui/Alert'
import { ButtonLink } from '../../components/ui/ButtonLink'
import { EmptyState } from '../../components/ui/EmptyState'
import { Skeleton } from '../../components/ui/Skeleton'
import { Textarea } from '../../components/ui/Textarea'
import { cn } from '../../lib/cn'
import { focusRing } from '../../lib/styles'
import { CameraCapture } from './CameraCapture'
import { MapView } from './MapView'
import { PhotoImage } from './PhotoImage'
import { ReasonDialog } from './ReasonDialog'
import { SlideToConfirm } from './SlideToConfirm'
import { getPosition, useWatchPosition } from './useLocation'
import { CheckInDistance, NewStoreTag, PhotoZoom, VisitStatusPill } from './VisitBits'
import {
  FEEDBACK_FIELDS,
  clockTime,
  dayLabel,
  distanceM,
  elapsed,
  formatDistance,
  formatMinutes,
  hasExactLocation,
  hasLocation,
  mapsUrl,
  placeLine,
  shopDistance,
  showPurpose,
  telUrl,
  useVisitLookups,
} from './visitFormat'

const panel = 'rounded-2xl border border-line bg-surface shadow-card'

/** One visit on the phone: get there, check in with a photo, write feedback, check out. */
export function FieldVisitPage() {
  const { visitId } = useParams()
  const visit = useVisit(visitId)
  const data = visit.data
  const live = data && ['planned', 'in_progress'].includes(data.status)
  const { position, error: locationError } = useWatchPosition(Boolean(live))
  if (data?.kind === 'ticket') return <Navigate to={`/field/tickets/${data.id}`} replace />

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-4">
      <title>{`VFI CRM · ${data?.dealer.name ?? 'Visit'}`}</title>
      <Link
        to="/field"
        className={cn('flex w-fit items-center gap-1 rounded-lg text-[0.8125rem] font-semibold text-muted hover:text-ink', focusRing)}
      >
        <ChevronLeftIcon size={16} /> My day
      </Link>

      {visit.isError ? (
        <div className={panel}>
          <EmptyState icon={AlertIcon} tone="rose" title="Can’t open this visit" description={visit.error.message} />
        </div>
      ) : !data ? (
        <>
          <Skeleton className="h-28 rounded-2xl" />
          <Skeleton className="h-64 rounded-2xl" />
        </>
      ) : (
        <>
          <ShopHeader visit={data} position={live ? position : null} />
          {live && locationError && (
            <Alert tone="warning" className="flex items-start gap-2">
              <AlertIcon size={18} className="mt-0.5 flex-none" /> {locationError.message}
            </Alert>
          )}
          <VisitMap visit={data} position={live ? position : null} />
          {data.status === 'planned' && <CheckInPanel visit={data} position={position} />}
          {data.status === 'in_progress' && <AtShopPanel visit={data} position={position} />}
          {['completed', 'missed', 'cancelled'].includes(data.status) && <VisitSummary visit={data} />}
        </>
      )}
    </div>
  )
}

function ShopHeader({ visit, position }) {
  const { purpose, today } = useVisitLookups()
  const { dealer } = visit
  const away = distanceM(position, dealer)
  return (
    <section className={cn(panel, 'flex flex-col gap-4 p-4.5 sm:p-5')}>
      <div className="flex items-start gap-3.5">
        <span className="flex size-12 flex-none items-center justify-center rounded-2xl bg-accent-tint text-accent-ink">
          <StoreIcon />
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-xl font-bold tracking-tight">{dealer.name}</h1>
            <VisitStatusPill status={visit.status} />
            <NewStoreTag dealer={dealer} />
          </div>
          <span className="text-[0.8125rem] text-muted">
            {[dealer.code, placeLine(dealer), showPurpose(visit) && purpose(visit.purpose)].filter(Boolean).join(' · ')}
          </span>
          {dealer.address && <span className="text-[0.8125rem] text-ink-2">{dealer.address}</span>}
          {visit.plannedDate !== today && <span className="text-[0.8125rem] font-semibold text-sun-ink">Planned for {dayLabel(visit.plannedDate, today)}</span>}
        </div>
        {away !== null && (
          <span className="flex flex-none flex-col items-end">
            <span className="text-lg font-bold tabular-nums">{shopDistance(away, dealer)}</span>
            <span className="text-[0.6875rem] text-muted">away</span>
          </span>
        )}
      </div>
      {visit.note && (
        <p className="rounded-xl bg-page px-3.5 py-2.5 text-[0.84375rem] text-ink-2">
          <span className="font-semibold">{visit.createdBy?.name ?? 'Note'}:</span> {visit.note}
        </p>
      )}
      <div className="grid grid-cols-2 gap-2">
        <a
          href={mapsUrl(dealer)}
          target="_blank"
          rel="noreferrer"
          className={cn(
            'flex h-11 items-center justify-center gap-2 rounded-control border border-field-line bg-surface text-sm font-semibold hover:bg-page',
            focusRing,
          )}
        >
          <NavigationIcon size={18} /> Directions
        </a>
        {dealer.phone ? (
          <a
            href={telUrl(dealer.phone)}
            className={cn(
              'flex h-11 min-w-0 items-center justify-center gap-2 rounded-control border border-field-line bg-surface px-3 text-sm font-semibold hover:bg-page',
              focusRing,
            )}
          >
            <PhoneIcon size={18} className="flex-none" /> <span className="truncate">Call {dealer.contactName || 'the shop'}</span>
          </a>
        ) : (
          <span className="flex h-11 items-center justify-center rounded-control bg-page text-[0.8125rem] text-muted">No phone saved</span>
        )}
      </div>
    </section>
  )
}

function VisitMap({ visit, position }) {
  const { settings } = useVisitLookups()
  const { dealer, checkIn } = visit
  const markers = useMemo(() => {
    const list = []
    if (hasLocation(dealer)) list.push({ id: 'shop', lat: dealer.lat, lng: dealer.lng, label: '★', tone: visit.status, title: dealer.name })
    if (checkIn?.lat !== null && checkIn?.lat !== undefined) {
      list.push({ id: 'checkin', kind: 'point', tone: checkIn.far ? 'in_progress' : 'completed', lat: checkIn.lat, lng: checkIn.lng, title: `Checked in ${clockTime(checkIn.at)}` })
    }
    if (position) list.push({ id: 'me', kind: 'me', lat: position.lat, lng: position.lng, title: 'You' })
    return list
  }, [dealer, checkIn, position, visit.status])
  const circles = useMemo(
    () => (hasExactLocation(dealer) ? [{ id: 'radius', lat: dealer.lat, lng: dealer.lng, radius: settings.checkInRadiusM, tone: 'accent' }] : []),
    [dealer, settings.checkInRadiusM],
  )
  if (markers.length === 0) return null
  return (
    <div className={cn(panel, 'p-2')}>
      <MapView markers={markers} circles={circles} fitKey={`${visit.id}:${Boolean(position)}`} maxFitZoom={17} className="h-60 sm:h-72" ariaLabel="Map of the shop" />
      {hasLocation(dealer) && (
        <p className="px-2 pt-2 pb-1 text-[0.75rem] text-muted">The circle is the check-in area ({settings.checkInRadiusM} m around the shop).</p>
      )}
    </div>
  )
}

function CheckInPanel({ visit, position }) {
  const { settings, today } = useVisitLookups()
  const checkIn = useCheckIn()
  const cancel = useCancelVisit()
  const toast = useToast()
  const [camera, setCamera] = useState(false)
  const [cancelling, setCancelling] = useState(false)
  const away = distanceM(position, visit.dealer)
  // A rough spot from the PIN code is not the shop: check in as if it had no location (it saves it).
  const exact = hasExactLocation(visit.dealer)
  const inside = exact && away !== null && away <= settings.checkInRadiusM
  const isToday = visit.plannedDate === today

  const onPhoto = async (photo) => {
    let fix
    try {
      fix = await getPosition({ timeout: 20_000, maximumAge: 5_000 })
    } catch (error) {
      toast.error('Check-in needs your location', error.message)
      return
    }
    checkIn.mutate(
      { id: visit.id, photo, position: fix },
      {
        onSuccess: (result) => {
          setCamera(false)
          if (result.checkIn.far) {
            toast.info('Checked in, but far from the shop', `You were ${formatDistance(result.checkIn.distanceM)} from its saved location. Your manager will see this.`)
          } else if (result.checkIn.setShopLocation) {
            toast.success('Checked in', 'This shop’s location is now saved.')
          } else {
            toast.success('Checked in', `${formatDistance(result.checkIn.distanceM)} from the shop`)
          }
        },
        onError: (error) => toast.error('Could not check in', error.message),
      },
    )
  }

  return (
    <section className={cn(panel, 'flex flex-col gap-4 p-4.5 sm:p-5')}>
      <div className="flex items-start gap-3">
        <span
          className={cn(
            'flex size-10 flex-none items-center justify-center rounded-xl',
            !exact ? 'bg-sky text-sky-ink' : inside ? 'bg-mint text-mint-ink' : 'bg-sun text-sun-ink',
          )}
        >
          <MapPinIcon size={20} />
        </span>
        <div className="flex flex-col">
          <span className="font-semibold">
            {visit.dealer.newStore
              ? 'New store: not one of our dealers yet'
              : !exact
                ? 'This shop has no exact location yet'
                : away === null
                  ? 'Finding your location…'
                  : inside
                    ? 'You’re at the shop'
                    : `You’re ${formatDistance(away)} away`}
          </span>
          <span className="text-[0.8125rem] text-muted">
            {visit.dealer.newStore
              ? 'Find it by its name on the map. Take a photo of the store to check in.'
              : !exact
                ? 'Check in from inside the shop: your location becomes the shop’s.'
                : inside
                  ? 'Take a photo of the shop to check in.'
                  : `Check in within ${settings.checkInRadiusM} m of the shop. Further away is allowed, but flagged for your manager.`}
          </span>
        </div>
      </div>
      {isToday ? (
        <SlideToConfirm label="Slide to check in" icon={CameraIcon} onConfirm={() => setCamera(true)} busy={checkIn.isPending} />
      ) : (
        <Alert tone="info">This visit is planned for {dayLabel(visit.plannedDate, today)}. You can check in on that day.</Alert>
      )}
      <button
        type="button"
        onClick={() => setCancelling(true)}
        className={cn('w-fit self-center rounded-lg px-2 py-1 text-[0.8125rem] font-semibold text-muted hover:text-rose-ink', focusRing)}
      >
        Can’t visit today?
      </button>
      <CameraCapture
        open={camera}
        stamp={visit.dealer.name}
        busy={checkIn.isPending}
        onClose={() => setCamera(false)}
        onCapture={onPhoto}
      />
      {cancelling && (
        <ReasonDialog
          open
          title={`Cancel the visit to ${visit.dealer.name}?`}
          description="Say why, so your manager knows. You can add the visit again later."
          suggestions={['Shop closed today', 'Owner not available', 'Ran out of time']}
          confirmLabel="Cancel visit"
          onClose={() => setCancelling(false)}
          onSubmit={async (reason) => {
            await cancel.mutateAsync({ id: visit.id, reason })
            toast.success('Visit cancelled')
          }}
        />
      )}
    </section>
  )
}

/** Saves a feedback field when the person stops typing (and when they leave the field). */
function useAutosave(visit) {
  const save = useSaveFeedback()
  const [values, setValues] = useState(() => Object.fromEntries(FEEDBACK_FIELDS.map((field) => [field.key, visit.feedback?.[field.key] ?? ''])))
  const [state, setState] = useState('idle') // idle | saving | saved | error
  const timer = useRef(null)
  const pending = useRef({})

  const flush = () => {
    clearTimeout(timer.current)
    const changes = pending.current
    pending.current = {}
    if (Object.keys(changes).length === 0) return Promise.resolve()
    setState('saving')
    return save
      .mutateAsync({ id: visit.id, ...changes })
      .then(() => setState('saved'))
      .catch(() => {
        pending.current = { ...changes, ...pending.current }
        setState('error')
      })
  }

  const change = (key, value) => {
    setValues((current) => ({ ...current, [key]: value }))
    pending.current[key] = value
    clearTimeout(timer.current)
    timer.current = setTimeout(flush, 1200)
  }

  useEffect(() => () => clearTimeout(timer.current), [])
  return { values, change, flush, state }
}

function AtShopPanel({ visit, position }) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [])
  const checkOut = useCheckOut()
  const toast = useToast()
  const feedback = useAutosave(visit)
  const filled = FEEDBACK_FIELDS.filter((field) => feedback.values[field.key]?.trim()).length

  const finish = async () => {
    await feedback.flush()
    let fix = position
    try {
      fix = await getPosition({ timeout: 10_000, maximumAge: 20_000 })
    } catch {
      // Checking out without a fresh fix is fine: the time is what matters here.
    }
    checkOut.mutate(
      { id: visit.id, position: fix ?? undefined },
      {
        onSuccess: (result) => toast.success('Visit done', `${visit.dealer.name} · ${formatMinutes(result.minutes ?? 0) || 'under a minute'}`),
        onError: (error) => toast.error('Could not check out', error.message),
      },
    )
  }

  return (
    <>
      <section className="flex items-center gap-4 rounded-2xl border border-sun-ink/20 bg-sun p-4.5 text-sun-ink shadow-card">
        <PhotoImage photoId={visit.checkIn.photoId} className="size-16 flex-none" />
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="text-[0.75rem] font-semibold tracking-wide uppercase opacity-80">At the shop since {clockTime(visit.checkIn.at)}</span>
          <span className="flex items-center gap-2 font-mono text-3xl font-bold tabular-nums">
            <TimerIcon size={24} /> {elapsed(visit.checkIn.at, now)}
          </span>
          <CheckInDistance checkIn={visit.checkIn} className="text-sun-ink" />
        </div>
      </section>

      <section className={cn(panel, 'flex flex-col gap-4 p-4.5 sm:p-5')}>
        <div className="flex items-center justify-between gap-3">
          <div>
            <h2 className="text-[1.0625rem] font-bold">Dealer feedback</h2>
            <p className="text-[0.8125rem] text-muted">{filled} of {FEEDBACK_FIELDS.length} filled · saved as you type</p>
          </div>
          <SaveState state={feedback.state} />
        </div>
        {FEEDBACK_FIELDS.map((field) => (
          <label key={field.key} className="flex flex-col gap-1.5">
            <span className="text-[0.84375rem] font-semibold">{field.label}</span>
            <Textarea
              rows={2}
              value={feedback.values[field.key]}
              placeholder={field.hint}
              maxLength={1000}
              onChange={(event) => feedback.change(field.key, event.target.value)}
              onBlur={feedback.flush}
            />
          </label>
        ))}
      </section>

      <section className={cn(panel, 'flex flex-col gap-3 p-4.5 sm:p-5')}>
        <SlideToConfirm label="Slide to check out" tone="mint" icon={FlagIcon} onConfirm={finish} busy={checkOut.isPending} />
        <p className="text-center text-[0.75rem] text-muted">Check out when you leave the shop. The time you spent is recorded.</p>
      </section>
    </>
  )
}

function SaveState({ state }) {
  if (state === 'saving') return <span className="text-[0.75rem] font-semibold text-muted">Saving…</span>
  if (state === 'saved')
    return (
      <span className="flex items-center gap-1 text-[0.75rem] font-semibold text-mint-ink">
        <CheckCircleIcon size={14} /> Saved
      </span>
    )
  if (state === 'error') return <span className="text-[0.75rem] font-semibold text-rose-ink">Not saved, retrying</span>
  return null
}

function VisitSummary({ visit }) {
  const [zoom, setZoom] = useState(null)
  const done = visit.status === 'completed'
  const filled = FEEDBACK_FIELDS.filter((field) => visit.feedback?.[field.key])
  return (
    <section className={cn(panel, 'flex flex-col gap-4 p-4.5 sm:p-5')}>
      {done ? (
        <div className="flex items-center gap-3">
          <span className="flex size-11 items-center justify-center rounded-full bg-mint text-mint-ink">
            <CheckCircleIcon size={22} />
          </span>
          <div className="flex flex-col">
            <span className="text-lg font-bold">Visit done</span>
            <span className="text-[0.8125rem] text-muted">
              {clockTime(visit.checkIn?.at)} – {clockTime(visit.checkOut?.at)}
              {visit.minutes !== null && ` · ${formatMinutes(visit.minutes)}`}
              {visit.checkOut?.auto && ' · closed at midnight'}
            </span>
          </div>
        </div>
      ) : (
        <Alert tone={visit.status === 'missed' ? 'error' : 'info'}>
          {visit.status === 'missed' ? 'This visit was missed.' : `Cancelled${visit.cancelledReason ? `: ${visit.cancelledReason}` : ''}.`}
        </Alert>
      )}
      {visit.checkIn && (
        <div className="flex items-start gap-3.5">
          <PhotoImage photoId={visit.checkIn.photoId} className="size-24 flex-none" onClick={setZoom} />
          <div className="flex flex-col gap-1">
            <span className="text-[0.8125rem] font-semibold">Check-in photo</span>
            <CheckInDistance checkIn={visit.checkIn} />
          </div>
        </div>
      )}
      {filled.length > 0 && (
        <dl className="flex flex-col gap-3 border-t border-line pt-4">
          {filled.map((field) => (
            <div key={field.key} className="flex flex-col gap-0.5">
              <dt className="text-[0.75rem] font-semibold text-muted">{field.label}</dt>
              <dd className="text-[0.9375rem] whitespace-pre-wrap">{visit.feedback[field.key]}</dd>
            </div>
          ))}
        </dl>
      )}
      <ButtonLink to="/field" variant="secondary">
        Back to my day
      </ButtonLink>
      {zoom && <PhotoZoom url={zoom} onClose={() => setZoom(null)} />}
    </section>
  )
}
