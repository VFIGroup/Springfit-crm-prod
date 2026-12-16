/**
 * The ticket page's building blocks: one look for details (DetailGrid), cards that switch to a
 * form in place (EditableCard), the stage menu and progress strip, and the four detail sections
 * (complaint, product, replacement and pick-up, payment).
 */
import { useState } from 'react'
import { useUpdateTicket } from '../../api/service'
import { CheckIcon, ChevronDownIcon, PencilIcon } from '../../components/icons'
import { useToast } from '../../components/toast/useToast'
import { Alert } from '../../components/ui/Alert'
import { Button } from '../../components/ui/Button'
import { Card } from '../../components/ui/Card'
import { FormField } from '../../components/ui/FormField'
import { Input } from '../../components/ui/Input'
import { Select } from '../../components/ui/Select'
import { Textarea } from '../../components/ui/Textarea'
import { TONE_CLASSES } from '../../constants/tones'
import { cn } from '../../lib/cn'
import { focusRing } from '../../lib/styles'
import { formatDay, formatMoney, todayIST, useServiceLookups } from './serviceFormat'

// ---- Details ------------------------------------------------------------------------------

/** Label/value rows: two columns on wide screens, one on phones. Empty values show "—". */
export function DetailGrid({ children, className }) {
  return <dl className={cn('grid gap-x-6 gap-y-4 sm:grid-cols-2', className)}>{children}</dl>
}

export function Detail({ label, children, wide = false }) {
  const empty = children === null || children === undefined || children === '' || children === false
  return (
    <div className={cn('flex min-w-0 flex-col gap-1', wide && 'sm:col-span-2')}>
      <dt className="text-[0.75rem] font-medium text-muted">{label}</dt>
      <dd className={cn('text-[0.875rem] leading-snug break-words', empty ? 'text-muted' : 'text-ink')}>
        {empty ? '—' : children}
      </dd>
    </div>
  )
}

/** A card with an icon, a title, an Edit button and (on phones) a fold. */
export function SectionCard({ icon: Icon, title, aside, action, defaultOpen = true, children }) {
  const [open, setOpen] = useState(defaultOpen)
  return (
    <Card className="gap-0 px-0 py-0">
      <div className="flex items-center gap-3 px-5 py-4">
        <button
          type="button"
          onClick={() => setOpen((value) => !value)}
          aria-expanded={open}
          className={cn('flex min-w-0 flex-1 items-center gap-2.5 text-left lg:pointer-events-none', focusRing, 'rounded-lg')}
        >
          {Icon && (
            <span className="flex size-8 flex-none items-center justify-center rounded-full bg-accent-tint text-accent-ink">
              <Icon size={16} />
            </span>
          )}
          <h2 className="min-w-0 truncate text-[0.9375rem] font-bold text-ink">{title}</h2>
          {aside && <span className="text-[0.78125rem] text-muted">{aside}</span>}
          <ChevronDownIcon size={18} aria-hidden="true" className={cn('ml-auto flex-none text-muted transition-transform lg:hidden', open && 'rotate-180')} />
        </button>
        {action}
      </div>
      <div className={cn('border-t border-line-soft px-5 py-4.5', !open && 'hidden lg:block')}>{children}</div>
    </Card>
  )
}

function EditButton({ onClick, label }) {
  return (
    <Button variant="ghost" size="sm" onClick={onClick} className="flex-none" aria-label={label}>
      <PencilIcon size={15} />
      Edit
    </Button>
  )
}

/**
 * A section that turns into a form in place. `form` gets { values, set, errors } and returns
 * the fields; `toBody(values)` gives what to send (only changed fields are sent).
 */
function EditableSection({ ticket, canEdit, icon, title, defaultOpen, initial, view, form, toBody, empty }) {
  const update = useUpdateTicket()
  const toast = useToast()
  const [editing, setEditing] = useState(false)
  const [values, setValues] = useState(initial)
  const [errors, setErrors] = useState({})
  const [problem, setProblem] = useState(null)
  const set = (field) => (event) => {
    const value = event?.target ? event.target.value : event
    setValues((current) => ({ ...current, [field]: value }))
    setErrors((current) => ({ ...current, [field]: undefined }))
  }
  const start = () => {
    setValues(initial)
    setErrors({})
    setProblem(null)
    setEditing(true)
  }
  const save = () => {
    const body = toBody(values)
    if (!body) {
      setEditing(false)
      return
    }
    setProblem(null)
    update.mutate(
      { id: ticket.id, ...body },
      {
        onSuccess: () => {
          toast.success(`${title} saved`, ticket.number)
          setEditing(false)
        },
        onError: (error) => {
          // Field errors come back as "item.size"; the form uses the last part.
          const fields = Object.fromEntries(
            Object.entries(error.fieldErrors ?? {}).map(([key, message]) => [key.split('.').at(-1), message]),
          )
          setErrors(fields)
          if (error.code !== 'VALIDATION_ERROR' || !error.details?.length) setProblem(error.message)
        },
      },
    )
  }
  return (
    <SectionCard
      icon={icon}
      title={title}
      defaultOpen={defaultOpen}
      action={canEdit && !editing && <EditButton onClick={start} label={`Edit ${title.toLowerCase()}`} />}
    >
      {editing ? (
        <form
          onSubmit={(event) => {
            event.preventDefault()
            save()
          }}
          noValidate
          className="flex flex-col gap-4"
        >
          {problem && <Alert>{problem}</Alert>}
          <div className="grid gap-4 sm:grid-cols-2">{form({ values, set, errors })}</div>
          <div className="flex justify-end gap-2 border-t border-line-soft pt-4">
            <Button variant="secondary" onClick={() => setEditing(false)} disabled={update.isPending}>Cancel</Button>
            <Button type="submit" loading={update.isPending}>
              <CheckIcon size={16} /> Save
            </Button>
          </div>
        </form>
      ) : empty ? (
        <div className="flex flex-col items-start gap-3 rounded-xl border border-dashed border-line px-4 py-3.5">
          <p className="text-[0.84375rem] text-muted">{empty}</p>
          {canEdit && (
            <Button variant="secondary" size="sm" onClick={start}>
              Add details
            </Button>
          )}
        </div>
      ) : (
        view
      )}
    </SectionCard>
  )
}

/** Only the fields whose value changed, or null when nothing did. */
function changedOnly(initial, values, convert = {}) {
  const out = {}
  for (const [field, value] of Object.entries(values)) {
    const next = convert[field] ? convert[field](value) : value
    const before = convert[field] ? convert[field](initial[field]) : initial[field]
    if (String(next ?? '') !== String(before ?? '')) out[field] = next
  }
  return Object.keys(out).length ? out : null
}

const asNumber = (value) => (value === '' || value === null || value === undefined ? null : Number(value))
const optional = (text) => (
  <>
    {text} <span className="font-normal text-muted">(optional)</span>
  </>
)

function SelectField({ id, label, value, onChange, options, error, placeholder = '—' }) {
  return (
    <FormField id={id} label={label} error={error}>
      <Select id={id} value={value ?? ''} onChange={onChange}>
        <option value="">{placeholder}</option>
        {options.map((item) => (
          <option key={item.key ?? item} value={item.key ?? item}>
            {item.label ?? item}
          </option>
        ))}
      </Select>
    </FormField>
  )
}

function TextField({ id, label, value, onChange, error, wide, ...props }) {
  return (
    <div className={cn(wide && 'sm:col-span-2')}>
      <FormField id={id} label={label} error={error}>
        <Input id={id} value={value ?? ''} onChange={onChange} {...props} />
      </FormField>
    </div>
  )
}

function AreaField({ id, label, value, onChange, error, rows = 3 }) {
  return (
    <div className="sm:col-span-2">
      <FormField id={id} label={label} error={error}>
        <Textarea id={id} rows={rows} value={value ?? ''} onChange={onChange} />
      </FormField>
    </div>
  )
}

// ---- The four sections --------------------------------------------------------------------

export function ComplaintSection({ ticket, canEdit, icon }) {
  const lookups = useServiceLookups()
  const config = lookups.config ?? {}
  const initial = {
    category: ticket.category,
    subject: ticket.subject,
    description: ticket.description,
    source: ticket.source,
    channel: ticket.channel,
    priority: ticket.priority,
  }
  return (
    <EditableSection
      ticket={ticket}
      canEdit={canEdit}
      icon={icon}
      title="Complaint"
      initial={initial}
      toBody={(values) => changedOnly(initial, values)}
      view={
        <DetailGrid>
          <Detail label="Nature of complaint">{lookups.ticketCategory(ticket.category)}</Detail>
          <Detail label="Ticket from">{lookups.ticketSource(ticket.source)}</Detail>
          <Detail label="In a few words" wide>{ticket.subject}</Detail>
          <Detail label="Details" wide>
            {ticket.description && <span className="whitespace-pre-line">{ticket.description}</span>}
          </Detail>
          <Detail label="They contacted us by">{lookups.ticketChannel(ticket.channel)}</Detail>
          <Detail label="Priority">{lookups.ticketPriority(ticket.priority).label}</Detail>
        </DetailGrid>
      }
      form={({ values, set, errors }) => (
        <>
          <SelectField id="c-category" label="Nature of complaint" value={values.category} onChange={set('category')} options={config.ticketCategories ?? []} error={errors.category} placeholder="Choose" />
          <SelectField id="c-source" label="Ticket from" value={values.source} onChange={set('source')} options={config.ticketSources ?? []} error={errors.source} placeholder="Choose" />
          <TextField id="c-subject" label="In a few words" value={values.subject} onChange={set('subject')} error={errors.subject} maxLength={160} wide />
          <AreaField id="c-description" label={optional('Details')} value={values.description} onChange={set('description')} error={errors.description} rows={4} />
          <SelectField id="c-channel" label="They contacted us by" value={values.channel} onChange={set('channel')} options={config.ticketChannels ?? []} error={errors.channel} placeholder="Choose" />
          <SelectField id="c-priority" label="Priority" value={values.priority} onChange={set('priority')} options={config.ticketPriorities ?? []} error={errors.priority} placeholder="Choose" />
        </>
      )}
    />
  )
}

export function ProductSection({ ticket, canEdit, icon }) {
  const lookups = useServiceLookups()
  const config = lookups.config ?? {}
  const today = todayIST()
  const { item } = ticket
  const initial = { brand: ticket.brand, product: ticket.product, ...item }
  return (
    <EditableSection
      ticket={ticket}
      canEdit={canEdit}
      icon={icon}
      title="Product"
      initial={initial}
      toBody={(values) => {
        const { brand, product, ...rest } = values
        const top = changedOnly({ brand: initial.brand, product: initial.product }, { brand, product }) ?? {}
        const itemChanges = changedOnly(item, rest, { quantity: asNumber, invoiceValue: asNumber })
        if (!Object.keys(top).length && !itemChanges) return null
        return { ...top, ...(itemChanges && { item: itemChanges }) }
      }}
      view={
        <DetailGrid>
          <Detail label="Product">
            {ticket.product && (
              <>
                {ticket.product}
                {ticket.warranty?.code && <span className="block text-[0.75rem] text-muted">Warranty {ticket.warranty.code}</span>}
              </>
            )}
          </Detail>
          <Detail label="Brand">{lookups.brand(ticket.brand)}</Detail>
          <Detail label="Size">{item.size}</Detail>
          <Detail label="Quantity">{item.quantity}</Detail>
          <Detail label="Date of purchase">{item.purchaseDay && formatDay(item.purchaseDay)}</Detail>
          <Detail label="Date of manufacture">{item.manufactureDay && formatDay(item.manufactureDay)}</Detail>
          <Detail label="Invoice value">{item.invoiceValue !== null && formatMoney(item.invoiceValue)}</Detail>
          <Detail label="Serial number">{item.serialNo}</Detail>
          <Detail label="Dealer">{item.dealerName}</Detail>
          <Detail label="Factory">{item.factory}</Detail>
        </DetailGrid>
      }
      form={({ values, set, errors }) => (
        <>
          <TextField id="p-product" label={optional('Product')} value={values.product} onChange={set('product')} error={errors.product} maxLength={160} placeholder="e.g. Proactive Back" />
          <FormField id="p-brand" label="Brand" error={errors.brand} hint={ticket.warranty?.id ? 'Comes from the linked warranty' : undefined}>
            <Select id="p-brand" value={values.brand} onChange={set('brand')} disabled={Boolean(ticket.warranty?.id)}>
              {(config.brands ?? []).map((brand) => <option key={brand.key} value={brand.key}>{brand.label}</option>)}
            </Select>
          </FormField>
          <TextField id="p-size" label={optional('Size')} value={values.size} onChange={set('size')} error={errors.size} maxLength={60} placeholder='e.g. 75 x 35 x 5"' />
          <TextField id="p-quantity" label="Quantity" type="number" inputMode="numeric" min={1} max={999} value={values.quantity} onChange={set('quantity')} error={errors.quantity} />
          <TextField id="p-purchase" label="Date of purchase" type="date" max={today} value={values.purchaseDay} onChange={set('purchaseDay')} error={errors.purchaseDay} />
          <TextField id="p-made" label={optional('Date of manufacture')} type="date" max={values.purchaseDay || today} value={values.manufactureDay} onChange={set('manufactureDay')} error={errors.manufactureDay} />
          <TextField id="p-invoice" label={optional('Invoice value (₹)')} type="number" inputMode="decimal" min={0} value={values.invoiceValue} onChange={set('invoiceValue')} error={errors.invoiceValue} />
          <TextField id="p-serial" label={optional('Serial number')} value={values.serialNo} onChange={set('serialNo')} error={errors.serialNo} maxLength={60} />
          <TextField id="p-dealer" label={optional('Dealer')} value={values.dealerName} onChange={set('dealerName')} error={errors.dealerName} maxLength={160} />
          <SelectField id="p-factory" label={optional('Factory')} value={values.factory} onChange={set('factory')} options={config.factories ?? []} error={errors.factory} />
        </>
      )}
    />
  )
}

export function FulfilmentSection({ ticket, canEdit, icon }) {
  const lookups = useServiceLookups()
  const config = lookups.config ?? {}
  const f = ticket.fulfilment
  const initial = { ...f }
  const filled = Object.values(f).some((value) => value !== null && value !== '')
  return (
    <EditableSection
      ticket={ticket}
      canEdit={canEdit}
      icon={icon}
      title="Replacement and pick-up"
      defaultOpen={filled}
      initial={initial}
      empty={!filled && 'Fill this in when a replacement, repair or pick-up is arranged.'}
      toBody={(values) => {
        const changes = changedOnly(initial, values)
        return changes && { fulfilment: changes }
      }}
      view={
        <DetailGrid>
          <Detail label="Solution">{f.solution && lookups.solution(f.solution)}</Detail>
          <Detail label="Pick-up partner">{f.pickupPartner && lookups.pickupPartner(f.pickupPartner)}</Detail>
          <Detail label="Pick-up details" wide>{f.pickupDetails && <span className="whitespace-pre-line">{f.pickupDetails}</span>}</Detail>
          <Detail label="New SO number">{f.newSoNumber}</Detail>
          <Detail label="Dispatch details">{f.dispatchDetails && <span className="whitespace-pre-line">{f.dispatchDetails}</span>}</Detail>
          <Detail label="New product information" wide>{f.newProductInfo && <span className="whitespace-pre-line">{f.newProductInfo}</span>}</Detail>
        </DetailGrid>
      }
      form={({ values, set, errors }) => (
        <>
          <SelectField id="f-solution" label={optional('Solution')} value={values.solution} onChange={set('solution')} options={config.ticketSolutions ?? []} error={errors.solution} />
          <SelectField id="f-partner" label={optional('Pick-up partner')} value={values.pickupPartner} onChange={set('pickupPartner')} options={config.pickupPartners ?? []} error={errors.pickupPartner} />
          <AreaField id="f-pickup" label={optional('Pick-up details')} value={values.pickupDetails} onChange={set('pickupDetails')} error={errors.pickupDetails} rows={2} />
          <TextField id="f-so" label={optional('New SO number')} value={values.newSoNumber} onChange={set('newSoNumber')} error={errors.newSoNumber} maxLength={60} />
          <TextField id="f-dispatch" label={optional('Dispatch details')} value={values.dispatchDetails} onChange={set('dispatchDetails')} error={errors.dispatchDetails} maxLength={1000} />
          <AreaField id="f-new" label={optional('New product information')} value={values.newProductInfo} onChange={set('newProductInfo')} error={errors.newProductInfo} rows={2} />
        </>
      )}
    />
  )
}

export function PaymentSection({ ticket, canEdit, icon }) {
  const lookups = useServiceLookups()
  const config = lookups.config ?? {}
  const p = ticket.payment
  const initial = { ...p }
  const filled = Boolean(p.paidOn || p.mode || p.amount !== null)
  return (
    <EditableSection
      ticket={ticket}
      canEdit={canEdit}
      icon={icon}
      title="Payment"
      defaultOpen={filled}
      initial={initial}
      empty={!filled && 'Only for chargeable work: record what the customer paid.'}
      toBody={(values) => {
        const changes = changedOnly(initial, values, { amount: asNumber })
        return changes && { payment: changes }
      }}
      view={
        <DetailGrid>
          <Detail label="Amount collected">{p.amount !== null && formatMoney(p.amount)}</Detail>
          <Detail label="Mode of payment">{p.mode && lookups.paymentMode(p.mode)}</Detail>
          <Detail label="Date of payment">{p.paidOn && formatDay(p.paidOn)}</Detail>
        </DetailGrid>
      }
      form={({ values, set, errors }) => (
        <>
          <TextField id="pay-amount" label={optional('Amount collected (₹)')} type="number" inputMode="decimal" min={0} value={values.amount} onChange={set('amount')} error={errors.amount} />
          <SelectField id="pay-mode" label={optional('Mode of payment')} value={values.mode} onChange={set('mode')} options={config.paymentModes ?? []} error={errors.mode} />
          <TextField id="pay-day" label={optional('Date of payment')} type="date" max={todayIST()} value={values.paidOn} onChange={set('paidOn')} error={errors.paidOn} />
        </>
      )}
    />
  )
}

// ---- Stage menu and progress --------------------------------------------------------------

/**
 * The stage as a menu (a native select, so phones get their own picker). Picking a stage asks
 * for a note (and the pick-up partner) first; "Close ticket…" opens the close dialog.
 */
export function StageMenu({ ticket, canChange, canClose, onPick, className }) {
  const lookups = useServiceLookups()
  const statuses = lookups.config?.ticketStatuses ?? []
  const groups = lookups.config?.ticketStatusGroups ?? []
  const current = lookups.ticketStatus(ticket.status)
  if (!canChange) {
    return (
      <span className={cn('inline-flex h-9 items-center gap-2 rounded-full px-3.5 text-[0.84375rem] font-semibold', TONE_CLASSES[current.tone], className)}>
        <span className="size-2 rounded-full bg-current" aria-hidden="true" />
        {current.label}
      </span>
    )
  }
  return (
    <label className={cn('relative inline-flex', className)}>
      <span className="sr-only">Stage</span>
      <span
        aria-hidden="true"
        className={cn(
          'pointer-events-none absolute inset-y-0 left-0 flex items-center gap-2 pl-3.5 text-[0.84375rem] font-semibold',
          TONE_CLASSES[current.tone].split(' ').find((name) => name.startsWith('text-')),
        )}
      >
        <span className="size-2 rounded-full bg-current" />
      </span>
      <select
        value={ticket.status}
        onChange={(event) => onPick(event.target.value)}
        className={cn(
          'h-9 w-full cursor-pointer appearance-none rounded-full border-0 pr-9 pl-8 text-[0.84375rem] font-semibold',
          TONE_CLASSES[current.tone],
          focusRing,
        )}
      >
        {!current.manual && <option value={ticket.status}>{current.label}</option>}
        {groups
          .filter((group) => group.key !== 'finish')
          .map((group) => (
            <optgroup key={group.key} label={group.label}>
              {statuses
                .filter((status) => status.group === group.key && status.manual)
                .map((status) => (
                  <option key={status.key} value={status.key}>
                    {status.label}
                  </option>
                ))}
            </optgroup>
          ))}
        {canClose && (
          <optgroup label="Finish">
            <option value="__close">Close ticket…</option>
          </optgroup>
        )}
      </select>
      <ChevronDownIcon size={16} aria-hidden="true" className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 opacity-70" />
    </label>
  )
}

const STEPS = [
  { key: 'new', label: 'New' },
  { key: 'in_progress', label: 'In Progress' },
  { key: 'assigned', label: 'Assigned' },
  { key: 'visited', label: 'Visited' },
  { key: 'pickup', label: 'Pick-up' },
  { key: 'closed', label: 'Closed' },
]
const STEP_OF = {
  new: 0,
  in_progress: 1,
  follow_up: 1,
  packed_images_pending: 1,
  pending_customer: 1,
  reopened: 1,
  assigned: 2,
  visited: 3,
  pickup_initiated: 4,
  reverse_pickup: 4,
  credit_note: 4,
  closed: 5,
}

/**
 * Where the ticket is on the usual path (New → … → Closed). Steps it has been through are
 * ticked; a side stage (Follow Up, Pending from customer…) shows as a tag on the furthest step.
 */
export function StageProgress({ ticket, events }) {
  const lookups = useServiceLookups()
  const history = [
    ticket.status,
    ...events.filter((event) => event.type === 'ticket_status').map((event) => event.data?.to),
    ...(events.some((event) => event.type === 'visit_reported') ? ['visited'] : []),
  ]
  const furthest = ticket.status === 'reopened' ? 1 : Math.max(0, ...history.map((status) => STEP_OF[status] ?? 0))
  const current = STEP_OF[ticket.status] ?? 0
  const side = STEPS[current]?.key !== ticket.status && ticket.status !== 'closed'
  const at = side ? Math.max(current, furthest) : current
  return (
    <ol className="flex items-center gap-1 overflow-x-auto rounded-section border border-line bg-surface px-3 py-3 shadow-xs scrollbar-thin sm:px-5" aria-label="Progress">
      {STEPS.map((step, index) => {
        const done = index < at || (index === at && ticket.status === 'closed')
        const here = index === at
        return (
          <li key={step.key} className="flex flex-none items-center gap-1">
            {index > 0 && <span aria-hidden="true" className={cn('h-0.5 w-4 rounded-full sm:w-8', index <= at ? 'bg-accent' : 'bg-line')} />}
            <span
              className={cn(
                'flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[0.78125rem] font-semibold whitespace-nowrap',
                here ? 'bg-accent text-white' : done ? 'text-accent-ink' : 'text-muted',
              )}
              aria-current={here ? 'step' : undefined}
            >
              {done && !here ? <CheckIcon size={13} /> : <span className={cn('size-1.5 rounded-full', here ? 'bg-white' /* theme-ok: on the accent fill */ : 'bg-line')} aria-hidden="true" />}
              {step.label}
              {here && side && (
                <span className={'rounded-full bg-white/20 px-1.5 text-[0.6875rem]' /* theme-ok: on the accent fill */}>{lookups.ticketStatus(ticket.status).label}</span>
              )}
            </span>
          </li>
        )
      })}
    </ol>
  )
}
