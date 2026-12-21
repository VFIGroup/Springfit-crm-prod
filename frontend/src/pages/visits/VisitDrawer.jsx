import { useMemo, useState } from 'react'
import { useCancelVisit, useRescheduleVisit, useVisit } from '../../api/visits'
import { useAuth } from '../../auth/useAuth'
import { AlertIcon, CalendarIcon, NavigationIcon, PhoneIcon, XCircleIcon } from '../../components/icons'
import { useToast } from '../../components/toast/useToast'
import { Alert } from '../../components/ui/Alert'
import { Button } from '../../components/ui/Button'
import { Dialog } from '../../components/ui/Dialog'
import { Input } from '../../components/ui/Input'
import { Skeleton } from '../../components/ui/Skeleton'
import { P } from '../../constants/permissions'
import { cn } from '../../lib/cn'
import { focusRing } from '../../lib/styles'
import { MapView } from './MapView'
import { PhotoImage } from './PhotoImage'
import { ReasonDialog } from './ReasonDialog'
import { CheckInDistance, NewStoreTag, PhotoZoom, VisitStatusPill } from './VisitBits'
import {
  FEEDBACK_FIELDS,
  addDays,
  clockTime,
  dayLabel,
  hasExactLocation,
  mapsUrl,
  formatMinutes,
  hasLocation,
  placeLine,
  telUrl,
  useVisitLookups,
} from './visitFormat'

/** One visit for a manager: who, where, when, the check-in photo and spot, and feedback. */
export function VisitDrawer({ visitId, onClose }) {
  const visit = useVisit(visitId)
  const data = visit.data
  return (
    <Dialog open={Boolean(visitId)} onClose={onClose} placement="right" size="lg" title={data?.dealer.name ?? 'Visit'}>
      {visit.isError ? (
        <Alert>{visit.error.message}</Alert>
      ) : !data ? (
        <div className="flex flex-col gap-3">
          <Skeleton className="h-20" />
          <Skeleton className="h-56" />
        </div>
      ) : (
        <VisitDetails visit={data} />
      )}
    </Dialog>
  )
}

function Row({ label, children }) {
  return (
    <div className="flex items-start justify-between gap-4 py-2">
      <dt className="text-[0.8125rem] text-muted">{label}</dt>
      <dd className="text-right text-[0.875rem] font-medium">{children}</dd>
    </div>
  )
}

function VisitDetails({ visit }) {
  const { purpose, today } = useVisitLookups()
  const { can } = useAuth()
  const [zoom, setZoom] = useState(null)
  const [action, setAction] = useState(null) // 'cancel' | 'move'
  const cancel = useCancelVisit()
  const toast = useToast()
  const canChange = can(P.VISIT_MANAGE) && ['planned', 'missed'].includes(visit.status)
  const { dealer, checkIn, checkOut } = visit

  const markers = useMemo(() => {
    const list = []
    if (hasLocation(dealer)) list.push({ id: 'shop', lat: dealer.lat, lng: dealer.lng, label: '★', tone: visit.status, title: dealer.name })
    if (checkIn?.lat !== null && checkIn?.lat !== undefined) {
      list.push({ id: 'in', kind: 'point', tone: checkIn.far ? 'in_progress' : 'completed', lat: checkIn.lat, lng: checkIn.lng, title: `Check-in ${clockTime(checkIn.at)}` })
    }
    return list
  }, [dealer, checkIn, visit.status])
  const lines = useMemo(
    () =>
      hasLocation(dealer) && checkIn?.far && checkIn.lat !== null
        ? [{ id: 'gap', tone: 'in_progress', dashed: true, points: [[dealer.lat, dealer.lng], [checkIn.lat, checkIn.lng]] }]
        : [],
    [dealer, checkIn],
  )

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center gap-2">
        <VisitStatusPill status={visit.status} size="md" />
        <span className="text-[0.8125rem] text-muted">
          {visit.assignedTo?.name} · {dayLabel(visit.plannedDate, today)} · {purpose(visit.purpose)}
        </span>
      </div>

      {checkIn?.far && (
        <Alert tone="warning" className="flex items-start gap-2">
          <AlertIcon size={18} className="mt-0.5 flex-none" />
          Checked in {checkIn.distanceM} m from the shop’s saved location.
        </Alert>
      )}

      {checkIn && (
        <div className="flex gap-4">
          <PhotoImage photoId={checkIn.photoId} className="h-40 w-32 flex-none" onClick={setZoom} />
          <dl className="flex min-w-0 flex-1 flex-col divide-y divide-line">
            <Row label="Checked in">{clockTime(checkIn.at)}</Row>
            <Row label="Checked out">{checkOut ? `${clockTime(checkOut.at)}${checkOut.auto ? ' (auto)' : ''}` : '—'}</Row>
            <Row label="Time at shop">
              {visit.minutes !== null ? formatMinutes(visit.minutes) : '—'}
              {visit.short && <span className="ml-1 text-sun-ink">(short)</span>}
            </Row>
            <Row label="Where">
              <CheckInDistance checkIn={checkIn} />
            </Row>
          </dl>
        </div>
      )}

      {markers.length > 0 && <MapView markers={markers} lines={lines} fitKey={visit.id} maxFitZoom={17} className="h-56" ariaLabel="Shop and check-in spot" />}

      <section className="flex flex-col gap-1 rounded-2xl border border-line p-4">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-[0.9375rem] font-bold">{dealer.name}</h3>
          <NewStoreTag dealer={dealer} />
        </div>
        <p className="text-[0.8125rem] text-muted">{[dealer.code, placeLine(dealer)].filter(Boolean).join(' · ')}</p>
        {dealer.address && <p className="text-[0.8125rem]">{dealer.address}</p>}
        <div className="mt-2 flex flex-wrap gap-2">
          {dealer.phone && (
            <a href={telUrl(dealer.phone)} className={cn('flex items-center gap-1.5 rounded-lg border border-line px-3 py-1.5 text-[0.8125rem] font-semibold hover:bg-page', focusRing)}>
              <PhoneIcon size={14} /> {dealer.phone}
            </a>
          )}
          {hasLocation(dealer) && (
            <a href={mapsUrl(dealer)} target="_blank" rel="noreferrer" className={cn('flex items-center gap-1.5 rounded-lg border border-line px-3 py-1.5 text-[0.8125rem] font-semibold hover:bg-page', focusRing)}>
              <NavigationIcon size={14} /> {hasExactLocation(dealer) ? 'Directions' : 'Find on Google Maps'}
            </a>
          )}
        </div>
      </section>

      {visit.note && (
        <p className="rounded-xl bg-page px-4 py-3 text-[0.875rem]">
          <span className="font-semibold">{visit.createdBy?.name ?? 'Note'}:</span> {visit.note}
        </p>
      )}

      <section className="flex flex-col gap-3">
        <h3 className="text-[0.9375rem] font-bold">Dealer feedback</h3>
        {FEEDBACK_FIELDS.some((field) => visit.feedback?.[field.key]) ? (
          <dl className="flex flex-col gap-3">
            {FEEDBACK_FIELDS.filter((field) => visit.feedback?.[field.key]).map((field) => (
              <div key={field.key} className="rounded-xl bg-page px-4 py-3">
                <dt className="text-[0.75rem] font-semibold text-muted">{field.label}</dt>
                <dd className="mt-0.5 text-[0.9375rem] whitespace-pre-wrap">{visit.feedback[field.key]}</dd>
              </div>
            ))}
          </dl>
        ) : (
          <p className="text-[0.8125rem] text-muted">{visit.status === 'planned' ? 'Not visited yet.' : 'No feedback written.'}</p>
        )}
      </section>

      {visit.status === 'cancelled' && visit.cancelledReason && <Alert tone="info">Cancelled: {visit.cancelledReason}</Alert>}

      {canChange && (
        <div className="flex flex-wrap gap-2 border-t border-line pt-4">
          <Button variant="secondary" onClick={() => setAction('move')}>
            <CalendarIcon size={18} /> Move to another day
          </Button>
          {visit.status === 'planned' && (
            <Button variant="ghost" onClick={() => setAction('cancel')}>
              <XCircleIcon size={18} /> Cancel visit
            </Button>
          )}
        </div>
      )}

      {action === 'move' && <MoveVisitDialog visit={visit} onClose={() => setAction(null)} />}
      {action === 'cancel' && (
        <ReasonDialog
          open
          title={`Cancel ${visit.assignedTo?.name ?? 'this'}’s visit to ${dealer.name}?`}
          description="They’ll get a notification with your reason."
          confirmLabel="Cancel visit"
          onClose={() => setAction(null)}
          onSubmit={async (reason) => {
            await cancel.mutateAsync({ id: visit.id, reason })
            toast.success('Visit cancelled')
          }}
        />
      )}
      {zoom && <PhotoZoom url={zoom} onClose={() => setZoom(null)} />}
    </div>
  )
}

function MoveVisitDialog({ visit, onClose }) {
  const { today } = useVisitLookups()
  const move = useRescheduleVisit()
  const toast = useToast()
  const [day, setDay] = useState(addDays(today, 1))
  const [problem, setProblem] = useState(null)
  const save = () =>
    move.mutate(
      { id: visit.id, plannedDate: day },
      {
        onSuccess: () => {
          toast.success('Visit moved', dayLabel(day, today))
          onClose()
        },
        onError: (error) => setProblem(error.message),
      },
    )
  return (
    <Dialog
      open
      onClose={onClose}
      title="Move to another day"
      size="sm"
      busy={move.isPending}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Back</Button>
          <Button onClick={save} loading={move.isPending}>Move visit</Button>
        </>
      }
    >
      <label className="flex flex-col gap-1.5">
        <span className="text-[0.84375rem] font-semibold">New day</span>
        <Input type="date" value={day} min={today} max={addDays(today, 90)} onChange={(event) => setDay(event.target.value)} data-autofocus />
      </label>
      {problem && <Alert className="mt-3">{problem}</Alert>}
    </Dialog>
  )
}
