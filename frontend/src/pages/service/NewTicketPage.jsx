import { useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import { lookupCustomer, useCreateTicket, useCustomer, useServicePeople, useTickets } from '../../api/service'
import { checkPhone, phoneInput } from '../../lib/phone'
import { useAuth } from '../../auth/useAuth'
import { PageHeader } from '../../components/PageHeader'
import { CheckCircleIcon, ChevronLeftIcon, ContactIcon, TicketIcon } from '../../components/icons'
import { Alert } from '../../components/ui/Alert'
import { Button } from '../../components/ui/Button'
import { ButtonLink } from '../../components/ui/ButtonLink'
import { Card } from '../../components/ui/Card'
import { CopyButton } from '../../components/ui/CopyButton'
import { FormField } from '../../components/ui/FormField'
import { Input } from '../../components/ui/Input'
import { Select } from '../../components/ui/Select'
import { Spinner } from '../../components/ui/Spinner'
import { Textarea } from '../../components/ui/Textarea'
import { P } from '../../constants/permissions'
import { cn } from '../../lib/cn'
import { focusRing } from '../../lib/styles'
import { FilesUpload } from './FileUpload'
import { useServiceLookups } from './serviceFormat'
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
 * Logging a ticket while the customer is on the line: number first (finds them, or adds them),
 * then what it's about, what's wrong and who handles it. Ends on a big ticket number to read out.
 */
export function NewTicketPage() {
  const [round, setRound] = useState(0)
  return <NewTicketForm key={round} onAnother={() => setRound((count) => count + 1)} />
}

function NewTicketForm({ onAnother }) {
  const lookups = useServiceLookups()
  const { can } = useAuth()
  const manager = can(P.SERVICE_MANAGE)
  const [params] = useSearchParams()
  const presetId = params.get('customer')
  const previousId = params.get('previous')
  const preset = useCustomer(presetId)
  const create = useCreateTicket()
  const people = useServicePeople({ enabled: manager })

  const [phone, setPhone] = useState('')
  const [lookup, setLookup] = useState(null) // { phone, result: { customer, warranties } | null, error? }
  const [phoneTouched, setPhoneTouched] = useState(false)
  const [newCustomer, setNewCustomer] = useState({ name: '', city: '', email: '' })
  const [brandChoice, setBrand] = useState('')
  const [warrantyId, setWarrantyId] = useState('')
  const [product, setProduct] = useState('')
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
  const [done, setDone] = useState(null) // the created ticket

  // Who is this? Check the number as it's typed, and look it up once it's a real number.
  const phoneCheck = checkPhone(phone)
  const phoneValid = phoneCheck.state === 'valid'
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
  const pickWarranty = (id) => {
    setWarrantyId(id)
    const warranty = warranties.find((item) => item.id === id)
    if (warranty) {
      setBrand(warranty.brand)
      setProduct('')
    }
  }

  // What still stops "Log ticket", said next to the button (a grey button alone explains nothing).
  const missing = [
    !customer && !phoneValid && 'a valid phone number',
    !customer && phoneValid && !looking && !newCustomer.name.trim() && 'the customer’s name',
    !brand && !warrantyId && 'the brand',
    !category && 'what’s wrong (pick one)',
    subject.trim().length < 3 && 'a few words about the problem',
    assign === 'person' && !person && 'who handles it',
  ].filter(Boolean)
  const lookupError = wantsLookup && lookup?.phone === phone ? lookup.error : null
  // Plainly wrong numbers show at once; "not finished yet" only after leaving the box.
  const phoneError =
    errors['customer.phone'] ??
    (lookupError ? `Couldn’t check this number: ${lookupError}` : null) ??
    (phoneCheck.state === 'invalid' || (phoneCheck.state === 'short' && phoneTouched) ? phoneCheck.message : null)
  const ready =
    (customer || (phoneValid && !lookupError && newCustomer.name.trim())) &&
    (brand || warrantyId) &&
    category &&
    subject.trim().length >= 3 &&
    (assign !== 'person' || person)
  const missingLine = !ready && missing.length > 0 && (
    <p className="text-[0.8125rem] text-muted" aria-live="polite">
      Still needed: {missing.join(', ')}.
    </p>
  )

  const save = (event) => {
    event.preventDefault()
    setPhoneTouched(true)
    if (!ready) return
    setErrors({})
    setProblem(null)
    const body = {
      brand: brand || undefined,
      warrantyId: warrantyId || undefined,
      product: warrantyId ? undefined : product.trim() || undefined,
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

  const categories = (lookups.config?.ticketCategories ?? []).map((item) => ({ key: item.key, label: item.label }))

  return (
    <form onSubmit={save} noValidate className="mx-auto flex w-full max-w-3xl flex-col gap-4 pb-24 md:pb-0">
      <div className="flex flex-col gap-1">
        <Link to="/tickets" className="flex w-fit items-center gap-1 text-[0.84375rem] text-muted hover:text-ink"><ChevronLeftIcon size={16} /> Tickets</Link>
        <PageHeader title="New ticket" eyebrow={previousId ? 'Following up a closed ticket' : 'While the customer is on the line'} />
      </div>
      {problem && <Alert>{problem}</Alert>}

      <Section number={1} title="Who is it?" done={Boolean(customer)}>
        {!presetId && (
          <FormField
            id="ticket-phone"
            label="Customer’s phone number"
            error={phoneError}
            hint={!phoneError ? '10-digit mobile, or a landline with its area code (022 2345 6789)' : undefined}
          >
            <div className="relative">
              <Input id="ticket-phone" type="tel" inputMode="tel" autoComplete="off" value={phone} onChange={(event) => {
                  setPhone(phoneInput(event.target.value))
                  if (errors['customer.phone']) setErrors(({ ['customer.phone']: _drop, ...rest }) => rest)
                }}
                onBlur={() => setPhoneTouched(true)}
                maxLength={20}
                aria-invalid={Boolean(phoneError) || undefined}
                placeholder="98765 43210"
                data-autofocus
                autoFocus
              />
              {phoneValid && !looking && !lookupError && (
                <CheckCircleIcon size={16} aria-hidden="true" className="absolute top-1/2 right-3 -translate-y-1/2 text-mint-ink" />
              )}
              {looking && <Spinner size={16} className="absolute top-1/2 right-3 -translate-y-1/2 text-accent-ink" />}
            </div>
          </FormField>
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
                <p className="text-[0.84375rem] font-semibold">Already open for this customer</p>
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
              <p className="flex items-center gap-2 text-[0.84375rem] font-semibold"><ContactIcon size={17} /> New customer</p>
              <div className="grid gap-3 sm:grid-cols-2">
                <FormField id="ticket-name" label="Name" error={errors['customer.name']}>
                  <Input id="ticket-name" value={newCustomer.name} onChange={(event) => setNewCustomer((c) => ({ ...c, name: event.target.value }))} autoComplete="off" />
                </FormField>
                <FormField id="ticket-city" label="City (optional)">
                  <Input id="ticket-city" value={newCustomer.city} onChange={(event) => setNewCustomer((c) => ({ ...c, city: event.target.value }))} />
                </FormField>
              </div>
              <FormField id="ticket-email" label="Email (optional)" hint="For updates about this ticket" error={errors['customer.email']}>
                <Input id="ticket-email" type="email" inputMode="email" value={newCustomer.email} onChange={(event) => setNewCustomer((c) => ({ ...c, email: event.target.value }))} />
              </FormField>
            </div>
          )
        )}
      </Section>

      <Section number={2} title="Which product?" done={Boolean(brand || warrantyId)}>
        {warranties.length > 0 && (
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
        )}
        {!warrantyId && (
          <div className="grid gap-3 sm:grid-cols-2">
            <FormField id="ticket-brand" label="Brand" error={errors.brand}>
              <Select id="ticket-brand" value={brand} onChange={(event) => setBrand(event.target.value)}>
                <option value="">Choose the brand</option>
                {(lookups.config?.brands ?? []).map((item) => <option key={item.key} value={item.key}>{item.label}</option>)}
              </Select>
            </FormField>
            <FormField id="ticket-product" label="Product (optional)" hint={warranties.length ? 'Not one of the above' : undefined}>
              <Input id="ticket-product" value={product} onChange={(event) => setProduct(event.target.value)} placeholder="e.g. Ortho Plus 72×36" />
            </FormField>
          </div>
        )}
      </Section>

      <Section number={3} title="What’s wrong?" done={Boolean(category && subject.trim().length >= 3)}>
        <Chips label="Kind of request" options={categories} value={category} onChange={setCategory} />
        {errors.category && <p className="-mt-2 text-[0.78125rem] text-rose-ink">{errors.category}</p>}
        <FormField id="ticket-subject" label="In a few words" error={errors.subject}>
          <Input id="ticket-subject" value={subject} onChange={(event) => setSubject(event.target.value)} placeholder="e.g. Mattress sagging in the middle" maxLength={160} />
        </FormField>
        <FormField id="ticket-description" label="Details (optional)" error={errors.description}>
          <Textarea id="ticket-description" rows={4} value={description} onChange={(event) => setDescription(event.target.value)} placeholder="What the customer said, since when, what they want" />
        </FormField>
        <div className="grid gap-3 sm:grid-cols-2">
          <FormField id="ticket-channel" label="They contacted us by">
            <Select id="ticket-channel" value={channel} onChange={(event) => setChannel(event.target.value)}>
              {(lookups.config?.ticketChannels ?? []).map((item) => <option key={item.key} value={item.key}>{item.label}</option>)}
            </Select>
          </FormField>
          <FormField id="ticket-priority" label="Priority">
            <Select id="ticket-priority" value={priority} onChange={(event) => setPriority(event.target.value)}>
              {(lookups.config?.ticketPriorities ?? []).map((item) => <option key={item.key} value={item.key}>{item.label}</option>)}
            </Select>
          </FormField>
        </div>
        <FormField id="ticket-files" label="Photos or bills (optional)">
          <FilesUpload id="ticket-files" value={files} onChange={setFiles} />
        </FormField>
      </Section>

      <Section number={4} title="Who handles it?" done>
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
          <FormField id="ticket-person" label="Give it to" error={errors.assign}>
            <Select id="ticket-person" value={person} onChange={(event) => setPerson(event.target.value)}>
              <option value="">Choose a person</option>
              {(people.data ?? []).map((item) => (
                <option key={item.id} value={item.id}>{item.name}{item.team ? ` · ${item.team}` : ''} · {item.openTickets} open</option>
              ))}
            </Select>
          </FormField>
        )}
      </Section>

      <div className="hidden items-center justify-end gap-4 md:flex">
        {missingLine}
        <Button type="submit" size="lg" loading={create.isPending} disabled={!ready}><TicketIcon size={18} /> Log ticket</Button>
      </div>
      <div className="fixed inset-x-0 bottom-0 z-20 flex flex-col gap-2 border-t border-line-soft bg-surface/95 px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] backdrop-blur md:hidden">
        {missingLine}
        <Button type="submit" className="w-full" loading={create.isPending} disabled={!ready}><TicketIcon size={18} /> Log ticket</Button>
      </div>
    </form>
  )
}
