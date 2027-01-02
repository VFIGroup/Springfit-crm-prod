import { useEffect, useId, useState } from 'react'
import { useChangeStatus, useLogCall } from '../../api/leads'
import { useAuth } from '../../auth/useAuth'
import { AlertIcon, BagIcon, ClockIcon, PencilIcon, PhoneIcon, RefreshIcon, TagIcon } from '../../components/icons'
import { takeLogRequest, useCallState } from '../../components/calls/callStore'
import { useToast } from '../../components/toast/useToast'
import { useConfirm } from '../../components/confirm/useConfirm'
import { Button } from '../../components/ui/Button'
import { Dialog } from '../../components/ui/Dialog'
import { Input, Label } from '../../components/ui/Input'
import { Textarea } from '../../components/ui/Textarea'
import { P } from '../../constants/permissions'
import { cn } from '../../lib/cn'
import { formatDateTime, formatRelativeTime } from '../../lib/format'
import { focusRing } from '../../lib/styles'
import { SaleItemsField } from './SaleItemsField'
import { useNow } from './leadFormat'
import {
  SALE_CORRECTION_HOURS,
  emptySaleItem,
  formatRupees,
  saleBody,
  saleItemLabel,
  saleItemsError,
  saleItemsFrom,
} from './saleFormat'

const KEEP = '__keep__'
const HOUR = 60 * 60 * 1000

/** "2026-12-10T11:00" in the browser's time zone, for <input type="datetime-local">. */
function toLocalInput(date) {
  const pad = (n) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function atHour(daysAhead, hour) {
  const date = new Date()
  date.setDate(date.getDate() + daysAhead)
  date.setHours(hour, 0, 0, 0)
  return date
}

function quickDates(status) {
  const laterToday = new Date(Date.now() + 3 * HOUR)
  laterToday.setMinutes(0, 0, 0)
  const common = [
    { label: 'In 3 hours', date: laterToday },
    { label: 'Tomorrow 11 AM', date: atHour(1, 11) },
    { label: 'In 3 days', date: atHour(3, 11) },
  ]
  return status === 'future'
    ? [{ label: 'In 1 week', date: atHour(7, 11) }, { label: 'In 2 weeks', date: atHour(14, 11) }, { label: 'In 1 month', date: atHour(30, 11) }, { label: 'In 3 months', date: atHour(90, 11) }]
    : common
}

/** A row of pill-shaped radio buttons. options: [{ key, label, hint? }] */
function ChoiceChips({ label, options, value, onChange, tone = 'accent' }) {
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-2 text-[0.8125rem] font-semibold text-ink-2">{label}</legend>
      <div role="radiogroup" className="flex flex-wrap gap-2">
        {options.map((option) => {
          const selected = option.key === value
          return (
            <button
              key={option.key}
              type="button"
              role="radio"
              aria-checked={selected}
              title={option.hint}
              onClick={() => onChange(option.key)}
              className={cn(
                'flex cursor-pointer flex-col items-start rounded-xl border px-3.5 py-2 text-left text-[0.84375rem] font-semibold transition-colors',
                focusRing,
                selected
                  ? tone === 'rose'
                    ? 'border-rose-ink bg-rose text-rose-ink'
                    : 'border-focus bg-accent-tint text-accent-ink'
                  : 'border-line bg-surface text-ink-2 hover:border-field-line hover:text-ink',
              )}
            >
              {option.label}
              {option.hint && <span className="text-[0.71875rem] font-medium opacity-75">{option.hint}</span>}
            </button>
          )
        })}
      </div>
    </fieldset>
  )
}

/**
 * Log a call (outcome + optional status change) or just change the status.
 * mode: 'call' | 'status' | 'sale' (correct a recorded sale: status stays Sale)
 */
function UpdateLeadDialog({ lead, mode, lookups, onClose, initialOutcome = '', draft }) {
  const formId = useId()
  const toast = useToast()
  const confirm = useConfirm()
  const config = lookups.config
  const logCall = useLogCall(lead.id)
  const changeStatus = useChangeStatus(lead.id)
  const mutation = mode === 'call' ? logCall : changeStatus
  const editingSale = mode === 'sale'

  const [outcome, setOutcome] = useState(initialOutcome ?? '')
  const [note, setNote] = useState(() => (draft?.note ?? '').slice(0, config?.limits.note ?? 1000))
  const [status, setStatus] = useState(mode === 'call' ? KEEP : editingSale ? 'sale' : (draft?.status ?? ''))
  const [followUpAt, setFollowUpAt] = useState('')
  const [junkReason, setJunkReason] = useState('')
  const [junkNote, setJunkNote] = useState('')
  const [saleItems, setSaleItems] = useState(() => (editingSale ? saleItemsFrom(lead.sale) : [emptySaleItem()]))
  const [error, setError] = useState('')

  const maxCalls = config?.maxCallAttempts ?? 6
  const thisCall = (lead.callAttempts ?? 0) + 1
  const target = status && status !== KEEP ? lookups.status(status) : null
  const unanswered = outcome && outcome !== 'connected'
  const suggestJunk = mode === 'call' && unanswered && thisCall >= maxCalls && status !== 'junk'

  // "Fresh" is only where leads start; a closed lead being reopened can't go back to it either.
  const statusOptions = (config?.statuses ?? [])
    .filter((item) => item.key !== 'new' && !item.retired)
    .map((item) => ({ key: item.key, label: item.label, hint: item.description }))
  const options =
    mode === 'call'
      ? [{ key: KEEP, label: `Keep as ${lookups.status(lead.status).label}`, hint: 'No change' }, ...statusOptions.filter((item) => item.key !== lead.status)]
      : statusOptions

  function pickStatus(key) {
    setStatus(key)
    setError('')
    const info = key !== KEEP ? lookups.status(key) : null
    if (info?.needsDate && !followUpAt) setFollowUpAt(toLocalInput(quickDates(key)[0].date))
  }

  async function submit(event) {
    event.preventDefault()
    setError('')
    if (mode === 'call' && !outcome) return setError('Choose what happened on the call.')
    if (mode === 'status' && !status) return setError('Choose a status.')
    if (target?.needsDate && !followUpAt) return setError('Choose when to call back.')
    if (target?.needsReason && !junkReason) return setError('Choose why this lead is junk.')
    if (target?.needsReason && junkReason === 'other' && !junkNote.trim()) return setError('Write a short reason.')
    if (target?.needsSale) {
      const problem = saleItemsError(saleItems)
      if (problem) return setError(problem)
    }
    if (target && !note.trim()) {
      return setError(editingSale ? 'Write what was corrected.' : 'Write remarks to change the status.')
    }

    const body = {}
    if (mode === 'call') body.outcome = outcome
    if (note.trim()) body.note = note.trim()
    if (target) {
      body.status = status
      if (target.needsDate) body.followUpAt = new Date(followUpAt).toISOString()
      if (target.needsReason) {
        body.junkReason = junkReason
        if (junkNote.trim()) body.junkNote = junkNote.trim()
      }
      if (target.needsSale) body.sale = saleBody(saleItems)
    }

    if (target && target.isOpen === false && !editingSale) {
      const ok = await confirm({
        title: `Close ${lead.name} as ${target.label}?`,
        body: 'The lead leaves the open lists. You can reopen it later from this panel.',
        confirmLabel: `Close as ${target.label}`,
        tone: status === 'junk' ? 'danger' : 'primary',
      })
      if (!ok) return
    }

    try {
      const updated = await mutation.mutateAsync(body)
      const statusLabel = lookups.status(updated.status).label
      if (editingSale) toast.success('Sale updated', formatRupees(updated.sale?.total))
      else if (updated.sale && target?.needsSale) toast.success('Sale recorded', formatRupees(updated.sale.total))
      else toast.success(mode === 'call' ? `Call ${updated.callAttempts} logged` : 'Status updated', statusLabel)
      onClose()
    } catch (err) {
      setError(err.message)
    }
  }

  return (
    <Dialog
      open
      onClose={onClose}
      title={
        mode === 'call'
          ? `Log call ${Math.min(thisCall, 99)} of ${maxCalls}`
          : editingSale
            ? lead.sale
              ? 'Correct the sale'
              : 'Add sale details'
            : lead.isOpen
              ? 'Change status'
              : 'Reopen lead'
      }
      description={lead.name}
      size="md"
      busy={mutation.isPending}
      dismissOnBackdrop={false}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={mutation.isPending}>
            Cancel
          </Button>
          <Button type="submit" form={formId} loading={mutation.isPending}>
            {mode === 'call' ? 'Save call' : editingSale ? 'Save sale' : 'Save status'}
          </Button>
        </>
      }
    >
      <form id={formId} onSubmit={submit} className="flex flex-col gap-6">
        {mode === 'call' && (
          <>
            <ChoiceChips label="What happened?" options={config?.callOutcomes ?? []} value={outcome} onChange={(key) => { setOutcome(key); setError('') }} />
            {suggestJunk && (
              <div className="flex items-start gap-2.5 rounded-xl bg-sun px-3.5 py-3 text-[0.8125rem] text-sun-ink">
                <AlertIcon size={16} className="mt-0.5 flex-none" />
                <div className="flex flex-col gap-1.5">
                  <span>
                    This is call {thisCall} of {maxCalls} without an answer. If they never pick up, close it as Junk.
                  </span>
                  <button
                    type="button"
                    className={cn('w-fit cursor-pointer font-semibold underline', focusRing)}
                    onClick={() => {
                      pickStatus('junk')
                      setJunkReason('not_reachable')
                    }}
                  >
                    Mark as Junk: not reachable
                  </button>
                </div>
              </div>
            )}
          </>
        )}

        {!editingSale && (
          <ChoiceChips label={mode === 'call' ? 'Status after this call' : 'New status'} options={options} value={status} onChange={pickStatus} />
        )}

        {target?.needsSale && <SaleItemsField brand={lead.brand} items={saleItems} onChange={(items) => { setSaleItems(items); setError('') }} />}

        {target?.needsDate && (
          <div className="flex flex-col gap-2">
            <Label htmlFor={`${formId}-date`}>Call back on</Label>
            <div className="flex flex-wrap gap-1.5">
              {quickDates(status).map((quick) => (
                <button
                  key={quick.label}
                  type="button"
                  onClick={() => setFollowUpAt(toLocalInput(quick.date))}
                  className={cn(
                    'cursor-pointer rounded-full border border-line bg-surface px-3 py-1 text-[0.78125rem] font-semibold text-ink-2 hover:border-field-line hover:text-ink',
                    focusRing,
                  )}
                >
                  {quick.label}
                </button>
              ))}
            </div>
            <Input
              id={`${formId}-date`}
              type="datetime-local"
              value={followUpAt}
              min={toLocalInput(new Date())}
              onChange={(event) => setFollowUpAt(event.target.value)}
            />
          </div>
        )}

        {target?.needsReason && (
          <>
            <ChoiceChips label="Why is it junk?" options={config?.junkReasons ?? []} value={junkReason} onChange={setJunkReason} tone="rose" />
            {junkReason === 'other' && (
              <div className="flex flex-col gap-2">
                <Label htmlFor={`${formId}-junk`}>Reason</Label>
                <Input
                  id={`${formId}-junk`}
                  value={junkNote}
                  maxLength={300}
                  onChange={(event) => setJunkNote(event.target.value)}
                  placeholder="e.g. Already bought from a store"
                />
              </div>
            )}
          </>
        )}

        {/* Remarks: required whenever the status changes, so everyone can see why. */}
        <div className="flex flex-col gap-2">
          <Label htmlFor={`${formId}-note`}>
            Remarks{' '}
            {target ? (
              <span className="font-normal text-rose-ink">{editingSale ? '(required: what was corrected)' : '(required to change the status)'}</span>
            ) : (
              <span className="font-normal text-muted">(optional)</span>
            )}
          </Label>
          <Textarea
            id={`${formId}-note`}
            rows={2}
            value={note}
            maxLength={config?.limits.note}
            onChange={(event) => {
              setNote(event.target.value)
              setError('')
            }}
            placeholder="What they said, size or budget, best time to call…"
            className="min-h-18"
            aria-required={Boolean(target)}
          />
        </div>

        {error && (
          <p role="alert" className="text-[0.8125rem] font-medium text-rose-ink">
            {error}
          </p>
        )}
      </form>
    </Dialog>
  )
}

/** Call counter, callback date and the "Log call" / "Change status" actions for one lead. */
/** What was sold, for a lead closed as Sale, with "Correct" for its owner (for a day) and managers. */
function SaleSummary({ lead, canEdit, onEdit }) {
  const sale = lead.sale
  return (
    <div className="flex flex-col gap-2 rounded-xl bg-mint px-3.5 py-3 text-mint-ink">
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-2 text-[0.8125rem] font-semibold">
          <BagIcon size={15} />
          {sale ? `Sold for ${formatRupees(sale.total)}` : 'Sold: no product or price recorded'}
        </span>
        {canEdit && (
          <button
            type="button"
            onClick={onEdit}
            className={cn('flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-[0.78125rem] font-semibold underline-offset-2 hover:underline', focusRing)}
          >
            <PencilIcon size={13} />
            {sale ? 'Correct' : 'Add details'}
          </button>
        )}
      </div>
      {sale && (
        <ul className="flex flex-col gap-0.5 text-[0.8125rem]">
          {sale.items.map((item, index) => (
            <li key={index} className="flex justify-between gap-3">
              <span className="min-w-0 truncate">{saleItemLabel(item)}</span>
              <span className="flex-none tabular-nums">{formatRupees(item.quantity * item.unitPrice)}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

export function LeadProgress({ lead, lookups }) {
  const { can, user } = useAuth()
  const now = useNow()
  const [mode, setMode] = useState(null)
  const [callOutcome, setCallOutcome] = useState('')
  const [draft, setDraft] = useState(null)
  const { logRequest } = useCallState()
  // A call placed from the CRM ended: open "Log call" with how it went filled in. Or "Use this
  // result" on an AI call: open "Change status" with the remarks written.
  useEffect(() => {
    if (logRequest?.leadId !== lead.id || !lead.isOpen) return
    const request = takeLogRequest(lead.id)
    setCallOutcome(request?.outcome ?? '')
    setDraft(request?.draft ?? null)
    setMode(request?.draft ? 'status' : 'call')
  }, [logRequest, lead.id, lead.isOpen])
  const maxCalls = lookups.config?.maxCallAttempts ?? 6
  const calls = lead.callAttempts ?? 0
  const outcomes = Object.fromEntries((lookups.config?.callOutcomes ?? []).map((item) => [item.key, item.label]))
  const reasons = Object.fromEntries((lookups.config?.junkReasons ?? []).map((item) => [item.key, item.label]))
  const overdue = lead.nextFollowUpAt && new Date(lead.nextFollowUpAt).getTime() <= now
  const canUpdate = can(P.LEAD_UPDATE)
  const canReopen = !lead.isOpen && can(P.LEAD_ASSIGN)
  const isSale = lead.status === 'sale'
  const ownsLead = Boolean(lead.assignedTo && lead.assignedTo.id === user?.id)
  const recent = lead.sale?.at && now - new Date(lead.sale.at).getTime() < SALE_CORRECTION_HOURS * HOUR
  const canEditSale = isSale && canUpdate && (can(P.LEAD_ASSIGN) || (ownsLead && (!lead.sale || recent)))

  return (
    <div className="flex flex-col gap-4 rounded-control border border-line p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-col gap-1.5">
          <span className="text-[0.8125rem] font-semibold text-ink">
            {calls === 0 ? 'Not called yet' : `${calls} ${calls === 1 ? 'call' : 'calls'} made`}
          </span>
          <div className="flex gap-1" aria-hidden="true">
            {Array.from({ length: maxCalls }, (_, index) => (
              <span key={index} className={cn('h-1.5 w-6 rounded-full', index < calls ? 'bg-accent' : 'bg-line')} />
            ))}
          </div>
          {lead.lastCallAt && (
            <span className="text-xs text-muted">
              Last call {formatRelativeTime(lead.lastCallAt)}
              {lead.lastCallOutcome && ` · ${outcomes[lead.lastCallOutcome] ?? lead.lastCallOutcome}`}
            </span>
          )}
        </div>
        {canUpdate && lead.isOpen && (
          <div className="flex gap-2">
            <Button size="sm" className="gap-1.5" onClick={() => setMode('call')}>
              <PhoneIcon size={15} />
              Log call
            </Button>
            <Button
              size="sm"
              variant="soft"
              className="gap-1.5 ring-1 ring-accent/25 hover:bg-accent hover:text-white"
              onClick={() => setMode('status')}
            >
              <TagIcon size={15} />
              Change status
            </Button>
          </div>
        )}
        {canUpdate && canReopen && (
          <Button
            size="sm"
            variant="soft"
            className="gap-1.5 ring-1 ring-accent/25 hover:bg-accent hover:text-white"
            onClick={() => setMode('status')}
          >
            <RefreshIcon size={15} />
            Reopen
          </Button>
        )}
      </div>

      {lead.isOpen && lead.nextFollowUpAt && (
        <div
          className={cn(
            'flex items-center gap-2 rounded-xl px-3.5 py-2.5 text-[0.8125rem] font-semibold',
            overdue ? 'bg-rose text-rose-ink' : 'bg-lavender text-lavender-ink',
          )}
        >
          <ClockIcon size={15} />
          Call back {formatDateTime(lead.nextFollowUpAt)} ({formatRelativeTime(lead.nextFollowUpAt)})
        </div>
      )}

      {isSale && <SaleSummary lead={lead} canEdit={canEditSale} onEdit={() => setMode('sale')} />}

      {!lead.isOpen && (
        <p className="text-[0.8125rem] text-muted">
          Closed {lead.closedAt ? formatRelativeTime(lead.closedAt) : ''}
          {lead.closedBy && ` by ${lead.closedBy.name}`}
          {lead.junkReason && ` · ${reasons[lead.junkReason] ?? lead.junkReason}`}
          {lead.junkNote && `: ${lead.junkNote}`}
          {!canReopen && '. Ask a manager if it needs reopening.'}
        </p>
      )}

      {mode && (
        <UpdateLeadDialog
          lead={lead}
          mode={mode}
          lookups={lookups}
          initialOutcome={mode === 'call' ? callOutcome : ''}
          draft={mode === 'status' ? draft : null}
          onClose={() => {
            setMode(null)
            setCallOutcome('')
            setDraft(null)
          }}
        />
      )}
    </div>
  )
}
