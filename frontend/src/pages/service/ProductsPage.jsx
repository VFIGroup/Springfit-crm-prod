import { useState } from 'react'
import { useSearchParams } from 'react-router'
import { useProducts, useServiceCounts } from '../../api/service'
import { useAuth } from '../../auth/useAuth'
import { PageHeader } from '../../components/PageHeader'
import { SearchField } from '../../components/SearchField'
import { AlertIcon, BoxIcon, PlusIcon, UploadIcon } from '../../components/icons'
import { Button } from '../../components/ui/Button'
import { Card } from '../../components/ui/Card'
import { EmptyState } from '../../components/ui/EmptyState'
import { Pagination } from '../../components/ui/Pagination'
import { Pill } from '../../components/ui/Pill'
import { Select } from '../../components/ui/Select'
import { Skeleton } from '../../components/ui/Skeleton'
import { P } from '../../constants/permissions'
import { useDebouncedValue } from '../../hooks/useDebouncedValue'
import { cn } from '../../lib/cn'
import { focusRing } from '../../lib/styles'
import { ImportProductsDialog } from './ImportProductsDialog'
import { ProductDialog } from './ProductDialog'
import { ShopifyItemsPanel } from './ShopifyItemsPanel'
import { LeadViewTabs } from '../leads/LeadViewTabs'
import { formatMoney, moneyRange, termLabel, useServiceLookups } from './serviceFormat'

const cell = 'border-b border-line-soft px-3 py-3 align-middle'

/** The product catalog: what we sell and the warranty each product comes with. */
export function ProductsPage() {
  const { can } = useAuth()
  const lookups = useServiceLookups()
  const manager = can(P.CUSTOMER_MANAGE)
  const [params, setParams] = useSearchParams()
  const [search, setSearch] = useState('')
  const query = useDebouncedValue(search.trim(), 300)
  const brand = params.get('brand') ?? ''
  const term = params.get('term') ?? ''
  const page = Number(params.get('page') ?? 1)
  const tab = params.get('tab') === 'shopify' ? 'shopify' : 'catalog'
  const list = useProducts({ q: query || undefined, brand: brand || undefined, term: term || undefined, page, limit: 50 }, { enabled: tab === 'catalog' })
  const counts = useServiceCounts()
  const waiting = counts.data?.shopifySkus ?? 0
  const [dialog, setDialog] = useState(null) // 'add' | 'import' | product
  const data = list.data
  const setParam = (changes) =>
    setParams((current) => {
      const next = new URLSearchParams(current)
      for (const [key, value] of Object.entries(changes)) {
        if (!value) next.delete(key)
        else next.set(key, value)
      }
      if (!('page' in changes)) next.delete('page')
      return next
    }, { replace: true })

  return (
    <div data-layout="fill" className="flex flex-col gap-5 lg:min-h-0 lg:flex-1">
      <PageHeader
        title="Products"
        eyebrow="What we sell, and the warranty each comes with"
        actions={
          manager && (
            <>
              <Button variant="secondary" onClick={() => setDialog('import')}><UploadIcon size={18} /> Import</Button>
              <Button onClick={() => setDialog('add')}><PlusIcon size={18} /> Add product</Button>
            </>
          )
        }
      />
      <LeadViewTabs
        label="Products sections"
        views={[{ key: 'catalog', label: 'Catalog' }, { key: 'shopify', label: 'Shopify items' }]}
        value={tab}
        onChange={(key) => setParam({ tab: key === 'shopify' ? 'shopify' : null })}
        counts={waiting ? { shopify: { count: waiting } } : undefined}
      />
      {tab === 'shopify' ? (
        <Card className="min-w-0 flex-1 gap-4 px-0 py-4 lg:min-h-0 lg:overflow-auto">
          <ShopifyItemsPanel manager={manager} />
        </Card>
      ) : (
      <Card className="min-w-0 flex-1 gap-4 px-0 pt-4 pb-3 lg:min-h-0">
        <div className="flex flex-wrap items-center gap-2 px-5">
          <SearchField label="Search products" placeholder="Name or code" value={search} onChange={(event) => { setSearch(event.target.value); setParam({ page: null }) }} className="h-10 basis-64 gap-2 px-3.5 [&_input]:text-[0.8125rem]" />
          <Select variant="filter" aria-label="Brand" value={brand} onChange={(event) => setParam({ brand: event.target.value })} className="h-10 text-[0.8125rem]" wrapperClassName="w-44">
            <option value="">All brands</option>
            {(lookups.config?.brands ?? []).map((item) => <option key={item.key} value={item.key}>{item.label}</option>)}
          </Select>
          <Select variant="filter" aria-label="Warranty" value={term} onChange={(event) => setParam({ term: event.target.value })} className="h-10 text-[0.8125rem]" wrapperClassName="w-48">
            <option value="">Any warranty</option>
            <option value="missing">Warranty not set</option>
            <option value="set">Warranty set</option>
          </Select>
        </div>
        {manager && term !== 'set' && (data?.products ?? []).some((product) => !product.warrantyMonths) && (
          <p className="px-5 text-[0.8125rem] text-muted">Products from the Shopify stores come in without a warranty. Open one and enter its warranty: every online order of it then gets its warranty.</p>
        )}
        {list.isError ? (
          <EmptyState icon={AlertIcon} tone="rose" title="Can’t load products" description={list.error.message} />
        ) : data && data.products.length === 0 ? (
          <EmptyState icon={BoxIcon} title={query || brand || term ? 'No products match' : 'No products yet'} description={manager ? 'Add products with their warranty, or import the catalog from a spreadsheet.' : 'Ask a manager to add the product catalog.'} />
        ) : (
          <div className="overflow-auto px-2 scrollbar-thin lg:min-h-48 lg:flex-1">
            <ul className="flex flex-col md:hidden">
              {(data?.products ?? []).map((product) => (
                <li key={product.id} className="border-b border-line-soft last:border-0">
                  <button type="button" disabled={!manager} onClick={() => setDialog(product)} className={cn('flex w-full flex-col gap-1 rounded-xl px-3 py-3 text-left enabled:cursor-pointer enabled:hover:bg-page', focusRing)}>
                    <span className="flex items-start justify-between gap-3">
                      <span className="font-semibold">{product.name}{product.size && <span className="font-normal text-muted"> · {product.size}</span>}</span>
                      <span className="flex flex-none gap-1.5">
                        {product.source === 'shopify' && <Pill size="sm" tone="sky">Shopify</Pill>}
                        {!product.active && <Pill size="sm">Not sold</Pill>}
                      </span>
                    </span>
                    <span className="text-[0.8125rem] text-ink-2">
                      {lookups.brand(product.brand)} · {product.warrantyMonths ? termLabel(product.warrantyMonths) : <NotSet />}
                      {product.warrantyMonths > 0 && product.fullCoverMonths < product.warrantyMonths && <span className="text-muted"> (free replacement {termLabel(product.fullCoverMonths)})</span>}
                    </span>
                    {(product.mrp || product.mrpRange || product.sizeCount > 0) && (
                      <span className="text-[0.78125rem] text-muted">
                        {[product.mrp ? `MRP ${formatMoney(product.mrp)}` : product.mrpRange && `MRP ${moneyRange(product.mrpRange)}`, product.sizeCount > 0 && `${product.sizeCount} sizes`].filter(Boolean).join(' · ')}
                      </span>
                    )}
                  </button>
                </li>
              ))}
              {!data && <li className="px-3 py-3"><Skeleton className="h-24" /></li>}
            </ul>
            <table className="hidden w-full min-w-[52rem] border-separate border-spacing-0 text-left text-[0.84375rem] md:table">
              <thead>
                <tr>
                  {['Product', 'Brand', 'Code', 'Warranty', 'Free replacement', 'MRP'].map((label, index) => (
                    <th key={label} className={cn('sticky top-0 z-10 border-b border-line bg-surface px-3 py-2.5 text-[0.71875rem] font-bold tracking-[0.08em] whitespace-nowrap text-muted uppercase', index === 0 && 'pl-5')}>{label}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {(data?.products ?? []).map((product) => (
                  <tr key={product.id} onClick={() => manager && setDialog(product)} className={cn('transition-colors', manager && 'cursor-pointer hover:bg-page', !product.active && 'opacity-60')}>
                    <td className={cn(cell, 'pl-5')}>
                      <span className="flex items-center gap-2 font-semibold">{product.name}{product.source === 'shopify' && <Pill size="sm" tone="sky">Shopify</Pill>}</span>
                      <span className="text-[0.78125rem] text-muted">{[lookups.category(product.category), product.size, product.sizeCount > 0 && `${product.sizeCount} sizes`, !product.active && 'not sold'].filter(Boolean).join(' · ')}</span>
                    </td>
                    <td className={cn(cell, 'text-ink-2')}>{lookups.brand(product.brand)}</td>
                    <td className={cn(cell, 'text-ink-2 tabular-nums')}>{product.code || '—'}</td>
                    <td className={cn(cell, 'text-ink-2')}>{product.warrantyMonths ? termLabel(product.warrantyMonths) : <NotSet />}</td>
                    <td className={cn(cell, 'text-ink-2')}>{product.warrantyMonths ? termLabel(product.fullCoverMonths) : '—'}</td>
                    <td className={cn(cell, 'text-ink-2 tabular-nums')}>{product.mrp ? formatMoney(product.mrp) : moneyRange(product.mrpRange)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {data?.pagination && data.pagination.total > 0 && (
          <div className="border-t border-line-soft px-5 pt-3">
            <Pagination {...data.pagination} onPageChange={(next) => setParam({ page: next > 1 ? String(next) : null })} itemLabel={data.pagination.total === 1 ? 'product' : 'products'} />
          </div>
        )}
      </Card>
      )}
      {dialog === 'add' && <ProductDialog open onClose={() => setDialog(null)} />}
      {dialog === 'import' && <ImportProductsDialog open onClose={() => setDialog(null)} />}
      {dialog && typeof dialog === 'object' && <ProductDialog open product={dialog} onClose={() => setDialog(null)} />}
    </div>
  )
}

/** A Shopify product nobody has given a warranty yet. */
function NotSet() {
  return <Pill size="sm" tone="sun">Warranty not set</Pill>
}
