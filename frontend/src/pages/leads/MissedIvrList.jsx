import { useMissedIvr, usePickUpMissedIvr } from '../../api/leads'
import { AlertIcon, PhoneIcon } from '../../components/icons'
import { useToast } from '../../components/toast/useToast'
import { Button } from '../../components/ui/Button'
import { EmptyState } from '../../components/ui/EmptyState'
import { Pagination } from '../../components/ui/Pagination'
import { Pill } from '../../components/ui/Pill'
import { Skeleton } from '../../components/ui/Skeleton'
import { formatDateTime } from '../../lib/format'
import { lastCallInfo } from '../ivr/ivrFormat'
import { formatAgo } from './leadFormat'

const GRID =
  'grid grid-cols-[2.25rem_minmax(12rem,1.6fr)_minmax(11rem,1.3fr)_minmax(5rem,0.6fr)_minmax(7rem,1fr)_minmax(8rem,0.9fr)] items-center gap-3 px-4'
const COLUMNS = ['#', 'Caller', 'Last call', 'Calls', 'Department', '']

/**
 * Missed IVR: calls to the brand's IVR that nobody answered (or nobody in the CRM answered), for
 * the salesperson's team. Picking one up makes it their lead and takes it off everyone's list.
 */
export function MissedIvrList({ page, size, search, now, onPage, onPicked }) {
  const toast = useToast()
  const list = useMissedIvr({ page, limit: size, search: search || undefined })
  const pickUp = usePickUpMissedIvr()
  const { leads = [], pagination } = list.data ?? {}

  async function take(lead) {
    try {
      const picked = await pickUp.mutateAsync(lead.id)
      toast.success('The call is yours', `${picked.name} is now in your leads. Call them back.`)
      onPicked(picked)
    } catch (error) {
      toast.error('Couldn’t pick it up', error.message)
      list.refetch()
    }
  }

  if (list.isError) {
    return (
      <EmptyState
        icon={AlertIcon}
        tone="rose"
        title="Couldn’t load missed calls"
        description={list.error.message}
        action={
          <Button variant="secondary" onClick={() => list.refetch()}>
            Try again
          </Button>
        }
      />
    )
  }

  return (
    <>
      <div className="overflow-auto px-2 scrollbar-thin lg:min-h-48 lg:flex-1">
        <div role="table" aria-label="Missed IVR calls" className="min-w-200">
          <div
            role="row"
            className={`${GRID} sticky top-0 z-10 rounded-xl bg-page py-2.75 text-[0.71875rem] font-bold tracking-[0.08em] text-muted uppercase`}
          >
            {COLUMNS.map((column, index) => (
              <span key={index} role="columnheader">
                {column}
              </span>
            ))}
          </div>
          {list.isPending ? (
            <div className="flex flex-col gap-2 p-2">
              {Array.from({ length: 5 }, (_, index) => (
                <Skeleton key={index} className="h-14 w-full rounded-xl" />
              ))}
            </div>
          ) : leads.length === 0 ? (
            <EmptyState
              icon={PhoneIcon}
              title={search ? 'No missed calls match that search' : 'No missed calls waiting'}
              description={
                search ? 'Try a full phone number or the start of a name.' : 'Missed calls to your brand’s IVR appear here. Pick one up to make it your lead.'
              }
            />
          ) : (
            leads.map((lead, index) => {
              const last = lead.lastIvrCall
              const info = lastCallInfo(last)
              return (
                <div key={lead.id} role="row" className={`${GRID} border-b border-line-soft py-3 text-[0.84375rem]`}>
                  <span role="cell" className="text-xs text-muted tabular-nums">
                    {(page - 1) * size + index + 1}
                  </span>
                  <div role="cell" className="flex min-w-0 flex-col">
                    <span className="truncate font-semibold text-ink">{lead.name}</span>
                    <span className="truncate text-[0.75rem] text-muted tabular-nums">
                      {[lead.phone, lead.city].filter(Boolean).join(' · ')}
                    </span>
                  </div>
                  <div role="cell" className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1">
                    {last ? (
                      <>
                        <Pill tone={info.tone} title={last.byAi ? 'Open it after picking it up to see what they told the AI' : undefined}>
                          {last.byAi
                            ? last.callback
                              ? 'AI: needs a call back'
                              : 'AI answered, call back'
                            : last.status === 'answered'
                              ? 'Answered (not in CRM)'
                              : info.label}
                        </Pill>
                        <span className="text-[0.75rem] whitespace-nowrap text-muted" title={formatDateTime(last.at)}>
                          {formatAgo(last.at, now)}
                        </span>
                      </>
                    ) : (
                      <span className="text-muted">—</span>
                    )}
                  </div>
                  <span role="cell" className="font-semibold text-ink-2 tabular-nums">
                    {lead.ivrCallCount || 1}
                  </span>
                  <span role="cell" className="truncate text-ink-2">
                    {lead.campaign?.name || '—'}
                  </span>
                  <div role="cell" className="flex justify-end">
                    <Button
                      size="sm"
                      className="h-8 gap-1.5 rounded-lg px-3"
                      loading={pickUp.isPending && pickUp.variables === lead.id}
                      disabled={pickUp.isPending}
                      onClick={() => take(lead)}
                    >
                      <PhoneIcon size={14} />
                      Pick up
                    </Button>
                  </div>
                </div>
              )
            })
          )}
        </div>
      </div>
      {pagination && pagination.total > 0 && (
        <div className="border-t border-line-soft px-5 pt-3">
          <Pagination
            {...pagination}
            itemLabel={pagination.total === 1 ? 'missed call' : 'missed calls'}
            onPageChange={(next) => onPage(next > 1 ? String(next) : '')}
          />
        </div>
      )}
    </>
  )
}
