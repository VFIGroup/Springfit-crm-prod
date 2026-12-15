import { useState } from 'react'
import { useSearchParams } from 'react-router'
import { useWarranties } from '../../api/service'
import { useAuth } from '../../auth/useAuth'
import { PageHeader } from '../../components/PageHeader'
import { SearchField } from '../../components/SearchField'
import { AlertIcon, PlusIcon, ShieldCheckIcon } from '../../components/icons'
import { Button } from '../../components/ui/Button'
import { Card } from '../../components/ui/Card'
import { EmptyState } from '../../components/ui/EmptyState'
import { Pagination } from '../../components/ui/Pagination'
import { Select } from '../../components/ui/Select'
import { Skeleton } from '../../components/ui/Skeleton'
import { Spinner } from '../../components/ui/Spinner'
import { useDebouncedValue } from '../../hooks/useDebouncedValue'
import { cn } from '../../lib/cn'
import { focusRing } from '../../lib/styles'
import { LeadViewTabs } from '../leads/LeadViewTabs'
import { RegisterWarrantyDialog } from './RegisterWarrantyDialog'
import { CUSTOMER_EDITORS, endsLabel, formatDay, termLabel, todayIST, useServiceLookups } from './serviceFormat'
import { WarrantyDrawer } from './WarrantyDrawer'
import { WarrantyStatePill } from './WarrantyBits'

const TABS = [
  { key: 'all', label: 'All' },
  { key: 'active', label: 'Active' },
  { key: 'expiring', label: 'Expiring soon', hint: 'Ends within 30 days' },
  { key: 'expired', label: 'Expired' },
  { key: 'void', label: 'Void' },
  { key: 'replaced', label: 'Replaced' },
  { key: 'cancelled', label: 'Cancelled' },
]
const cell = 'border-b border-line-soft px-3 py-3 align-middle'
const COLUMNS = [
  { label: 'Product', className: 'pl-5' },
  { label: 'Customer', className: 'w-56' },
  { label: 'Serial', className: 'w-36' },
  { label: 'Bought', className: 'w-32' },
  { label: 'Covered till', className: 'w-40' },
  { label: 'State', className: 'w-32 pr-5' },
]

/** Every registered warranty, by state. Search by serial, invoice, code or the customer's phone. */
export function WarrantiesPage() {
  const { canAny } = useAuth()
  const lookups = useServiceLookups()
  const [params, setParams] = useSearchParams()
  const [search, setSearch] = useState(params.get('q') ?? '')
  const query = useDebouncedValue(search.trim(), 300)
  const state = params.get('state') ?? 'all'
  const brand = params.get('brand') ?? ''
  const page = Number(params.get('page') ?? 1)
  const list = useWarranties({ state, q: query || undefined, brand: brand || undefined, page, limit: 25 })
  const [openId, setOpenId] = useState(null)
  const [registering, setRegistering] = useState(false)
  const data = list.data
  const today = todayIST()

  const setParam = (changes) =>
    setParams(
      (current) => {
        const next = new URLSearchParams(current)
        for (const [key, value] of Object.entries(changes)) {
          if (!value || (key === 'state' && value === 'all')) next.delete(key)
          else next.set(key, value)
        }
        if (!('page' in changes)) next.delete('page')
        return next
      },
      { replace: true },
    )
  const counts = data?.counts && Object.fromEntries(Object.entries(data.counts).map(([key, count]) => [key, { count }]))

  return (
    <div data-layout="fill" className="flex flex-col gap-5 lg:min-h-0 lg:flex-1">
      <PageHeader
        title="Warranties"
        eyebrow="Products registered to customers, and how long they’re covered"
        actions={
          canAny(CUSTOMER_EDITORS) && (
            <Button onClick={() => setRegistering(true)}>
              <PlusIcon size={18} /> Register warranty
            </Button>
          )
        }
      />
      <Card className="min-w-0 flex-1 gap-4 px-0 pt-4 pb-3 lg:min-h-0">
        <div className="flex flex-col gap-3 px-5">
          <LeadViewTabs label="Warranty state" views={TABS} value={state} counts={counts} onChange={(key) => setParam({ state: key })} small />
          <div className="flex flex-wrap items-center gap-2">
            <SearchField
              label="Search warranties"
              placeholder="Serial, invoice, W- code or phone"
              value={search}
              onChange={(event) => {
                setSearch(event.target.value)
                setParam({ q: event.target.value })
              }}
              className="h-10 basis-72 gap-2 px-3.5 [&_input]:text-[0.8125rem]"
            />
            <Select variant="filter" aria-label="Brand" value={brand} onChange={(event) => setParam({ brand: event.target.value })} className="h-10 text-[0.8125rem]" wrapperClassName="w-44">
              <option value="">All brands</option>
              {(lookups.config?.brands ?? []).map((item) => (
                <option key={item.key} value={item.key}>{item.label}</option>
              ))}
            </Select>
            {list.isFetching && list.isPlaceholderData && <Spinner size={18} className="text-accent-ink" />}
          </div>
        </div>

        {list.isError ? (
          <EmptyState icon={AlertIcon} tone="rose" title="Can’t load warranties" description={list.error.message} />
        ) : data && data.warranties.length === 0 ? (
          <EmptyState icon={ShieldCheckIcon} title={query || brand || state !== 'all' ? 'No warranties match' : 'No warranties yet'} description={query ? 'Check the serial or number and try again.' : 'Register a warranty, or import customers with what they bought.'} />
        ) : (
          <div className="overflow-auto px-2 scrollbar-thin lg:min-h-48 lg:flex-1">
            <ul aria-label="Warranties" className={cn('flex flex-col md:hidden', list.isPlaceholderData && 'opacity-60')}>
              {!data
                ? Array.from({ length: 6 }, (_, index) => <li key={index} className="border-b border-line-soft px-3 py-3.5"><Skeleton className="h-12 rounded-lg" /></li>)
                : data.warranties.map((warranty) => (
                    <li key={warranty.id} className="border-b border-line-soft last:border-0">
                      <button type="button" onClick={() => setOpenId(warranty.id)} className={cn('flex w-full cursor-pointer flex-col gap-1 rounded-xl px-3 py-3 text-left hover:bg-page', focusRing)}>
                        <span className="flex items-start justify-between gap-3">
                          <span className="min-w-0 font-semibold text-ink">{warranty.productSnapshot.name}</span>
                          <WarrantyStatePill state={warranty.state} />
                        </span>
                        <span className="text-[0.8125rem] text-ink-2">{warranty.customer.name}{warranty.customer.city && <span className="text-muted"> · {warranty.customer.city}</span>}</span>
                        <span className="text-[0.78125rem] text-muted tabular-nums">
                          {[warranty.code, warranty.serialNo, warranty.status === 'active' ? endsLabel(warranty.endDay, today) : `Till ${formatDay(warranty.endDay)}`].filter(Boolean).join(' · ')}
                        </span>
                      </button>
                    </li>
                  ))}
            </ul>
            <table aria-label="Warranties" className={cn('hidden w-full min-w-[60rem] border-separate border-spacing-0 text-left text-[0.84375rem] md:table', list.isPlaceholderData && 'opacity-60')}>
              <thead>
                <tr>
                  {COLUMNS.map((column) => (
                    <th key={column.label} scope="col" className={cn('sticky top-0 z-10 border-b border-line bg-surface px-3 py-2.5 text-[0.71875rem] font-bold tracking-[0.08em] whitespace-nowrap text-muted uppercase', column.className)}>{column.label}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {!data
                  ? Array.from({ length: 8 }, (_, index) => (
                      <tr key={index}>{COLUMNS.map((column) => <td key={column.label} className={cn(cell, column.className)}><Skeleton className="h-4 w-3/4 rounded-md" /></td>)}</tr>
                    ))
                  : data.warranties.map((warranty) => (
                      <tr key={warranty.id} onClick={() => setOpenId(warranty.id)} className={cn('group cursor-pointer transition-colors', openId === warranty.id ? 'bg-accent-tint' : 'hover:bg-page')}>
                        <td className={cn(cell, 'pl-5')}>
                          <span className="block font-semibold text-ink group-hover:text-accent-ink">{warranty.productSnapshot.name}</span>
                          <span className="text-[0.78125rem] text-muted">{lookups.brand(warranty.brand)} · {warranty.code} · {termLabel(warranty.productSnapshot.warrantyMonths)}</span>
                        </td>
                        <td className={cell}>
                          <span className="block truncate text-ink-2">{warranty.customer.name}</span>
                          <span className="text-[0.78125rem] text-muted">{warranty.customer.city || warranty.customer.code}</span>
                        </td>
                        <td className={cn(cell, 'text-ink-2 tabular-nums')}>{warranty.serialNo || '—'}</td>
                        <td className={cn(cell, 'text-ink-2')}>{formatDay(warranty.purchaseDay)}</td>
                        <td className={cell}>
                          <span className="block text-ink-2">{formatDay(warranty.endDay)}</span>
                          {warranty.status === 'active' && <span className="text-[0.78125rem] text-muted">{endsLabel(warranty.endDay, today)}</span>}
                        </td>
                        <td className={cn(cell, 'pr-5')}><WarrantyStatePill state={warranty.state} /></td>
                      </tr>
                    ))}
              </tbody>
            </table>
          </div>
        )}
        {data?.pagination && data.pagination.total > 0 && (
          <div className="border-t border-line-soft px-5 pt-3">
            <Pagination {...data.pagination} onPageChange={(next) => setParam({ page: next > 1 ? String(next) : null })} itemLabel={data.pagination.total === 1 ? 'warranty' : 'warranties'} />
          </div>
        )}
      </Card>
      <WarrantyDrawer warrantyId={openId} onClose={() => setOpenId(null)} />
      {registering && <RegisterWarrantyDialog open onClose={() => setRegistering(false)} onSaved={(warranty) => setOpenId(warranty.id)} />}
    </div>
  )
}
