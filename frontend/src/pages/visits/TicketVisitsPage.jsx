import { Link } from 'react-router'
import { useTicketVisits } from '../../api/visits'
import { AlertIcon, ChevronRightIcon, TicketIcon } from '../../components/icons'
import { EmptyState } from '../../components/ui/EmptyState'
import { Pill } from '../../components/ui/Pill'
import { Skeleton } from '../../components/ui/Skeleton'
import { cn } from '../../lib/cn'
import { focusRing } from '../../lib/styles'
import { outcomeInfo, TICKET_VISIT_STATUS } from './ticketVisitFormat'
import { dayLabel } from './visitFormat'

const panel = 'rounded-2xl border border-line bg-surface shadow-card'

/** The field executive's ticket visits: customers to see for the service team. */
export function TicketVisitsPage() {
  const list = useTicketVisits()
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-4">
      <title>VFI CRM · Ticket visits</title>
      <div className="flex flex-col gap-1 px-1">
        <h1 className="text-2xl font-bold tracking-tight">Ticket visits</h1>
        <p className="text-[0.875rem] text-muted">Customers the service team asked you to visit, to check a problem with their product.</p>
      </div>
      <TicketVisitSections list={list} />
    </div>
  )
}

/** Today, Upcoming and Done, for this page and the Ticket visits tab of My day. */
export function TicketVisitSections({ list, showDone = true }) {
  if (list.isError) {
    return (
      <div className={panel}>
        <EmptyState icon={AlertIcon} tone="rose" title="Can’t load your ticket visits" description={list.error.message} />
      </div>
    )
  }
  if (!list.data) return <Skeleton className="h-48 rounded-2xl" />
  const { today, upcoming, done } = list.data
  if (today.length + upcoming.length + (showDone ? done.length : 0) === 0) {
    return (
      <div className={panel}>
        <EmptyState icon={TicketIcon} title="No ticket visits" description="When the service team sends you to a customer, the visit shows up here and you get a notification." />
      </div>
    )
  }
  return (
    <div className="flex flex-col gap-4">
      <Section title="Today" visits={today} empty="Nothing for today." />
      {upcoming.length > 0 && <Section title="Coming up" visits={upcoming} />}
      {showDone && done.length > 0 && <Section title="Done and past" visits={done} />}
    </div>
  )
}

function Section({ title, visits, empty }) {
  return (
    <section className={cn(panel, 'flex flex-col p-2')}>
      <h2 className="px-3 pt-2.5 pb-2 text-[1.0625rem] font-bold">{title}</h2>
      {visits.length === 0 ? (
        <p className="px-3 pb-3 text-[0.84375rem] text-muted">{empty}</p>
      ) : (
        <ul className="flex flex-col">
          {visits.map((visit) => (
            <li key={visit.id}>
              <TicketVisitRow visit={visit} />
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

export function TicketVisitRow({ visit }) {
  const status = TICKET_VISIT_STATUS[visit.status] ?? { label: visit.status, tone: 'neutral' }
  return (
    <Link
      to={`/field/tickets/${visit.id}`}
      className={cn('flex items-center gap-3 rounded-xl px-3 py-3 hover:bg-page', focusRing)}
    >
      <span className="flex size-10 flex-none items-center justify-center rounded-xl bg-lavender text-lavender-ink">
        <TicketIcon size={19} />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate font-semibold">{visit.customer?.name ?? 'Customer'}</span>
        <span className="truncate text-[0.8125rem] text-muted">
          {[visit.ticket?.number, visit.customer?.city, dayLabel(visit.plannedDate)].filter(Boolean).join(' · ')}
        </span>
      </span>
      <span className="flex flex-none flex-col items-end gap-1">
        <Pill size="sm" tone={status.tone}>{status.label}</Pill>
        {visit.outcome && <span className="text-[0.75rem] text-muted">{outcomeInfo(visit.outcome).label}</span>}
      </span>
      <ChevronRightIcon size={18} className="flex-none text-muted" />
    </Link>
  )
}
