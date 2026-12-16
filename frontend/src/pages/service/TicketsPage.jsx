import { useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router'
import { useTicketAction, useTickets } from '../../api/service'
import { useAuth } from '../../auth/useAuth'
import { PageHeader } from '../../components/PageHeader'
import { SearchField } from '../../components/SearchField'
import { AlertIcon, PlusIcon, SlidersIcon, TicketIcon } from '../../components/icons'
import { useToast } from '../../components/toast/useToast'
import { Button } from '../../components/ui/Button'
import { ButtonLink } from '../../components/ui/ButtonLink'
import { Card } from '../../components/ui/Card'
import { EmptyState } from '../../components/ui/EmptyState'
import { Pagination } from '../../components/ui/Pagination'
import { Select } from '../../components/ui/Select'
import { Skeleton } from '../../components/ui/Skeleton'
import { Spinner } from '../../components/ui/Spinner'
import { P } from '../../constants/permissions'
import { useDebouncedValue } from '../../hooks/useDebouncedValue'
import { useNow } from '../../hooks/useNow'
import { cn } from '../../lib/cn'
import { formatRelativeTime } from '../../lib/format'
import { focusRing } from '../../lib/styles'
import { LeadViewTabs } from '../leads/LeadViewTabs'
import { ServiceSettingsDialog } from './ServiceSettingsDialog'
import { useServiceLookups } from './serviceFormat'
import { PriorityPill, SlaChip, TicketStatusPill } from './TicketBits'

const TABS = [
  { key: 'mine', label: 'Mine' },
  { key: 'queue', label: 'Team queue', hint: 'Not taken yet' },
  { key: 'pending', label: 'Pending', hint: 'Waiting on others' },
  { key: 'overdue', label: 'Overdue' },
  { key: 'open', label: 'All open' },
  { key: 'closed', label: 'Closed' },
  { key: 'all', label: 'All' },
]
const cell = 'border-b border-line-soft px-3 py-3 align-middle'
const COLUMNS = [
  { label: 'Ticket', className: 'pl-5' },
  { label: 'Customer', className: 'w-48' },
  { label: 'Product', className: 'w-52' },
  { label: 'With', className: 'w-40' },
  { label: 'Stage', className: 'w-44' },
  { label: 'Time', className: 'w-36 pr-5' },
]

const EMPTY = {
  mine: ['Nothing on your plate', 'Tickets you log or take show up here.'],
  queue: ['The queue is empty', 'New tickets nobody has taken yet wait here.'],
  pending: ['Nothing pending', 'Tickets waiting for packed images or for the customer show up here. Their clock is paused.'],
  overdue: ['Nothing overdue', 'Every open ticket is within its time.'],
}

/** Customers' requests and complaints. CCEs start on their own; managers on everything open. */
export function TicketsPage() {
  const { can } = useAuth()
  const manager = can(P.SERVICE_MANAGE)
  const lookups = useServiceLookups()
  const navigate = useNavigate()
  const toast = useToast()
  const take = useTicketAction()
  const [params, setParams] = useSearchParams()
  const [search, setSearch] = useState(params.get('q') ?? '')
  const [settingsOpen, setSettingsOpen] = useState(false)
  const query = useDebouncedValue(search.trim(), 300)
  const view = params.get('view') ?? (manager ? 'open' : 'mine')
  const brand = params.get('brand') ?? ''
  const category = params.get('category') ?? ''
  const status = params.get('status') ?? ''
  const page = Number(params.get('page') ?? 1)
  const list = useTickets({ view, q: query || undefined, brand: brand || undefined, category: category || undefined, status: status || undefined, page, limit: 25 })
  const data = list.data
  const now = useNow()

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
  const counts = data?.counts && Object.fromEntries(Object.entries(data.counts).map(([key, count]) => [key, { count }]))
  const filtered = Boolean(query || brand || category || status)

  const takeTicket = (ticket, event) => {
    event.stopPropagation()
    take.mutate(
      { id: ticket.id, action: 'take' },
      {
        onSuccess: () => {
          toast.success(`${ticket.number} is yours`)
          navigate(`/tickets/${ticket.id}`)
        },
        onError: (error) => toast.error('Couldn’t take it', error.message),
      },
    )
  }

  const empty = EMPTY[view] ?? ['No tickets', 'Log a ticket when a customer calls, writes or walks in.']

  return (
    <div data-layout="fill" className="flex flex-col gap-5 pb-20 md:pb-0 lg:min-h-0 lg:flex-1">
      <PageHeader
        title="Tickets"
        eyebrow="Customers’ requests and complaints, and how long each has left"
        actions={
          <div className="flex items-center gap-2">
            {manager && (
              <Button variant="secondary" onClick={() => setSettingsOpen(true)} aria-label="Service settings">
                <SlidersIcon size={17} /> <span className="hidden sm:inline">Settings</span>
              </Button>
            )}
            <ButtonLink to="/tickets/new" className="hidden md:inline-flex">
              <PlusIcon size={18} /> New ticket
            </ButtonLink>
          </div>
        }
      />
      <Card className="min-w-0 flex-1 gap-4 px-0 pt-4 pb-3 lg:min-h-0">
        <div className="flex flex-col gap-3 px-5">
          <LeadViewTabs label="Tickets" views={TABS} value={view} counts={counts} onChange={(key) => setParam({ view: key })} small />
          <div className="flex flex-wrap items-center gap-2">
            <SearchField
              label="Search tickets"
              placeholder="T- number, phone or name"
              value={search}
              onChange={(event) => {
                setSearch(event.target.value)
                setParam({ q: event.target.value })
              }}
              className="h-10 basis-72 gap-2 px-3.5 [&_input]:text-[0.8125rem]"
            />
            <Select variant="filter" aria-label="Brand" value={brand} onChange={(event) => setParam({ brand: event.target.value })} className="h-10 text-[0.8125rem]" wrapperClassName="w-40">
              <option value="">All brands</option>
              {(lookups.config?.brands ?? []).map((item) => <option key={item.key} value={item.key}>{item.label}</option>)}
            </Select>
            <Select variant="filter" aria-label="Nature of complaint" value={category} onChange={(event) => setParam({ category: event.target.value })} className="h-10 text-[0.8125rem]" wrapperClassName="w-56">
              <option value="">Every nature of complaint</option>
              {(lookups.config?.ticketCategories ?? []).map((item) => <option key={item.key} value={item.key}>{item.label}</option>)}
            </Select>
            <Select variant="filter" aria-label="Stage" value={status} onChange={(event) => setParam({ status: event.target.value })} className="h-10 text-[0.8125rem]" wrapperClassName="w-48">
              <option value="">Every stage</option>
              {(lookups.config?.ticketStatusGroups ?? []).map((group) => (
                <optgroup key={group.key} label={group.label}>
                  {(lookups.config?.ticketStatuses ?? []).filter((item) => item.group === group.key).map((item) => <option key={item.key} value={item.key}>{item.label}</option>)}
                </optgroup>
              ))}
            </Select>
            {list.isFetching && list.isPlaceholderData && <Spinner size={18} className="text-accent-ink" />}
          </div>
        </div>

        {list.isError ? (
          <EmptyState icon={AlertIcon} tone="rose" title="Can’t load tickets" description={list.error.message} />
        ) : data && data.tickets.length === 0 ? (
          <EmptyState icon={TicketIcon} title={filtered ? 'No tickets match' : empty[0]} description={filtered ? 'Check the number or name and try again.' : empty[1]} />
        ) : (
          <div className="overflow-auto px-2 scrollbar-thin lg:min-h-48 lg:flex-1">
            <ul aria-label="Tickets" className={cn('flex flex-col md:hidden', list.isPlaceholderData && 'opacity-60')}>
              {!data
                ? Array.from({ length: 6 }, (_, index) => <li key={index} className="border-b border-line-soft px-3 py-3.5"><Skeleton className="h-14 rounded-lg" /></li>)
                : data.tickets.map((ticket) => (
                    <li key={ticket.id} className="border-b border-line-soft last:border-0">
                      <div
                        role="link"
                        tabIndex={0}
                        onClick={() => navigate(`/tickets/${ticket.id}`)}
                        onKeyDown={(event) => event.key === 'Enter' && navigate(`/tickets/${ticket.id}`)}
                        className={cn('flex w-full cursor-pointer flex-col gap-1.5 rounded-xl px-3 py-3 text-left hover:bg-page', focusRing)}
                      >
                        <span className="flex items-start justify-between gap-3">
                          <span className="min-w-0 font-semibold break-words text-ink">{ticket.subject}</span>
                          <SlaChip ticket={ticket} now={now} className="flex-none" />
                        </span>
                        <span className="text-[0.8125rem] text-ink-2">
                          {ticket.customer?.name}
                          {ticket.customer?.city && <span className="text-muted"> · {ticket.customer.city}</span>}
                        </span>
                        {ticket.product && (
                          <span className="text-[0.78125rem] text-muted">
                            {[ticket.product, ticket.item?.size, ticket.item?.quantity > 1 && `Qty ${ticket.item.quantity}`].filter(Boolean).join(' · ')}
                          </span>
                        )}
                        <span className="flex flex-wrap items-center gap-1.5 text-[0.78125rem] text-muted">
                          <span><span className="tabular-nums">{ticket.number}</span> · {lookups.ticketCategory(ticket.category)}</span>
                          <TicketStatusPill ticket={ticket} />
                          <PriorityPill priority={ticket.priority} />
                          {ticket.escalated && ticket.isOpen && <span className="font-semibold text-rose-ink">Escalated</span>}
                        </span>
                        {ticket.isOpen && !ticket.assignedTo && (
                          <Button size="sm" variant="secondary" className="mt-1 w-fit" loading={take.isPending && take.variables?.id === ticket.id} onClick={(event) => takeTicket(ticket, event)}>
                            Take it
                          </Button>
                        )}
                      </div>
                    </li>
                  ))}
            </ul>
            <table aria-label="Tickets" className={cn('hidden w-full min-w-[68rem] border-separate border-spacing-0 text-left text-[0.84375rem] md:table', list.isPlaceholderData && 'opacity-60')}>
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
                  : data.tickets.map((ticket) => (
                      <tr key={ticket.id} onClick={() => navigate(`/tickets/${ticket.id}`)} className="group cursor-pointer transition-colors hover:bg-page">
                        <td className={cn(cell, 'pl-5')}>
                          <span className="block font-semibold text-ink group-hover:text-accent-ink">{ticket.subject}</span>
                          <span className="flex flex-wrap items-center gap-1.5 text-[0.78125rem] text-muted">
                            <span><span className="tabular-nums">{ticket.number}</span> · {lookups.brand(ticket.brand)} · {lookups.ticketCategory(ticket.category)}</span>
                            <PriorityPill priority={ticket.priority} />
                            {ticket.escalated && ticket.isOpen && <span className="font-semibold text-rose-ink">Escalated</span>}
                          </span>
                        </td>
                        <td className={cell}>
                          <span className="block truncate text-ink-2">{ticket.customer?.name}</span>
                          <span className="text-[0.78125rem] text-muted">{ticket.customer?.city || ticket.customer?.code}</span>
                        </td>
                        <td className={cell}>
                          {ticket.product ? (
                            <>
                              <span className="block truncate text-ink-2">{ticket.product}</span>
                              <span className="text-[0.78125rem] text-muted">{[ticket.item?.size, `Qty ${ticket.item?.quantity ?? 1}`].filter(Boolean).join(' · ')}</span>
                            </>
                          ) : (
                            <span className="text-muted">—</span>
                          )}
                        </td>
                        <td className={cell}>
                          {ticket.assignedTo ? (
                            <span className="text-ink-2">{ticket.assignedTo.name}</span>
                          ) : ticket.isOpen ? (
                            <Button size="sm" variant="secondary" loading={take.isPending && take.variables?.id === ticket.id} onClick={(event) => takeTicket(ticket, event)}>Take it</Button>
                          ) : (
                            <span className="text-muted">—</span>
                          )}
                        </td>
                        <td className={cell}><TicketStatusPill ticket={ticket} /></td>
                        <td className={cn(cell, 'pr-5')}>
                          <SlaChip ticket={ticket} now={now} />
                          <span className="mt-0.5 block text-[0.75rem] text-muted">{ticket.isOpen ? `Logged ${formatRelativeTime(ticket.createdAt)}` : `Closed ${formatRelativeTime(ticket.lastActivityAt)}`}</span>
                        </td>
                      </tr>
                    ))}
              </tbody>
            </table>
          </div>
        )}
        {data?.pagination && data.pagination.total > 0 && (
          <div className="border-t border-line-soft px-5 pt-3">
            <Pagination {...data.pagination} onPageChange={(next) => setParam({ page: next > 1 ? String(next) : null })} itemLabel={data.pagination.total === 1 ? 'ticket' : 'tickets'} />
          </div>
        )}
      </Card>

      {/* Phones: the main action sits at the bottom, under the thumb. */}
      <div className="fixed inset-x-0 bottom-0 z-20 border-t border-line-soft bg-surface/95 px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] backdrop-blur md:hidden">
        <ButtonLink to="/tickets/new" className="w-full">
          <PlusIcon size={18} /> New ticket
        </ButtonLink>
      </div>
      {settingsOpen && <ServiceSettingsDialog onClose={() => setSettingsOpen(false)} />}
    </div>
  )
}
