import { ChevronRightIcon, ClockIcon, RefreshIcon, SearchIcon, UserPlusIcon } from '../../components/icons'
import { HotelBadge } from '../../components/HotelBadge'
import { Avatar } from '../../components/ui/Avatar'
import { Button } from '../../components/ui/Button'
import { Checkbox } from '../../components/ui/Checkbox'
import { EmptyState } from '../../components/ui/EmptyState'
import { Pill } from '../../components/ui/Pill'
import { Skeleton } from '../../components/ui/Skeleton'
import { cn } from '../../lib/cn'
import { formatDate, formatDateTime, formatRelativeTime, formatTime } from '../../lib/format'
import { focusRing } from '../../lib/styles'
import { PhoneReveal } from './PhoneReveal'
import { formatAgo, formatDuration, minutesSince, toneFor, waitingLevel } from './leadFormat'

const COLUMNS = ['#', 'Lead', 'Source', 'Brand · interest', 'City', 'Status', 'Owner', 'Received', 'Date & time']

// Written out in full so Tailwind can find them. In rem, so they follow the UI's base size.
// Sized so the whole table fits a 1366px laptop screen next to the sidebar; narrower screens scroll.
const GRID_WITH_SELECT =
  'grid grid-cols-[1.375rem_2.25rem_minmax(11.875rem,1.9fr)_minmax(7rem,1.1fr)_minmax(8.75rem,1.4fr)_minmax(5.25rem,0.8fr)_minmax(5.5rem,0.7fr)_minmax(8.25rem,1.2fr)_minmax(6.25rem,0.9fr)_minmax(6.75rem,0.9fr)] items-center gap-3 px-4'
const GRID_PLAIN =
  'grid grid-cols-[2.25rem_minmax(11.875rem,1.9fr)_minmax(7rem,1.1fr)_minmax(8.75rem,1.4fr)_minmax(5.25rem,0.8fr)_minmax(5.5rem,0.7fr)_minmax(8.25rem,1.2fr)_minmax(6.25rem,0.9fr)_minmax(6.75rem,0.9fr)] items-center gap-3 px-4'

const WAITING_STYLES = {
  warn: { dot: 'bg-sun-ink', text: 'text-sun-ink' },
  alert: { dot: 'bg-rose-ink', text: 'text-rose-ink' },
}

function OwnerCell({ lead, canAssign, onAssign }) {
  if (lead.assignedTo) {
    return (
      <div className="flex min-w-0 items-center gap-2">
        <Avatar name={lead.assignedTo.name} userId={lead.assignedTo.id} tone={toneFor(lead.assignedTo.id)} size="sm" className="size-7 text-[0.65625rem]" />
        <div className="flex min-w-0 flex-col">
          <span className="truncate font-medium text-ink-2">{lead.assignedTo.name}</span>
          {lead.team && <span className="truncate text-[0.71875rem] text-muted">{lead.team.name}</span>}
        </div>
      </div>
    )
  }

  const assignButton = canAssign && (
    <Button
      variant="soft"
      size="sm"
      onClick={(event) => {
        event.stopPropagation()
        onAssign(lead)
      }}
      aria-label={`Assign ${lead.name}`}
      className="h-8 gap-1.5 rounded-lg px-3 text-[0.78125rem]"
    >
      <UserPlusIcon size={15} />
      Assign
    </Button>
  )

  // In a team's queue: show the team, with a compact Assign link underneath.
  if (lead.team) {
    return (
      <div className="flex min-w-0 flex-col items-start gap-0.5">
        <span className="max-w-full truncate font-medium text-ink-2" title={`${lead.team.name} queue`}>
          {lead.team.name}
        </span>
        {canAssign ? (
          <button
            type="button"
            onClick={(event) => {
              event.stopPropagation()
              onAssign(lead)
            }}
            aria-label={`Assign ${lead.name}`}
            className={cn(
              'inline-flex cursor-pointer items-center gap-1 rounded text-[0.75rem] font-semibold text-accent-ink hover:text-accent-hover',
              focusRing,
            )}
          >
            <UserPlusIcon size={13} />
            Assign
          </button>
        ) : (
          <span className="text-[0.71875rem] text-muted">Team queue</span>
        )}
      </div>
    )
  }
  return assignButton || <span className="text-muted">Unassigned</span>
}

function ReceivedCell({ lead, thresholds, now }) {
  const level = waitingLevel(lead, thresholds, now)
  return (
    <div className="flex flex-col gap-0.5" title={formatDateTime(lead.receivedAt)}>
      <span className="whitespace-nowrap text-ink-2">{formatAgo(lead.receivedAt, now)}</span>
      {level && (
        <span
          className={cn('flex items-center gap-1.5 text-[0.71875rem] font-semibold whitespace-nowrap', WAITING_STYLES[level].text)}
        >
          <span className="relative flex size-1.5">
            <span
              className={cn(
                'absolute inset-0 rounded-full motion-safe:animate-ping-soft',
                WAITING_STYLES[level].dot,
              )}
            />
            <span className={cn('relative size-1.5 rounded-full', WAITING_STYLES[level].dot)} />
          </span>
          Waiting {formatDuration(minutesSince(lead.receivedAt, now))}
        </span>
      )}
    </div>
  )
}

function LeadRow({
  lead,
  serial,
  grid,
  lookups,
  now,
  selectable,
  selected,
  onToggle,
  onOpen,
  canAssign,
  onAssign,
  fresh,
  active,
  markHistory,
}) {
  const source = lookups.source(lead.source)
  const status = lookups.status(lead.status)
  const campaignLine = lead.campaign?.name ?? lead.campaign?.formName

  return (
    <div
      role="row"
      onClick={() => onOpen(lead)}
      aria-selected={selectable ? selected : undefined}
      className={cn(
        grid,
        'group cursor-pointer rounded-xl border-b border-line-soft py-2.5 text-[0.84375rem] transition-colors duration-150',
        selected ? 'bg-accent-tint/70 hover:bg-accent-tint' : 'hover:bg-page/80',
        active && 'bg-lavender/60 ring-1 ring-focus/40',
        fresh && 'motion-safe:animate-flash',
      )}
    >
      {selectable && (
        <div role="cell" onClick={(event) => event.stopPropagation()} className="flex items-center">
          <Checkbox checked={selected} onChange={() => onToggle(lead.id)} aria-label={`Select ${lead.name}`} />
        </div>
      )}

      <div role="cell" className="text-[0.78125rem] font-semibold text-muted tabular-nums">
        {serial}
      </div>
      <div role="cell" className="flex min-w-0 items-center gap-2.5">
        <Avatar name={lead.name} tone={toneFor(lead.id)} />
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="flex min-w-0 items-center gap-1.5">
            {/* The name is the keyboard-accessible way to open the row */}
            <button
              type="button"
              className={cn('min-w-0 cursor-pointer truncate text-left font-semibold text-ink', focusRing)}
            >
              {lead.name}
            </button>
            {lead.enquiryCount > 1 && (
              <span
                title={`Enquired ${lead.enquiryCount} times`}
                className="inline-flex flex-none items-center gap-0.5 rounded-full bg-sky px-1.5 py-0.5 text-[0.65625rem] font-bold text-sky-ink"
              >
                <RefreshIcon size={11} strokeWidth={2.4} />
                {lead.enquiryCount}
              </span>
            )}
            {lead.duplicateOf && (
              <span
                title="Same email as another open lead, but another phone number. Open it to merge the two."
                className="inline-flex flex-none items-center rounded-full bg-sun px-1.5 py-0.5 text-[0.65625rem] font-bold text-sun-ink"
              >
                Duplicate?
              </span>
            )}
            {markHistory && lead.isHistory && (
              <span
                title="An older lead from before the CRM went live"
                className="inline-flex flex-none items-center gap-0.5 rounded-full bg-page px-1.5 py-0.5 text-[0.65625rem] font-bold text-muted"
              >
                <ClockIcon size={11} strokeWidth={2.4} />
                History
              </span>
            )}
          </span>
          <PhoneReveal lead={lead} variant="inline" />
        </div>
      </div>

      <div role="cell" className="flex min-w-0 flex-col items-start gap-1">
        {lead.ivrHandover === 'picked_up' ? (
          <Pill tone="rose" title="A missed IVR call picked up from the team’s Missed IVR list">
            Missed IVR
          </Pill>
        ) : (
          <Pill tone={source.tone}>{source.label}</Pill>
        )}
        {campaignLine && (
          <span className="max-w-full truncate text-[0.71875rem] text-muted" title={campaignLine}>
            {campaignLine}
          </span>
        )}
      </div>
      <div role="cell" className="flex min-w-0 flex-col gap-0.5">
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="truncate font-medium text-ink-2">{lookups.brand(lead.brand)}</span>
          <HotelBadge lead={lead} compact />
        </span>
        <span className="truncate text-[0.75rem] text-muted" title={lead.interest || undefined}>
          {lead.interest || 'No details yet'}
        </span>
      </div>
      <div role="cell" className="truncate text-ink-2">
        {lead.city || <span className="text-muted">—</span>}
      </div>
      <div role="cell" className="flex min-w-0 flex-col items-start gap-1">
        <Pill tone={status.tone}>{status.label}</Pill>
        {lead.isOpen && lead.nextFollowUpAt ? (
          <span
            className={cn(
              'truncate text-[0.71875rem]',
              new Date(lead.nextFollowUpAt) <= now ? 'font-semibold text-rose-ink' : 'text-muted',
            )}
            title={`Call back ${formatDateTime(lead.nextFollowUpAt)}`}
          >
            Call back {formatRelativeTime(lead.nextFollowUpAt)}
          </span>
        ) : (
          lead.callAttempts > 0 && (
            <span className="text-[0.71875rem] text-muted">
              {lead.callAttempts} {lead.callAttempts === 1 ? 'call' : 'calls'}
            </span>
          )
        )}
      </div>
      <div role="cell" className="min-w-0">
        <OwnerCell lead={lead} canAssign={canAssign} onAssign={onAssign} />
      </div>
      <div role="cell">
        <ReceivedCell lead={lead} thresholds={lookups.config?.waitingThresholdsMinutes} now={now} />
      </div>
      <div role="cell" className="flex items-center justify-between gap-2">
        {/* When the person enquired (for History leads, their original date) */}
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

function TableSkeleton({ grid, selectable }) {
  return Array.from({ length: 8 }, (_, index) => (
    <div key={index} className={cn(grid, 'border-b border-line-soft py-3.5')} style={{ opacity: 1 - index * 0.09 }}>
      {selectable && <Skeleton className="size-4.5 rounded" />}
      <Skeleton className="h-3.5 w-5" />
      <div className="flex items-center gap-2.5">
        <Skeleton className="size-9 rounded-full" />
        <div className="flex flex-col gap-1.5">
          <Skeleton className="h-3.5 w-32" />
          <Skeleton className="h-3 w-24" />
        </div>
      </div>
      <Skeleton className="h-6 w-16 rounded-full" />
      <div className="flex flex-col gap-1.5">
        <Skeleton className="h-3.5 w-20" />
        <Skeleton className="h-3 w-28" />
      </div>
      <Skeleton className="h-3.5 w-16" />
      <Skeleton className="h-6 w-14 rounded-full" />
      <Skeleton className="h-3.5 w-24" />
      <Skeleton className="h-3.5 w-16" />
      <div className="flex flex-col gap-1.5">
        <Skeleton className="h-3.5 w-20" />
        <Skeleton className="h-3 w-10" />
      </div>
    </div>
  ))
}

/**
 * The leads table. Rows open the lead's details; the checkbox column appears only when the user
 * has bulk actions (assign or export). Scrolls sideways on narrow screens. On desktop it fills
 * the space left in the card and scrolls on its own, with the column headers pinned.
 */
export function LeadsTable({
  leads,
  isPending,
  updating,
  lookups,
  now,
  selectable,
  selectedIds,
  onToggle,
  onToggleAll,
  onOpen,
  canAssign,
  onAssign,
  freshSince,
  activeId,
  hasFilters,
  onClearFilters,
  emptyHint,
  markHistory,
  // Number of the first row on this page (1 on page 1, 26 on page 2 with 25 per page…).
  firstSerial = 1,
}) {
  const grid = selectable ? GRID_WITH_SELECT : GRID_PLAIN
  const pageIds = leads.map((lead) => lead.id)
  const selectedOnPage = pageIds.filter((id) => selectedIds.has(id)).length
  const allSelected = pageIds.length > 0 && selectedOnPage === pageIds.length

  return (
    // min-h-48: on a very short window the table keeps some height and the page scrolls instead.
    <div className="overflow-auto px-2 scrollbar-thin lg:min-h-48 lg:flex-1">
      <div
        id="leads-table"
        role="table"
        aria-label="Leads"
        aria-busy={isPending || updating}
        className={cn('min-w-286 transition-opacity duration-200', updating && 'opacity-60')}
      >
        <div
          role="row"
          className={cn(
            grid,
            'sticky top-0 z-10 rounded-xl bg-page py-2.75 text-[0.71875rem] font-bold tracking-[0.08em] text-muted uppercase',
          )}
        >
          {selectable && (
            <span role="columnheader" className="flex items-center">
              <Checkbox
                checked={allSelected}
                indeterminate={selectedOnPage > 0 && !allSelected}
                onChange={() => onToggleAll(pageIds, !allSelected)}
                aria-label={allSelected ? 'Unselect all on this page' : 'Select all on this page'}
                disabled={pageIds.length === 0}
              />
            </span>
          )}
          {COLUMNS.map((column) => (
            <span key={column} role="columnheader">
              {column}
            </span>
          ))}
        </div>

        {isPending ? (
          <TableSkeleton grid={grid} selectable={selectable} />
        ) : leads.length === 0 ? (
          <EmptyState
            icon={SearchIcon}
            title={hasFilters ? 'No leads match these filters' : 'No leads here yet'}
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
            <LeadRow
              key={lead.id}
              lead={lead}
              serial={firstSerial + index}
              grid={grid}
              lookups={lookups}
              now={now}
              selectable={selectable}
              selected={selectedIds.has(lead.id)}
              onToggle={onToggle}
              onOpen={onOpen}
              canAssign={canAssign}
              onAssign={onAssign}
              fresh={freshSince && new Date(lead.createdAt) > freshSince}
              active={lead.id === activeId}
              markHistory={markHistory}
            />
          ))
        )}
      </div>
    </div>
  )
}
