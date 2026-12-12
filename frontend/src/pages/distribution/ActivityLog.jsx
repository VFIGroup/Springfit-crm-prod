import { useState } from 'react'
import { Link } from 'react-router'
import { useDistributionEvents } from '../../api/distribution'
import { AlertIcon, InboxIcon } from '../../components/icons'
import { Button } from '../../components/ui/Button'
import { Card } from '../../components/ui/Card'
import { EmptyState } from '../../components/ui/EmptyState'
import { Pagination } from '../../components/ui/Pagination'
import { Pill } from '../../components/ui/Pill'
import { Select } from '../../components/ui/Select'
import { Skeleton } from '../../components/ui/Skeleton'
import { Spinner } from '../../components/ui/Spinner'
import { formatDateTime } from '../../lib/format'
import { formatWait, methodLabel, QUEUE_REASONS, sourceStyle } from './distributionFormat'

const PAGE_SIZE = 25

/** Every automatic decision (kept 30 days): who got which lead, and why others waited. */
/** `embedded`: inside a dialog, without its own card. */
export function ActivityLog({ overview, lookups, embedded = false }) {
  const [filters, setFilters] = useState({ outcome: '', brand: '', teamId: '' })
  const [page, setPage] = useState(1)
  const query = useDistributionEvents({
    page,
    limit: PAGE_SIZE,
    outcome: filters.outcome || undefined,
    brand: filters.brand || undefined,
    teamId: filters.teamId || undefined,
  })
  const change = (key) => (event) => {
    setFilters((current) => ({ ...current, [key]: event.target.value }))
    setPage(1)
  }

  const Wrapper = embedded ? 'div' : Card
  const events = query.data?.events ?? []
  const pagination = query.data?.pagination

  return (
    <Wrapper className={embedded ? '-mx-6 flex flex-col gap-4' : 'gap-4 px-0 pt-5 pb-3'}>
      <div className="flex flex-wrap items-center gap-2 px-5">
        <Select variant="filter" aria-label="Result" value={filters.outcome} onChange={change('outcome')} wrapperClassName="w-40">
          <option value="">All results</option>
          <option value="assigned">Assigned</option>
          <option value="queued">Waiting</option>
        </Select>
        <Select variant="filter" aria-label="Brand" value={filters.brand} onChange={change('brand')} wrapperClassName="w-44">
          <option value="">All brands</option>
          {overview.brands.map((brand) => (
            <option key={brand.key} value={brand.key}>
              {brand.label}
            </option>
          ))}
        </Select>
        <Select variant="filter" aria-label="Team" value={filters.teamId} onChange={change('teamId')} wrapperClassName="w-48">
          <option value="">All teams</option>
          {overview.teams.map((team) => (
            <option key={team.id} value={team.id}>
              {team.name}
            </option>
          ))}
        </Select>
        {query.isFetching && !query.isPending && <Spinner size={18} className="text-accent-ink" />}
        <span className="ml-auto text-xs text-muted">Kept for 30 days</span>
      </div>

      {query.isPending ? (
        <div className="flex flex-col gap-2 px-5">
          {Array.from({ length: 8 }, (_, index) => (
            <Skeleton key={index} className="h-11 w-full rounded-xl" />
          ))}
        </div>
      ) : query.isError ? (
        <EmptyState
          icon={AlertIcon}
          tone="rose"
          title="Couldn’t load the activity log"
          description={query.error.message}
          action={<Button variant="secondary" onClick={() => query.refetch()}>Try again</Button>}
        />
      ) : events.length === 0 ? (
        <EmptyState
          icon={InboxIcon}
          title="Nothing here yet"
          description="Each automatic assignment, and each lead that had to wait, is listed here once distribution runs."
        />
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[52rem] text-left text-[0.8125rem]">
            <thead>
              <tr className="border-y border-line-soft text-[0.6875rem] font-bold tracking-wide text-muted uppercase">
                <th className="py-2 pr-2 pl-5 font-bold">When</th>
                <th className="px-2 py-2 font-bold">Lead</th>
                <th className="px-2 py-2 font-bold">Brand</th>
                <th className="px-2 py-2 font-bold">Result</th>
                <th className="px-2 py-2 font-bold">Method</th>
                <th className="py-2 pr-5 pl-2 text-right font-bold">Waited</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line-soft">
              {events.map((event) => (
                <tr key={event.id} className="hover:bg-page/60">
                  <td className="py-2.5 pr-2 pl-5 whitespace-nowrap text-muted tabular-nums">{formatDateTime(event.at)}</td>
                  <td className="px-2 py-2.5">
                    <span className="flex items-center gap-2">
                      <span className={`size-2 flex-none rounded-full ${sourceStyle(event.source).dot}`} title={lookups.source(event.source).label} />
                      {event.lead ? (
                        <Link to={`/leads?lead=${event.lead.id}`} className="font-semibold text-ink hover:text-accent-ink hover:underline">
                          {event.lead.name}
                        </Link>
                      ) : (
                        <span className="text-muted">Lead removed</span>
                      )}
                    </span>
                  </td>
                  <td className="px-2 py-2.5">{lookups.brand(event.brand)}</td>
                  <td className="px-2 py-2.5">
                    {event.outcome === 'assigned' ? (
                      <span className="flex flex-wrap items-center gap-1.5">
                        <Pill tone="mint" size="sm" className="px-2 py-0.5">Assigned</Pill>
                        <span className="font-semibold">{event.assignee?.name ?? '—'}</span>
                        {event.team && <span className="text-muted">· {event.team.name}</span>}
                      </span>
                    ) : (
                      <span className="flex flex-wrap items-center gap-1.5">
                        <Pill tone={QUEUE_REASONS[event.reason]?.tone ?? 'neutral'} size="sm" className="px-2 py-0.5">
                          Waiting
                        </Pill>
                        <span className="text-muted">{QUEUE_REASONS[event.reason]?.label ?? event.reason}</span>
                      </span>
                    )}
                  </td>
                  <td className="px-2 py-2.5 text-muted">{event.method ? methodLabel(event.method) : '—'}</td>
                  <td className="py-2.5 pr-5 pl-2 text-right tabular-nums">{formatWait(event.waitedMs)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {pagination && (
        <div className="px-5">
          <Pagination
            page={pagination.page}
            limit={pagination.limit}
            total={pagination.total}
            totalPages={pagination.totalPages}
            onPageChange={setPage}
            itemLabel="decisions"
          />
        </div>
      )}
    </Wrapper>
  )
}
