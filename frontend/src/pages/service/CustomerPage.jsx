import { useState } from 'react'
import { Link, useParams } from 'react-router'
import { useCustomer, useCustomerEmailPreference, useCustomerLeads, useCustomerTimeline, useTickets } from '../../api/service'
import { useAuth } from '../../auth/useAuth'
import { PageHeader } from '../../components/PageHeader'
import { AlertIcon, ChevronLeftIcon, PencilIcon, PlusIcon, ShieldCheckIcon, TicketIcon } from '../../components/icons'
import { useToast } from '../../components/toast/useToast'
import { Button } from '../../components/ui/Button'
import { ButtonLink } from '../../components/ui/ButtonLink'
import { Card } from '../../components/ui/Card'
import { EmptyState } from '../../components/ui/EmptyState'
import { Pill } from '../../components/ui/Pill'
import { Skeleton } from '../../components/ui/Skeleton'
import { Switch } from '../../components/ui/Switch'
import { P } from '../../constants/permissions'
import { useNow } from '../../hooks/useNow'
import { cn } from '../../lib/cn'
import { formatDate } from '../../lib/format'
import { focusRing } from '../../lib/styles'
import { LeadViewTabs } from '../leads/LeadViewTabs'
import { useLeadLookups } from '../leads/leadFormat'
import { ContactReveal } from './ContactReveal'
import { CustomerDialog } from './CustomerDialog'
import { CustomerOrders } from './OrderBits'
import { RegisterWarrantyDialog } from './RegisterWarrantyDialog'
import { CUSTOMER_EDITORS, TICKET_WORKERS, useServiceLookups } from './serviceFormat'
import { ServiceTimeline } from './ServiceTimeline'
import { SlaChip, TicketStatusPill } from './TicketBits'
import { WarrantyCard } from './WarrantyBits'
import { WarrantyDrawer } from './WarrantyDrawer'

/** One customer: contact details (masked until revealed), what they bought, and their history. */
export function CustomerPage() {
  const { customerId } = useParams()
  const customer = useCustomer(customerId)
  const data = customer.data

  if (customer.isError) {
    return (
      <Card>
        <EmptyState icon={AlertIcon} tone="rose" title="Can’t open this customer" description={customer.error.message} action={<Link to="/customers" className="font-semibold text-accent-ink hover:underline">Back to customers</Link>} />
      </Card>
    )
  }
  if (!data) {
    return (
      <div className="flex flex-col gap-5">
        <Skeleton className="h-12 w-72" />
        <div className="grid gap-5 lg:grid-cols-[22rem_1fr]">
          <Skeleton className="h-80 rounded-section" />
          <Skeleton className="h-80 rounded-section" />
        </div>
      </div>
    )
  }
  return <CustomerView key={data.customer.id} data={data} />
}

function CustomerView({ data }) {
  const { customer, warranties } = data
  const { can, canAny } = useAuth()
  const lookups = useServiceLookups()
  const toast = useToast()
  const emailPreference = useCustomerEmailPreference()
  const [tab, setTab] = useState('warranties')
  const [dialog, setDialog] = useState(null) // 'edit' | 'warranty'
  const [openWarranty, setOpenWarranty] = useState(null)
  const editor = canAny(CUSTOMER_EDITORS)
  const showLeads = can(P.LEAD_VIEW)

  const showTickets = canAny(TICKET_WORKERS)
  const tabs = [
    { key: 'warranties', label: 'Warranties' },
    { key: 'orders', label: 'Orders' },
    ...(showTickets ? [{ key: 'tickets', label: 'Tickets' }] : []),
    { key: 'timeline', label: 'History' },
    ...(showLeads ? [{ key: 'leads', label: 'Leads' }] : []),
  ]
  const live = warranties.filter((warranty) => warranty.status !== 'cancelled')

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-2">
        <Link to="/customers" className={cn('flex w-fit items-center gap-1 text-[0.8125rem] font-semibold text-muted hover:text-ink', focusRing)}>
          <ChevronLeftIcon size={16} /> Customers
        </Link>
        <PageHeader
          title={customer.name}
          eyebrow={[customer.code, customer.city, customer.state].filter(Boolean).join(' · ')}
          badge={customer.brands.map((key) => <Pill key={key} tone="plain" size="sm" className="border border-line">{lookups.brand(key)}</Pill>)}
          actions={
            editor && (
              <>
                <Button variant="secondary" onClick={() => setDialog('edit')}>
                  <PencilIcon size={17} /> Edit
                </Button>
                <Button onClick={() => setDialog('warranty')}>
                  <PlusIcon size={18} /> Register warranty
                </Button>
              </>
            )
          }
        />
      </div>

      <div className="grid items-start gap-5 lg:grid-cols-[22rem_1fr]">
        <Card className="gap-5 px-5 py-5">
          <h2 className="text-[0.9375rem] font-bold">Contact</h2>
          <ContactReveal customer={customer} />
          {customer.email && (
            <div className="flex items-center justify-between gap-3 border-t border-line-soft pt-4">
              <span className="flex flex-col">
                <span className="text-[0.84375rem] font-semibold">Service emails</span>
                <span className="text-[0.75rem] text-muted">Ticket and claim updates by email</span>
              </span>
              <Switch
                checked={customer.emailUpdates}
                disabled={!editor || emailPreference.isPending}
                label="Service emails"
                onChange={(on) =>
                  emailPreference.mutate(
                    { id: customer.id, emailUpdates: on },
                    { onSuccess: () => toast.success(on ? 'Emails on' : 'Emails off', customer.name), onError: (error) => toast.error('Couldn’t change it', error.message) },
                  )
                }
              />
            </div>
          )}
          {customer.notes && <p className="rounded-control bg-page px-3.5 py-3 text-[0.84375rem] whitespace-pre-line">{customer.notes}</p>}
          <p className="border-t border-line-soft pt-4 text-[0.75rem] text-muted">
            {lookups.source(customer.source)} · since {formatDate(customer.createdAt)}
          </p>
        </Card>

        <Card className="min-w-0 gap-4 px-4 py-4 sm:px-5">
          <LeadViewTabs label="Customer sections" views={tabs} value={tab} onChange={setTab} small counts={{ warranties: { count: live.length } }} />
          {tab === 'warranties' &&
            (live.length === 0 ? (
              <EmptyState icon={ShieldCheckIcon} title="No warranties yet" description="Register what they bought to see how long it’s covered." action={editor && <Button onClick={() => setDialog('warranty')}><PlusIcon size={18} /> Register warranty</Button>} />
            ) : (
              <div className="grid gap-3 xl:grid-cols-2">
                {live.map((warranty) => (
                  <WarrantyCard key={warranty.id} warranty={warranty} onOpen={() => setOpenWarranty(warranty.id)} />
                ))}
              </div>
            ))}
          {tab === 'orders' && <CustomerOrders customerId={customer.id} />}
          {tab === 'tickets' && <CustomerTickets customerId={customer.id} />}
          {tab === 'timeline' && <Timeline customerId={customer.id} />}
          {tab === 'leads' && <CustomerLeads customerId={customer.id} />}
        </Card>
      </div>

      <WarrantyDrawer warrantyId={openWarranty} onClose={() => setOpenWarranty(null)} />
      {dialog === 'edit' && <CustomerDialog open customer={customer} onClose={() => setDialog(null)} />}
      {dialog === 'warranty' && <RegisterWarrantyDialog open customer={customer} onClose={() => setDialog(null)} onSaved={(warranty) => setOpenWarranty(warranty.id)} />}
    </div>
  )
}

function Timeline({ customerId }) {
  const timeline = useCustomerTimeline(customerId)
  if (timeline.isError) return <EmptyState icon={AlertIcon} tone="rose" title="Can’t load the history" description={timeline.error.message} />
  if (!timeline.data) return <Skeleton className="h-40" />
  return <ServiceTimeline events={timeline.data.events} showTicket />
}

/** The customer's tickets, newest first, with a button to log another. */
function CustomerTickets({ customerId }) {
  const tickets = useTickets({ customer: customerId, view: 'all', limit: 50 })
  const now = useNow()
  const lookups = useServiceLookups()
  if (tickets.isError) return <EmptyState icon={AlertIcon} tone="rose" title="Can’t load tickets" description={tickets.error.message} />
  if (!tickets.data) return <Skeleton className="h-40" />
  const newButton = (
    <ButtonLink to={`/tickets/new?customer=${customerId}`} variant="secondary" size="sm" className="w-fit">
      <PlusIcon size={16} /> New ticket
    </ButtonLink>
  )
  if (tickets.data.tickets.length === 0) {
    return <EmptyState icon={TicketIcon} title="No tickets" description="Requests and complaints from this customer show up here." action={newButton} />
  }
  return (
    <div className="flex flex-col gap-3">
      {newButton}
      <ul className="flex flex-col">
        {tickets.data.tickets.map((ticket) => (
          <li key={ticket.id} className="border-b border-line-soft last:border-0">
            <Link to={`/tickets/${ticket.id}`} className={cn('flex flex-col gap-1 rounded-xl px-2 py-3 hover:bg-page', focusRing)}>
              <span className="flex items-start justify-between gap-3">
                <span className="min-w-0 font-semibold break-words text-ink">{ticket.subject}</span>
                <SlaChip ticket={ticket} now={now} className="flex-none" />
              </span>
              <span className="flex flex-wrap items-center gap-1.5 text-[0.78125rem] text-muted">
                <span><span className="tabular-nums">{ticket.number}</span> · {lookups.ticketCategory(ticket.category)} · {formatDate(ticket.createdAt)}</span>
                <TicketStatusPill ticket={ticket} />
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  )
}

function CustomerLeads({ customerId }) {
  const leads = useCustomerLeads(customerId)
  const lookups = useLeadLookups()
  if (!leads.data) return <Skeleton className="h-32" />
  if (leads.data.length === 0) return <p className="px-1 py-6 text-center text-[0.84375rem] text-muted">No leads from this customer’s numbers that you can see.</p>
  return (
    <ul className="flex flex-col">
      {leads.data.map((lead) => {
        const status = lookups.status(lead.status)
        return (
          <li key={lead.id} className="border-b border-line-soft last:border-0">
            <Link to={`/leads?lead=${lead.id}`} className={cn('flex items-center justify-between gap-3 rounded-xl px-2 py-3 hover:bg-page', focusRing)}>
              <span className="flex min-w-0 flex-col">
                <span className="truncate font-semibold">{lookups.brand(lead.brand)}{lead.interest && <span className="font-normal text-muted"> · {lead.interest}</span>}</span>
                <span className="text-[0.78125rem] text-muted">{formatDate(lead.receivedAt)}{lead.assignedTo?.name && ` · ${lead.assignedTo.name}`}</span>
              </span>
              <Pill tone={status.tone} size="sm">{status.label}</Pill>
            </Link>
          </li>
        )
      })}
    </ul>
  )
}
