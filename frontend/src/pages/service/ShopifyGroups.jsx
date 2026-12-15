import { useMemo, useState } from 'react'
import { useProducts, useResolveShopifyGroups, useShopifyGroups, useUpdateProduct } from '../../api/service'
import { SearchField } from '../../components/SearchField'
import { AlertIcon, BagIcon, CheckCircleIcon } from '../../components/icons'
import { useToast } from '../../components/toast/useToast'
import { Alert } from '../../components/ui/Alert'
import { Button } from '../../components/ui/Button'
import { Checkbox } from '../../components/ui/Checkbox'
import { Dialog } from '../../components/ui/Dialog'
import { EmptyState } from '../../components/ui/EmptyState'
import { FormField } from '../../components/ui/FormField'
import { Input } from '../../components/ui/Input'
import { Pill } from '../../components/ui/Pill'
import { SearchSelect } from '../../components/ui/SearchSelect'
import { Select } from '../../components/ui/Select'
import { Skeleton } from '../../components/ui/Skeleton'
import { useDebouncedValue } from '../../hooks/useDebouncedValue'
import { LeadViewTabs } from '../leads/LeadViewTabs'
import { termLabel, useServiceLookups } from './serviceFormat'

const STATES = [
  { key: 'waiting', label: 'Waiting' },
  { key: 'linked', label: 'Linked' },
  { key: 'no_warranty', label: 'No warranty' },
]

const plural = (count, word) => `${count.toLocaleString('en-IN')} ${word}${count === 1 ? '' : 's'}`

/**
 * Item codes from online orders, one row per product with all its sizes. Setting a row's warranty
 * links every waiting size to one catalog product (made here if needed); the orders then get their
 * warranties in the background. Several rows can be ticked and set together (spelling variants).
 */
export function ShopifyGroups({ manager }) {
  const lookups = useServiceLookups()
  const toast = useToast()
  const [state, setState] = useState('waiting')
  const [brand, setBrand] = useState('')
  const [search, setSearch] = useState('')
  const q = useDebouncedValue(search.trim(), 300)
  const list = useShopifyGroups({ state, brand: brand || undefined, q: q || undefined })
  const resolve = useResolveShopifyGroups()
  const [selected, setSelected] = useState(() => new Map()) // id -> group
  const [setting, setSetting] = useState(null) // groups for the warranty dialog
  const data = list.data
  const groups = useMemo(() => data?.groups ?? [], [data])
  const selectable = manager && state === 'waiting'
  const picked = [...selected.values()]
  const allShown = groups.length > 0 && groups.every((group) => selected.has(group.id))

  const changeView = (apply) => (value) => {
    apply(value)
    setSelected(new Map())
  }
  const toggle = (group) =>
    setSelected((current) => {
      const next = new Map(current)
      if (next.has(group.id)) next.delete(group.id)
      else next.set(group.id, group)
      return next
    })
  const toggleAll = () =>
    setSelected((current) => {
      const next = new Map(current)
      for (const group of groups) {
        if (allShown) next.delete(group.id)
        else next.set(group.id, group)
      }
      return next
    })

  const byBrand = (list) => {
    const out = new Map()
    for (const group of list) out.set(group.brand, [...(out.get(group.brand) ?? []), group.key])
    return [...out]
  }
  const mark = async (list, action) => {
    try {
      let codes = 0
      for (const [groupBrand, keys] of byBrand(list)) {
        const result = await resolve.mutateAsync({ brand: groupBrand, keys, action })
        codes += result.codes
      }
      setSelected(new Map())
      toast.success(action === 'no_warranty' ? 'Marked no warranty' : 'Back in the waiting list', plural(codes, 'size'))
    } catch (error) {
      toast.error('Couldn’t save it', error.message)
    }
  }
  const brands = new Set(picked.map((group) => group.brand))

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2 px-5">
        <LeadViewTabs label="Product status" views={STATES} value={state} onChange={changeView(setState)} small counts={Object.fromEntries(Object.entries(data?.counts ?? {}).map(([key, count]) => [key, { count }]))} />
        <Select aria-label="Brand" value={brand} onChange={(event) => changeView(setBrand)(event.target.value)} className="h-10 w-auto min-w-36 text-[0.8125rem]">
          <option value="">All brands</option>
          {(lookups.config?.brands ?? []).map((item) => <option key={item.key} value={item.key}>{item.label}</option>)}
        </Select>
        <SearchField label="Search products" placeholder="Product name" value={search} onChange={(event) => setSearch(event.target.value)} className="h-10 basis-56 gap-2 px-3.5 [&_input]:text-[0.8125rem]" />
      </div>

      {state === 'waiting' && (
        <p className="px-5 text-[0.8125rem] text-muted">
          Each row is one product with all its sizes, including custom sizes typed by hand. Rows marked “Shopify product” follow the store’s own product list. Set a warranty once and every order of it gets its warranties. The same product on two rows? Tick them and set them together.
        </p>
      )}
      {data?.applying > 0 && (
        <div className="mx-5 rounded-control bg-sky px-3.5 py-2.5 text-[0.8125rem] text-sky-ink" role="status">
          Creating warranties: {plural(data.applying, 'order')} to go. You can keep working; this updates by itself.
        </div>
      )}

      {selectable && picked.length > 0 && (
        <div role="region" aria-label="Ticked products" className="sticky top-0 z-10 mx-5 flex flex-col gap-2 rounded-control border border-line bg-surface px-3.5 py-2.5 shadow-sm sm:flex-row sm:items-center sm:justify-between">
          <span className="text-[0.8125rem] font-semibold">
            {plural(picked.length, 'product')} ticked
            {brands.size > 1 && <span className="block text-[0.75rem] font-normal text-muted">To set a warranty together, tick products of one brand.</span>}
          </span>
          <span className="flex flex-wrap gap-2">
            <Button size="sm" disabled={brands.size > 1} onClick={() => setSetting(picked)}>Set warranty</Button>
            <Button size="sm" variant="secondary" loading={resolve.isPending} onClick={() => mark(picked, 'no_warranty')}>No warranty</Button>
            <Button size="sm" variant="ghost" onClick={() => setSelected(new Map())}>Clear</Button>
          </span>
        </div>
      )}

      {list.isError ? (
        <EmptyState icon={AlertIcon} tone="rose" title="Can’t load products" description={list.error.message} />
      ) : !data ? (
        <div className="px-5"><Skeleton className="h-40" /></div>
      ) : groups.length === 0 ? (
        <EmptyState
          icon={state === 'waiting' ? CheckCircleIcon : BagIcon}
          tone={state === 'waiting' ? 'mint' : undefined}
          title={q ? 'No match' : state === 'waiting' ? 'Nothing waiting' : 'None here'}
          description={q ? 'Try another name.' : state === 'waiting' ? 'Every product from online orders has its warranty set.' : 'Products show up here once their warranty is set.'}
        />
      ) : (
        <ul className="flex flex-col px-2">
          {selectable && (
            <li className="flex items-center gap-3 border-b border-line-soft px-3 pb-2 text-[0.78125rem] text-muted">
              <Checkbox checked={allShown} indeterminate={!allShown && groups.some((group) => selected.has(group.id))} onChange={toggleAll} aria-label="Tick all shown" />
              Tick all shown ({groups.length})
            </li>
          )}
          {groups.map((group) => (
            <li key={group.id} className="flex flex-col gap-2 border-b border-line-soft px-3 py-3 last:border-0 sm:flex-row sm:items-center sm:justify-between">
              <label className={`flex min-w-0 items-start gap-3 ${selectable ? 'cursor-pointer' : ''}`}>
                {selectable && <Checkbox checked={selected.has(group.id)} onChange={() => toggle(group)} aria-label={`Tick ${group.name}`} className="mt-0.5" />}
                <span className="flex min-w-0 flex-col gap-0.5">
                  <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="font-semibold break-words">{group.name}</span>
                    {group.shopify && <Pill size="sm" tone="sky">Shopify product</Pill>}
                  </span>
                  <span className="text-[0.78125rem] text-muted">
                    {[
                      lookups.brand(group.brand),
                      plural(state === 'waiting' ? group.waitingOrders : group.orders, 'order'),
                      plural(state === 'waiting' ? group.waitingCodes : group.codes, 'size'),
                      group.typed > 0 && `${group.typed.toLocaleString('en-IN')} typed by hand`,
                    ].filter(Boolean).join(' · ')}
                  </span>
                  {group.sizes.length > 0 && <span className="truncate text-[0.75rem] text-muted">e.g. {group.sizes.join(' · ')}</span>}
                  {group.products.length > 0 && (
                    <span className="text-[0.8125rem] text-ink-2">
                      → {group.products.map((product) => `${product.name} · ${product.warrantyMonths ? termLabel(product.warrantyMonths) : 'warranty not set'}`).join(', ')}
                    </span>
                  )}
                </span>
              </label>
              {manager && (
                <span className="flex flex-wrap gap-2 sm:flex-none">
                  {state === 'waiting' && (
                    <>
                      <Button size="sm" onClick={() => setSetting([group])}>Set warranty</Button>
                      <Button size="sm" variant="ghost" onClick={() => mark([group], 'no_warranty')}>No warranty</Button>
                    </>
                  )}
                  {state === 'no_warranty' && <Button size="sm" variant="secondary" onClick={() => mark([group], 'undo_no_warranty')}>Undo</Button>}
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      {setting && <GroupWarrantyDialog groups={setting} onClose={() => setSetting(null)} onDone={() => setSelected(new Map())} />}
    </div>
  )
}

/** Links the chosen rows (one brand) to a new product with its warranty, or to an existing one. */
function GroupWarrantyDialog({ groups, onClose, onDone }) {
  const lookups = useServiceLookups()
  const toast = useToast()
  const resolve = useResolveShopifyGroups()
  const updateProduct = useUpdateProduct()
  const brand = groups[0].brand
  // Rows that are Shopify products already in the catalog, still without a warranty: setting the
  // warranty sets it on those catalog products.
  const termProducts = useMemo(() => {
    const termOnly = groups.every((group) => group.unlinkedCodes === 0 && group.products.length > 0 && group.products.every((product) => !product.warrantyMonths))
    return termOnly ? [...new Map(groups.flatMap((group) => group.products).map((product) => [product.id, product])).values()] : []
  }, [groups])
  const top = [...groups].sort((a, b) => b.waitingOrders - a.waitingOrders)[0]
  const products = useProducts({ brand, active: true, limit: 500 })
  const existing = useMemo(() => products.data?.products ?? [], [products.data])
  const [mode, setMode] = useState(termProducts.length ? 'term' : 'new')
  const [form, setForm] = useState({ name: top.name, category: top.category, warrantyMonths: '', fullCoverMonths: '' })
  const [productId, setProductId] = useState('')
  const [problem, setProblem] = useState(null)
  const months = Number(form.warrantyMonths) || 0
  const orders = groups.reduce((sum, group) => sum + group.waitingOrders, 0)
  const digits = (key) => (event) => setForm((current) => ({ ...current, [key]: event.target.value.replace(/\D/g, '').slice(0, 3) }))
  const options = useMemo(
    () => existing.map((product) => ({ value: product.id, label: `${product.name}${product.size ? ` · ${product.size}` : ''}`, hint: product.warrantyMonths ? termLabel(product.warrantyMonths) : 'warranty not set', keywords: product.code })),
    [existing],
  )
  const ready = mode === 'term' ? months > 0 : mode === 'new' ? form.name.trim() && months > 0 : Boolean(productId)
  const busy = resolve.isPending || updateProduct.isPending
  const views = termProducts.length
    ? [{ key: 'term', label: 'Set its warranty' }, { key: 'existing', label: 'Another product' }]
    : existing.length > 0
      ? [{ key: 'new', label: 'New product' }, { key: 'existing', label: 'Existing product' }]
      : null

  const save = async (event) => {
    event.preventDefault()
    setProblem(null)
    if (mode === 'term') {
      try {
        for (const product of termProducts) {
          await updateProduct.mutateAsync({ id: product.id, warrantyMonths: months, ...(form.fullCoverMonths ? { fullCoverMonths: Number(form.fullCoverMonths) } : {}) })
        }
        toast.success(`${termProducts.length === 1 ? termProducts[0].name : plural(termProducts.length, 'product')}: ${termLabel(months)}`, `Warranties are being created for ${plural(orders, 'order')}.`)
        onDone()
        onClose()
      } catch (error) {
        setProblem(error.message)
      }
      return
    }
    const body = { brand, keys: groups.map((group) => group.key), action: 'product' }
    if (mode === 'new') {
      body.product = { name: form.name.trim(), category: form.category, warrantyMonths: months }
      if (form.fullCoverMonths) body.product.fullCoverMonths = Number(form.fullCoverMonths)
    } else body.productId = productId
    resolve.mutate(body, {
      onSuccess: (result) => {
        toast.success(`${result.product.name}: ${termLabel(result.product.warrantyMonths)}`, `${plural(result.codes, 'size')} linked. Warranties are being created for ${plural(result.applying, 'order')}.`)
        onDone()
        onClose()
      },
      onError: (error) => setProblem(error.message),
    })
  }

  return (
    <Dialog
      open
      onClose={onClose}
      title="Set warranty"
      description={`${groups.length === 1 ? groups[0].name : plural(groups.length, 'product')} · ${lookups.brand(brand)} · ${plural(orders, 'order')}. Every order gets this warranty from its purchase date.`}
      size="sm"
      busy={busy}
      dismissOnBackdrop={false}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button type="submit" form="group-warranty" disabled={!ready} loading={busy}>Save</Button></>}
    >
      <form id="group-warranty" onSubmit={save} noValidate className="flex flex-col gap-4">
        {problem && <Alert>{problem}</Alert>}
        {views && <LeadViewTabs label="Product" small value={mode} onChange={setMode} views={views} />}
        {mode === 'term' ? (
          <>
            <p className="text-[0.8125rem] text-ink-2">
              In the catalog as <span className="font-semibold">{termProducts.map((product) => product.name).join(', ')}</span> (from Shopify). Its warranty is saved on the product.
            </p>
            <div className="grid grid-cols-2 gap-4">
              <FormField id="group-term-months" label="Warranty, months" hint={months ? termLabel(months) : '120 = 10 years'}>
                <Input id="group-term-months" inputMode="numeric" value={form.warrantyMonths} onChange={digits('warrantyMonths')} data-autofocus />
              </FormField>
              <FormField id="group-term-cover" label="Free replacement, months" hint="Empty = whole warranty">
                <Input id="group-term-cover" inputMode="numeric" value={form.fullCoverMonths} onChange={digits('fullCoverMonths')} />
              </FormField>
            </div>
          </>
        ) : mode === 'new' ? (
          <>
            <FormField id="group-name" label="Product name">
              <Input id="group-name" value={form.name} onChange={(event) => setForm((current) => ({ ...current, name: event.target.value }))} data-autofocus />
            </FormField>
            <FormField id="group-type" label="Type">
              <Select id="group-type" value={form.category} onChange={(event) => setForm((current) => ({ ...current, category: event.target.value }))}>
                {(lookups.config?.productCategories ?? []).map((item) => <option key={item.key} value={item.key}>{item.label}</option>)}
              </Select>
            </FormField>
            <div className="grid grid-cols-2 gap-4">
              <FormField id="group-months" label="Warranty, months" hint={months ? termLabel(months) : '120 = 10 years'}>
                <Input id="group-months" inputMode="numeric" value={form.warrantyMonths} onChange={digits('warrantyMonths')} />
              </FormField>
              <FormField id="group-cover" label="Free replacement, months" hint="Empty = whole warranty">
                <Input id="group-cover" inputMode="numeric" value={form.fullCoverMonths} onChange={digits('fullCoverMonths')} />
              </FormField>
            </div>
          </>
        ) : (
          <FormField id="group-product" label="Product">
            <SearchSelect id="group-product" label="Product" value={productId} onChange={setProductId} options={options} placeholder="Choose a product" data-autofocus />
          </FormField>
        )}
      </form>
    </Dialog>
  )
}
