import { ClockIcon, FlagIcon, PauseIcon } from '../../components/icons'
import { Pill } from '../../components/ui/Pill'
import { cn } from '../../lib/cn'
import { HOUR, spanLabel, useServiceLookups } from './serviceFormat'

export function TicketStatusPill({ ticket, size = 'sm' }) {
  const { ticketStatus, waitingOn } = useServiceLookups()
  const info = ticketStatus(ticket.status)
  const label = ticket.status === 'waiting' && ticket.waitingOn ? `Waiting · ${waitingOn(ticket.waitingOn)}` : info.label
  return <Pill tone={info.tone} size={size}>{label}</Pill>
}

export function PriorityPill({ priority, size = 'sm' }) {
  const { ticketPriority } = useServiceLookups()
  if (!priority || priority === 'normal') return null
  const info = ticketPriority(priority)
  return <Pill tone={info.tone} size={size}>{info.label}</Pill>
}

/**
 * How long is left to resolve the ticket: plain while there's time, amber in the last quarter
 * (or 4 hours), red once overdue, grey while waiting. Closed tickets say whether it was in time.
 */
export function SlaChip({ ticket, now, className }) {
  const { sla } = ticket
  const base = 'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[0.75rem] font-semibold whitespace-nowrap tabular-nums'
  if (!ticket.isOpen) {
    if (sla.met === null) return null
    return (
      <span className={cn(base, sla.met ? 'bg-mint text-mint-ink' : 'bg-rose text-rose-ink', className)}>
        {sla.met ? 'In time' : 'Late'}
      </span>
    )
  }
  if (sla.paused) {
    return (
      <span className={cn(base, 'bg-neutral text-neutral-ink', className)}>
        <PauseIcon size={13} /> On hold
      </span>
    )
  }
  const due = new Date(sla.dueAt).getTime()
  const left = due - now
  const total = due - new Date(sla.startedAt ?? ticket.createdAt).getTime()
  if (left <= 0) {
    return (
      <span className={cn(base, 'bg-rose text-rose-ink', className)}>
        <FlagIcon size={13} /> {spanLabel(left)} overdue
      </span>
    )
  }
  const tight = left <= total / 4 || left < 4 * HOUR
  return (
    <span className={cn(base, tight ? 'bg-sun text-sun-ink' : 'bg-page text-ink-2', className)}>
      <ClockIcon size={13} /> {spanLabel(left)} left
    </span>
  )
}
