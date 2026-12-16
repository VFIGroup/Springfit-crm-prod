import { PhoneField } from '../../components/PhoneField'
import { checkPhone } from '../../lib/phone'
import { useEffect, useMemo, useState } from 'react'
import { checkSerial, lookupCustomer, useProducts, useRegisterWarranty, useServiceShops } from '../../api/service'
import { useAuth } from '../../auth/useAuth'
import { CheckCircleIcon, ContactIcon } from '../../components/icons'
import { useToast } from '../../components/toast/useToast'
import { Alert } from '../../components/ui/Alert'
import { Button } from '../../components/ui/Button'
import { Checkbox } from '../../components/ui/Checkbox'
import { Dialog } from '../../components/ui/Dialog'
import { FormField } from '../../components/ui/FormField'
import { Input } from '../../components/ui/Input'
import { SearchSelect } from '../../components/ui/SearchSelect'
import { Select } from '../../components/ui/Select'
import { P } from '../../constants/permissions'
import { useDebouncedValue } from '../../hooks/useDebouncedValue'
import { cn } from '../../lib/cn'
import { focusRing } from '../../lib/styles'
import { FileUpload } from './FileUpload'
import { termLabel, todayIST, useServiceLookups } from './serviceFormat'

const digits = (text) => text.replace(/\D/g, '')

/**
 * Register a product a customer bought. For a known customer (opened from their page) it starts
 * at the product; otherwise the phone number finds them, or adds them as a new customer.
 */
export function RegisterWarrantyDialog({ open, onClose, customer: preset, onSaved }) {
  const lookups = useServiceLookups()
  const { can } = useAuth()
  const register = useRegisterWarranty()
  const toast = useToast()
  const today = todayIST()

  const [phone, setPhone] = useState('')
  const [found, setFound] = useState(preset ? { customer: preset } : null) // { customer } | { customer: null }
  const [newCustomer, setNewCustomer] = useState({ name: '', city: '' })
  const [brand, setBrand] = useState(preset?.brands?.[0] ?? 'springfit')
  const [productId, setProductId] = useState('')
  const [oneOff, setOneOff] = useState(false)
  const [oneOffProduct, setOneOffProduct] = useState({ name: '', warrantyMonths: '' })
  const [serialNo, setSerialNo] = useState('')
  const [serialState, setSerialState] = useState(null) // { available, warranty }
  const [purchaseDay, setPurchaseDay] = useState(today)
  const [invoiceNo, setInvoiceNo] = useState('')
  const [price, setPrice] = useState('')
  const [shopText, setShopText] = useState('')
  const [shop, setShop] = useState(null) // { id, name, city }
  const [invoice, setInvoice] = useState(null)
  const [errors, setErrors] = useState({})
  const [problem, setProblem] = useState(null)

  const products = useProducts({ brand, active: 'true', limit: 500 }, { enabled: open })
  const productOptions = useMemo(
    () =>
      // A product without a warranty (from a Shopify store, not set yet) can't be registered.
      (products.data?.products ?? []).filter((product) => product.warrantyMonths).map((product) => ({
        value: product.id,
        label: product.size ? `${product.name} · ${product.size}` : product.name,
        hint: termLabel(product.warrantyMonths),
        keywords: [product.code, ...product.aliases].join(' '),
      })),
    [products.data],
  )
  const picked = products.data?.products.find((product) => product.id === productId)

  // Who is this? Look the number up once it's a real number.
  const phoneValid = checkPhone(phone).state === 'valid'
  const [lookupError, setLookupError] = useState(null)
  useEffect(() => {
    if (preset || !phoneValid) return undefined
    let cancelled = false
    lookupCustomer(phone)
      .then((result) => {
        if (cancelled) return
        setFound({ customer: result.customer })
        setLookupError(null)
      })
      .catch((error) => {
        if (cancelled) return
        setFound(null)
        setLookupError(error.message)
      })
    return () => {
      cancelled = true
    }
  }, [phoneValid, phone, preset])

  // Is the serial free? Checked as they type.
  const serialQuery = useDebouncedValue(serialNo.trim(), 400)
  useEffect(() => {
    if (!serialQuery) return undefined
    let cancelled = false
    checkSerial({ brand, serial: serialQuery })
      .then((result) => !cancelled && setSerialState(result))
      .catch(() => !cancelled && setSerialState(null))
    return () => {
      cancelled = true
    }
  }, [serialQuery, brand])
  const serialTaken = serialQuery && serialState && !serialState.available

  const shopQuery = useDebouncedValue(shopText.trim(), 300)
  const shops = useServiceShops(shopQuery, { enabled: open && shopQuery.length >= 2 && !shop })

  const customer = found?.customer ?? null
  const save = (event) => {
    event.preventDefault()
    setErrors({})
    setProblem(null)
    const body = {
      brand,
      purchaseDay,
      serialNo: serialNo.trim() || undefined,
      invoiceNo: invoiceNo.trim() || undefined,
      price: price === '' ? undefined : Number(price),
      dealerId: shop?.id,
      purchasedFrom: shop ? undefined : shopText.trim() || undefined,
      invoiceFileId: invoice?.id,
    }
    if (customer) body.customerId = customer.id
    else body.customer = { phone, name: newCustomer.name, city: newCustomer.city || undefined }
    if (oneOff) body.product = { name: oneOffProduct.name, warrantyMonths: Number(oneOffProduct.warrantyMonths) || undefined }
    else body.productId = productId || undefined
    register.mutate(body, {
      onSuccess: (warranty) => {
        toast.success('Warranty registered', `${warranty.code} · ${warranty.productSnapshot.name}`)
        onSaved?.(warranty)
        onClose()
      },
      onError: (error) => {
        setErrors(error.fieldErrors ?? {})
        if (error.code !== 'VALIDATION_ERROR' || !error.details?.length) setProblem(error.message)
      },
    })
  }

  const needsCustomer = !preset && !customer
  const ready = (customer || (phoneValid && !lookupError && newCustomer.name.trim())) && (oneOff ? oneOffProduct.name && oneOffProduct.warrantyMonths : productId) && !serialTaken

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Register a warranty"
      description={preset ? `For ${preset.name}` : 'Find the customer by phone, then add what they bought.'}
      size="lg"
      busy={register.isPending}
      dismissOnBackdrop={false}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" form="warranty-form" loading={register.isPending} disabled={!ready}>Register warranty</Button>
        </>
      }
    >
      <form id="warranty-form" onSubmit={save} noValidate className="flex flex-col gap-5">
        {problem && <Alert>{problem}</Alert>}

        {!preset && (
          <section className="flex flex-col gap-3">
            <PhoneField
              id="warranty-phone"
              label="Customer’s phone number"
              value={phone}
              onChange={(value) => {
                setPhone(value)
                setFound(null)
                setLookupError(null)
              }}
              error={errors['customer.phone'] ?? (lookupError ? `Couldn’t check this number: ${lookupError}` : null)}
              busy={phoneValid && !found && !lookupError}
              data-autofocus
            />
            {customer ? (
              <div className="flex items-center gap-3 rounded-control bg-mint/60 px-4 py-3 text-mint-ink">
                <CheckCircleIcon size={18} />
                <span className="text-[0.875rem]">
                  <strong>{customer.name}</strong> ({customer.code}){customer.city && `, ${customer.city}`}
                </span>
              </div>
            ) : (
              found &&
              needsCustomer && (
                <div className="flex flex-col gap-3 rounded-control border border-line p-4">
                  <p className="flex items-center gap-2 text-[0.84375rem] font-semibold"><ContactIcon size={17} /> New customer</p>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <FormField id="warranty-name" label="Name" error={errors['customer.name']}>
                      <Input id="warranty-name" value={newCustomer.name} onChange={(event) => setNewCustomer((c) => ({ ...c, name: event.target.value }))} />
                    </FormField>
                    <FormField id="warranty-city" label="City">
                      <Input id="warranty-city" value={newCustomer.city} onChange={(event) => setNewCustomer((c) => ({ ...c, city: event.target.value }))} />
                    </FormField>
                  </div>
                </div>
              )
            )}
          </section>
        )}

        <section className="grid gap-3 sm:grid-cols-[10rem_1fr]">
          <FormField id="warranty-brand" label="Brand">
            <Select id="warranty-brand" value={brand} onChange={(event) => { setBrand(event.target.value); setProductId('') }}>
              {(lookups.config?.brands ?? []).map((item) => (
                <option key={item.key} value={item.key}>{item.label}</option>
              ))}
            </Select>
          </FormField>
          {oneOff ? (
            <div className="grid grid-cols-[1fr_8rem] gap-3">
              <FormField id="warranty-product-name" label="Product" error={errors['product.name']}>
                <Input id="warranty-product-name" value={oneOffProduct.name} onChange={(event) => setOneOffProduct((p) => ({ ...p, name: event.target.value }))} />
              </FormField>
              <FormField id="warranty-months" label="Months" error={errors['product.warrantyMonths']}>
                <Input id="warranty-months" inputMode="numeric" value={oneOffProduct.warrantyMonths} onChange={(event) => setOneOffProduct((p) => ({ ...p, warrantyMonths: digits(event.target.value).slice(0, 3) }))} />
              </FormField>
            </div>
          ) : (
            <FormField id="warranty-product" label="Product" error={errors.productId} hint={picked ? `${termLabel(picked.warrantyMonths)} warranty${picked.fullCoverMonths < picked.warrantyMonths ? `, free replacement in the first ${termLabel(picked.fullCoverMonths)}` : ''}` : undefined}>
              <SearchSelect id="warranty-product" label="Product" value={productId} onChange={setProductId} options={productOptions} placeholder={products.isLoading ? 'Loading products…' : productOptions.length ? 'Choose the product' : 'No products for this brand yet'} searchPlaceholder="Name or code" searchFrom={1} />
            </FormField>
          )}
        </section>
        {can(P.CUSTOMER_MANAGE) || oneOff || productOptions.length === 0 ? (
          <label className="-mt-2 flex items-center gap-2 text-[0.8125rem] text-ink-2">
            <Checkbox checked={oneOff} onChange={() => setOneOff((value) => !value)} />
            The product isn’t in the list (enter it with its warranty months)
          </label>
        ) : null}

        <section className="grid gap-3 sm:grid-cols-2">
          <FormField id="warranty-serial" label="Serial number (optional)" error={errors.serialNo || (serialTaken ? `Already registered (${serialState.warranty.code})` : undefined)} hint={serialQuery && serialState?.available ? 'Not registered before' : undefined}>
            <Input id="warranty-serial" autoComplete="off" value={serialNo} onChange={(event) => setSerialNo(event.target.value)} aria-invalid={serialTaken || undefined} />
          </FormField>
          <FormField id="warranty-day" label="Purchase date" error={errors.purchaseDay || errors.startDay}>
            <Input id="warranty-day" type="date" max={today} value={purchaseDay} onChange={(event) => setPurchaseDay(event.target.value)} />
          </FormField>
          <FormField id="warranty-invoice" label="Invoice number (optional)" error={errors.invoiceNo}>
            <Input id="warranty-invoice" autoComplete="off" value={invoiceNo} onChange={(event) => setInvoiceNo(event.target.value)} />
          </FormField>
          <FormField id="warranty-price" label="Price paid, ₹ (optional)" error={errors.price}>
            <Input id="warranty-price" inputMode="decimal" value={price} onChange={(event) => setPrice(event.target.value.replace(/[^\d.]/g, ''))} />
          </FormField>
        </section>

        <FormField id="warranty-shop" label="Bought from (optional)" hint={shop ? `Linked to dealer ${shop.code}` : 'Type the shop name. Pick it from the list if it’s one of our dealers.'}>
          <div className="flex flex-col gap-1.5">
            <Input id="warranty-shop" autoComplete="off" value={shop ? `${shop.name}${shop.city ? `, ${shop.city}` : ''}` : shopText} onChange={(event) => { setShop(null); setShopText(event.target.value) }} />
            {!shop && (shops.data?.length ?? 0) > 0 && shopQuery.length >= 2 && (
              <ul className="flex flex-col overflow-hidden rounded-control border border-line">
                {shops.data.slice(0, 5).map((dealer) => (
                  <li key={dealer.id}>
                    <button type="button" onClick={() => setShop(dealer)} className={cn('flex w-full cursor-pointer items-center justify-between gap-3 px-3.5 py-2.5 text-left text-[0.84375rem] hover:bg-page', focusRing)}>
                      <span className="truncate font-medium">{dealer.name}</span>
                      <span className="flex-none text-[0.78125rem] text-muted">{[dealer.city, dealer.code].filter(Boolean).join(' · ')}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </FormField>

        <FormField id="warranty-file" label="Invoice photo or PDF (optional)">
          <FileUpload id="warranty-file" kind="invoice" value={invoice} onChange={setInvoice} label="Add the invoice" />
        </FormField>
      </form>
    </Dialog>
  )
}
