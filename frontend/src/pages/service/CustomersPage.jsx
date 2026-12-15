import { useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router'
import { useCustomers } from '../../api/service'
import { useAuth } from '../../auth/useAuth'
import { PageHeader } from '../../components/PageHeader'
import { SearchField } from '../../components/SearchField'
import { AlertIcon, ContactIcon, PlusIcon, UploadIcon } from '../../components/icons'
import { Button } from '../../components/ui/Button'
import { buttonStyles } from '../../components/ui/button-styles'
import { Card } from '../../components/ui/Card'
import { EmptyState } from '../../components/ui/EmptyState'
import { Pagination } from '../../components/ui/Pagination'
import { Pill } from '../../components/ui/Pill'
import { Select } from '../../components/ui/Select'
import { Skeleton } from '../../components/ui/Skeleton'
import { Spinner } from '../../components/ui/Spinner'
import { P } from '../../constants/permissions'
import { useDebouncedValue } from '../../hooks/useDebouncedValue'
import { cn } from '../../lib/cn'
import { formatRelativeTime } from '../../lib/format'
import { focusRing } from '../../lib/styles'
import { CustomerDialog } from './CustomerDialog'
import { CUSTOMER_EDITORS, useServiceLookups } from './serviceFormat'

const cell = 'border-b border-line-soft px-3 py-3 align-middle'
const COLUMNS = [
  { label: 'Customer', className: 'pl-5' },
  { label: 'Phone', className: 'w-44' },
  { label: 'City', className: 'w-40' },
  { label: 'Brands', className: 'w-48' },
  { label: 'Warranties', className: 'w-28' },
  { label: 'Last activity', className: 'w-36 pr-5' },
]

/** Everyone who bought from us. Search first: by phone, name, code, email or pincode. */
export function CustomersPage() {
  const { canAny, can } = useAuth()
  const lookups = useServiceLookups()
  const navigate = useNavigate()
  const [params, setParams] = useSearchParams()
  const [search, setSearch] = useState(params.get('q') ?? '')
  const query = useDebouncedValue(search.trim(), 300)
  const page = Number(params.get('page') ?? 1)
  const brand = params.get('brand') ?? ''
  const list = useCustomers({ q: query || undefined, brand: brand || undefined, page, limit: 25 })
  const [adding, setAdding] = useState(false)
  const data = list.data
  const editor = canAny(CUSTOMER_EDITORS)

  const setParam = (changes) =>
    setParams(
      (current) => {
        const next = new URLSearchParams(current)
        for (const [key, value] of Object.entries(changes)) {
          if (!value) next.delete(key)
          else next.set(key, value)
        }
        if (!('page' in changes)) next.delete('page')
        return next
      },
      { replace: true },
    )
  const filtered = Boolean(query || brand)
  const open = (customer) => navigate(`/customers/${customer.id}`)

  return (
    <div data-layout="fill" className="flex flex-col gap-5 lg:min-h-0 lg:flex-1">
      <PageHeader
        title="Customers"
        eyebrow="People who bought from us, their warranties and service history"
        actions={
          <>
            {can(P.CUSTOMER_MANAGE) && (
              <Link to="/customers/import" className={buttonStyles({ variant: 'secondary' })}>
                <UploadIcon size={18} /> Import
              </Link>
            )}
            {editor && (
              <Button onClick={() => setAdding(true)}>
                <PlusIcon size={18} /> Add customer
              </Button>
            )}
          </>
        }
      />

      <Card className="min-w-0 flex-1 gap-4 px-0 pt-4 pb-3 lg:min-h-0">
        <div className="flex flex-wrap items-center gap-2 px-5">
          <SearchField
            label="Search customers"
            placeholder="Phone, name, code, email or pincode"
            value={search}
            onChange={(event) => {
              setSearch(event.target.value)
              setParam({ q: event.target.value })
            }}
            className="h-11 basis-80 [&_input]:text-[0.875rem]"
            autoFocus
          />
          <Select
            variant="filter"
            aria-label="Brand"
            value={brand}
            onChange={(event) => setParam({ brand: event.target.value })}
            className="h-11 text-[0.8125rem]"
            wrapperClassName="w-44"
          >
            <option value="">All brands</option>
            {(lookups.config?.brands ?? []).map((item) => (
              <option key={item.key} value={item.key}>{item.label}</option>
            ))}
          </Select>
          {list.isFetching && list.isPlaceholderData && <Spinner size={18} className="text-accent-ink" />}
        </div>

        {list.isError ? (
          <EmptyState icon={AlertIcon} tone="rose" title="Can’t load customers" description={list.error.message} />
        ) : data && data.customers.length === 0 ? (
          <EmptyState
            icon={ContactIcon}
            title={filtered ? 'No customer matches' : 'No customers yet'}
            description={
              filtered
                ? 'Check the number, or search by name. You can add them as a new customer.'
                : 'Import your customer list, or add customers as they call.'
            }
            action={
              editor && (
                <Button onClick={() => setAdding(true)}>
                  <PlusIcon size={18} /> Add customer
                </Button>
              )
            }
          />
        ) : (
          <div className="overflow-auto px-2 scrollbar-thin lg:min-h-48 lg:flex-1">
            <ul aria-label="Customers" className={cn('flex flex-col md:hidden', list.isPlaceholderData && 'opacity-60')}>
              {!data
                ? Array.from({ length: 6 }, (_, index) => (
                    <li key={index} className="border-b border-line-soft px-3 py-3.5">
                      <Skeleton className="h-10 rounded-lg" />
                    </li>
                  ))
                : data.customers.map((customer) => (
                    <li key={customer.id} className="border-b border-line-soft last:border-0">
                      <button type="button" onClick={() => open(customer)} className={cn('flex w-full cursor-pointer flex-col gap-1 rounded-xl px-3 py-3 text-left hover:bg-page', focusRing)}>
                        <span className="flex items-start justify-between gap-3">
                          <span className="min-w-0 font-semibold text-ink">{customer.name}</span>
                          <span className="flex-none text-[0.78125rem] text-muted tabular-nums">{customer.code}</span>
                        </span>
                        <span className="text-[0.8125rem] text-ink-2 tabular-nums">
                          {customer.phone}
                          {customer.city && <span className="text-muted"> · {customer.city}</span>}
                        </span>
                        <span className="text-[0.78125rem] text-muted">
                          {customer.warrantyCount > 0 ? `${customer.warrantyCount} warrant${customer.warrantyCount === 1 ? 'y' : 'ies'}` : 'No warranties'}
                          {customer.brands.length > 0 && ` · ${customer.brands.map(lookups.brand).join(', ')}`}
                        </span>
                      </button>
                    </li>
                  ))}
            </ul>
            <table aria-label="Customers" className={cn('hidden w-full min-w-[56rem] border-separate border-spacing-0 text-left text-[0.84375rem] md:table', list.isPlaceholderData && 'opacity-60')}>
              <thead>
                <tr>
                  {COLUMNS.map((column) => (
                    <th key={column.label} scope="col" className={cn('sticky top-0 z-10 border-b border-line bg-surface px-3 py-2.5 text-[0.71875rem] font-bold tracking-[0.08em] whitespace-nowrap text-muted uppercase', column.className)}>
                      {column.label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {!data
                  ? Array.from({ length: 8 }, (_, index) => (
                      <tr key={index}>
                        {COLUMNS.map((column) => (
                          <td key={column.label} className={cn(cell, column.className)}>
                            <Skeleton className="h-4 w-3/4 rounded-md" />
                          </td>
                        ))}
                      </tr>
                    ))
                  : data.customers.map((customer) => (
                      <tr key={customer.id} onClick={() => open(customer)} className="group cursor-pointer transition-colors hover:bg-page">
                        <td className={cn(cell, 'pl-5')}>
                          <Link to={`/customers/${customer.id}`} onClick={(event) => event.stopPropagation()} className={cn('block font-semibold text-ink group-hover:text-accent-ink', focusRing)}>
                            {customer.name}
                          </Link>
                          <span className="text-[0.78125rem] text-muted tabular-nums">{customer.code}</span>
                        </td>
                        <td className={cn(cell, 'text-ink-2 tabular-nums')}>{customer.phone}</td>
                        <td className={cn(cell, 'text-ink-2')}>{customer.city || '—'}</td>
                        <td className={cell}>
                          <span className="flex flex-wrap gap-1">
                            {customer.brands.length === 0 ? <span className="text-muted">—</span> : customer.brands.map((key) => <Pill key={key} size="sm" tone="plain" className="border border-line">{lookups.brand(key)}</Pill>)}
                          </span>
                        </td>
                        <td className={cn(cell, 'text-ink-2 tabular-nums')}>{customer.warrantyCount}</td>
                        <td className={cn(cell, 'pr-5 text-ink-2')}>{formatRelativeTime(customer.lastActivityAt)}</td>
                      </tr>
                    ))}
              </tbody>
            </table>
          </div>
        )}

        {data?.pagination && data.pagination.total > 0 && (
          <div className="border-t border-line-soft px-5 pt-3">
            <Pagination {...data.pagination} onPageChange={(next) => setParam({ page: next > 1 ? String(next) : null })} itemLabel={data.pagination.total === 1 ? 'customer' : 'customers'} />
          </div>
        )}
      </Card>

      {adding && <CustomerDialog open onClose={() => setAdding(false)} onSaved={open} />}
    </div>
  )
}
