import { useState } from 'react'
import { Link } from 'react-router'
import { useUpdateWarranty, useWarranty, useWarrantyAction } from '../../api/service'
import { useAuth } from '../../auth/useAuth'
import { PencilIcon } from '../../components/icons'
import { useToast } from '../../components/toast/useToast'
import { Alert } from '../../components/ui/Alert'
import { Button } from '../../components/ui/Button'
import { Checkbox } from '../../components/ui/Checkbox'
import { Dialog } from '../../components/ui/Dialog'
import { FormField } from '../../components/ui/FormField'
import { Input } from '../../components/ui/Input'
import { Skeleton } from '../../components/ui/Skeleton'
import { Textarea } from '../../components/ui/Textarea'
import { P } from '../../constants/permissions'
import { cn } from '../../lib/cn'
import { formatDateTime } from '../../lib/format'
import { focusRing } from '../../lib/styles'
import { OpenFileButton } from './FileUpload'
import { CUSTOMER_EDITORS, endsLabel, formatDay, formatMoney, termLabel, todayIST, useServiceLookups } from './serviceFormat'
import { WarrantyStatePill, WarrantyTermBar } from './WarrantyBits'

/** One warranty: product and term, where it was bought, invoice, and its actions. */
export function WarrantyDrawer({ warrantyId, onClose }) {
  const warranty = useWarranty(warrantyId)
  const data = warranty.data
  return (
    <Dialog open={Boolean(warrantyId)} onClose={onClose} placement="right" size="lg" title={data ? data.productSnapshot.name : 'Warranty'} description={data ? `${data.code}${data.serialNo ? ` · Serial ${data.serialNo}` : ''}` : undefined}>
      {warranty.isError ? <Alert>{warranty.error.message}</Alert> : !data ? <Skeleton className="h-64" /> : <WarrantyDetails warranty={data} />}
    </Dialog>
  )
}

function Fact({ label, children }) {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="text-[0.75rem] text-muted">{label}</dt>
      <dd className="text-[0.875rem] font-medium text-ink">{children}</dd>
    </div>
  )
}

function WarrantyDetails({ warranty }) {
  const lookups = useServiceLookups()
  const { can, canAny } = useAuth()
  const [dialog, setDialog] = useState(null) // 'edit' | 'void' | 'cancel'
  const today = todayIST()
  const snapshot = warranty.productSnapshot
  const editable = warranty.status === 'active' && !warranty.openClaim

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center gap-2">
        <WarrantyStatePill state={warranty.state} size="md" />
        <span className="text-[0.84375rem] text-ink-2">
          {lookups.brand(warranty.brand)} · {termLabel(snapshot.warrantyMonths)}
          {warranty.status === 'active' && <span className="text-muted"> · {endsLabel(warranty.endDay, today)}</span>}
        </span>
      </div>

      <WarrantyTermBar warranty={warranty} today={today} />

      {warranty.status !== 'active' && (
        <Alert tone={warranty.status === 'void' ? 'error' : 'info'}>
          {warranty.status === 'void' && <>Void: {warranty.voidReasons.map(lookups.voidReason).join(', ')}. </>}
          {warranty.status === 'cancelled' && <>Cancelled. </>}
          {warranty.status === 'replaced' && <>Replaced{warranty.replacedBy && <> by {warranty.replacedBy.code}</>}. </>}
          {warranty.statusNote}
          {warranty.statusBy && <span className="block text-[0.78125rem] opacity-80">{warranty.statusBy.name} · {formatDateTime(warranty.statusAt)}</span>}
        </Alert>
      )}
      {warranty.openClaim && <Alert tone="warning">A claim is open on this warranty, so it can’t be changed until the claim closes.</Alert>}

      <dl className="grid grid-cols-2 gap-x-4 gap-y-4">
        <Fact label="Customer">
          <Link to={`/customers/${warranty.customer.id}`} className={cn('text-accent-ink hover:underline', focusRing)}>{warranty.customer.name}</Link>
          {warranty.customer.city && <span className="block text-[0.78125rem] font-normal text-muted">{warranty.customer.city}</span>}
        </Fact>
        <Fact label="Product">{snapshot.name}{snapshot.size && <span className="font-normal text-muted"> · {snapshot.size}</span>}</Fact>
        <Fact label="Bought on">{formatDay(warranty.purchaseDay)}</Fact>
        <Fact label="Covered till">{formatDay(warranty.endDay)}</Fact>
        <Fact label="Free replacement till">{formatDay(warranty.fullCoverEndDay)}</Fact>
        <Fact label="Bought from">{warranty.purchasedFrom || '—'}{warranty.dealer && <span className="block text-[0.78125rem] font-normal text-muted">Dealer {warranty.dealer.code}</span>}</Fact>
        <Fact label="Invoice">{warranty.invoiceNo || '—'}</Fact>
        <Fact label="Price">{formatMoney(warranty.price)}</Fact>
        <Fact label="Registered">{lookups.channel(warranty.registeredVia)}{warranty.createdBy && <span className="block text-[0.78125rem] font-normal text-muted">by {warranty.createdBy.name}</span>}</Fact>
        {warranty.replaces && <Fact label="Replaces">{warranty.replaces.code}</Fact>}
      </dl>
      {warranty.notes && <p className="rounded-control bg-page px-4 py-3 text-[0.84375rem] whitespace-pre-line">{warranty.notes}</p>}
      {warranty.invoiceFile && <OpenFileButton fileId={warranty.invoiceFile} />}

      {editable && (
        <div className="flex flex-wrap gap-2 border-t border-line-soft pt-4">
          {canAny(CUSTOMER_EDITORS) && (
            <Button variant="secondary" size="sm" onClick={() => setDialog('edit')}>
              <PencilIcon size={15} /> Edit details
            </Button>
          )}
          {canAny([P.CUSTOMER_MANAGE, P.SERVICE_MANAGE]) && (
            <Button variant="secondary" size="sm" onClick={() => setDialog('void')}>Make void (misuse)</Button>
          )}
          {can(P.CUSTOMER_MANAGE) && (
            <Button variant="ghost" size="sm" onClick={() => setDialog('cancel')}>Cancel (entered by mistake)</Button>
          )}
        </div>
      )}

      {dialog === 'edit' && <EditWarrantyDialog warranty={warranty} onClose={() => setDialog(null)} />}
      {(dialog === 'void' || dialog === 'cancel') && <CloseWarrantyDialog warranty={warranty} action={dialog} onClose={() => setDialog(null)} />}
    </div>
  )
}

function EditWarrantyDialog({ warranty, onClose }) {
  const update = useUpdateWarranty()
  const toast = useToast()
  const [form, setForm] = useState({
    serialNo: warranty.serialNo,
    invoiceNo: warranty.invoiceNo,
    purchaseDay: warranty.purchaseDay,
    purchasedFrom: warranty.purchasedFrom,
    price: warranty.price ?? '',
    notes: warranty.notes,
  })
  const [errors, setErrors] = useState({})
  const [problem, setProblem] = useState(null)
  const set = (key) => (event) => setForm((current) => ({ ...current, [key]: event.target.value }))
  const save = (event) => {
    event.preventDefault()
    setErrors({})
    setProblem(null)
    // Only what changed (an unchanged purchase date must not reset when cover starts).
    const next = { ...form, price: form.price === '' ? null : Number(form.price) }
    const body = Object.fromEntries(Object.entries(next).filter(([key, value]) => value !== (warranty[key] ?? (key === 'price' ? null : ''))))
    if ('purchasedFrom' in body) body.dealerId = null
    if (Object.keys(body).length === 0) return onClose()
    update.mutate(
      { id: warranty.id, ...body },
      {
        onSuccess: () => {
          toast.success('Warranty saved', warranty.code)
          onClose()
        },
        onError: (error) => {
          setErrors(error.fieldErrors ?? {})
          setProblem(error.message)
        },
      },
    )
  }
  return (
    <Dialog open onClose={onClose} title={`Edit ${warranty.code}`} size="md" busy={update.isPending} dismissOnBackdrop={false} footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button type="submit" form="edit-warranty" loading={update.isPending}>Save</Button></>}>
      <form id="edit-warranty" onSubmit={save} noValidate className="flex flex-col gap-4">
        {problem && <Alert>{problem}</Alert>}
        <div className="grid gap-4 sm:grid-cols-2">
          <FormField id="edit-serial" label="Serial number" error={errors.serialNo}><Input id="edit-serial" value={form.serialNo} onChange={set('serialNo')} data-autofocus /></FormField>
          <FormField id="edit-day" label="Purchase date" error={errors.purchaseDay || errors.startDay}><Input id="edit-day" type="date" max={todayIST()} value={form.purchaseDay} onChange={set('purchaseDay')} /></FormField>
          <FormField id="edit-invoice" label="Invoice number" error={errors.invoiceNo}><Input id="edit-invoice" value={form.invoiceNo} onChange={set('invoiceNo')} /></FormField>
          <FormField id="edit-price" label="Price paid, ₹" error={errors.price}><Input id="edit-price" inputMode="decimal" value={form.price} onChange={(event) => setForm((c) => ({ ...c, price: event.target.value.replace(/[^\d.]/g, '') }))} /></FormField>
        </div>
        <FormField id="edit-shop" label="Bought from" error={errors.purchasedFrom}><Input id="edit-shop" value={form.purchasedFrom} onChange={set('purchasedFrom')} /></FormField>
        <FormField id="edit-notes" label="Notes" error={errors.notes}><Textarea id="edit-notes" rows={3} value={form.notes} onChange={set('notes')} /></FormField>
      </form>
    </Dialog>
  )
}

function CloseWarrantyDialog({ warranty, action, onClose }) {
  const lookups = useServiceLookups()
  const run = useWarrantyAction()
  const toast = useToast()
  const [reasons, setReasons] = useState([])
  const [note, setNote] = useState('')
  const [problem, setProblem] = useState(null)
  const isVoid = action === 'void'
  const submit = () => {
    setProblem(null)
    run.mutate(
      { id: warranty.id, action, body: isVoid ? { reasons, note } : { note } },
      {
        onSuccess: () => {
          toast.success(isVoid ? 'Warranty made void' : 'Warranty cancelled', warranty.code)
          onClose()
        },
        onError: (error) => setProblem(error.details?.[0]?.message ?? error.message),
      },
    )
  }
  const ready = note.trim().length >= 3 && (!isVoid || reasons.length > 0)
  return (
    <Dialog
      open
      onClose={onClose}
      title={isVoid ? `Make ${warranty.code} void?` : `Cancel ${warranty.code}?`}
      description={isVoid ? 'The product is no longer covered and its serial can’t be registered again. This is logged.' : 'For a warranty entered by mistake. It stops counting and its serial can be used again. This is logged.'}
      size="md"
      busy={run.isPending}
      footer={<><Button variant="secondary" onClick={onClose}>Keep it</Button><Button variant="danger" onClick={submit} loading={run.isPending} disabled={!ready}>{isVoid ? 'Make void' : 'Cancel warranty'}</Button></>}
    >
      <div className="flex flex-col gap-4">
        {problem && <Alert>{problem}</Alert>}
        {isVoid && (
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1.5 text-[0.84375rem] font-semibold">What was found</legend>
            <div className="grid gap-2 sm:grid-cols-2">
              {(lookups.config?.voidReasons ?? []).map((reason) => (
                <label key={reason.key} className="flex items-center gap-2 text-sm">
                  <Checkbox checked={reasons.includes(reason.key)} onChange={() => setReasons((current) => (current.includes(reason.key) ? current.filter((r) => r !== reason.key) : [...current, reason.key]))} />
                  {reason.label}
                </label>
              ))}
            </div>
          </fieldset>
        )}
        <FormField id="close-note" label={isVoid ? 'Details' : 'Why'}>
          <Textarea id="close-note" rows={3} value={note} onChange={(event) => setNote(event.target.value)} data-autofocus />
        </FormField>
      </div>
    </Dialog>
  )
}
