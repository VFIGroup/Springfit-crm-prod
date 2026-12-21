import { CalendarIcon, PhoneIcon, RefreshIcon } from '../../components/icons'
import { splitList } from './MultiFilter'
import { HotelBadge } from '../../components/HotelBadge'
import { Avatar } from '../../components/ui/Avatar'
import { Button } from '../../components/ui/Button'
import { EmptyState } from '../../components/ui/EmptyState'
import { Pill } from '../../components/ui/Pill'
import { Skeleton } from '../../components/ui/Skeleton'
import { cn } from '../../lib/cn'
import { formatRelativeTime, formatTime } from '../../lib/format'
import { focusRing } from '../../lib/styles'
import { PhoneReveal } from './PhoneReveal'
import { toneFor } from './leadFormat'

const DAY_MS = 24 * 60 * 60 * 1000

/** When a future lead is due, relative to now. */
const BUCKETS = [
  { key: 'overdue', label: 'Overdue', hint: 'Callback date has passed: call these first', tone: 'rose', tile: 'bg-rose text-rose-ink' },
  { key: 'next7', label: 'Next 7 days', hint: 'Due this week', tone: 'peach', tile: 'bg-peach text-peach-ink' },
  { key: 'next30', label: '8 to 30 days', hint: 'Due this month', tone: 'lavender', tile: 'bg-lavender text-lavender-ink' },
  { key: 'later', label: 'Later', hint: 'More than 30 days away', tone: 'sky', tile: 'bg-sky text-sky-ink' },
]

function bucketFor(lead, now) {
  if (!lead.nextFollowUpAt) return 'later'
  const diff = new Date(lead.nextFollowUpAt).getTime() - now
  if (diff < 0) return 'overdue'
  if (diff < 7 * DAY_MS) return 'next7'
  if (diff < 30 * DAY_MS) return 'next30'
  return 'later'
}

function StatTile({ label, value, hint, className, valueClass }) {
  return (
    <div className={cn('flex min-w-0 flex-col gap-1 rounded-control border border-line px-4 py-3', className)} title={hint}>
      <span className="truncate text-[0.75rem] font-semibold text-muted">{label}</span>
      <span className={cn('text-[1.5rem] leading-none font-bold tabular-nums text-ink', valueClass)}>{value ?? '–'}</span>
    </div>
  )
}

function FutureSummary({ summary, lookups, brandFilter, onBrand }) {
  // Brand chips tick on and off, like the Brand filter (several can be picked).
  const picked = splitList(brandFilter)
  const toggleBrand = (brand) =>
    onBrand((picked.includes(brand) ? picked.filter((item) => item !== brand) : [...picked, brand]).join(','))
  return (
    <div className="flex flex-col gap-3 px-5">
      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-5">
        <StatTile label="Future leads" value={summary?.total} hint="Everyone buying later, in your view" />
        {BUCKETS.map((bucket) => (
          <StatTile
            key={bucket.key}
            label={bucket.label}
            value={summary?.[bucket.key]}
            hint={bucket.hint}
            valueClass={bucket.key === 'overdue' && summary?.overdue > 0 ? 'text-rose-ink' : undefined}
          />
        ))}
      </div>
      {summary?.byBrand?.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="mr-1 text-[0.75rem] font-semibold text-muted">By brand</span>
          {summary.byBrand.map((item) => (
            <button
              key={item.brand}
              type="button"
              onClick={() => toggleBrand(item.brand)}
              className={cn(
                'cursor-pointer rounded-full border px-3 py-1 text-[0.78125rem] font-semibold transition-colors',
                focusRing,
                picked.includes(item.brand)
                  ? 'border-focus bg-accent-tint text-accent-ink'
                  : 'border-line text-ink-2 hover:border-field-line hover:text-ink',
              )}
            >
              {lookups.brand(item.brand)} <span className="ml-1 tabular-nums opacity-70">{item.count}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

function DateTile({ date, className }) {
  const value = date ? new Date(date) : null
  return (
    <div className={cn('flex w-14 flex-none flex-col items-center justify-center rounded-xl py-1.5', className)}>
      {value ? (
        <>
          <span className="text-[0.65625rem] font-bold uppercase">{value.toLocaleDateString('en-GB', { weekday: 'short' })}</span>
          <span className="text-[1.25rem] leading-tight font-bold tabular-nums">{value.getDate()}</span>
          <span className="text-[0.65625rem] font-bold uppercase">{value.toLocaleDateString('en-GB', { month: 'short' })}</span>
        </>
      ) : (
        <CalendarIcon size={18} />
      )}
    </div>
  )
}

function FutureRow({ lead, serial, bucket, lookups, onOpen, active }) {
  const outcomes = Object.fromEntries((lookups.config?.callOutcomes ?? []).map((item) => [item.key, item.label]))
  return (
    <li>
      <div
        role="button"
        tabIndex={0}
        onClick={() => onOpen(lead)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') onOpen(lead)
        }}
        className={cn(
          'grid cursor-pointer grid-cols-[2rem_3.5rem_minmax(0,1fr)] items-center gap-3 rounded-xl px-3 py-2.5 transition-colors hover:bg-page/80 md:grid-cols-[2rem_3.5rem_minmax(12rem,1.6fr)_minmax(9rem,1.2fr)_minmax(9rem,1fr)_minmax(9rem,1fr)]',
          focusRing,
          active && 'bg-lavender/60 ring-1 ring-focus/40',
        )}
      >
        <span className="text-[0.78125rem] font-semibold text-muted tabular-nums">{serial}</span>
        <DateTile date={lead.nextFollowUpAt} className={bucket.tile} />

        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="flex min-w-0 items-center gap-1.5">
            <span className="truncate font-semibold text-ink">{lead.name}</span>
            {lead.enquiryCount > 1 && (
              <span
                title={`Enquired ${lead.enquiryCount} times`}
                className="inline-flex flex-none items-center gap-0.5 rounded-full bg-sky px-1.5 py-0.5 text-[0.65625rem] font-bold text-sky-ink"
              >
                <RefreshIcon size={11} strokeWidth={2.4} />
                {lead.enquiryCount}
              </span>
            )}
          </span>
          <div onClick={(event) => event.stopPropagation()}>
            <PhoneReveal lead={lead} variant="inline" />
          </div>
        </div>

        <div className="hidden min-w-0 flex-col gap-0.5 md:flex">
          <span className="flex min-w-0 items-center gap-1.5">
            <span className="truncate font-medium text-ink-2">{lookups.brand(lead.brand)}</span>
            <HotelBadge lead={lead} compact />
          </span>
          <span className="truncate text-[0.75rem] text-muted" title={lead.interest || undefined}>
            {lead.interest || lead.campaign?.name || lookups.source(lead.source).label}
          </span>
        </div>

        <div className="hidden min-w-0 flex-col items-start gap-1 md:flex">
          <Pill tone={bucket.tone}>
            {lead.nextFollowUpAt ? `Call ${formatRelativeTime(lead.nextFollowUpAt)}` : 'No date'}
          </Pill>
          <span className="flex items-center gap-1 text-[0.71875rem] text-muted">
            {lead.nextFollowUpAt && <span>at {formatTime(lead.nextFollowUpAt)}</span>}
            {lead.callAttempts > 0 && (
              <span className="inline-flex items-center gap-1">
                · <PhoneIcon size={11} /> {lead.callAttempts}
                {lead.lastCallOutcome && ` · ${outcomes[lead.lastCallOutcome] ?? lead.lastCallOutcome}`}
              </span>
            )}
          </span>
        </div>

        <div className="hidden min-w-0 items-center gap-2 md:flex">
          {lead.assignedTo ? (
            <>
              <Avatar name={lead.assignedTo.name} userId={lead.assignedTo.id} tone={toneFor(lead.assignedTo.id)} size="sm" className="size-7 text-[0.65625rem]" />
              <span className="truncate text-[0.8125rem] font-medium text-ink-2">{lead.assignedTo.name}</span>
            </>
          ) : (
            <span className="text-[0.8125rem] text-muted">{lead.team ? `${lead.team.name} queue` : 'Unassigned'}</span>
          )}
        </div>
      </div>
    </li>
  )
}

/**
 * The Future tab: leads buying later, soonest callback first, grouped by when they're due, with
 * headline counts. Clicking a lead opens it (to log a call or move it on).
 */
export function FutureLeadsView({ leads, isPending, summary, lookups, now, onOpen, activeId, firstSerial, brandFilter, onBrand, hasFilters, onClearFilters }) {
  const groups = BUCKETS.map((bucket) => ({
    bucket,
    leads: leads.filter((lead) => bucketFor(lead, now) === bucket.key),
  })).filter((group) => group.leads.length > 0)
  const serialOf = new Map(leads.map((lead, index) => [lead.id, firstSerial + index]))

  return (
    <div className="flex flex-col gap-5 overflow-auto pb-2 scrollbar-thin lg:min-h-48 lg:flex-1">
      <FutureSummary summary={summary} lookups={lookups} brandFilter={brandFilter} onBrand={onBrand} />

      {isPending ? (
        <div className="flex flex-col gap-2 px-5">
          {Array.from({ length: 5 }, (_, index) => (
            <Skeleton key={index} className="h-16 w-full rounded-xl" />
          ))}
        </div>
      ) : leads.length === 0 ? (
        <EmptyState
          icon={CalendarIcon}
          title={hasFilters ? 'No future leads match these filters' : 'No future leads'}
          description={
            hasFilters
              ? 'Try a different search or clear the filters.'
              : 'When someone says they will buy later, log the call and set the status to Future with a callback date. They show up here.'
          }
          action={
            hasFilters && (
              <Button variant="secondary" onClick={onClearFilters}>
                Clear filters
              </Button>
            )
          }
        />
      ) : (
        <div className="flex flex-col gap-4 px-2">
          {groups.map(({ bucket, leads: groupLeads }) => (
            <section key={bucket.key} className="flex flex-col gap-1">
              <h3 className="flex items-center gap-2 px-3 text-[0.75rem] font-bold tracking-[0.08em] text-muted uppercase">
                <span className={cn('size-2 rounded-full', bucket.tile.split(' ')[0])} />
                {bucket.label}
                <span className="font-semibold tracking-normal normal-case">· {groupLeads.length}</span>
              </h3>
              <ul className="flex flex-col">
                {groupLeads.map((lead) => (
                  <FutureRow
                    key={lead.id}
                    lead={lead}
                    serial={serialOf.get(lead.id)}
                    bucket={bucket}
                    lookups={lookups}
                    onOpen={onOpen}
                    active={lead.id === activeId}
                  />
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}
    </div>
  )
}
