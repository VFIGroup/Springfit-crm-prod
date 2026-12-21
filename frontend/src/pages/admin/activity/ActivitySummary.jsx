import { AlertIcon, DownloadIcon, KeyIcon, MapPinIcon, UsersIcon, ListIcon } from '../../../components/icons'
import { Avatar } from '../../../components/ui/Avatar'
import { Card, Eyebrow } from '../../../components/ui/Card'
import { Skeleton } from '../../../components/ui/Skeleton'
import { TONE_CLASSES } from '../../../constants/tones'
import { cn } from '../../../lib/cn'
import { formatRelativeTime } from '../../../lib/format'
import { CATEGORY_ICON } from './activityFormat'

const formatCount = (value) => (value ?? 0).toLocaleString('en-IN')

function Tile({ icon: Icon, label, value, tone = 'lavender', active, onClick, hint }) {
  const Wrapper = onClick ? 'button' : 'div'
  return (
    <Wrapper
      type={onClick ? 'button' : undefined}
      onClick={onClick}
      aria-pressed={onClick ? Boolean(active) : undefined}
      className={cn(
        'flex min-w-0 flex-col gap-1.5 rounded-section border bg-surface px-4 py-3 text-left shadow-xs transition-colors',
        active ? 'border-accent ring-2 ring-focus-ring' : 'border-line',
        onClick && 'cursor-pointer hover:border-accent',
      )}
    >
      <span className="flex items-center justify-between gap-2">
        <span className="text-[0.75rem] font-semibold text-muted">{label}</span>
        <span className={cn('flex size-6.5 flex-none items-center justify-center rounded-full', TONE_CLASSES[tone])}>
          <Icon size={14} />
        </span>
      </span>
      <span className="text-[1.375rem] leading-none font-bold tracking-tight text-ink tabular-nums">{value}</span>
      {hint && <span className="text-[0.71875rem] text-muted">{hint}</span>}
    </Wrapper>
  )
}

/** The count tiles above the feed. Clicking one filters the feed to it. */
export function SummaryTiles({ summary, filters, onFilter }) {
  if (summary.isPending) {
    return (
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6">
        {Array.from({ length: 6 }, (_, index) => (
          <Skeleton key={index} className="h-20 rounded-section" />
        ))}
      </div>
    )
  }
  const totals = summary.data?.totals ?? {}
  const is = (patch) => Object.entries(patch).every(([key, value]) => (filters[key] ?? '') === value)
  const toggle = (patch) => onFilter(is(patch) ? { category: '', action: '' } : patch)
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6">
      <Tile
        icon={ListIcon}
        label="All activity"
        value={formatCount(totals.events)}
        active={!filters.category && !filters.action}
        onClick={() => onFilter({ category: '', action: '' })}
      />
      <Tile icon={UsersIcon} label="People active" value={formatCount(totals.people)} tone="sky" />
      <Tile
        icon={KeyIcon}
        label="Sign-ins"
        value={formatCount(totals.signIns)}
        tone="mint"
        active={is({ action: 'auth.login' })}
        onClick={() => toggle({ category: '', action: 'auth.login' })}
      />
      <Tile
        icon={AlertIcon}
        label="Failed sign-ins"
        value={formatCount(totals.failedSignIns)}
        tone={totals.failedSignIns ? 'rose' : 'neutral'}
        active={is({ action: 'auth.login_failed' })}
        onClick={() => toggle({ category: '', action: 'auth.login_failed' })}
      />
      <Tile
        icon={DownloadIcon}
        label="Exports and reveals"
        value={formatCount(totals.dataAccess)}
        tone="peach"
        active={is({ category: 'data', action: '' })}
        onClick={() => toggle({ category: 'data', action: '' })}
      />
      <Tile
        icon={MapPinIcon}
        label="Visit check-ins"
        value={formatCount(totals.checkIns)}
        tone="mint"
        active={is({ action: 'visit.check_in' })}
        onClick={() => toggle({ category: '', action: 'visit.check_in' })}
      />
    </div>
  )
}

/** Side cards: busiest people, where failed sign-ins come from, activity by category. */
export function SummarySide({ summary, filters, onFilter, onPickPerson }) {
  const data = summary.data
  if (summary.isPending) return <Skeleton className="h-80 rounded-section" />
  if (!data) return null
  const maxCategory = Math.max(1, ...data.byCategory.map((row) => row.count))

  return (
    <div className="flex flex-col gap-4">
      {!filters.user && (
        <Card className="gap-3 px-5 py-4.5">
          <Eyebrow>Most active</Eyebrow>
          {data.topPeople.length === 0 ? (
            <p className="text-[0.8125rem] text-muted">Nobody in this period.</p>
          ) : (
            <ol className="flex flex-col gap-1">
              {data.topPeople.map((person, index) => (
                <li key={person.id}>
                  <button
                    type="button"
                    onClick={() => onPickPerson(person.id)}
                    className="flex w-full cursor-pointer items-center gap-2.5 rounded-xl px-1.5 py-1.5 text-left hover:bg-page"
                  >
                    <span className="w-4 text-right text-[0.71875rem] text-muted tabular-nums">{index + 1}</span>
                    <Avatar name={person.name} userId={person.id} size="sm" className="size-7.5 text-[0.625rem]" />
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate text-[0.8125rem] font-semibold">{person.name}</span>
                      {person.role && <span className="truncate text-[0.71875rem] text-muted">{person.role}</span>}
                    </span>
                    <span className="text-[0.78125rem] font-semibold text-ink-2 tabular-nums">{formatCount(person.count)}</span>
                  </button>
                </li>
              ))}
            </ol>
          )}
        </Card>
      )}

      {data.failedSignInsByIp.length > 0 && (
        <Card className="gap-3 px-5 py-4.5">
          <Eyebrow>Failed sign-ins by IP</Eyebrow>
          <ul className="flex flex-col gap-1">
            {data.failedSignInsByIp.map((row) => (
              <li key={row.ip}>
                <button
                  type="button"
                  onClick={() => onFilter({ ip: row.ip, category: '', action: 'auth.login_failed' })}
                  className="flex w-full cursor-pointer items-center justify-between gap-3 rounded-xl px-1.5 py-1.5 text-left hover:bg-page"
                >
                  <span className="flex min-w-0 flex-col">
                    <span className="truncate font-mono text-[0.78125rem]">{row.ip}</span>
                    <span className="text-[0.71875rem] text-muted">Last {formatRelativeTime(row.last)}</span>
                  </span>
                  <span
                    className={cn(
                      'rounded-full px-2 py-0.5 text-[0.75rem] font-bold tabular-nums',
                      row.count >= 5 ? TONE_CLASSES.rose : TONE_CLASSES.sun,
                    )}
                  >
                    {formatCount(row.count)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </Card>
      )}

      <Card className="gap-3 px-5 py-4.5">
        <Eyebrow>By kind</Eyebrow>
        <ul className="flex flex-col gap-1">
          {data.byCategory.map((row) => {
            const Icon = CATEGORY_ICON[row.key]
            const active = filters.category === row.key
            return (
              <li key={row.key}>
                <button
                  type="button"
                  onClick={() => onFilter({ category: active ? '' : row.key, action: '' })}
                  aria-pressed={active}
                  className={cn(
                    'flex w-full cursor-pointer flex-col gap-1.5 rounded-xl px-1.5 py-1.5 text-left',
                    active ? 'bg-accent-tint' : 'hover:bg-page',
                  )}
                >
                  <span className="flex items-center gap-2 text-[0.78125rem]">
                    {Icon && <Icon size={14} className="text-muted" />}
                    <span className={cn('flex-1 truncate', active ? 'font-semibold text-accent-ink' : 'text-ink-2')}>
                      {row.label}
                    </span>
                    <span className="font-semibold tabular-nums">{formatCount(row.count)}</span>
                  </span>
                  <span className="h-1.5 w-full overflow-hidden rounded-full bg-page">
                    <span
                      className="block h-full rounded-full bg-accent"
                      style={{ width: `${row.count ? Math.max(3, (row.count / maxCategory) * 100) : 0}%` }}
                    />
                  </span>
                </button>
              </li>
            )
          })}
        </ul>
      </Card>
    </div>
  )
}
