import { useState } from 'react'
import { useLeadSales } from '../../api/leads'
import { useAuth } from '../../auth/useAuth'
import { PageHeader } from '../../components/PageHeader'
import { SearchField } from '../../components/SearchField'
import { AlertIcon, BagIcon } from '../../components/icons'
import { Avatar } from '../../components/ui/Avatar'
import { Card } from '../../components/ui/Card'
import { EmptyState } from '../../components/ui/EmptyState'
import { Pagination } from '../../components/ui/Pagination'
import { Pill } from '../../components/ui/Pill'
import { Skeleton } from '../../components/ui/Skeleton'
import { Spinner } from '../../components/ui/Spinner'
import { useDebouncedValue } from '../../hooks/useDebouncedValue'
import { useUrlParams } from '../../hooks/useUrlParams'
import { cn } from '../../lib/cn'
import { formatDate } from '../../lib/format'
import { focusRing } from '../../lib/styles'
import { LeadDrawer } from './LeadDrawer'
import { TimeRangeFilter } from './TimeRangeFilter'
import { rangeBounds, toneFor, useLeadLookups } from './leadFormat'
import { formatRupees, saleItemLabel } from './saleFormat'

const PAGE_SIZE = 25
const cell = 'border-b border-line-soft px-3 py-3 align-middle'

function StatTile({ label, value, hint }) {
  return (
    <div className="flex min-w-0 flex-col gap-1 rounded-control border border-line px-4 py-3" title={hint}>
      <span className="truncate text-[0.75rem] font-semibold text-muted">{label}</span>
      <span className="truncate text-[1.5rem] leading-none font-bold text-ink tabular-nums">{value ?? '–'}</span>
    </div>
  )
}

const products = (sale) => (sale?.items?.length ? sale.items.map(saleItemLabel).join(', ') : 'No product recorded')

/**
 * My customers: people who bought, from leads closed as Sale. A sales executive sees their own; a
 * manager their team's or region's (the same scope as Leads), with how many sales and how much.
 * A row opens the lead right here (?lead=…).
 */
export function MyCustomersPage() {
  const { user } = useAuth()
  const lookups = useLeadLookups()
  const [params, update] = useUrlParams()
  const [search, setSearch] = useState(params.get('q') ?? '')
  const query = useDebouncedValue(search.trim(), 300)
  const range = params.get('range') ?? ''
  const page = Number(params.get('page') ?? 1)
  const openLeadId = params.get('lead')
  const bounds = rangeBounds(range)
  const sales = useLeadSales({
    search: query || undefined,
    from: bounds.from?.toISOString(),
    to: bounds.to?.toISOString(),
    page,
    limit: PAGE_SIZE,
  })
  const data = sales.data
  const own = (user?.role?.scope ?? 'own') === 'own'
  const filtered = Boolean(query || range)
  const open = (id) => update({ lead: id, page: String(page) })
  const totals = data?.totals

  return (
    <div data-layout="fill" className="flex flex-col gap-5 lg:min-h-0 lg:flex-1">
      <PageHeader
        title={own ? 'My customers' : 'Customers & sales'}
        eyebrow={own ? 'People who bought from you, and what they bought' : 'Sales made by your team, and what was sold'}
      />

      <Card className="min-w-0 flex-1 gap-4 px-0 pt-4 pb-3 lg:min-h-0">
        <div className="grid grid-cols-3 gap-2.5 px-5">
          <StatTile label="Sales" value={totals?.count.toLocaleString('en-IN')} hint="Leads closed as Sale in this period" />
          <StatTile label="Amount" value={totals ? formatRupees(totals.amount) : undefined} hint="Total of the recorded prices" />
          <StatTile label="Pieces" value={totals?.pieces.toLocaleString('en-IN')} hint="Products sold (quantities added up)" />
        </div>
        {totals?.withoutDetails > 0 && (
          <p className="px-5 text-[0.78125rem] text-muted">
            {totals.withoutDetails} {totals.withoutDetails === 1 ? 'sale was' : 'sales were'} closed before products and prices were asked for, so
            {totals.withoutDetails === 1 ? ' it isn’t' : ' they aren’t'} in the amount.
          </p>
        )}

        <div className="flex flex-wrap items-center gap-2 px-5">
          <SearchField
            label="Search sales"
            placeholder="Customer, product or city"
            value={search}
            onChange={(event) => {
              setSearch(event.target.value)
              update({ q: event.target.value })
            }}
            className="h-11 basis-72 [&_input]:text-[0.875rem]"
          />
          <TimeRangeFilter value={range} onChange={(value) => update({ range: value })} subject="date sold" />
          {sales.isFetching && sales.isPlaceholderData && <Spinner size={18} className="text-accent-ink" />}
        </div>

        {sales.isError ? (
          <EmptyState icon={AlertIcon} tone="rose" title="Can’t load sales" description={sales.error.message} />
        ) : data && data.sales.length === 0 ? (
          <EmptyState
            icon={BagIcon}
            title={filtered ? 'No sale matches' : 'No sales yet'}
            description={
              filtered
                ? 'Try another name or product, or a longer time range.'
                : 'When a lead is marked Sale with what they bought, the customer shows here.'
            }
          />
        ) : (
          <div className="overflow-auto px-2 scrollbar-thin lg:min-h-48 lg:flex-1">
            <ul aria-label="Sales" className={cn('flex flex-col md:hidden', sales.isPlaceholderData && 'opacity-60')}>
              {!data
                ? Array.from({ length: 6 }, (_, index) => (
                    <li key={index} className="border-b border-line-soft px-3 py-3.5">
                      <Skeleton className="h-12 rounded-lg" />
                    </li>
                  ))
                : data.sales.map((sale) => (
                    <li key={sale.id} className="border-b border-line-soft last:border-0">
                      <button
                        type="button"
                        onClick={() => open(sale.id)}
                        className={cn('flex w-full cursor-pointer flex-col gap-1 rounded-xl px-3 py-3 text-left hover:bg-page', focusRing)}
                      >
                        <span className="flex items-start justify-between gap-3">
                          <span className="min-w-0 font-semibold text-ink">{sale.name}</span>
                          <span className="flex-none font-semibold text-ink tabular-nums">{sale.sale ? formatRupees(sale.sale.total) : '—'}</span>
                        </span>
                        <span className="text-[0.8125rem] text-ink-2">{products(sale.sale)}</span>
                        <span className="text-[0.78125rem] text-muted">
                          {formatDate(sale.sale?.at ?? sale.closedAt)}
                          {sale.brand && ` · ${lookups.brand(sale.brand)}`}
                          {!own && sale.assignedTo && ` · ${sale.assignedTo.name}`}
                        </span>
                      </button>
                    </li>
                  ))}
            </ul>
            <table
              aria-label="Sales"
              className={cn('hidden w-full min-w-[60rem] border-separate border-spacing-0 text-left text-[0.84375rem] md:table', sales.isPlaceholderData && 'opacity-60')}
            >
              <thead>
                <tr>
                  {['Customer', 'Bought', 'Amount', 'Brand', 'Sold on', ...(own ? [] : ['Sold by'])].map((label, index, all) => (
                    <th
                      key={label}
                      scope="col"
                      className={cn(
                        'sticky top-0 z-10 border-b border-line bg-surface px-3 py-2.5 text-[0.71875rem] font-bold tracking-[0.08em] whitespace-nowrap text-muted uppercase',
                        index === 0 && 'pl-5',
                        index === all.length - 1 && 'pr-5',
                        label === 'Amount' && 'text-right',
                      )}
                    >
                      {label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {!data
                  ? Array.from({ length: 8 }, (_, index) => (
                      <tr key={index}>
                        {Array.from({ length: own ? 5 : 6 }, (_, column) => (
                          <td key={column} className={cn(cell, column === 0 && 'pl-5')}>
                            <Skeleton className="h-4 w-3/4 rounded-md" />
                          </td>
                        ))}
                      </tr>
                    ))
                  : data.sales.map((sale) => (
                      <tr key={sale.id} onClick={() => open(sale.id)} className="group cursor-pointer transition-colors hover:bg-page">
                        <td className={cn(cell, 'pl-5')}>
                          <button
                            type="button"
                            onClick={(event) => {
                              event.stopPropagation()
                              open(sale.id)
                            }}
                            className={cn('block cursor-pointer text-left font-semibold text-ink group-hover:text-accent-ink', focusRing)}
                          >
                            {sale.name}
                          </button>
                          <span className="text-[0.78125rem] text-muted tabular-nums">
                            {[sale.customerCode, sale.phone, sale.city].filter(Boolean).join(' · ')}
                          </span>
                        </td>
                        <td className={cn(cell, 'max-w-80 text-ink-2')}>
                          <span className={cn('line-clamp-2', !sale.sale && 'text-muted')}>{products(sale.sale)}</span>
                        </td>
                        <td className={cn(cell, 'text-right font-semibold whitespace-nowrap text-ink tabular-nums')}>
                          {sale.sale ? formatRupees(sale.sale.total) : '—'}
                        </td>
                        <td className={cell}>
                          {sale.brand ? (
                            <Pill size="sm" tone="plain" className="border border-line">
                              {lookups.brand(sale.brand)}
                            </Pill>
                          ) : (
                            <span className="text-muted">—</span>
                          )}
                        </td>
                        <td className={cn(cell, 'whitespace-nowrap text-ink-2', own && 'pr-5')}>{formatDate(sale.sale?.at ?? sale.closedAt)}</td>
                        {!own && (
                          <td className={cn(cell, 'pr-5')}>
                            {sale.assignedTo ? (
                              <span className="flex items-center gap-2">
                                <Avatar name={sale.assignedTo.name} userId={sale.assignedTo.id} tone={toneFor(sale.assignedTo.id)} size="sm" />
                                <span className="truncate text-ink-2">{sale.assignedTo.name}</span>
                              </span>
                            ) : (
                              <span className="text-muted">—</span>
                            )}
                          </td>
                        )}
                      </tr>
                    ))}
              </tbody>
            </table>
          </div>
        )}

        {data && (
          <div className="px-5">
            <Pagination
              page={data.meta.page}
              limit={data.meta.limit}
              total={data.meta.total}
              totalPages={data.meta.totalPages}
              onPageChange={(next) => update({ page: String(next) })}
              itemLabel="sales"
            />
          </div>
        )}
      </Card>

      {openLeadId && <LeadDrawer key={openLeadId} leadId={openLeadId} lookups={lookups} onClose={() => update({ lead: '', page: String(page) })} />}
    </div>
  )
}
