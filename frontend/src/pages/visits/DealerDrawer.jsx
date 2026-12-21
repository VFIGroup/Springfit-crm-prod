import { useMemo, useState } from 'react'
import { useDealer } from '../../api/visits'
import { useAuth } from '../../auth/useAuth'
import { AlertIcon, CalendarIcon, MailIcon, NavigationIcon, PencilIcon, PhoneIcon } from '../../components/icons'
import { Alert } from '../../components/ui/Alert'
import { Button } from '../../components/ui/Button'
import { Dialog } from '../../components/ui/Dialog'
import { Pill } from '../../components/ui/Pill'
import { Skeleton } from '../../components/ui/Skeleton'
import { P } from '../../constants/permissions'
import { cn } from '../../lib/cn'
import { formatRelativeTime } from '../../lib/format'
import { focusRing } from '../../lib/styles'
import { DealerDialog } from './DealerDialog'
import { MapView } from './MapView'
import { PhotoImage } from './PhotoImage'
import { ScheduleVisitDialog } from './ScheduleVisitDialog'
import { VisitStatusPill } from './VisitBits'
import { VisitDrawer } from './VisitDrawer'
import { dayLabel, hasExactLocation, hasLocation, mapsUrl, telUrl, useVisitLookups } from './visitFormat'

const LOCATION_SOURCE = {
  manual: 'Set in the office',
  field: 'Saved by the executive at the shop',
  check_in: 'Saved at the first check-in',
  import: 'From the import',
  address: 'Rough spot from its PIN code area, often 1 to 3 km off. The first check-in saves the exact spot',
}

/** One dealer: contact, location, who visits it, and its visit history with feedback. */
export function DealerDrawer({ dealerId, onClose }) {
  const dealer = useDealer(dealerId)
  const data = dealer.data
  return (
    <Dialog open={Boolean(dealerId)} onClose={onClose} placement="right" size="lg" title={data?.name ?? 'Dealer'}>
      {dealer.isError ? (
        <Alert>{dealer.error.message}</Alert>
      ) : !data ? (
        <div className="flex flex-col gap-3">
          <Skeleton className="h-20" />
          <Skeleton className="h-48" />
        </div>
      ) : (
        <DealerDetails dealer={data} />
      )}
    </Dialog>
  )
}

function DealerDetails({ dealer }) {
  const lookups = useVisitLookups()
  const { can } = useAuth()
  const [editing, setEditing] = useState(false)
  const [scheduling, setScheduling] = useState(false)
  const [openVisit, setOpenVisit] = useState(null)
  const status = lookups.dealerStatus(dealer.status)
  const markers = useMemo(
    () => (hasLocation(dealer) ? [{ id: 'shop', kind: 'shop', lat: dealer.lat, lng: dealer.lng, tone: dealer.status, title: dealer.name }] : []),
    [dealer],
  )
  const counts = dealer.visitCounts ?? {}
  const linkButton = cn('flex items-center gap-1.5 rounded-lg border border-line px-3 py-1.5 text-[0.8125rem] font-semibold hover:bg-page', focusRing)

  return (
    <div className="flex flex-col gap-5">
      <div className="flex items-start gap-4">
        {dealer.photoId && <PhotoImage photoId={dealer.photoId} alt="Shop photo" className="size-20 flex-none" />}
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <Pill tone={status.tone} size="sm">{status.label}</Pill>
            <Pill tone={lookups.dealerType(dealer.type).tone} size="sm">{lookups.dealerType(dealer.type).label}</Pill>
            <span className="text-[0.8125rem] text-muted">{dealer.code}</span>
          </div>
          {dealer.address && <p className="text-[0.875rem]">{dealer.address}</p>}
          <p className="text-[0.8125rem] text-muted">{[dealer.area, dealer.city, dealer.state, dealer.pincode].filter(Boolean).join(', ')}</p>
          {dealer.brands.length > 0 && <p className="text-[0.8125rem] text-ink-2">Stocks {dealer.brands.map(lookups.brand).join(', ')}</p>}
        </div>
      </div>

      <div className="flex flex-wrap gap-2">
        {dealer.phone && (
          <a href={telUrl(dealer.phone)} className={linkButton}>
            <PhoneIcon size={14} /> {dealer.contactName ? `${dealer.contactName} · ` : ''}
            {dealer.phone}
          </a>
        )}
        {dealer.email && (
          <a href={`mailto:${dealer.email}`} className={linkButton}>
            <MailIcon size={14} /> {dealer.email}
          </a>
        )}
        {hasLocation(dealer) && (
          <a href={mapsUrl(dealer)} target="_blank" rel="noreferrer" className={linkButton}>
            <NavigationIcon size={14} /> {hasExactLocation(dealer) ? 'Directions' : 'Find on Google Maps'}
          </a>
        )}
      </div>

      {hasLocation(dealer) ? (
        <div className="flex flex-col gap-1.5">
          <MapView markers={markers} fitKey={dealer.id} className="h-48" ariaLabel="Shop location" />
          <span className="text-[0.75rem] text-muted">
            {LOCATION_SOURCE[dealer.locationSource] ?? 'Location saved'}
            {dealer.locationSetAt ? `, ${formatRelativeTime(dealer.locationSetAt)}` : ''}
          </span>
        </div>
      ) : (
        <Alert tone="warning" className="flex items-start gap-2">
          <AlertIcon size={18} className="mt-0.5 flex-none" /> No location yet. It’s saved at the first check-in, or set it with Edit.
        </Alert>
      )}

      <div className="grid grid-cols-3 gap-2">
        {[
          ['Visits done', counts.completed ?? 0],
          ['Missed', counts.missed ?? 0],
          ['Last visit', dealer.lastVisitAt ? formatRelativeTime(dealer.lastVisitAt) : 'Never'],
        ].map(([label, value]) => (
          <div key={label} className="rounded-xl bg-page px-3 py-2.5">
            <div className="truncate text-base font-bold">{value}</div>
            <div className="text-[0.75rem] text-muted">{label}</div>
          </div>
        ))}
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <div className="flex flex-col gap-1">
          <span className="text-[0.8125rem] font-semibold">Visited by</span>
          <span className="text-[0.875rem]">{dealer.assignedTo.length ? dealer.assignedTo.map((person) => person.name).join(', ') : 'Nobody yet'}</span>
        </div>
        <div className="flex flex-col gap-1">
          <span className="text-[0.8125rem] font-semibold">Next visit</span>
          {dealer.nextVisit ? (
            <button type="button" onClick={() => setOpenVisit(dealer.nextVisit.id)} className={cn('w-fit text-left text-[0.875rem] text-accent-ink hover:underline', focusRing)}>
              {dayLabel(dealer.nextVisit.plannedDate, dealer.today)}
              {dealer.nextVisit.assignedTo ? ` · ${dealer.nextVisit.assignedTo.name}` : ''}
            </button>
          ) : (
            <span className="text-[0.875rem] text-muted">Not planned</span>
          )}
        </div>
      </div>

      {dealer.notes && <p className="rounded-xl bg-page px-4 py-3 text-[0.875rem] whitespace-pre-wrap">{dealer.notes}</p>}

      {can(P.VISIT_MANAGE) && (
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" onClick={() => setEditing(true)}>
            <PencilIcon size={16} /> Edit
          </Button>
          <Button variant="secondary" onClick={() => setScheduling(true)}>
            <CalendarIcon size={16} /> Schedule a visit
          </Button>
        </div>
      )}

      <section className="flex flex-col gap-2">
        <h3 className="text-[0.9375rem] font-bold">Recent visits</h3>
        {dealer.visits.length === 0 ? (
          <p className="text-[0.8125rem] text-muted">No visits yet.</p>
        ) : (
          <ol className="flex flex-col gap-1">
            {dealer.visits.map((visit) => (
              <li key={visit.id}>
                <button
                  type="button"
                  onClick={() => setOpenVisit(visit.id)}
                  className={cn('flex w-full cursor-pointer items-start gap-3 rounded-xl px-3 py-2.5 text-left hover:bg-page', focusRing)}
                >
                  <span className="flex w-24 flex-none flex-col">
                    <span className="text-[0.8125rem] font-semibold">{dayLabel(visit.plannedDate, dealer.today)}</span>
                    <span className="text-[0.75rem] text-muted">{visit.assignedTo?.name}</span>
                  </span>
                  <span className="min-w-0 flex-1 text-[0.8125rem] text-ink-2">
                    {visit.feedback?.said || visit.feedback?.needs || (visit.far ? 'Checked in far from the shop' : '')}
                  </span>
                  <VisitStatusPill status={visit.status} />
                </button>
              </li>
            ))}
          </ol>
        )}
      </section>

      {editing && <DealerDialog open dealer={dealer} onClose={() => setEditing(false)} />}
      {scheduling && <ScheduleVisitDialog open onClose={() => setScheduling(false)} initial={{ dealerId: dealer.id, assignedTo: dealer.assignedTo[0]?.id }} />}
      <VisitDrawer visitId={openVisit} onClose={() => setOpenVisit(null)} />
    </div>
  )
}
