import { Link } from 'react-router'
import { formatDateTime } from '../../lib/format'
import { formatDay, TICKET_FIELD_LABELS, useServiceLookups } from './serviceFormat'

const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`

const ORDER_CHANGE = { fulfilled: 'shipped', partial: 'partly shipped', partially_fulfilled: 'partly shipped', paid: 'paid', refunded: 'refunded' }

/** One line per event (customer history and ticket timeline). `lookups` turns keys into labels. */
const EVENT_TEXT = {
  customer_created: (event) =>
    event.data?.via === 'shopify'
      ? `Added as a customer from online order ${event.data.order ?? ''}`
      : event.data?.via === 'lead'
        ? 'Added as a customer from a sale'
        : 'Added as a customer',
  lead_sale: (event) =>
    `Bought ${(event.data?.items ?? []).map((item) => `${item.name}${item.quantity > 1 ? ` × ${item.quantity}` : ''}`).join(', ')}${
      event.data?.total ? ` · ₹${Number(event.data.total).toLocaleString('en-IN')}` : ''
    } (sale from a lead)`,
  customer_imported: () => 'Imported from a spreadsheet',
  customer_updated: (event) => `Details changed: ${(event.data?.fields ?? []).join(', ')}`,
  contact_revealed: () => 'Contact details viewed',
  email_preference: (event) =>
    event.data?.emailUpdates ? 'Service emails turned on' : `Service emails turned off${event.data?.via === 'link' ? ' (by the customer, from an email)' : ''}`,
  warranty_registered: (event) => `Warranty ${event.data?.code ?? ''} registered${event.data?.product ? ` · ${event.data.product}` : ''}`,
  warranty_updated: (event) => `Warranty ${event.warranty?.code ?? ''} changed: ${(event.data?.fields ?? []).join(', ')}`,
  warranty_voided: (event) => `Warranty ${event.data?.code ?? ''} made void`,
  warranty_cancelled: (event) => `Warranty ${event.data?.code ?? ''} cancelled`,
  warranty_replaced: (event) => `Warranty ${event.data?.code ?? ''} replaced`,

  ticket_created: (event, lookups) => `Ticket logged · ${lookups.ticketCategory(event.data?.category)} · by ${lookups.ticketChannel(event.data?.channel).toLowerCase()}`,
  ticket_assigned: (event) => (event.data?.to ? `Given to ${event.data.to}${event.data.auto ? ' (shared out automatically)' : ''}` : 'Put back in the team queue'),
  ticket_taken: () => 'Took the ticket',
  ticket_updated: (event) => `Changed ${(event.data?.fields ?? []).map((field) => TICKET_FIELD_LABELS[field] ?? field).join(', ')}`,
  ticket_note: (event) => (event.data?.contacted ? 'Note · contacted the customer' : 'Note'),
  ticket_call: (event, lookups) => `Call · ${lookups.callOutcome(event.data?.outcome)}`,
  ticket_status: (event, lookups) => {
    const parts = [`${lookups.ticketStatus(event.data?.from).label} → ${lookups.ticketStatus(event.data?.to).label}`]
    if (event.data?.pickupPartner) parts.push(lookups.pickupPartner(event.data.pickupPartner))
    if (event.data?.pausedMinutes) {
      const minutes = event.data.pausedMinutes
      parts.push(`clock was paused ${minutes >= 120 ? `${Math.round(minutes / 60)} h` : `${minutes} min`}`)
    }
    if (event.data?.auto) parts.push('automatic')
    return `Stage · ${parts.join(' · ')}`
  },
  ticket_escalated: () => 'Overdue · escalated to the service manager',
  ticket_closed: (event, lookups) => `Closed · ${lookups.resolution(event.data?.resolution)}${event.data?.met === false ? ' · late' : ''}`,
  ticket_reopened: () => 'Reopened',
  ticket_attachment: (event) => `Added ${plural(event.data?.count ?? 1, 'file')}`,
  visit_scheduled: (event) => `Visit planned · ${event.data?.to ?? 'field executive'}${event.data?.day ? ` · ${formatDay(event.data.day)}` : ''}`,
  visit_changed: (event) => `Visit moved · ${event.data?.to ?? 'field executive'}${event.data?.day ? ` · ${formatDay(event.data.day)}` : ''}`,
  visit_cancelled: () => 'Visit cancelled',
  visit_checked_in: () => 'Field executive checked in at the customer',
  visit_reported: (event) => `Visit report · ${event.data?.outcomeLabel ?? 'sent'}${event.data?.photos ? ` · ${plural(event.data.photos, 'photo')}` : ''}`,
  visit_missed: (event) => `Visit missed${event.data?.who ? ` · ${event.data.who}` : ''}${event.data?.day ? ` · ${formatDay(event.data.day)}` : ''}`,
  order_received: (event, lookups) =>
    `Online order ${event.data?.number ?? ''} · ${lookups.brand(event.data?.brand)}${event.data?.items?.length ? ` · ${event.data.items.join(', ')}` : ''}`,
  order_updated: (event) =>
    event.data?.cancelled
      ? `Online order ${event.data?.number ?? ''} cancelled`
      : `Online order ${event.data?.number ?? ''} · ${ORDER_CHANGE[event.data?.fulfillmentStatus] ?? ORDER_CHANGE[event.data?.financialStatus] ?? 'updated'}`,
  email_sent: (event) => `Emailed the customer (${event.data?.kind === 'ticket_closed' ? 'ticket closed' : 'ticket logged'})${event.data?.to ? ` at ${event.data.to}` : ''}`,
}

const TONES = {
  ticket_escalated: 'bg-rose-solid/70 ring-rose',
  ticket_closed: 'bg-mint-solid/70 ring-mint',
  ticket_call: 'bg-sky-solid/70 ring-sky',
  email_sent: 'bg-sky-solid/70 ring-sky',
  ticket_status: 'bg-lavender-solid/70 ring-lavender',
  visit_reported: 'bg-mint-solid/70 ring-mint',
  visit_missed: 'bg-rose-solid/70 ring-rose',
  visit_scheduled: 'bg-sky-solid/70 ring-sky',
  order_received: 'bg-mint-solid/70 ring-mint',
}

/** A list of service events, newest first. `showTicket` adds a link to the ticket (customer history). */
export function ServiceTimeline({ events, showTicket = false }) {
  const lookups = useServiceLookups()
  if (events.length === 0) return <p className="px-1 py-6 text-center text-[0.84375rem] text-muted">Nothing yet.</p>
  return (
    <ol className="flex flex-col">
      {events.map((event) => (
        <li key={event.id} className="relative flex gap-3 pb-4 pl-1 last:pb-0">
          <span className={`mt-1.5 size-2.5 flex-none rounded-full ring-4 ${TONES[event.type] ?? 'bg-accent/60 ring-accent-tint'}`} />
          <span className="flex min-w-0 flex-col gap-0.5">
            <span className="text-[0.875rem] text-ink">
              {showTicket && event.ticket?.number && (
                <>
                  <Link to={`/tickets/${event.ticket.id}`} className="font-semibold text-accent-ink tabular-nums hover:underline">{event.ticket.number}</Link>{' · '}
                </>
              )}
              {(EVENT_TEXT[event.type] ?? (() => event.type))(event, lookups)}
            </span>
            {event.note && <span className="text-[0.8125rem] break-words whitespace-pre-line text-ink-2">{event.note}</span>}
            <span className="text-[0.75rem] text-muted">{[event.actor?.name ?? 'System', formatDateTime(event.at)].join(' · ')}</span>
          </span>
        </li>
      ))}
    </ol>
  )
}
