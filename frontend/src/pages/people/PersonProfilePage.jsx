import { Link, useParams, useSearchParams } from 'react-router'
import { usePersonProfile } from '../../api/leads'
import { ChevronRightIcon, UsersIcon } from '../../components/icons'
import { ButtonLink } from '../../components/ui/ButtonLink'
import { EmptyState } from '../../components/ui/EmptyState'
import { Skeleton } from '../../components/ui/Skeleton'
import { cn } from '../../lib/cn'
import { formatRelativeTime, getInitials } from '../../lib/format'
import { focusRing } from '../../lib/styles'
import { useShowLeadTeams } from '../leads/TeamsNav'
import { useLeadLookups } from '../leads/leadFormat'
import { PersonLeadsTable } from './PersonLeadsTable'
import { PersonSwitcher } from './PersonSwitcher'
import { ActivityChart, BreakdownChart } from './ProfileCharts'

const PERIODS = [
  { key: 'week', label: 'Week', long: 'Last 7 days', previous: 'the previous 7 days' },
  { key: 'month', label: 'Month', long: 'Last 30 days', previous: 'the previous 30 days' },
  { key: 'year', label: 'Year', long: 'Last 12 months', previous: 'the previous 12 months' },
]

const panel = 'rounded-2xl border border-line bg-surface shadow-card'

/** One salesperson: photo and details, their leads, and week / month / year analysis. */
export function PersonProfilePage() {
  const { userId } = useParams()
  const [params, setParams] = useSearchParams()
  const period = PERIODS.find((item) => item.key === params.get('period')) ?? PERIODS[0]
  const profile = usePersonProfile(userId, period.key)
  const canSwitch = useShowLeadTeams()
  const lookups = useLeadLookups()
  const data = profile.data

  if (profile.isError) {
    return (
      <div className={panel}>
        <EmptyState
          icon={UsersIcon}
          tone="rose"
          title="Can’t open this profile"
          description={profile.error?.message ?? 'This person isn’t in your teams, or doesn’t exist.'}
          action={<ButtonLink to="/leads" variant="secondary" size="sm">Back to leads</ButtonLink>}
        />
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-5">
      <title>{`VFI CRM · ${data?.person.name ?? 'Profile'}`}</title>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <nav aria-label="Breadcrumb" className="flex items-center gap-1.5 text-[0.8125rem] text-muted">
          <Link to="/leads" className={cn('hover:text-ink', focusRing)}>Leads</Link>
          <ChevronRightIcon size={14} />
          <span>People</span>
          <ChevronRightIcon size={14} />
          <span className="font-medium text-ink-2">{data?.person.name ?? '…'}</span>
        </nav>
        {canSwitch && data && <PersonSwitcher currentId={data.person.id} period={period.key} />}
      </div>

      <ProfileHeader data={data} />

      <PersonLeadsTable key={userId} personId={userId} profile={data} lookups={lookups} />

      <section className={cn(panel, 'flex flex-col gap-5 p-5 sm:p-6')}>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-[1.0625rem] font-bold text-ink">Performance</h2>
            <p className="text-[0.8125rem] text-muted">
              {period.long}, compared with {period.previous}
            </p>
          </div>
          <PeriodSwitch
            value={period.key}
            onChange={(key) =>
              setParams(
                (current) => {
                  const next = new URLSearchParams(current)
                  if (key === 'week') next.delete('period')
                  else next.set('period', key)
                  return next
                },
                { replace: true },
              )
            }
          />
        </div>
        <PeriodTotals data={data} />
        <div className={cn('transition-opacity', profile.isPlaceholderData && 'opacity-50')}>
          {data ? <ActivityChart series={data.period.series} unit={data.period.unit} /> : <Skeleton className="h-72 w-full" />}
        </div>
      </section>

      <div className="grid gap-5 lg:grid-cols-3">
        <ChartPanel title="Open leads by status" subtitle={data ? `${data.pipeline.open} open now` : ''}>
          {data && (
            <BreakdownChart
              rows={data.pipeline.statuses.map((row) => ({ key: row.status, label: row.label, count: row.count }))}
              empty="No open leads."
            />
          )}
        </ChartPanel>
        <ChartPanel title="Lead sources" subtitle={period.long}>
          {data && (
            <BreakdownChart
              rows={data.period.sources.map((row) => ({ key: row.key, label: lookups.source(row.key).label, count: row.count }))}
              empty="No leads in this period."
            />
          )}
        </ChartPanel>
        <ChartPanel title="Brands" subtitle={period.long}>
          {data && (
            <BreakdownChart
              rows={data.period.brands.map((row) => ({ key: row.key, label: lookups.brand(row.key), count: row.count }))}
              empty="No leads in this period."
            />
          )}
        </ChartPanel>
      </div>
    </div>
  )
}

function personStatus(person) {
  if (!person.isActive) return { label: 'Account switched off', dot: 'bg-rose-ink' }
  if (person.online) return { label: 'Online', dot: 'bg-mint-ink' }
  return { label: 'Offline', dot: 'bg-muted' }
}

function ProfileHeader({ data }) {
  const person = data?.person
  const today = data?.today
  const status = person ? personStatus(person) : null
  const stats = [
    { label: 'Worked on today', value: today?.handled },
    { label: 'Calls today', value: today?.calls },
    { label: 'New leads today', value: today?.received },
    { label: 'Sales today', value: today?.sales },
    { label: 'Follow-ups due', value: today?.dueToday },
    { label: 'Overdue', value: today?.overdue, alert: today?.overdue > 0 },
  ]

  return (
    <section className={panel}>
      <div className="flex flex-col gap-6 p-5 sm:flex-row sm:items-center sm:p-7">
        {/* Profile picture. Initials until photos are added (person.avatarUrl). */}
        <div className="relative flex-none self-center sm:self-auto" title="Profile photos are coming soon">
          <div className="flex size-28 items-center justify-center overflow-hidden rounded-full border border-line bg-neutral text-[2rem] font-semibold tracking-wide text-chart-1">
            {person?.avatarUrl ? (
              <img src={person.avatarUrl} alt={person.name} className="size-full object-cover" />
            ) : person ? (
              getInitials(person.name)
            ) : null}
          </div>
          {status && (
            <span className={cn('absolute right-2 bottom-2 size-4 rounded-full border-[3px] border-surface', status.dot)} />
          )}
        </div>

        <div className="flex min-w-0 flex-1 flex-col gap-4">
          {person ? (
            <div className="flex flex-col gap-1 text-center sm:text-left">
              <div className="flex flex-wrap items-center justify-center gap-2.5 sm:justify-start">
                <h1 className="text-[1.625rem] font-bold tracking-tight text-ink">{person.name}</h1>
                {person.isMe && (
                  <span className="rounded-md border border-line px-1.5 py-0.5 text-[0.6875rem] font-semibold text-muted">You</span>
                )}
              </div>
              <p className="text-[0.875rem] text-ink-3">{[person.title, person.role].filter(Boolean).join(' · ') || 'Team member'}</p>
            </div>
          ) : (
            <div className="flex flex-col gap-2">
              <Skeleton className="h-7 w-56" />
              <Skeleton className="h-4 w-40" />
            </div>
          )}

          <dl className="grid grid-cols-2 gap-x-6 gap-y-3 md:grid-cols-3 xl:grid-cols-6">
            <Detail label="Status">
              {status && (
                <span className="flex items-center gap-1.5">
                  <span className={cn('size-2 rounded-full', status.dot)} />
                  {status.label}
                </span>
              )}
            </Detail>
            <Detail label="Team">{person
                ? [person.team, ...(person.otherTeams ?? [])]
                    .filter(Boolean)
                    .map((team) => team.name)
                    .join(', ') || 'No team'
                : null}</Detail>
            <Detail label="Region">{person ? (person.region?.name ?? '—') : null}</Detail>
            <Detail label="New leads">{person ? (person.inRotation ? 'Receiving' : 'Paused') : null}</Detail>
            <Detail label="Email">
              {person && (
                <span className="block truncate" title={person.email}>
                  {person.email}
                </span>
              )}
            </Detail>
            <Detail label="Last sign-in">
              {person ? (person.lastLoginAt ? formatRelativeTime(person.lastLoginAt) : 'Never') : null}
            </Detail>
          </dl>
        </div>
      </div>

      <div className="grid grid-cols-3 divide-x divide-line border-t border-line md:grid-cols-6">
        {stats.map((item, index) => (
          <div
            key={item.label}
            className={cn('flex flex-col gap-0.5 px-5 py-4 sm:px-7', index >= 3 && 'max-md:border-t max-md:border-line')}
          >
            {item.value === undefined ? (
              <Skeleton className="h-6 w-8" />
            ) : (
              <span className={cn('text-xl font-bold tabular-nums', item.alert ? 'text-rose-ink' : 'text-ink')}>{item.value}</span>
            )}
            <span className="text-[0.75rem] text-muted">{item.label}</span>
          </div>
        ))}
      </div>
    </section>
  )
}

function Detail({ label, children }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <dt className="text-[0.6875rem] font-semibold tracking-wide text-muted uppercase">{label}</dt>
      <dd className="min-w-0 text-[0.84375rem] font-medium text-ink-2">{children ?? <Skeleton className="mt-1 h-4 w-20" />}</dd>
    </div>
  )
}

function PeriodSwitch({ value, onChange }) {
  return (
    <div role="tablist" aria-label="Period" className="flex rounded-lg border border-line bg-page p-0.5">
      {PERIODS.map((item) => (
        <button
          key={item.key}
          type="button"
          role="tab"
          aria-selected={value === item.key}
          onClick={() => onChange(item.key)}
          className={cn(
            'h-8 cursor-pointer rounded-md px-4 text-[0.8125rem] font-semibold transition-colors',
            value === item.key ? 'bg-surface text-ink shadow-xs' : 'text-muted hover:text-ink',
            focusRing,
          )}
        >
          {item.label}
        </button>
      ))}
    </div>
  )
}

/** Change vs the previous period: arrow + number, so it never relies on colour alone. */
function Delta({ now, before, points = false, higherIsBetter = true }) {
  if (now === null || before === null) return <span className="text-[0.75rem] text-muted">—</span>
  const diff = points ? Math.round((now - before) * 10) / 10 : before === 0 ? null : Math.round(((now - before) / before) * 100)
  if (diff === null) return <span className="text-[0.75rem] text-muted">{now > 0 ? 'New' : 'No change'}</span>
  if (diff === 0) return <span className="text-[0.75rem] text-muted">No change</span>
  const good = diff > 0 === higherIsBetter
  return (
    <span className={cn('text-[0.75rem] font-medium', good ? 'text-mint-ink' : 'text-rose-ink')}>
      {diff > 0 ? '↑' : '↓'} {Math.abs(diff)}
      {points ? ' pts' : '%'}
    </span>
  )
}

function PeriodTotals({ data }) {
  const totals = data?.period.totals
  const previous = data?.period.previous
  const items = [
    { key: 'received', label: 'Leads received' },
    { key: 'handled', label: 'Leads worked on' },
    { key: 'calls', label: 'Calls logged' },
    { key: 'sales', label: 'Sales' },
    { key: 'junk', label: 'Junk', higherIsBetter: false },
    { key: 'conversion', label: 'Win rate', points: true, hint: 'Sales out of the leads they closed' },
  ]
  return (
    <div className="grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-line bg-line sm:grid-cols-3 xl:grid-cols-6">
      {items.map((item) => (
        <div key={item.key} title={item.hint} className="flex flex-col gap-1 bg-surface px-4 py-3.5">
          <span className="text-[0.75rem] text-muted">{item.label}</span>
          {totals ? (
            <>
              <span className="text-xl font-bold text-ink tabular-nums">
                {item.points ? (totals[item.key] === null ? '—' : `${totals[item.key]}%`) : totals[item.key]}
              </span>
              <Delta
                now={totals[item.key]}
                before={previous[item.key]}
                points={item.points}
                higherIsBetter={item.higherIsBetter !== false}
              />
            </>
          ) : (
            <Skeleton className="h-6 w-12" />
          )}
        </div>
      ))}
    </div>
  )
}

function ChartPanel({ title, subtitle, children }) {
  return (
    <section className={cn(panel, 'flex flex-col gap-3 p-5')}>
      <div>
        <h2 className="text-[0.9375rem] font-bold text-ink">{title}</h2>
        {subtitle && <p className="text-[0.75rem] text-muted">{subtitle}</p>}
      </div>
      {children ?? <Skeleton className="h-40 w-full" />}
    </section>
  )
}
