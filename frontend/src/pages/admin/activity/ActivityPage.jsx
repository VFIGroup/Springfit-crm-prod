import { useMemo, useState } from 'react'
import { useSearchParams } from 'react-router'
import {
  useActivityCatalog,
  useActivityFeed,
  useActivityPeople,
  useActivitySummary,
  useExportActivity,
} from '../../../api/activity'
import { CloseIcon, DownloadIcon, RefreshIcon } from '../../../components/icons'
import { useToast } from '../../../components/toast/useToast'
import { Button } from '../../../components/ui/Button'
import { Card } from '../../../components/ui/Card'
import { Input } from '../../../components/ui/Input'
import { SearchSelect } from '../../../components/ui/SearchSelect'
import { Select } from '../../../components/ui/Select'
import { Spinner } from '../../../components/ui/Spinner'
import { cn } from '../../../lib/cn'
import { focusRing } from '../../../lib/styles'
import { ActivityFeed } from './ActivityFeed'
import { SummarySide, SummaryTiles } from './ActivitySummary'
import { DEFAULT_PERIOD, PERIODS, periodRange, toDayInput } from './activityFormat'
import { PersonPanel } from './PersonPanel'
import { SessionsView } from './SessionsView'

const FILTER_KEYS = ['user', 'category', 'action', 'ip', 'period', 'from', 'to']

/** Filters live in the URL (?user=&category=&action=&ip=&period=&from=&to=&view=), so links can be shared. */
function useActivityFilters() {
  const [params, setParams] = useSearchParams()
  const filters = Object.fromEntries(FILTER_KEYS.map((key) => [key, params.get(key) ?? '']))
  filters.period ||= DEFAULT_PERIOD
  const update = (patch) =>
    setParams(
      (current) => {
        const next = new URLSearchParams(current)
        for (const [key, value] of Object.entries(patch)) {
          if (value) next.set(key, value)
          else next.delete(key)
        }
        return next
      },
      { replace: true },
    )
  return { filters, view: params.get('view') === 'sessions' ? 'sessions' : 'activity', update }
}

function ViewSwitch({ view, onChange }) {
  return (
    <div role="tablist" aria-label="Activity views" className="flex w-fit gap-1 rounded-control border border-line bg-surface p-1 shadow-xs">
      {[
        ['activity', 'Activity'],
        ['sessions', 'Signed-in devices'],
      ].map(([key, label]) => (
        <button
          key={key}
          type="button"
          role="tab"
          aria-selected={view === key}
          onClick={() => onChange(key)}
          className={cn(
            'h-9 cursor-pointer rounded-[10px] px-4 text-[0.8125rem] font-semibold transition-colors',
            focusRing,
            view === key ? 'bg-ink text-surface' : 'text-ink-3 hover:text-ink',
          )}
        >
          {label}
        </button>
      ))}
    </div>
  )
}

/** Admin → Activity logs: who did what and when, for everyone or one person. */
export function ActivityPage() {
  const { filters, view, update } = useActivityFilters()
  const catalog = useActivityCatalog()
  const people = useActivityPeople()
  const exportLog = useExportActivity()
  const toast = useToast()
  const [ipDraft, setIpDraft] = useState(filters.ip)
  const [today] = useState(() => toDayInput(new Date()))

  // Only these go to the API (period → from/to, from the start of a day, so the key stays stable).
  const apiFilters = useMemo(() => {
    const range = periodRange(filters.period, filters.from, filters.to)
    return {
      userId: filters.user || undefined,
      category: filters.category || undefined,
      action: filters.action || undefined,
      ip: filters.ip || undefined,
      from: range.from,
      to: range.to,
    }
  }, [filters.user, filters.category, filters.action, filters.ip, filters.period, filters.from, filters.to])
  const live = ['today', '7d', '30d', '90d', 'all'].includes(filters.period)
  const feed = useActivityFeed(apiFilters, { live })
  const summary = useActivitySummary(
    { userId: apiFilters.userId, from: apiFilters.from, to: apiFilters.to },
    { live },
  )

  const categories = catalog.data?.categories ?? []
  const actionsInCategory = categories.find((category) => category.key === filters.category)?.actions ?? []
  const allActions = categories.flatMap((category) => category.actions)
  const hasFilters = Boolean(filters.user || filters.category || filters.action || filters.ip)

  const pickPerson = (userId) => {
    update({ user: userId })
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }
  const clearAll = () => {
    setIpDraft('')
    update({ user: '', category: '', action: '', ip: '' })
  }

  async function download() {
    try {
      const result = await exportLog.mutateAsync(apiFilters)
      toast.success(
        'Download started',
        result.truncated ? `First ${result.rows.toLocaleString('en-IN')} rows. Narrow the filters for the rest.` : `${result.rows.toLocaleString('en-IN')} rows.`,
      )
    } catch (error) {
      toast.error('Download failed', error.message)
    }
  }

  const actionLabel = allActions.find((action) => action.key === filters.action)?.label
  const person = people.data?.find((item) => item.id === filters.user)
  const chips = [
    person && { key: 'user', label: person.name },
    filters.category && { key: 'category', label: categories.find((c) => c.key === filters.category)?.label ?? filters.category },
    filters.action && { key: 'action', label: actionLabel ?? filters.action },
    filters.ip && { key: 'ip', label: `IP ${filters.ip}` },
  ].filter(Boolean)

  // Desktop: the page is exactly the screen's height and only the lists scroll (data-layout="fill").
  return (
    <div data-layout="fill" className="flex flex-col gap-4 lg:min-h-0 lg:flex-1">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <ViewSwitch view={view} onChange={(next) => update({ view: next === 'sessions' ? 'sessions' : '' })} />
        {view !== 'sessions' && (
              <div className="flex items-center gap-2">
            {feed.isFetching && !feed.isPending && <Spinner size={18} className="text-accent-ink" />}
            <Button
              variant="secondary"
              onClick={() => {
                feed.refetch()
                summary.refetch()
              }}
              aria-label="Refresh"
              className="px-3.5"
            >
              <RefreshIcon size={17} />
            </Button>
            <Button variant="secondary" onClick={download} loading={exportLog.isPending}>
              <DownloadIcon size={17} />
              Download CSV
            </Button>
          </div>
        )}
      </div>

      {view === 'sessions' ? (
        <SessionsView />
      ) : (
        <>
          {/* Filters */}
          <div className="flex flex-col gap-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <SearchSelect
                variant="filter"
                label="Person"
                value={filters.user}
                onChange={(value) => update({ user: value })}
                emptyLabel="Everyone"
                highlight={Boolean(filters.user)}
                options={(people.data ?? []).map((item) => ({
                  value: item.id,
                  label: item.name,
                  hint: [item.role, item.isActive ? null : 'deactivated'].filter(Boolean).join(' · '),
                  keywords: item.email,
                }))}
                searchPlaceholder="Search name or email"
                wrapperClassName="w-full sm:w-60"
              />
              <Select
                variant="filter"
                aria-label="Kind of activity"
                value={filters.category}
                onChange={(event) => update({ category: event.target.value, action: '' })}
                wrapperClassName="w-full sm:w-56"
              >
                <option value="">All kinds</option>
                {categories.map((category) => (
                  <option key={category.key} value={category.key}>
                    {category.label}
                  </option>
                ))}
              </Select>
              <SearchSelect
                variant="filter"
                label="Action"
                value={filters.action}
                onChange={(value) => update({ action: value })}
                emptyLabel={filters.category ? 'Every action in this kind' : 'Every action'}
                highlight={Boolean(filters.action)}
                options={(filters.category ? actionsInCategory : categories.flatMap((category) => category.actions.map((action) => ({ ...action, group: category.label })))).map((action) => ({
                  value: action.key,
                  label: action.label,
                  group: action.group,
                }))}
                searchPlaceholder="Search actions"
                wrapperClassName="w-full sm:w-60"
              />
              <Select
                variant="filter"
                aria-label="Period"
                value={filters.period}
                onChange={(event) => {
                  const period = event.target.value
                  update(
                    period === 'custom'
                      ? { period, from: filters.from || toDayInput(new Date(`${today}T00:00:00`).getTime() - 6 * 864e5), to: filters.to || today }
                      : { period: period === DEFAULT_PERIOD ? '' : period, from: '', to: '' },
                  )
                }}
                wrapperClassName="w-full sm:w-40"
              >
                {PERIODS.map((period) => (
                  <option key={period.key} value={period.key}>
                    {period.label}
                  </option>
                ))}
              </Select>
              {filters.period === 'custom' && (
                <span className="flex items-center gap-1.5">
                  <Input
                    type="date"
                    aria-label="From"
                    value={filters.from}
                    max={filters.to || today}
                    onChange={(event) => update({ from: event.target.value })}
                    className="h-11.5 w-40 text-sm"
                  />
                  <span className="text-muted">to</span>
                  <Input
                    type="date"
                    aria-label="To"
                    value={filters.to}
                    min={filters.from}
                    max={today}
                    onChange={(event) => update({ to: event.target.value })}
                    className="h-11.5 w-40 text-sm"
                  />
                </span>
              )}
              <form
                onSubmit={(event) => {
                  event.preventDefault()
                  update({ ip: ipDraft.trim() })
                }}
              >
                <Input
                  aria-label="IP address"
                  placeholder="IP address"
                  value={ipDraft}
                  onChange={(event) => setIpDraft(event.target.value)}
                  onBlur={() => ipDraft.trim() !== filters.ip && update({ ip: ipDraft.trim() })}
                  className="h-11.5 w-36 font-mono text-[0.8125rem]"
                />
              </form>
            </div>
            {chips.length > 0 && (
              <div className="flex flex-wrap items-center gap-2">
                {chips.map((chip) => (
                  <button
                    key={chip.key}
                    type="button"
                    onClick={() => {
                      if (chip.key === 'ip') setIpDraft('')
                      update({ [chip.key]: '', ...(chip.key === 'category' && { action: '' }) })
                    }}
                    className="flex cursor-pointer items-center gap-1.5 rounded-full bg-accent-tint px-3 py-1 text-[0.78125rem] font-semibold text-accent-ink hover:brightness-95"
                  >
                    {chip.label}
                    <CloseIcon size={13} aria-hidden="true" />
                    <span className="sr-only">Remove filter</span>
                  </button>
                ))}
                <button type="button" onClick={clearAll} className="cursor-pointer px-1 text-[0.78125rem] text-muted hover:text-ink">
                  Clear all
                </button>
              </div>
            )}
          </div>

          <SummaryTiles summary={summary} filters={filters} onFilter={update} />

          <div className="grid items-start gap-4 lg:min-h-0 lg:flex-1 lg:grid-cols-[minmax(0,1fr)_21rem] lg:grid-rows-[minmax(0,1fr)] lg:items-stretch">
            <Card className="gap-0 overflow-hidden px-0 py-0 lg:min-h-0">
              <ActivityFeed query={feed} onPickPerson={pickPerson} hasFilters={hasFilters} onClear={clearAll} />
            </Card>
            {/* Side column scrolls on its own; the picked person sits at its top. */}
            <div className="flex min-w-0 flex-col gap-4 scrollbar-thin lg:min-h-0 lg:overflow-y-auto lg:pr-1">
              {filters.user && <PersonPanel key={filters.user} userId={filters.user} onClose={() => update({ user: '' })} />}
              <SummarySide
                summary={summary}
                filters={filters}
                onFilter={(patch) => {
                  if ('ip' in patch) setIpDraft(patch.ip)
                  update(patch)
                }}
                onPickPerson={pickPerson}
              />
            </div>
          </div>
        </>
      )}
    </div>
  )
}
