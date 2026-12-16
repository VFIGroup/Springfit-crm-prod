import { PhoneField } from '../../components/PhoneField'
import { checkPhone } from '../../lib/phone'
import { useEffect, useMemo, useState } from 'react'
import {
  lookupCustomer,
  useAttachOrderCustomer,
  useCreateCustomer,
  useOrdersWithoutCustomer,
  useProducts,
  useShopifySkus,
  useUpdateShopifySku,
} from '../../api/service'
import { SearchField } from '../../components/SearchField'
import { AlertIcon, BagIcon, CheckCircleIcon, PlusIcon } from '../../components/icons'
import { useToast } from '../../components/toast/useToast'
import { Alert } from '../../components/ui/Alert'
import { Button } from '../../components/ui/Button'
import { Dialog } from '../../components/ui/Dialog'
import { EmptyState } from '../../components/ui/EmptyState'
import { FormField } from '../../components/ui/FormField'
import { Input } from '../../components/ui/Input'
import { Pill } from '../../components/ui/Pill'
import { SearchSelect } from '../../components/ui/SearchSelect'
import { Skeleton } from '../../components/ui/Skeleton'
import { useDebouncedValue } from '../../hooks/useDebouncedValue'
import { formatDate } from '../../lib/format'
import { LeadViewTabs } from '../leads/LeadViewTabs'
import { OrderStatus } from './OrderBits'
import { ProductDialog } from './ProductDialog'
import { ShopifyGroups } from './ShopifyGroups'
import { formatDay, formatMoney, termLabel, useServiceLookups } from './serviceFormat'

const STATES = [
  { key: 'waiting', label: 'Waiting' },
  { key: 'linked', label: 'Linked' },
  { key: 'no_warranty', label: 'No warranty' },
]

const VIEWS = [
  { key: 'groups', label: 'By product' },
  { key: 'codes', label: 'Each code' },
]

/**
 * Items from the brand websites' orders, by product (all sizes together) or code by code, plus
 * orders that came without a phone number, so the buyer can be added by hand.
 */
export function ShopifyItemsPanel({ manager }) {
  const [view, setView] = useState('groups')
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="px-5">
        <LeadViewTabs label="Show" views={VIEWS} value={view} onChange={setView} small />
      </div>
      {view === 'groups' ? <ShopifyGroups manager={manager} /> : <CodesList manager={manager} />}
      {manager && <OrdersWithoutPhone />}
    </div>
  )
}

/**
 * Item codes one by one. Each is linked to a catalog product (its items become warranties),
 * marked "no warranty", or still waiting.
 */
function CodesList({ manager }) {
  const lookups = useServiceLookups()
  const toast = useToast()
  const [state, setState] = useState('waiting')
  const [search, setSearch] = useState('')
  const q = useDebouncedValue(search.trim(), 300)
  const list = useShopifySkus({ state, q: q || undefined })
  const update = useUpdateShopifySku()
  const [linking, setLinking] = useState(null) // sku
  const [creating, setCreating] = useState(null) // sku
  const data = list.data

  const mark = (sku, body, message) =>
    update.mutate(
      { id: sku.id, ...body },
      {
        onSuccess: (result) => toast.success(message, `${result.orders} order${result.orders === 1 ? '' : 's'} updated`),
        onError: (error) => toast.error('Couldn’t save it', error.message),
      },
    )

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2 px-5">
        <LeadViewTabs label="Item code status" views={STATES} value={state} onChange={setState} small counts={Object.fromEntries(Object.entries(data?.counts ?? {}).map(([key, count]) => [key, { count }]))} />
        <SearchField label="Search item codes" placeholder="Code or name" value={search} onChange={(event) => setSearch(event.target.value)} className="h-10 basis-56 gap-2 px-3.5 [&_input]:text-[0.8125rem]" />
      </div>
      {state === 'waiting' && (
        <p className="px-5 text-[0.8125rem] text-muted">
          Codes from online orders that aren’t linked to a product yet. Link each one (or add it as a new product with its warranty), and every order with it gets its warranties. Cushions, gift wrap and the like: mark “No warranty”.
        </p>
      )}
      {list.isError ? (
        <EmptyState icon={AlertIcon} tone="rose" title="Can’t load item codes" description={list.error.message} />
      ) : !data ? (
        <div className="px-5"><Skeleton className="h-40" /></div>
      ) : data.skus.length === 0 ? (
        <EmptyState
          icon={state === 'waiting' ? CheckCircleIcon : BagIcon}
          tone={state === 'waiting' ? 'mint' : undefined}
          title={state === 'waiting' ? 'Nothing waiting' : 'None here'}
          description={state === 'waiting' ? 'Every item code from online orders is linked or marked.' : 'Item codes show up here once orders arrive from the websites.'}
        />
      ) : (
        <ul className="flex flex-col px-2">
          {data.skus.map((sku) => (
            <li key={sku.id} className="flex flex-col gap-2 border-b border-line-soft px-3 py-3 last:border-0 sm:flex-row sm:items-center sm:justify-between">
              <span className="flex min-w-0 flex-col gap-0.5">
                <span className="font-semibold break-words">{sku.title || sku.sku}</span>
                <span className="text-[0.78125rem] text-muted">
                  {[lookups.brand(sku.brand), sku.sku, `${sku.orders} order${sku.orders === 1 ? '' : 's'}`, `last ${formatDate(sku.lastSeenAt)}`].filter(Boolean).join(' · ')}
                </span>
                {sku.product && (
                  <span className="flex flex-wrap items-center gap-1.5 text-[0.8125rem] text-ink-2">
                    → {sku.product.name}{sku.product.size && ` · ${sku.product.size}`} · {sku.product.warrantyMonths ? termLabel(sku.product.warrantyMonths) : 'warranty not set'}
                    {sku.auto && <Pill size="sm" tone="sky">matched by itself</Pill>}
                  </span>
                )}
              </span>
              {manager && (
                <span className="flex flex-wrap gap-2 sm:flex-none">
                  {state === 'waiting' && (
                    <>
                      <Button size="sm" onClick={() => setLinking(sku)}>Link product</Button>
                      <Button size="sm" variant="secondary" onClick={() => setCreating(sku)}><PlusIcon size={15} /> New product</Button>
                      <Button size="sm" variant="ghost" loading={update.isPending && update.variables?.id === sku.id} onClick={() => mark(sku, { noWarranty: true }, 'Marked no warranty')}>No warranty</Button>
                    </>
                  )}
                  {state === 'linked' && <Button size="sm" variant="secondary" onClick={() => setLinking(sku)}>Change</Button>}
                  {state === 'no_warranty' && <Button size="sm" variant="secondary" onClick={() => mark(sku, { noWarranty: false }, 'Back in the waiting list')}>Undo</Button>}
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      {linking && <LinkProductDialog sku={linking} onClose={() => setLinking(null)} />}
      {creating && <ProductDialog open sku={creating} onClose={() => setCreating(null)} />}
    </div>
  )
}

function LinkProductDialog({ sku, onClose }) {
  const toast = useToast()
  const products = useProducts({ brand: sku.brand, active: true, limit: 500 })
  const update = useUpdateShopifySku()
  const [productId, setProductId] = useState(sku.product?.id ?? '')
  const options = useMemo(
    () =>
      (products.data?.products ?? []).map((product) => ({
        value: product.id,
        label: `${product.name}${product.size ? ` · ${product.size}` : ''}`,
        hint: product.warrantyMonths ? termLabel(product.warrantyMonths) : 'warranty not set',
        keywords: product.code,
      })),
    [products.data],
  )
  const save = () =>
    update.mutate(
      { id: sku.id, productId },
      {
        onSuccess: (result) => {
          toast.success('Linked', `${result.orders} order${result.orders === 1 ? '' : 's'} updated`)
          onClose()
        },
        onError: (error) => toast.error('Couldn’t link it', error.message),
      },
    )
  return (
    <Dialog
      open
      onClose={onClose}
      title="Link to a product"
      description={`Online orders with “${sku.title || sku.sku}” get this product’s warranty.`}
      size="sm"
      busy={update.isPending}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button onClick={save} disabled={!productId} loading={update.isPending}>Link</Button></>}
    >
      <FormField id="link-product" label="Product">
        <SearchSelect id="link-product" label="Product" value={productId} onChange={setProductId} options={options} placeholder={products.data ? (options.length ? 'Choose a product' : 'No products for this brand yet') : 'Loading…'} data-autofocus />
      </FormField>
    </Dialog>
  )
}

function OrdersWithoutPhone() {
  const orders = useOrdersWithoutCustomer()
  const [picking, setPicking] = useState(null)
  if (!orders.data?.length) return null
  return (
    <section className="mx-5 flex flex-col gap-2 rounded-card border border-line bg-sun/60 px-4 py-3">
      <h3 className="text-[0.875rem] font-bold">Orders without a phone number ({orders.data.length})</h3>
      <p className="text-[0.78125rem] text-muted">Add the buyer to each one (find them in Shopify) so their warranties can be registered.</p>
      <ul className="flex flex-col">
        {orders.data.map((order) => (
          <li key={order.id} className="flex flex-wrap items-center justify-between gap-2 border-b border-line-soft py-2 last:border-0">
            <span className="flex flex-col">
              <span className="font-semibold tabular-nums">{order.number} <span className="font-normal text-muted">· {formatDay(order.placedDay)} · {formatMoney(order.total)}</span></span>
              <OrderStatus order={order} />
            </span>
            <span className="flex gap-2">
              <a href={order.adminUrl} target="_blank" rel="noreferrer" className="self-center text-[0.78125rem] font-semibold text-accent-ink hover:underline">Shopify</a>
              <Button size="sm" onClick={() => setPicking(order)}>Add buyer</Button>
            </span>
          </li>
        ))}
      </ul>
      {picking && <AttachCustomerDialog order={picking} onClose={() => setPicking(null)} />}
    </section>
  )
}

function AttachCustomerDialog({ order, onClose }) {
  const toast = useToast()
  const attach = useAttachOrderCustomer()
  const create = useCreateCustomer()
  const [phone, setPhone] = useState('')
  const [name, setName] = useState('')
  const [found, setFound] = useState(undefined) // undefined: not looked up; null: nobody
  const [problem, setProblem] = useState(null)
  const [lookupError, setLookupError] = useState(null)
  const phoneValid = checkPhone(phone).state === 'valid'

  useEffect(() => {
    if (!phoneValid) return undefined
    let cancelled = false
    lookupCustomer(phone)
      .then((result) => !cancelled && setFound(result.customer))
      .catch((error) => {
        if (cancelled) return
        setFound(undefined)
        setLookupError(error.message)
      })
    return () => {
      cancelled = true
    }
  }, [phoneValid, phone])

  const done = {
    onSuccess: () => {
      toast.success('Buyer added', order.number)
      onClose()
    },
    onError: (error) => setProblem(error.message),
  }
  const save = () => {
    setProblem(null)
    if (found) return attach.mutate({ id: order.id, customerId: found.id }, done)
    create.mutate(
      { name: name.trim(), phone },
      { onSuccess: (result) => attach.mutate({ id: order.id, customerId: result.id }, done), onError: done.onError },
    )
  }
  const ready = phoneValid && (found || (found === null && name.trim()))
  const busy = attach.isPending || create.isPending
  return (
    <Dialog
      open
      onClose={onClose}
      title={`Buyer of ${order.number}`}
      description="Type the buyer’s phone number from the order in Shopify."
      size="sm"
      busy={busy}
      dismissOnBackdrop={false}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button onClick={save} disabled={!ready} loading={busy}>Add to order</Button></>}
    >
      <div className="flex flex-col gap-4">
        {problem && <Alert>{problem}</Alert>}
        <PhoneField
          id="buyer-phone"
          value={phone}
          onChange={(value) => {
            setPhone(value)
            setFound(undefined)
            setLookupError(null)
          }}
          error={lookupError ? `Couldn’t check this number: ${lookupError}` : null}
          busy={phoneValid && found === undefined && !lookupError}
          data-autofocus
        />
        {found && <p className="rounded-control bg-mint px-3.5 py-2.5 text-[0.84375rem]">Already a customer: <span className="font-semibold">{found.name}</span> ({found.code})</p>}
        {found === null && (
          <FormField id="buyer-name" label="Name (new customer)">
            <Input id="buyer-name" value={name} onChange={(event) => setName(event.target.value)} />
          </FormField>
        )}
      </div>
    </Dialog>
  )
}
