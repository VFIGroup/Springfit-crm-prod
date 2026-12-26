import { Link } from 'react-router'
import { useShopifyIntegration } from '../../../api/integrations'
import { useLeadConfig } from '../../../api/leads'
import { AlertIcon, BagIcon } from '../../../components/icons'
import { Card, CardHeader } from '../../../components/ui/Card'
import { EmptyState } from '../../../components/ui/EmptyState'
import { Pill } from '../../../components/ui/Pill'
import { Skeleton } from '../../../components/ui/Skeleton'
import { formatRelativeTime, plural } from '../../../lib/format'

/** Online stores (Shopify): each brand store's health. Stores are set up in the server settings. */
export function ShopifyCard() {
  const { data, isPending, isError, error } = useShopifyIntegration()
  const { data: leadConfig } = useLeadConfig()
  const brandLabel = (key) => leadConfig?.brands?.find((brand) => brand.key === key)?.label ?? key

  return (
    <Card className="gap-4 px-0 py-0">
      <CardHeader
        className="px-6 pt-6"
        title="Online stores (Shopify)"
        subtitle="Orders from the brand websites come in live: the buyer becomes a customer, and each item gets its warranty."
      />
      {isPending ? (
        <div className="px-6 pb-6"><Skeleton className="h-20" /></div>
      ) : isError ? (
        <EmptyState icon={AlertIcon} tone="rose" title="Couldn’t load the stores" description={error.message} />
      ) : data.stores.length === 0 ? (
        <EmptyState
          icon={BagIcon}
          title="No stores connected"
          description="Each brand store needs a private Shopify app. The steps are in docs/account-management.md (Shopify orders)."
          className="pb-6"
        />
      ) : (
        <ul className="border-t border-line-soft">
          {data.stores.map((store) => {
            const problem = store.lastError || store.failedDeliveries > 0 || store.failedOrders?.length > 0
            return (
              <li key={store.domain} className="flex flex-col gap-1.5 border-b border-line-soft px-6 py-4 last:border-0">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="flex flex-col">
                    <span className="font-semibold">{brandLabel(store.brand)}</span>
                    <span className="font-mono text-[0.75rem] text-muted">{store.domain}</span>
                  </span>
                  <Pill tone={!store.connected ? 'neutral' : problem ? 'sun' : 'mint'} size="sm">
                    {!store.connected ? 'Not connected yet' : problem ? 'Needs a look' : 'Live'}
                  </Pill>
                </div>
                <p className="text-[0.8125rem] text-ink-2">
                  {plural(store.orders, 'order')}
                  {store.lastOrderAt && ` · last order ${formatRelativeTime(store.lastOrderAt)}`}
                  {store.lastWebhookAt && ` · last webhook ${formatRelativeTime(store.lastWebhookAt)}`}
                  {store.lastSyncRunAt && ` · checked ${formatRelativeTime(store.lastSyncRunAt)}`}
                </p>
                {store.lastError && <p className="text-[0.78125rem] text-rose-ink">{store.lastError.message}</p>}
                {store.failedOrders?.length > 0 && (
                  <p className="text-[0.78125rem] text-sun-ink">
                    {plural(store.failedOrders.length, 'order')} set aside, tried again at each check:{' '}
                    {store.failedOrders.slice(0, 5).map((order) => `${order.number} (${order.message})`).join(', ')}
                    {store.failedOrders.length > 5 && ` and ${store.failedOrders.length - 5} more`}
                  </p>
                )}
                {store.failedDeliveries > 0 && (
                  <p className="text-[0.78125rem] text-sun-ink">
                    {plural(store.failedDeliveries, 'order delivery', 'order deliveries')} failed (npm run shopify -- status)
                  </p>
                )}
              </li>
            )
          })}
        </ul>
      )}
      {data?.waitingSkus > 0 && (
        <p className="px-6 pb-5 text-[0.8125rem] text-ink-2">
          {plural(data.waitingSkus, 'product')} from online orders wait for a warranty decision:{' '}
          <Link to="/products?tab=shopify" className="font-semibold text-accent-ink hover:underline">Products → Shopify items</Link>
        </p>
      )}
    </Card>
  )
}
