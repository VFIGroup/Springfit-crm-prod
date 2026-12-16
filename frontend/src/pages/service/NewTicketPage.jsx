import { useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import { lookupCustomer, useCreateTicket, useCustomer, useServicePeople, useTickets } from '../../api/service'
import { checkPhone } from '../../lib/phone'
import { PhoneField } from '../../components/PhoneField'
import { useAuth } from '../../auth/useAuth'
import { PageHeader } from '../../components/PageHeader'
import { CheckCircleIcon, CheckIcon, ChevronLeftIcon, ContactIcon, TicketIcon } from '../../components/icons'
import { Alert } from '../../components/ui/Alert'
import { Button } from '../../components/ui/Button'
import { ButtonLink } from '../../components/ui/ButtonLink'
import { Card } from '../../components/ui/Card'
import { CopyButton } from '../../components/ui/CopyButton'
import { FormField } from '../../components/ui/FormField'
import { Input } from '../../components/ui/Input'
import { SearchSelect } from '../../components/ui/SearchSelect'
import { Select } from '../../components/ui/Select'
import { Textarea } from '../../components/ui/Textarea'
import { P } from '../../constants/permissions'
import { cn } from '../../lib/cn'
import { focusRing } from '../../lib/styles'
import { FilesUpload } from './FileUpload'
import { formatDay, todayIST, useServiceLookups } from './serviceFormat'
import { TicketStatusPill } from './TicketBits'


function Chips({ label, options, value, onChange, className }) {
  return (
    <div role="radiogroup" aria-label={label} className={cn('flex flex-wrap gap-2', className)}>
      {options.map((option) => {
        const active = value === option.key
        return (
          <button
            key={option.key}
            type="button"
            role="radio"
            aria-checked={active}
            onClick={() => onChange(option.key)}
            className={cn(
              'min-h-10 cursor-pointer rounded-full border px-3.5 py-1.5 text-left text-[0.84375rem] font-semibold transition-colors',
              active ? 'border-accent bg-accent-tint text-accent-ink' : 'border-line bg-surface text-ink-2 hover:border-focus',
              focusRing,
            )}
          >
            {option.label}
            {option.hint && <span className="block text-[0.75rem] font-normal text-muted">{option.hint}</span>}
          </button>
        )
      })}
    </div>
  )
}

function Section({ number, title, children, done }) {
  return (
    <Card className="gap-4 px-5 py-5">
      <h2 className="flex items-center gap-2.5 text-[0.9375rem] font-bold">
        <span className={cn('flex size-6 flex-none items-center justify-center rounded-full text-[0.75rem]', done ? 'bg-mint text-mint-ink' : 'bg-accent-tint text-accent-ink')}>
          {done ? <CheckCircleIcon size={15} /> : number}
        </span>
        {title}
      </h2>
      {children}
    </Card>
  )
}

/**
 * Logging a ticket while the customer is on the line: who raised it and their number (finds
 * them, or adds them), the product (size, quantity, dates, invoice value), the nature of
 * complaint and who handles it. A summary on the side shows what's left. Ends on a big ticket
 * number to read out.
 */
export function NewTicketPage() {
  const [round, setRound] = useState(0)
  return <NewTicketForm key={round} onAnother={() => setRound((count) => count + 1)} />
}

const EMPTY_ITEM = {
  size: '',
  quantity: '1',
  purchaseDay: '',
  manufactureDay: '',
  invoiceValue: '',
  serialNo: '',
  dealerName: '',
  factory: '',
}

function NewTicketForm({ onAnother }) {
  const lookups = useServiceLookups()
  const config = lookups.config ?? {}
  const { can } = useAuth()
  const manager = can(P.SERVICE_MANAGE)
  const [params] = useSearchParams()
  const presetId = params.get('customer')
  const previousId = params.get('previous')
  const preset = useCustomer(presetId)
  const create = useCreateTicket()
  const people = useServicePeople({ enabled: manager })
  const today = todayIST()

  const [source, setSource] = useState('customer')
  const [phone, setPhone] = useState('')
  const [lookup, setLookup] = useState(null) // { phone, result: { customer, warranties } | null, error? }
  const [newCustomer, setNewCustomer] = useState({ name: '', city: '', email: '' })
  const [brandChoice, setBrand] = useState('')
  const [warrantyId, setWarrantyId] = useState('')
  const [product, setProduct] = useState('')
  const [item, setItem] = useState(EMPTY_ITEM)
  const [category, setCategory] = useState('')
  const [channel, setChannel] = useState('phone')
  const [priority, setPriority] = useState('normal')
  const [subject, setSubject] = useState('')
  const [description, setDescription] = useState('')
  const [files, setFiles] = useState([])
  const [assign, setAssign] = useState('me')
  const [person, setPerson] = useState('')
  const [errors, setErrors] = useState({})
  const [problem, setProblem] = useState(null)
  const [tried, setTried] = useState(false)
  const [done, setDone] = useState(null) // the created ticket

  // Who is this? Check the number as it's typed, and look it up once it's a real number.
  const phoneValid = checkPhone(phone).state === 'valid'
  const wantsLookup = !presetId && phoneValid
  useEffect(() => {
    if (!wantsLookup) return undefined
    let cancelled = false
    lookupCustomer(phone)
      .then((result) => !cancelled && setLookup({ phone, result }))
      .catch((error) => !cancelled && setLookup({ phone, result: null, error: error.message }))
    return () => {
      cancelled = true
    }
  }, [wantsLookup, phone])
  const looking = wantsLookup && lookup?.phone !== phone
  const lookupError = wantsLookup && lookup?.phone === phone ? lookup.error : null

  // Opened from a customer's page (or to follow up a closed ticket): start with them.
  const found = presetId
    ? preset.data && { customer: preset.data.customer, warranties: preset.data.warranties }
    : wantsLookup && lookup?.phone === phone && !lookup.error
      ? (lookup.result ?? { customer: null })
      : null
  const customer = found?.customer ?? null
  const warranties = (found?.warranties ?? []).filter((warranty) => warranty.status !== 'cancelled')
  const openTickets = useTickets({ customer: customer?.id, view: 'open', limit: 5 }, { enabled: Boolean(customer?.id) })

  // The brand follows the customer until someone picks one (or a product).
  const brand = brandChoice || customer?.brands?.[0] || ''
  const setItemField = (field) => (event) => setItem((current) => ({ ...current, [field]: event.target.value }))
  const pickWarranty = (id) => {
    setWarrantyId(id)
    const warranty = warranties.find((entry) => entry.id === id)
    if (!warranty) return
    // Fill what the warranty knows; anything typed already stays.
    setBrand(warranty.brand)
    setProduct(warranty.productSnapshot?.name ?? '')
    setItem((current) => ({
      ...current,
      size: current.size || warranty.productSnapshot?.size || '',
      purchaseDay: current.purchaseDay || warranty.purchaseDay || '',
      invoiceValue: current.invoiceValue || (warranty.price ?? '') + '',
      serialNo: current.serialNo || warranty.serialNo || '',
      dealerName: current.dealerName || warranty.purchasedFrom || '',
    }))
  }

  // Checks before sending (the server checks again).
  const quantity = Number(item.quantity)
  const itemErrors = {
    quantity: !Number.isInteger(quantity) || quantity < 1 ? 'At least 1' : null,
    purchaseDay: !item.purchaseDay ? 'Enter the date of purchase' : item.purchaseDay > today ? 'Can’t be in the future' : null,
    manufactureDay:
      item.manufactureDay && item.manufactureDay > today
        ? 'Can’t be in the future'
        : item.manufactureDay && item.purchaseDay && item.manufactureDay > item.purchaseDay
          ? 'Can’t be after the purchase date'
          : null,
    invoiceValue: item.invoiceValue !== '' && Number(item.invoiceValue) < 0 ? 'Can’t be negative' : null,
  }
  const itemError = (field) => errors[`item.${field}`] ?? ((tried || field === 'manufactureDay') && itemErrors[field]) ?? null

  const steps = [
    { key: 'who', label: 'Who it is', done: Boolean(customer || (phoneValid && !lookupError && newCustomer.name.trim())) },
    { key: 'product', label: 'Product', done: Boolean((brand || warrantyId) && !itemErrors.quantity && !itemErrors.purchaseDay && !itemErrors.manufactureDay) },
    { key: 'complaint', label: 'Complaint', done: Boolean(category && subject.trim().length >= 3) },
    { key: 'handles', label: 'Who handles it', done: assign !== 'person' || Boolean(person) },
  ]
  // What still stops "Log ticket", said next to the button (a grey button alone explains nothing).
  const missing = [
    !customer && !phoneValid && 'a valid phone number',
    !customer && phoneValid && !looking && !newCustomer.name.trim() && 'the name',
    !brand && !warrantyId && 'the brand',
    itemErrors.quantity && 'the quantity',
    itemErrors.purchaseDay && 'the date of purchase',
    !category && 'the nature of complaint',
    subject.trim().length < 3 && 'a few words about the problem',
    assign === 'person' && !person && 'who handles it',
  ].filter(Boolean)
  const ready = steps.every((step) => step.done) && !Object.values(itemErrors).some(Boolean)

  const save = (event) => {
    event.preventDefault()
    setTried(true)
    if (!ready) return
    setErrors({})
    setProblem(null)
    const body = {
      source,
      brand: brand || undefined,
      warrantyId: warrantyId || undefined,
      product: product.trim() || undefined,
      item: {
        size: item.size.trim() || undefined,
        quantity,
        purchaseDay: item.purchaseDay,
        manufactureDay: item.manufactureDay || undefined,
        invoiceValue: item.invoiceValue === '' ? undefined : Number(item.invoiceValue),
        serialNo: item.serialNo.trim() || undefined,
        dealerName: item.dealerName.trim() || undefined,
        factory: item.factory || undefined,
      },
      category,
      channel,
      priority,
      subject: subject.trim(),
      description: description.trim() || undefined,
      assign: assign === 'person' ? person : assign,
      attachments: files.length ? files.map((file) => file.id) : undefined,
      previousTicketId: previousId || undefined,
    }
    if (customer) body.customerId = customer.id
    else body.customer = { phone, name: newCustomer.name.trim(), city: newCustomer.city.trim() || undefined, email: newCustomer.email.trim() || undefined }
    create.mutate(body, {
      onSuccess: (result) => {
        setDone(result.ticket)
        window.scrollTo({ top: 0 })
      },
      onError: (error) => {
        setErrors(error.fieldErrors ?? {})
        setProblem(error.code === 'VALIDATION_ERROR' && error.details?.length ? 'Check the highlighted fields.' : error.message)
      },
    })
  }

  if (done) {
    return (
      <div className="mx-auto flex w-full max-w-xl flex-col gap-5">
        <PageHeader title="Ticket logged" />
        <Card className="items-center gap-3 px-6 py-8 text-center">
          <span className="flex size-12 items-center justify-center rounded-full bg-mint text-mint-ink"><CheckCircleIcon size={24} /></span>
          <p className="text-[0.875rem] text-muted">Read this number to the customer</p>
          <p className="text-[2.25rem] leading-none font-bold tracking-wide tabular-nums sm:text-[2.75rem]">{done.number}</p>
          <CopyButton text={done.number} />
          <p className="max-w-sm text-[0.84375rem] text-ink-2">
            {done.assignedTo ? `With ${done.assignedTo.name}.` : 'In the team queue for someone to take.'} {done.customer?.name && `For ${done.customer.name}.`}
          </p>
          <div className="mt-2 flex w-full flex-col gap-2 sm:flex-row sm:justify-center">
            <ButtonLink to={`/tickets/${done.id}`}>Open the ticket</ButtonLink>
            <Button variant="secondary" onClick={onAnother}>Log another</Button>
          </div>
        </Card>
      </div>
    )
  }

  const nameLabel = source === 'customer' ? 'Customer’s name' : source === 'dealer' ? 'Dealer, retailer or shop name' : 'Distributor’s name'
  const missingLine = !ready && missing.length > 0 && (
    <p className="text-[0.8125rem] leading-snug text-muted" aria-live="polite">
      Still needed: {missing.join(', ')}.
    </p>
  )

  return (
    <form onSubmit={save} noValidate className="mx-auto flex w-full max-w-6xl flex-col gap-4 pb-28 lg:pb-0">
      <div className="flex flex-col gap-1">
        <Link to="/tickets" className="flex w-fit items-center gap-1 text-[0.84375rem] text-muted hover:text-ink"><ChevronLeftIcon size={16} /> Tickets</Link>
        <PageHeader title="New ticket" eyebrow={previousId ? 'Following up a closed ticket' : 'While the customer is on the line'} />
      </div>
      {problem && <Alert>{problem}</Alert>}

      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_19rem]">
        <div className="flex min-w-0 flex-col gap-4">
          <Section number={1} title="Who is it?" done={steps[0].done}>
            <FormField id="ticket-source" label="Ticket from">
              <Chips label="Ticket from" options={config.ticketSources ?? []} value={source} onChange={setSource} />
            </FormField>
            {!presetId && (
              <PhoneField
                id="ticket-phone"
                label={source === 'customer' ? 'Customer’s phone number' : 'Phone number'}
                value={phone}
                onChange={(value) => {
                  setPhone(value)
                  if (errors['customer.phone']) setErrors(({ ['customer.phone']: _drop, ...rest }) => rest)
                }}
                error={errors['customer.phone'] ?? (lookupError ? `Couldn’t check this number: ${lookupError}` : null)}
                busy={looking}
                showErrors={tried}
                data-autofocus
                autoFocus
              />
            )}
            {customer ? (
              <div className="flex flex-col gap-3">
                <div className="flex items-start gap-3 rounded-control bg-mint/60 px-4 py-3 text-mint-ink">
                  <CheckCircleIcon size={18} className="mt-0.5 flex-none" />
                  <span className="min-w-0 text-[0.875rem]">
                    <strong>{customer.name}</strong> ({customer.code}){customer.city && `, ${customer.city}`}
                    <span className="block text-[0.8125rem] opacity-80">{warranties.length ? `${warranties.length} product${warranties.length === 1 ? '' : 's'} registered` : 'No products registered'}</span>
                  </span>
                  <Link to={`/customers/${customer.id}`} className="ml-auto flex-none text-[0.8125rem] font-semibold underline">Open</Link>
                </div>
                {openTickets.data?.tickets.length > 0 && (
                  <div className="flex flex-col gap-2 rounded-control border border-sun-solid/40 bg-sun/40 px-4 py-3">
                    <p className="text-[0.84375rem] font-semibold">Already open for them</p>
                    <ul className="flex flex-col gap-1.5">
                      {openTickets.data.tickets.map((ticket) => (
                        <li key={ticket.id} className="flex flex-wrap items-center gap-2 text-[0.84375rem]">
                          <Link to={`/tickets/${ticket.id}`} className="font-semibold text-accent-ink underline tabular-nums">{ticket.number}</Link>
                          <span className="min-w-0 truncate text-ink-2">{ticket.subject}</span>
                          <TicketStatusPill ticket={ticket} />
                        </li>
                      ))}
                    </ul>
                    <p className="text-[0.78125rem] text-muted">Same problem? Open it and add a note instead of logging a new one.</p>
                  </div>
                )}
              </div>
            ) : (
              found && (
                <div className="flex flex-col gap-3 rounded-control border border-line p-4">
                  <p className="flex items-center gap-2 text-[0.84375rem] font-semibold"><ContactIcon size={17} /> Not in the CRM yet: add them</p>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <FormField id="ticket-name" label={nameLabel} error={errors['customer.name'] ?? (tried && !newCustomer.name.trim() ? 'Enter the name' : null)}>
                      <Input id="ticket-name" value={newCustomer.name} onChange={(event) => setNewCustomer((c) => ({ ...c, name: event.target.value }))} autoComplete="off" />
                    </FormField>
                    <FormField id="ticket-city" label={<>City <span className="font-normal text-muted">(optional)</span></>}>
                      <Input id="ticket-city" value={newCustomer.city} onChange={(event) => setNewCustomer((c) => ({ ...c, city: event.target.value }))} />
                    </FormField>
                  </div>
                  <FormField id="ticket-email" label={<>Email <span className="font-normal text-muted">(optional)</span></>} hint="For updates about this ticket" error={errors['customer.email']}>
                    <Input id="ticket-email" type="email" inputMode="email" value={newCustomer.email} onChange={(event) => setNewCustomer((c) => ({ ...c, email: event.target.value }))} />
                  </FormField>
                </div>
              )
            )}
          </Section>

          <Section number={2} title="Which product?" done={steps[1].done}>
            {warranties.length > 0 && (
              <FormField id="ticket-warranty" label="Registered products" hint="Pick one to fill in the details, or type them below">
                <Chips
                  label="Registered products"
                  value={warrantyId}
                  onChange={(id) => pickWarranty(id === warrantyId ? '' : id)}
                  options={warranties.map((warranty) => ({
                    key: warranty.id,
                    label: warranty.productSnapshot.name,
                    hint: [warranty.code, warranty.serialNo].filter(Boolean).join(' · '),
                  }))}
                />
              </FormField>
            )}
            <div className="grid gap-x-3 gap-y-4 sm:grid-cols-2">
              <FormField id="ticket-brand" label="Brand" error={errors.brand ?? (tried && !brand && !warrantyId ? 'Choose the brand' : null)} hint={warrantyId ? 'From the registered product' : undefined}>
                <Select id="ticket-brand" value={brand} onChange={(event) => setBrand(event.target.value)} disabled={Boolean(warrantyId)}>
                  <option value="">Choose the brand</option>
                  {(config.brands ?? []).map((entry) => <option key={entry.key} value={entry.key}>{entry.label}</option>)}
                </Select>
              </FormField>
              <FormField id="ticket-product" label={<>Product name <span className="font-normal text-muted">(optional)</span></>} error={errors.product}>
                <Input id="ticket-product" value={product} onChange={(event) => setProduct(event.target.value)} placeholder="e.g. Proactive Back" maxLength={160} />
              </FormField>
              <FormField id="ticket-size" label={<>Size <span className="font-normal text-muted">(optional)</span></>} error={errors['item.size']}>
                <Input id="ticket-size" value={item.size} onChange={setItemField('size')} placeholder='e.g. 75 x 35 x 5"' maxLength={60} />
              </FormField>
              <FormField id="ticket-quantity" label="Quantity" error={itemError('quantity')}>
                <Input id="ticket-quantity" type="number" inputMode="numeric" min={1} max={999} value={item.quantity} onChange={setItemField('quantity')} aria-invalid={Boolean(itemError('quantity')) || undefined} />
              </FormField>
              <FormField id="ticket-purchase" label="Date of purchase" error={itemError('purchaseDay')}>
                <Input id="ticket-purchase" type="date" max={today} value={item.purchaseDay} onChange={setItemField('purchaseDay')} aria-invalid={Boolean(itemError('purchaseDay')) || undefined} />
              </FormField>
              <FormField id="ticket-made" label={<>Date of manufacture <span className="font-normal text-muted">(optional)</span></>} error={itemError('manufactureDay')}>
                <Input id="ticket-made" type="date" max={item.purchaseDay || today} value={item.manufactureDay} onChange={setItemField('manufactureDay')} />
              </FormField>
              <FormField id="ticket-invoice" label={<>Invoice value (₹) <span className="font-normal text-muted">(optional)</span></>} error={itemError('invoiceValue')}>
                <Input id="ticket-invoice" type="number" inputMode="decimal" min={0} value={item.invoiceValue} onChange={setItemField('invoiceValue')} placeholder="e.g. 24000" />
              </FormField>
              <FormField id="ticket-serial" label={<>Serial number <span className="font-normal text-muted">(optional)</span></>} error={errors['item.serialNo']}>
                <Input id="ticket-serial" value={item.serialNo} onChange={setItemField('serialNo')} maxLength={60} />
              </FormField>
              <FormField id="ticket-dealer" label={<>Dealer <span className="font-normal text-muted">(optional)</span></>} hint="Where it was bought" error={errors['item.dealerName']}>
                <Input id="ticket-dealer" value={item.dealerName} onChange={setItemField('dealerName')} maxLength={160} />
              </FormField>
              <FormField id="ticket-factory" label={<>Factory <span className="font-normal text-muted">(optional)</span></>} error={errors['item.factory']}>
                <Select id="ticket-factory" value={item.factory} onChange={setItemField('factory')}>
                  <option value="">Not known</option>
                  {(config.factories ?? []).map((name) => <option key={name} value={name}>{name}</option>)}
                </Select>
              </FormField>
            </div>
          </Section>

          <Section number={3} title="Nature of complaint" done={steps[2].done}>
            <Chips label="Nature of complaint" options={config.ticketCategories ?? []} value={category} onChange={setCategory} />
            {(errors.category || (tried && !category)) && <p className="-mt-2 text-[0.78125rem] text-rose-ink">{errors.category ?? 'Pick the nature of complaint'}</p>}
            <FormField id="ticket-subject" label="In a few words" error={errors.subject ?? (tried && subject.trim().length < 3 ? 'Say in a few words what it’s about' : null)}>
              <Input id="ticket-subject" value={subject} onChange={(event) => setSubject(event.target.value)} placeholder="e.g. Sagging in the middle" maxLength={160} />
            </FormField>
            <FormField id="ticket-description" label={<>Details <span className="font-normal text-muted">(optional)</span></>} error={errors.description}>
              <Textarea id="ticket-description" rows={4} value={description} onChange={(event) => setDescription(event.target.value)} placeholder="What they said, since when, what they want" />
            </FormField>
            <div className="grid gap-3 sm:grid-cols-2">
              <FormField id="ticket-channel" label="They contacted us by">
                <Select id="ticket-channel" value={channel} onChange={(event) => setChannel(event.target.value)}>
                  {(config.ticketChannels ?? []).map((entry) => <option key={entry.key} value={entry.key}>{entry.label}</option>)}
                </Select>
              </FormField>
              <FormField id="ticket-priority" label="Priority">
                <Select id="ticket-priority" value={priority} onChange={(event) => setPriority(event.target.value)}>
                  {(config.ticketPriorities ?? []).map((entry) => <option key={entry.key} value={entry.key}>{entry.label}</option>)}
                </Select>
              </FormField>
            </div>
            <FormField id="ticket-files" label={<>Photos or bills <span className="font-normal text-muted">(optional)</span></>}>
              <FilesUpload id="ticket-files" value={files} onChange={setFiles} />
            </FormField>
          </Section>

          <Section number={4} title="Who handles it?" done={steps[3].done}>
            <Chips
              label="Who handles it"
              value={assign}
              onChange={setAssign}
              options={[
                { key: 'me', label: 'Me', hint: 'I’ll work on it' },
                { key: 'queue', label: 'Team queue', hint: 'Someone in the brand team takes it' },
                { key: 'auto', label: 'Share it out', hint: 'Whoever has the fewest open' },
                ...(manager ? [{ key: 'person', label: 'Someone else', hint: 'Choose the person' }] : []),
              ]}
            />
            {assign === 'person' && (
              <FormField id="ticket-person" label="Give it to" error={errors.assign ?? (tried && !person ? 'Choose the person' : null)}>
                <SearchSelect
                  id="ticket-person"
                  label="Give it to"
                  value={person}
                  onChange={setPerson}
                  placeholder={people.isPending ? 'Loading people…' : 'Choose a person'}
                  disabled={people.isPending}
                  options={(people.data ?? []).map((entry) => ({
                    value: entry.id,
                    label: entry.name,
                    hint: [entry.team, `${entry.openTickets} open`].filter(Boolean).join(' · '),
                  }))}
                  searchPlaceholder="Search by name or team"
                />
              </FormField>
            )}
          </Section>
        </div>

        {/* Summary: fills in as the form does, and holds the button (desktop) */}
        <aside className="sticky top-4 hidden lg:block">
          <Card className="gap-4 px-5 py-5">
            <h2 className="text-[0.9375rem] font-bold">Summary</h2>
            <ol className="flex flex-col gap-2">
              {steps.map((step, index) => (
                <li key={step.key} className="flex items-center gap-2.5 text-[0.84375rem]">
                  <span className={cn('flex size-5.5 flex-none items-center justify-center rounded-full text-[0.6875rem] font-bold', step.done ? 'bg-mint text-mint-ink' : 'bg-page text-muted')}>
                    {step.done ? <CheckIcon size={12} /> : index + 1}
                  </span>
                  <span className={step.done ? 'text-ink' : 'text-muted'}>{step.label}</span>
                </li>
              ))}
            </ol>
            <dl className="flex flex-col gap-2.5 border-t border-line-soft pt-4 text-[0.8125rem]">
              <SummaryRow label="From">{lookups.ticketSource(source)}</SummaryRow>
              <SummaryRow label="Who">{customer?.name ?? (newCustomer.name.trim() || null)}</SummaryRow>
              <SummaryRow label="Product">
                {[product.trim(), item.size.trim(), Number(item.quantity) > 1 && `Qty ${item.quantity}`].filter(Boolean).join(' · ') || (brand ? lookups.brand(brand) : null)}
              </SummaryRow>
              <SummaryRow label="Bought">{item.purchaseDay ? formatDay(item.purchaseDay) : null}</SummaryRow>
              <SummaryRow label="Complaint">{category ? lookups.ticketCategory(category) : null}</SummaryRow>
            </dl>
            <div className="flex flex-col gap-2 border-t border-line-soft pt-4">
              {missingLine}
              <Button type="submit" size="lg" className="w-full" loading={create.isPending} disabled={!ready && tried}>
                <TicketIcon size={18} /> Log ticket
              </Button>
            </div>
          </Card>
        </aside>
      </div>

      <div className="fixed inset-x-0 bottom-0 z-20 flex flex-col gap-2 border-t border-line-soft bg-surface/95 px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] backdrop-blur lg:hidden">
        {missingLine}
        <Button type="submit" className="min-h-11 w-full" loading={create.isPending} disabled={!ready && tried}><TicketIcon size={18} /> Log ticket</Button>
      </div>
    </form>
  )
}

function SummaryRow({ label, children }) {
  return (
    <div className="flex gap-3">
      <dt className="w-18 flex-none text-muted">{label}</dt>
      <dd className={cn('min-w-0 break-words', children ? 'text-ink' : 'text-muted')}>{children || '—'}</dd>
    </div>
  )
}
