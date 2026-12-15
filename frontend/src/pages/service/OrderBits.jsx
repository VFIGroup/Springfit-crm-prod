import { useCustomerOrders } from '../../api/service'
import { AlertIcon, BagIcon, ExternalLinkIcon } from '../../components/icons'
import { EmptyState } from '../../components/ui/EmptyState'
import { Pill } from '../../components/ui/Pill'
import { Skeleton } from '../../components/ui/Skeleton'
import { cn } from '../../lib/cn'
import { focusRing } from '../../lib/styles'
import { formatDay, formatMoney, useServiceLookups } from './serviceFormat'

const PAYMENT = {
  paid: { label: 'Paid', tone: 'mint' },
  pending: { label: 'Payment due', tone: 'sun' },
  authorized: { label: 'Payment authorised', tone: 'sky' },
  partially_paid: { label: 'Part paid', tone: 'sun' },
  partially_refunded: { label: 'Part refunded', tone: 'neutral' },
  refunded: { label: 'Refunded', tone: 'neutral' },
  voided: { label: 'Voided', tone: 'neutral' },
  expired: { label: 'Expired', tone: 'neutral' },
}
const DELIVERY = {
  fulfilled: 'Shipped',
  partial: 'Partly shipped',
  partially_fulfilled: 'Partly shipped',
  unfulfilled: 'Not shipped yet',
  restocked: 'Returned',
}

/** Payment and delivery of an online order, as small pills. */
export function OrderStatus({ order }) {
  if (order.cancelled) return <Pill tone="neutral" size="sm">Cancelled</Pill>
  const payment = PAYMENT[order.financialStatus] ?? { label: order.financialStatus, tone: 'neutral' }
  return (
    <span className="flex flex-wrap items-center gap-1.5">
      <Pill tone={payment.tone} size="sm">{payment.label}</Pill>
      <span className="text-[0.75rem] text-muted">{DELIVERY[order.fulfillmentStatus] ?? order.fulfillmentStatus}</span>
    </span>
  )
}

function ItemLine({ item }) {
  const lookups = useServiceLookups()
  const state = lookups.orderItemState(item.state)
  return (
    <li className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 py-2">
      <span className="flex min-w-0 flex-col">
        <span className="font-semibold break-words">
          {item.title}
          {item.quantity > 1 && <span className="font-normal text-muted"> × {item.quantity}</span>}
        </span>
        <span className="text-[0.75rem] text-muted">{[item.variant, item.sku].filter(Boolean).join(' · ')}</span>
      </span>
      <span className="flex flex-wrap items-center gap-1.5">
        {item.state === 'warranty' && item.warranties.some((w) => w.code) ? (
          <span className="text-[0.75rem] font-semibold text-mint-ink tabular-nums">{item.warranties.map((w) => w.code).filter(Boolean).join(', ')}</span>
        ) : (
          <Pill tone={state.tone} size="sm">{state.label}</Pill>
        )}
      </span>
    </li>
  )
}

function OrderCard({ order }) {
  const lookups = useServiceLookups()
  return (
    <li className="rounded-card border border-line-soft bg-surface px-4 py-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <span className="flex flex-col">
          <span className="font-bold tabular-nums">
            {order.number} <span className="font-normal text-muted">· {lookups.brand(order.brand)}</span>
          </span>
          <span className="text-[0.78125rem] text-muted">
            {formatDay(order.placedDay)} · {formatMoney(order.total)}
          </span>
        </span>
        <OrderStatus order={order} />
      </div>
      <ul className="mt-1 divide-y divide-line-soft text-[0.84375rem]">
        {order.items.map((item, index) => (
          <ItemLine key={`${item.sku}-${index}`} item={item} />
        ))}
      </ul>
      <a
        href={order.adminUrl}
        target="_blank"
        rel="noreferrer"
        className={cn('mt-1 inline-flex items-center gap-1 text-[0.78125rem] font-semibold text-accent-ink hover:underline', focusRing)}
      >
        Open in Shopify <ExternalLinkIcon size={14} />
      </a>
    </li>
  )
}

/** A customer's online store orders, newest first. */
export function CustomerOrders({ customerId }) {
  const orders = useCustomerOrders(customerId)
  if (orders.isError) return <EmptyState icon={AlertIcon} tone="rose" title="Can’t load orders" description={orders.error.message} />
  if (!orders.data) return <Skeleton className="h-40" />
  if (orders.data.length === 0) {
    return <EmptyState icon={BagIcon} title="No online orders" description="Orders from the brand websites show up here by themselves." />
  }
  return (
    <ul className="grid gap-3 xl:grid-cols-2">
      {orders.data.map((order) => (
        <OrderCard key={order.id} order={order} />
      ))}
    </ul>
  )
}
