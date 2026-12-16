import { useEffect, useRef, useState } from 'react'
import { Link, useParams } from 'react-router'
import {
  useAddInspectionPhoto,
  useCheckIn,
  useCheckOut,
  useInspectionPhoto,
  useRevealVisitContact,
  useSaveInspection,
  useVisit,
  useVisitTicket,
} from '../../api/visits'
import {
  AlertIcon,
  CameraIcon,
  CheckCircleIcon,
  ChevronLeftIcon,
  FlagIcon,
  MapPinIcon,
  NavigationIcon,
  PhoneIcon,
  PlusIcon,
  TimerIcon,
} from '../../components/icons'
import { useToast } from '../../components/toast/useToast'
import { Alert } from '../../components/ui/Alert'
import { Button } from '../../components/ui/Button'
import { ButtonLink } from '../../components/ui/ButtonLink'
import { buttonStyles } from '../../components/ui/button-styles'
import { EmptyState } from '../../components/ui/EmptyState'
import { Pill } from '../../components/ui/Pill'
import { Skeleton } from '../../components/ui/Skeleton'
import { Textarea } from '../../components/ui/Textarea'
import { cn } from '../../lib/cn'
import { formatDateTime } from '../../lib/format'
import { focusRing } from '../../lib/styles'
import { formatDay } from '../service/serviceFormat'
import { CameraCapture } from './CameraCapture'
import { PhotoImage } from './PhotoImage'
import { SlideToConfirm } from './SlideToConfirm'
import { INSPECTION_OUTCOMES, outcomeInfo, TICKET_VISIT_STATUS, UPDATE_LABELS } from './ticketVisitFormat'
import { getPosition } from './useLocation'
import { PhotoZoom } from './VisitBits'
import { clockTime, dayLabel, elapsed, telUrl, useVisitLookups } from './visitFormat'

const panel = 'rounded-2xl border border-line bg-surface shadow-card'

/** A ticket visit on the phone: find the customer, check in, report what you found, finish. */
export function TicketVisitPage() {
  const { visitId } = useParams()
  const visit = useVisit(visitId)
  const detail = useVisitTicket(visitId)
  const error = visit.error ?? detail.error
  const ready = visit.data && detail.data

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-4">
      <title>{`VFI CRM · ${detail.data?.ticket?.number ?? 'Ticket visit'}`}</title>
      <Link to="/field/tickets" className={cn('flex w-fit items-center gap-1 rounded-lg text-[0.8125rem] font-semibold text-muted hover:text-ink', focusRing)}>
        <ChevronLeftIcon size={16} /> Ticket visits
      </Link>
      {error ? (
        <div className={panel}>
          <EmptyState icon={AlertIcon} tone="rose" title="Can’t open this visit" description={error.message} />
        </div>
      ) : !ready ? (
        <>
          <Skeleton className="h-36 rounded-2xl" />
          <Skeleton className="h-56 rounded-2xl" />
        </>
      ) : (
        <>
          <CustomerHeader visit={visit.data} detail={detail.data} />
          <TicketDetails visit={visit.data} detail={detail.data} />
          {visit.data.status === 'planned' && <CheckInPanel visit={visit.data} detail={detail.data} />}
          {visit.data.status === 'in_progress' && <ReportPanel visit={visit.data} detail={detail.data} />}
          {['completed', 'missed', 'cancelled'].includes(visit.data.status) && <Summary visit={visit.data} detail={detail.data} />}
          <Updates updates={detail.data.updates} />
        </>
      )}
    </div>
  )
}

function CustomerHeader({ visit, detail }) {
  const { customer, ticket } = detail
  const status = TICKET_VISIT_STATUS[visit.status] ?? { label: visit.status, tone: 'neutral' }
  const reveal = useRevealVisitContact()
  const toast = useToast()
  const [phone, setPhone] = useState(null)
  const where = [customer?.address, customer?.city, customer?.state, customer?.pincode].filter(Boolean).join(', ')
  const mapUrl = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(where)}`

  const call = () =>
    reveal.mutate(visit.id, {
      onSuccess: (contact) => {
        setPhone(contact)
        if (contact.phoneDial) window.location.href = telUrl(contact.phoneDial)
      },
      onError: (error) => toast.error('Couldn’t get the number', error.message),
    })

  return (
    <section className={cn(panel, 'flex flex-col gap-4 p-4.5 sm:p-5')}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-[0.75rem] font-semibold tracking-wide text-muted uppercase">
            {[ticket?.number, ticket?.categoryLabel].filter(Boolean).join(' · ')}
          </p>
          <h1 className="truncate text-xl font-bold">{customer?.name ?? 'Customer'}</h1>
          <p className="text-[0.8125rem] text-muted">{dayLabel(visit.plannedDate)}</p>
        </div>
        <Pill tone={status.tone}>{status.label}</Pill>
      </div>
      {customer?.address ? (
        <p className="flex items-start gap-2 text-[0.9375rem]">
          <MapPinIcon size={18} className="mt-0.5 flex-none text-muted" /> <span className="break-words">{where}</span>
        </p>
      ) : (
        customer?.city && <p className="text-[0.875rem] text-muted">{customer.city}</p>
      )}
      {(customer?.address || customer?.canCall) && (
        <div className="grid grid-cols-2 gap-2">
          {customer?.address && (
            <a href={mapUrl} target="_blank" rel="noreferrer" className={buttonStyles({ variant: 'secondary' })}>
              <NavigationIcon size={17} /> Directions
            </a>
          )}
          {customer?.canCall && (
            <Button variant="secondary" onClick={call} loading={reveal.isPending}>
              <PhoneIcon size={17} /> Call customer
            </Button>
          )}
        </div>
      )}
      {phone?.phone && (
        <p className="text-[0.84375rem] text-ink-2">
          <a href={telUrl(phone.phoneDial)} className="font-semibold text-accent-ink underline tabular-nums">{phone.phone}</a>
          {phone.altPhone && (
            <>
              {' · '}
              <a href={telUrl(phone.altPhoneDial)} className="font-semibold text-accent-ink underline tabular-nums">{phone.altPhone}</a>
            </>
          )}
        </p>
      )}
    </section>
  )
}

function TicketDetails({ visit, detail }) {
  const { ticket } = detail
  if (!ticket) return null
  return (
    <section className={cn(panel, 'flex flex-col gap-3 p-4.5 sm:p-5')}>
      <h2 className="text-[1.0625rem] font-bold">{ticket.subject}</h2>
      {ticket.description && <p className="text-[0.9375rem] whitespace-pre-line text-ink">{ticket.description}</p>}
      <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-[0.84375rem]">
        {[
          ['Complaint', ticket.categoryLabel],
          ['Stage', ticket.statusLabel ?? (ticket.isOpen ? 'Open' : 'Closed')],
          ['Product', ticket.product],
          ['Size', ticket.size],
          ['Quantity', ticket.quantity],
          ['Bought', ticket.purchaseDay && formatDay(ticket.purchaseDay)],
          ['Serial number', ticket.serialNo],
        ].map(([label, value]) => (
          <div key={label} className="min-w-0">
            <dt className="text-[0.75rem] text-muted">{label}</dt>
            <dd className={cn('break-words', !value && 'text-muted')}>{value || '—'}</dd>
          </div>
        ))}
      </dl>
      {visit.note && (
        <p className="rounded-control bg-sky px-3.5 py-2.5 text-[0.84375rem] text-sky-ink">
          <span className="font-semibold">From the service team: </span>
          {visit.note}
        </p>
      )}
    </section>
  )
}

function CheckInPanel({ visit, detail }) {
  const { today } = useVisitLookups()
  const checkIn = useCheckIn()
  const toast = useToast()
  const [camera, setCamera] = useState(false)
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
        onSuccess: () => {
          setCamera(false)
          toast.success('Checked in', 'Now check the product and write what you find.')
        },
        onError: (error) => toast.error('Could not check in', error.message),
      },
    )
  }

  return (
    <section className={cn(panel, 'flex flex-col gap-4 p-4.5 sm:p-5')}>
      <div className="flex items-start gap-3">
        <span className="flex size-10 flex-none items-center justify-center rounded-xl bg-sky text-sky-ink">
          <MapPinIcon size={20} />
        </span>
        <div className="flex flex-col">
          <span className="font-semibold">Check in at the customer’s home</span>
          <span className="text-[0.8125rem] text-muted">Take a photo when you arrive. Your location and time are recorded.</span>
        </div>
      </div>
      {isToday ? (
        <SlideToConfirm label="Slide to check in" icon={CameraIcon} onConfirm={() => setCamera(true)} busy={checkIn.isPending} />
      ) : (
        <Alert tone="info">This visit is planned for {dayLabel(visit.plannedDate, today)}. You can check in on that day.</Alert>
      )}
      <p className="text-center text-[0.75rem] text-muted">Can’t go? Tell the service team: they move or cancel ticket visits.</p>
      <CameraCapture open={camera} stamp={detail.customer?.name ?? 'Customer'} busy={checkIn.isPending} onClose={() => setCamera(false)} onCapture={onPhoto} />
    </section>
  )
}

/** Saves the findings when the person stops typing (and when they leave the box). */
function useFindings(visitId, initial) {
  const save = useSaveInspection()
  const [value, setValue] = useState(initial ?? '')
  const [state, setState] = useState('idle')
  const saved = useRef(initial ?? '')
  const timer = useRef(null)

  const flush = async () => {
    clearTimeout(timer.current)
    if (value === saved.current) return
    setState('saving')
    try {
      await save.mutateAsync({ id: visitId, findings: value })
      saved.current = value
      setState('saved')
    } catch {
      setState('error')
    }
  }
  const change = (next) => {
    setValue(next)
    clearTimeout(timer.current)
    timer.current = setTimeout(() => {
      setState('saving')
      save
        .mutateAsync({ id: visitId, findings: next })
        .then(() => {
          saved.current = next
          setState('saved')
        })
        .catch(() => setState('error'))
    }, 1200)
  }
  useEffect(() => () => clearTimeout(timer.current), [])
  return { value, change, flush, state }
}

function ReportPanel({ visit, detail }) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [])
  const toast = useToast()
  const saveOutcome = useSaveInspection()
  const addPhoto = useAddInspectionPhoto()
  const checkOut = useCheckOut()
  const findings = useFindings(visit.id, detail.inspection.findings)
  const [camera, setCamera] = useState(false)
  const [zoom, setZoom] = useState(null)
  const outcome = detail.inspection.outcome
  const photos = detail.inspection.files

  const chooseOutcome = (key) =>
    saveOutcome.mutate({ id: visit.id, outcome: key }, { onError: (error) => toast.error('Not saved', error.message) })

  const onPhoto = (photo) =>
    addPhoto.mutate(
      { id: visit.id, photo },
      {
        onSuccess: () => setCamera(false),
        onError: (error) => toast.error('Photo not added', error.message),
      },
    )

  const finish = async () => {
    await findings.flush()
    let fix
    try {
      fix = await getPosition({ timeout: 10_000, maximumAge: 20_000 })
    } catch {
      // Finishing without a fresh fix is fine: the report and the time are what matter.
    }
    checkOut.mutate(
      { id: visit.id, position: fix ?? undefined },
      {
        onSuccess: () => toast.success('Report sent', 'The service team can see it on the ticket.'),
        onError: (error) => toast.error('Not finished yet', error.message),
      },
    )
  }

  return (
    <>
      <section className="flex items-center gap-4 rounded-2xl border border-sun-ink/20 bg-sun p-4.5 text-sun-ink shadow-card">
        <PhotoImage photoId={visit.checkIn.photoId} className="size-16 flex-none" />
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="text-[0.75rem] font-semibold tracking-wide uppercase opacity-80">At the customer since {clockTime(visit.checkIn.at)}</span>
          <span className="flex items-center gap-2 font-mono text-3xl font-bold tabular-nums">
            <TimerIcon size={24} /> {elapsed(visit.checkIn.at, now)}
          </span>
        </div>
      </section>

      <section className={cn(panel, 'flex flex-col gap-4 p-4.5 sm:p-5')}>
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-[1.0625rem] font-bold">What did you find?</h2>
          <SaveState state={saveOutcome.isPending ? 'saving' : findings.state} />
        </div>
        <div role="radiogroup" aria-label="Outcome" className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {INSPECTION_OUTCOMES.map((option) => (
            <button
              key={option.key}
              type="button"
              role="radio"
              aria-checked={outcome === option.key}
              onClick={() => chooseOutcome(option.key)}
              className={cn(
                'flex flex-col rounded-control border px-3.5 py-2.5 text-left transition-colors',
                outcome === option.key ? 'border-accent bg-accent-tint' : 'border-line hover:bg-page',
                focusRing,
              )}
            >
              <span className="text-[0.9375rem] font-semibold">{option.label}</span>
              <span className="text-[0.78125rem] text-muted">{option.hint}</span>
            </button>
          ))}
        </div>
        <label className="flex flex-col gap-1.5">
          <span className="text-[0.84375rem] font-semibold">Findings</span>
          <Textarea
            rows={4}
            maxLength={2000}
            value={findings.value}
            placeholder="What you saw: where the problem is, how big, the label and serial number, what the customer said"
            onChange={(event) => findings.change(event.target.value)}
            onBlur={findings.flush}
          />
        </label>
        <div className="flex flex-col gap-2">
          <span className="text-[0.84375rem] font-semibold">
            Photos {outcome === 'confirmed' && <span className="font-normal text-muted">(at least one for a confirmed issue)</span>}
          </span>
          <div className="flex flex-wrap gap-2">
            {photos.map((file) => <InspectionPhoto key={file.id} visitId={visit.id} fileId={file.id} onOpen={setZoom} />)}
            <button
              type="button"
              onClick={() => setCamera(true)}
              disabled={addPhoto.isPending || photos.length >= 10}
              className={cn('flex size-20 flex-col items-center justify-center gap-1 rounded-xl border border-dashed border-line text-[0.75rem] font-semibold text-muted hover:bg-page disabled:opacity-50', focusRing)}
            >
              <PlusIcon size={18} /> {addPhoto.isPending ? 'Adding…' : 'Add photo'}
            </button>
          </div>
        </div>
      </section>

      <section className={cn(panel, 'flex flex-col gap-3 p-4.5 sm:p-5')}>
        <SlideToConfirm label="Slide to finish and send" tone="mint" icon={FlagIcon} onConfirm={finish} busy={checkOut.isPending} />
        <p className="text-center text-[0.75rem] text-muted">Your report goes to the ticket. You can’t change it after this.</p>
      </section>

      <CameraCapture open={camera} stamp={detail.ticket?.number ?? 'Inspection'} busy={addPhoto.isPending} onClose={() => setCamera(false)} onCapture={onPhoto} />
      {zoom && <PhotoZoom url={zoom} onClose={() => setZoom(null)} />}
    </>
  )
}

function InspectionPhoto({ visitId, fileId, onOpen }) {
  const link = useInspectionPhoto(visitId, fileId)
  return (
    <button
      type="button"
      onClick={() => link.data?.url && onOpen(link.data.url)}
      className={cn('size-20 overflow-hidden rounded-xl border border-line bg-page', focusRing)}
      aria-label="Open photo"
    >
      {link.data?.url ? <img src={link.data.url} alt="" className="size-full object-cover" /> : <span className="block size-full animate-pulse" />}
    </button>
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
  if (state === 'error') return <span className="text-[0.75rem] font-semibold text-rose-ink">Not saved, try again</span>
  return null
}

function Summary({ visit, detail }) {
  const [zoom, setZoom] = useState(null)
  const { inspection } = detail
  const info = inspection.outcome ? outcomeInfo(inspection.outcome) : null
  return (
    <section className={cn(panel, 'flex flex-col gap-4 p-4.5 sm:p-5')}>
      {visit.status === 'completed' ? (
        <div className="flex items-center gap-3">
          <span className="flex size-11 items-center justify-center rounded-full bg-mint text-mint-ink">
            <CheckCircleIcon size={22} />
          </span>
          <div className="flex flex-col">
            <span className="text-lg font-bold">Report sent</span>
            <span className="text-[0.8125rem] text-muted">
              {clockTime(visit.checkIn?.at)} – {clockTime(visit.checkOut?.at)}
              {visit.checkOut?.auto && ' · closed at midnight'}
            </span>
          </div>
        </div>
      ) : (
        <Alert tone={visit.status === 'missed' ? 'error' : 'info'}>
          {visit.status === 'missed' ? 'This visit was missed.' : `Cancelled${visit.cancelledReason ? `: ${visit.cancelledReason}` : ''}.`}
        </Alert>
      )}
      {info && <Pill tone={info.tone} className="w-fit">{info.label}</Pill>}
      {inspection.findings && <p className="text-[0.9375rem] whitespace-pre-line">{inspection.findings}</p>}
      {inspection.files.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {inspection.files.map((file) => <InspectionPhoto key={file.id} visitId={visit.id} fileId={file.id} onOpen={setZoom} />)}
        </div>
      )}
      <ButtonLink to="/field/tickets" variant="secondary">Back to ticket visits</ButtonLink>
      {zoom && <PhotoZoom url={zoom} onClose={() => setZoom(null)} />}
    </section>
  )
}

function Updates({ updates }) {
  if (!updates?.length) return null
  return (
    <section className={cn(panel, 'flex flex-col gap-3 p-4.5 sm:p-5')}>
      <h2 className="text-[1.0625rem] font-bold">Ticket updates</h2>
      <ol className="flex flex-col gap-3">
        {updates.map((event) => (
          <li key={event.id} className="flex flex-col gap-0.5 border-b border-line-soft pb-3 last:border-0 last:pb-0">
            <span className="text-[0.84375rem] font-semibold">
              {UPDATE_LABELS[event.type] ?? event.type}
              {event.data?.outcomeLabel && `: ${event.data.outcomeLabel}`}
            </span>
            {event.note && <span className="text-[0.84375rem] whitespace-pre-line text-ink-2">{event.note}</span>}
            <span className="text-[0.75rem] text-muted">{[event.actor?.name, formatDateTime(event.at)].filter(Boolean).join(' · ')}</span>
          </li>
        ))}
      </ol>
    </section>
  )
}
