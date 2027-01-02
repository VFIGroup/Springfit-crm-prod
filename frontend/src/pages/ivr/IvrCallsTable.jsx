import { useEffect } from 'react'
import { ChevronRightIcon, PhoneIcon, SearchIcon } from '../../components/icons'
import { Avatar } from '../../components/ui/Avatar'
import { Button } from '../../components/ui/Button'
import { EmptyState } from '../../components/ui/EmptyState'
import { Pill } from '../../components/ui/Pill'
import { Skeleton } from '../../components/ui/Skeleton'
import { cn } from '../../lib/cn'
import { formatDate, formatDateTime, formatTime } from '../../lib/format'
import { focusRing } from '../../lib/styles'
import { brandColor } from '../distribution/distributionFormat'
import { PhoneReveal } from '../leads/PhoneReveal'
import { formatAgo, formatDuration, minutesSince, toneFor } from '../leads/leadFormat'
import { lastCallInfo } from './ivrFormat'
import { stopRecording } from './recordingStore'
import { RecordingButton } from './RecordingPlayer'

const COLUMNS = ['#', 'Caller', 'Last call', 'Brand', 'Department', 'Status', 'Handled by', 'First call']
const GRID =
  'grid grid-cols-[2.25rem_minmax(12rem,1.8fr)_minmax(12.5rem,1.4fr)_minmax(7.5rem,1fr)_minmax(6rem,0.9fr)_minmax(7.5rem,1fr)_minmax(9.5rem,1.3fr)_minmax(6.75rem,0.9fr)] items-center gap-3 px-4'

/** Waiting for a call back: how long since their missed call. */
function needsCallBack(lead) {
  const last = lead.lastIvrCall
  if (!lead.isOpen || !last || (last.status === 'answered' && !last.byAi)) return false
  return !lead.lastCallAt || new Date(lead.lastCallAt) < new Date(last.at)
}

function LastCallCell({ lead, now }) {
  const last = lead.lastIvrCall
  if (!last) return <span className="text-muted">—</span>
  const info = lastCallInfo(last)
  const waiting = needsCallBack(lead)
  return (
    <div className="flex min-w-0 flex-col items-start gap-1">
      <span className="inline-flex items-center gap-1.5">
        <Pill tone={info.tone}>{info.label}</Pill>
        <span className="text-[0.75rem] whitespace-nowrap text-muted" title={formatDateTime(last.at)}>
          {formatAgo(last.at, now)}
        </span>
        {last.recordingCallId && <RecordingButton leadId={lead.id} callId={last.recordingCallId} />}
      </span>
      {waiting && (
        <span className="flex items-center gap-1.5 text-[0.71875rem] font-semibold whitespace-nowrap text-rose-ink">
          <span className="relative flex size-1.5">
            <span className="absolute inset-0 rounded-full bg-rose-ink motion-safe:animate-ping-soft" />
            <span className="relative size-1.5 rounded-full bg-rose-ink" />
          </span>
          Call back · waiting {formatDuration(minutesSince(last.at, now))}
        </span>
      )}
    </div>
  )
}

function OwnerCell({ lead, onTake, taking }) {
  if (lead.assignedTo) {
    return (
      <div className="flex min-w-0 items-center gap-2">
        <Avatar name={lead.assignedTo.name} userId={lead.assignedTo.id} tone={toneFor(lead.assignedTo.id)} size="sm" className="size-7 text-[0.65625rem]" />
        <div className="flex min-w-0 flex-col">
          <span className="truncate font-medium text-ink-2">{lead.assignedTo.name}</span>
          <span className="truncate text-[0.71875rem] text-muted">{lead.team?.name ?? 'No team'}</span>
        </div>
      </div>
    )
  }
  if (lead.desk === 'ivr' && lead.isOpen && onTake) {
    return (
      <Button
        variant="soft"
        size="sm"
        loading={taking}
        onClick={(event) => {
          event.stopPropagation()
          onTake(lead)
        }}
        aria-label={`Take the call from ${lead.name}`}
        className="h-8 gap-1.5 rounded-lg px-3 text-[0.78125rem]"
      >
        <PhoneIcon size={14} />
        Take
      </Button>
    )
  }
  return <span className="text-muted">{lead.desk === 'ivr' ? 'Waiting' : 'Sales queue'}</span>
}

function CallRow({ lead, serial, lookups, now, onOpen, onTake, taking, fresh, active }) {
  const status = lookups.status(lead.status)
  return (
    <div
      role="row"
      onClick={() => onOpen(lead)}
      className={cn(
        GRID,
        'group cursor-pointer rounded-xl border-b border-line-soft py-2.5 text-[0.84375rem] transition-colors duration-150 hover:bg-page/80',
        active && 'bg-lavender/60 ring-1 ring-focus/40',
        fresh && 'motion-safe:animate-flash',
      )}
    >
      <div role="cell" className="text-[0.78125rem] font-semibold text-muted tabular-nums">
        {serial}
      </div>
      <div role="cell" className="flex min-w-0 items-center gap-2.5">
        <Avatar name={lead.name} tone={toneFor(lead.id)} />
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="flex min-w-0 items-center gap-1.5">
            <button type="button" className={cn('min-w-0 cursor-pointer truncate text-left font-semibold text-ink', focusRing)}>
              {lead.name}
            </button>
            {lead.ivrCallCount > 1 && (
              <span
                title={`${lead.ivrCallCount} calls`}
                className="inline-flex flex-none items-center gap-0.5 rounded-full bg-sky px-1.5 py-0.5 text-[0.65625rem] font-bold text-sky-ink"
              >
                <PhoneIcon size={10} strokeWidth={2.4} />
                {lead.ivrCallCount}
              </span>
            )}
          </span>
          <PhoneReveal lead={lead} variant="inline" />
        </div>
      </div>
      <div role="cell" className="min-w-0">
        <LastCallCell lead={lead} now={now} />
      </div>
      <div role="cell" className="flex min-w-0 items-center gap-2">
        <span className="size-2 flex-none rounded-full" style={{ background: brandColor(lead.brand) }} aria-hidden="true" />
        <span className="truncate font-medium text-ink-2">{lookups.brand(lead.brand)}</span>
      </div>
      <div role="cell" className="truncate text-ink-2">
        {lead.campaign?.name || <span className="text-muted">—</span>}
      </div>
      <div role="cell" className="flex min-w-0 flex-col items-start gap-1">
        <Pill tone={status.tone}>{status.label}</Pill>
        {lead.handedOverAt ? (
          <span className="truncate text-[0.71875rem] text-muted">Handed over {formatAgo(lead.handedOverAt, now)}</span>
        ) : (
          lead.callAttempts > 0 && (
            <span className="text-[0.71875rem] text-muted">
              Called back {lead.callAttempts === 1 ? 'once' : `${lead.callAttempts} times`}
            </span>
          )
        )}
      </div>
      <div role="cell" className="min-w-0">
        <OwnerCell lead={lead} onTake={onTake} taking={taking === lead.id} />
      </div>
      <div role="cell" className="flex items-center justify-between gap-2">
        <div className="flex flex-col gap-0.5 whitespace-nowrap">
          <span className="text-ink-2">{formatDate(lead.receivedAt)}</span>
          <span className="text-[0.75rem] text-muted tabular-nums">{formatTime(lead.receivedAt)}</span>
        </div>
        <ChevronRightIcon
          size={16}
          className="flex-none text-muted opacity-0 transition-all group-hover:translate-x-0.5 group-hover:text-accent-ink group-hover:opacity-100"
        />
      </div>
    </div>
  )
}

function TableSkeleton() {
  return Array.from({ length: 7 }, (_, index) => (
    <div key={index} className={cn(GRID, 'border-b border-line-soft py-3.5')} style={{ opacity: 1 - index * 0.1 }}>
      <Skeleton className="h-3.5 w-5" />
      <div className="flex items-center gap-2.5">
        <Skeleton className="size-9 rounded-full" />
        <div className="flex flex-col gap-1.5">
          <Skeleton className="h-3.5 w-28" />
          <Skeleton className="h-3 w-20" />
        </div>
      </div>
      <Skeleton className="h-6 w-24 rounded-full" />
      <Skeleton className="h-3.5 w-20" />
      <Skeleton className="h-3.5 w-14" />
      <Skeleton className="h-6 w-16 rounded-full" />
      <Skeleton className="h-3.5 w-24" />
      <Skeleton className="h-3.5 w-16" />
    </div>
  ))
}

/** The desk's call list. Rows open the call; waiting calls can be taken from the row. */
export function IvrCallsTable({
  leads,
  isPending,
  updating,
  lookups,
  now,
  onOpen,
  onTake,
  taking,
  freshIds,
  activeId,
  hasFilters,
  onClearFilters,
  emptyHint,
  firstSerial = 1,
}) {
  useEffect(() => () => stopRecording(), []) // leaving the desk stops any recording
  return (
    <div className="overflow-auto px-2 scrollbar-thin lg:min-h-48 lg:flex-1">
      <div
        role="table"
        aria-label="IVR calls"
        aria-busy={isPending || updating}
        className={cn('min-w-266 transition-opacity duration-200', updating && 'opacity-60')}
      >
        <div
          role="row"
          className={cn(
            GRID,
            'sticky top-0 z-10 rounded-xl bg-page py-2.75 text-[0.71875rem] font-bold tracking-[0.08em] text-muted uppercase',
          )}
        >
          {COLUMNS.map((column) => (
            <span key={column} role="columnheader">
              {column}
            </span>
          ))}
        </div>
        {isPending ? (
          <TableSkeleton />
        ) : leads.length === 0 ? (
          <EmptyState
            icon={SearchIcon}
            title={hasFilters ? 'No calls match these filters' : 'Nothing here'}
            description={hasFilters ? 'Try a different search or clear the filters.' : emptyHint}
            action={
              hasFilters && (
                <Button variant="secondary" onClick={onClearFilters}>
                  Clear filters
                </Button>
              )
            }
          />
        ) : (
          leads.map((lead, index) => (
            <CallRow
              key={lead.id}
              lead={lead}
              serial={firstSerial + index}
              lookups={lookups}
              now={now}
              onOpen={onOpen}
              onTake={onTake}
              taking={taking}
              fresh={freshIds?.has(lead.id)}
              active={lead.id === activeId}
            />
          ))
        )}
      </div>
    </div>
  )
}
