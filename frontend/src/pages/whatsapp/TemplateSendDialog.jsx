import { useQuery } from '@tanstack/react-query'
import { useId, useMemo, useRef, useState } from 'react'
import {
  fetchLeadTemplateMediaLink,
  useLeadTemplateMedia,
  useLeadTemplates,
  usePrepareTemplate,
  useSendLeadTemplate,
  useUploadLeadTemplateMedia,
} from '../../api/whatsapp'
import { AlertIcon, CheckIcon, ChevronLeftIcon, SearchIcon, UploadIcon } from '../../components/icons'
import { useToast } from '../../components/toast/useToast'
import { Alert } from '../../components/ui/Alert'
import { Button } from '../../components/ui/Button'
import { Checkbox } from '../../components/ui/Checkbox'
import { Dialog } from '../../components/ui/Dialog'
import { Input } from '../../components/ui/Input'
import { Pill } from '../../components/ui/Pill'
import { Skeleton } from '../../components/ui/Skeleton'
import { Spinner } from '../../components/ui/Spinner'
import { CATEGORY_LABELS, CATEGORY_TONES, MEDIA_LABELS } from '../../components/whatsapp/template-labels'
import { TemplatePreview } from '../../components/whatsapp/TemplatePreview'
import { useDebouncedValue } from '../../hooks/useDebouncedValue'
import { cn } from '../../lib/cn'
import { focusRing } from '../../lib/styles'

// "Send a template" in a chat: choose an approved template → check the blanks (filled from the
// CRM, each can be changed) and the header file → confirm the customer, brand and number → send.
// The server checks everything again when sending; one press sends at most one message.

const KIND_HINTS = { text: 'Text', url: 'End of the link', coupon: 'Coupon code (up to 15 characters)' }
const FILE_HINTS = { IMAGE: 'JPEG or PNG, up to 5 MB', VIDEO: 'MP4 or 3GP, up to 16 MB', DOCUMENT: 'PDF, up to 25 MB' }

const prettyName = (name) => {
  const words = name.replace(/_/g, ' ')
  return words.charAt(0).toUpperCase() + words.slice(1)
}
const formatBytes = (bytes) =>
  bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`
const formatMoney = (estimate) =>
  estimate?.amount == null ? 'Unknown' : estimate.amount === 0 ? 'Free' : `About ₹${estimate.amount.toFixed(2)}`
const newSendKey = () => `chat:${globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`}`

function ChooseStep({ list, query, setQuery, onPick }) {
  const filtered = list.filter((item) => item.name.includes(query.trim().toLowerCase().replace(/\s+/g, '_')))
  const sendable = filtered.filter((item) => item.sendable)
  const blocked = filtered.filter((item) => !item.sendable)
  return (
    <div className="flex flex-col gap-3">
      {list.length > 6 && (
        <label className="relative block">
          <span className="sr-only">Search templates</span>
          <SearchIcon className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted" aria-hidden="true" />
          <Input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search templates" className="pl-9" data-autofocus />
        </label>
      )}
      <ul className="flex flex-col gap-2" aria-label="Templates">
        {sendable.map((item) => (
          <li key={item.id}>
            <button
              type="button"
              onClick={() => onPick(item)}
              className={cn(
                'flex w-full cursor-pointer flex-col gap-1 rounded-xl border border-line bg-surface px-3.5 py-3 text-left hover:border-accent hover:bg-page',
                focusRing,
              )}
            >
              <span className="flex flex-wrap items-center gap-1.5">
                <span className="font-semibold capitalize">{prettyName(item.name)}</span>
                <span className="text-[0.78125rem] text-muted">{item.language}</span>
                <Pill size="sm" tone={CATEGORY_TONES[item.category] ?? 'neutral'}>{CATEGORY_LABELS[item.category] ?? item.category}</Pill>
                {item.media && <Pill size="sm" tone="plain">{MEDIA_LABELS[item.media]} header</Pill>}
              </span>
              <span className="line-clamp-2 text-[0.8125rem] text-ink-2">{item.body}</span>
            </button>
          </li>
        ))}
      </ul>
      {blocked.length > 0 && (
        <details className="rounded-xl border border-line px-3.5 py-2.5 text-[0.8125rem]">
          <summary className={cn('cursor-pointer font-medium text-ink-2', focusRing)}>
            {blocked.length} approved {blocked.length === 1 ? 'template' : 'templates'} the CRM can’t send
          </summary>
          <ul className="mt-2 flex flex-col gap-1.5">
            {blocked.map((item) => (
              <li key={item.id} className="text-muted">
                <span className="font-medium text-ink-2 capitalize">{prettyName(item.name)}</span> · {item.problems.join(' ')}
              </li>
            ))}
          </ul>
        </details>
      )}
      {filtered.length === 0 && <p className="text-[0.84375rem] text-muted">No templates match “{query}”.</p>}
    </div>
  )
}

function SlotField({ slot, value, problem, onChange, onReset, idBase }) {
  const id = `${idBase}-${slot.slot}`
  // Meta's sample of a dynamic link is the whole link: show only its ending.
  const example =
    slot.kind === 'url' && slot.base && slot.example?.startsWith(slot.base) ? slot.example.slice(slot.base.length) : slot.example
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label htmlFor={id} className="text-[0.84375rem] font-semibold">
          {slot.label}
        </label>
        {slot.overridden ? (
          slot.auto ? (
            <button type="button" onClick={onReset} className={cn('cursor-pointer text-[0.78125rem] font-semibold text-accent-ink hover:underline', focusRing)}>
              Use {slot.sourceLabel?.toLowerCase() ?? 'CRM value'}
            </button>
          ) : (
            <span className="text-[0.75rem] text-muted">Typed by you</span>
          )
        ) : slot.source && slot.auto ? (
          <Pill size="sm" tone="mint">From CRM: {slot.sourceLabel}</Pill>
        ) : slot.source ? (
          <Pill size="sm" tone="sun">{slot.sourceLabel}: not in the CRM</Pill>
        ) : null}
      </div>
      {slot.kind === 'url' && slot.base && (
        <p className="text-[0.75rem] break-all text-muted">
          The link starts with <span className="font-medium text-ink-2">{slot.base}</span>; type how it ends.
        </p>
      )}
      <Input
        id={id}
        value={value}
        maxLength={slot.kind === 'coupon' ? 15 : 1000}
        placeholder={example ? `e.g. ${example}` : KIND_HINTS[slot.kind]}
        aria-invalid={problem ? 'true' : undefined}
        aria-describedby={problem ? `${id}-error` : undefined}
        onChange={(event) => onChange(event.target.value)}
      />
      {problem ? (
        <p id={`${id}-error`} className="flex items-start gap-1 text-[0.78125rem] text-rose-ink">
          <AlertIcon className="mt-0.5 size-3.5 flex-none" aria-hidden="true" />
          {problem.message}
        </p>
      ) : (
        slot.kind === 'coupon' && <p className="text-[0.75rem] text-muted">{KIND_HINTS.coupon}</p>
      )}
    </div>
  )
}

function MediaPicker({ leadId, media, mediaId, onChoose, problem }) {
  const files = useLeadTemplateMedia(leadId, media.format)
  const upload = useUploadLeadTemplateMedia(leadId)
  const toast = useToast()
  const inputRef = useRef(null)
  const accept = media.types.join(',')

  async function chosen(event) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    if (!media.types.includes(file.type)) {
      toast.error('That file type can’t be used', FILE_HINTS[media.format])
      return
    }
    if (file.size > media.maxBytes) {
      toast.error('That file is too big', FILE_HINTS[media.format])
      return
    }
    try {
      const item = await upload.mutateAsync(file)
      onChoose(item.id)
    } catch (error) {
      toast.error('Couldn’t upload the file', error.message)
    }
  }

  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-1.5 text-[0.84375rem] font-semibold">{MEDIA_LABELS[media.format]} header</legend>
      <p className="text-[0.75rem] text-muted">{FILE_HINTS[media.format]}. Files are kept for this brand only.</p>
      {files.isPending && <Skeleton className="h-10 w-full" />}
      {files.data?.length > 0 && (
        <ul className="flex max-h-40 flex-col gap-1 overflow-y-auto" aria-label="Brand files">
          {files.data.map((file) => (
            <li key={file.id}>
              <button
                type="button"
                onClick={() => onChoose(file.id)}
                aria-pressed={file.id === mediaId}
                className={cn(
                  'flex w-full cursor-pointer items-center gap-2 rounded-lg border px-2.5 py-1.5 text-left text-[0.8125rem]',
                  file.id === mediaId ? 'border-accent bg-accent/10' : 'border-line hover:bg-page',
                  focusRing,
                )}
              >
                <span className={cn('grid size-4 flex-none place-items-center rounded-full border', file.id === mediaId ? 'border-accent bg-accent text-surface' : 'border-line')}>
                  {file.id === mediaId && <CheckIcon className="size-3" aria-hidden="true" />}
                </span>
                <span className="min-w-0 flex-1 truncate">{file.filename}</span>
                <span className="flex-none text-[0.75rem] text-muted">{formatBytes(file.size)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <input ref={inputRef} type="file" accept={accept} className="sr-only" tabIndex={-1} onChange={chosen} aria-hidden="true" />
      <Button variant="secondary" size="sm" className="self-start" onClick={() => inputRef.current?.click()} loading={upload.isPending}>
        <UploadIcon className="size-4" aria-hidden="true" />
        Upload a file
      </Button>
      {problem && (
        <p className="flex items-start gap-1 text-[0.78125rem] text-rose-ink">
          <AlertIcon className="mt-0.5 size-3.5 flex-none" aria-hidden="true" />
          {problem.message}
        </p>
      )}
    </fieldset>
  )
}

function useFileLink(leadId, chosen) {
  const isImage = Boolean(chosen?.mimeType?.startsWith('image/'))
  const link = useQuery({
    queryKey: ['whatsapp', 'template-media-link', leadId, chosen?.id],
    queryFn: () => fetchLeadTemplateMediaLink(leadId, chosen.id),
    enabled: isImage,
    staleTime: 5 * 60_000,
  })
  return isImage ? (link.data?.url ?? null) : null
}

function ConfirmRow({ label, children }) {
  return (
    <div className="flex flex-col gap-0.5 sm:flex-row sm:gap-3">
      <dt className="w-36 flex-none text-[0.78125rem] font-semibold tracking-wide text-muted uppercase">{label}</dt>
      <dd className="min-w-0 text-[0.875rem] break-words">{children}</dd>
    </div>
  )
}

export function TemplateSendDialog({ leadId, onClose }) {
  const formId = useId()
  const toast = useToast()
  const templates = useLeadTemplates(leadId)
  const send = useSendLeadTemplate(leadId)
  const [step, setStep] = useState('choose')
  const [query, setQuery] = useState('')
  const [picked, setPicked] = useState(null)
  const [overrides, setOverrides] = useState({})
  const [mediaId, setMediaId] = useState(null)
  const [checked, setChecked] = useState(false)
  const [sendKey, setSendKey] = useState(null)
  const [sendError, setSendError] = useState(null)

  const debounced = useDebouncedValue(overrides, 350)
  const input = useMemo(
    () => (picked ? { template: { id: picked.id }, values: debounced, ...(mediaId && { mediaId }) } : null),
    [picked, debounced, mediaId],
  )
  const prepared = usePrepareTemplate(leadId, input, { enabled: step !== 'choose' })
  const data = prepared.data
  const fileLink = useFileLink(leadId, data?.media?.chosen ?? null)
  const typing = debounced !== overrides || prepared.isFetching
  const list = templates.data?.templates ?? []

  const [touched, setTouched] = useState({})
  const [tried, setTried] = useState(false)
  // "Missing" shows once a field was changed, or after "Review and send"; other problems at once.
  // While a typed value hasn't been checked yet, its old "missing" would be wrong: hide it.
  const stale = (slot) => typing && String(overrides[slot] ?? '').trim() !== ''
  const problemFor = (slot) =>
    data?.problems.find(
      (problem) =>
        problem.slot === slot && (problem.code !== 'missing' || ((tried || touched[slot]) && !stale(slot))),
    )
  const missing = data?.problems.filter((problem) => problem.code === 'missing').length ?? 0
  const general = data?.problems.filter((problem) => !problem.slot || problem.slot === 'header' || problem.slot === 'body') ?? []

  function pick(item) {
    setPicked(item)
    setTouched({})
    setTried(false)
    setOverrides({})
    setMediaId(null)
    setStep('fill')
  }

  function review() {
    setChecked(false)
    setSendError(null)
    setSendKey(newSendKey())
    setStep('confirm')
  }

  async function submit(event) {
    event.preventDefault()
    if (!data?.canSend || !checked || typing) return
    setSendError(null)
    try {
      const result = await send.mutateAsync({
        ...input,
        values: overrides,
        confirm: { leadId: data.recipient.leadId, brand: data.recipient.brand },
        sendKey,
      })
      if (result.duplicate && result.state === 'failed') {
        setSendError('This send was already tried and didn’t go through. Go back and send again if you still want to.')
        return
      }
      toast.success('Template sent')
      onClose()
    } catch (error) {
      setSendError(error.message)
    }
  }

  const footer =
    step === 'choose' ? (
      <Button variant="secondary" onClick={onClose}>
        Cancel
      </Button>
    ) : step === 'fill' ? (
      <>
        <Button variant="ghost" onClick={() => setStep('choose')}>
          <ChevronLeftIcon className="size-4" aria-hidden="true" />
          Templates
        </Button>
        {missing > 0 && !typing && (
          <span className="mr-auto text-[0.8125rem] text-muted sm:mr-0">
            {missing === 1 ? '1 blank to fill' : `${missing} blanks to fill`}
          </span>
        )}
        <Button onClick={() => (data?.canSend ? review() : setTried(true))} disabled={!data || typing}>
          Review and send
        </Button>
      </>
    ) : (
      <>
        <Button variant="ghost" onClick={() => setStep('fill')} disabled={send.isPending}>
          <ChevronLeftIcon className="size-4" aria-hidden="true" />
          Back
        </Button>
        <Button type="submit" form={formId} disabled={!data?.canSend || !checked || typing} loading={send.isPending}>
          Send to {data?.recipient.name?.split(' ')[0] ?? 'customer'}
        </Button>
      </>
    )

  return (
    <Dialog
      open
      onClose={onClose}
      busy={send.isPending}
      dismissOnBackdrop={false}
      size={step === 'choose' ? 'md' : 'xl'}
      title={step === 'choose' ? 'Send a template' : step === 'fill' ? prettyName(picked.name) : 'Check and send'}
      description={
        step === 'choose'
          ? `Approved ${templates.data?.brandLabel ?? ''} templates can be sent at any time, also to people who haven’t written yet.`
          : step === 'fill'
            ? 'Blanks are filled from the CRM. Change any of them for this message.'
            : 'WhatsApp delivers this message as soon as you press Send.'
      }
      footer={footer}
    >
      {step === 'choose' && (
        <>
          {templates.isPending && (
            <div className="flex flex-col gap-2">
              <Skeleton className="h-16 w-full" />
              <Skeleton className="h-16 w-full" />
            </div>
          )}
          {templates.isError && <Alert tone="error">{templates.error.message}</Alert>}
          {templates.data && list.length === 0 && (
            <p className="text-[0.84375rem] text-muted">
              {templates.data.brandLabel} has no approved templates yet. They appear here once Meta approves them.
            </p>
          )}
          {list.length > 0 && <ChooseStep list={list} query={query} setQuery={setQuery} onPick={pick} />}
        </>
      )}

      {step !== 'choose' && !data && prepared.isPending && (
        <div className="grid place-items-center py-10">
          <Spinner size={24} />
        </div>
      )}
      {step !== 'choose' && prepared.isError && !data && <Alert tone="error">{prepared.error.message}</Alert>}

      {step === 'fill' && data && (
        <div className="grid gap-5 md:grid-cols-[minmax(0,1fr)_minmax(0,22rem)]">
          <div className="flex min-w-0 flex-col gap-4">
            {general.map((problem, index) => (
              <Alert key={index} tone={problem.code === 'blocked' ? 'warning' : 'error'}>
                {problem.message}
              </Alert>
            ))}
            {data.media && (
              <MediaPicker
                leadId={leadId}
                media={data.media}
                mediaId={mediaId}
                onChoose={(id) => {
                  setTouched((current) => ({ ...current, media: true }))
                  setMediaId(id)
                }}
                problem={problemFor('media')}
              />
            )}
            {data.slots.map((slot) => (
              <SlotField
                key={slot.slot}
                idBase={formId}
                slot={slot}
                value={overrides[slot.slot] ?? (slot.overridden ? slot.value : slot.auto)}
                problem={problemFor(slot.slot)}
                onChange={(value) => {
                  setTouched((current) => ({ ...current, [slot.slot]: true }))
                  setOverrides((current) => ({ ...current, [slot.slot]: value }))
                }}
                onReset={() =>
                  setOverrides((current) => {
                    const next = { ...current }
                    delete next[slot.slot]
                    return next
                  })
                }
              />
            ))}
            {data.slots.length === 0 && !data.media && <p className="text-[0.84375rem] text-muted">This template has no blanks to fill.</p>}
          </div>
          <div className="flex flex-col gap-2">
            <p className="flex items-center gap-1.5 text-[0.75rem] font-semibold tracking-wide text-muted uppercase">
              Preview {typing && <Spinner size={12} />}
            </p>
            <TemplatePreview {...data.preview} file={data.media?.chosen && { ...data.media.chosen, url: fileLink }} title={data.recipient.name} />
          </div>
        </div>
      )}

      {step === 'confirm' && data && (
        <form id={formId} onSubmit={submit} className="grid gap-5 md:grid-cols-[minmax(0,1fr)_minmax(0,22rem)]">
          <div className="flex min-w-0 flex-col gap-4">
            <dl className="flex flex-col gap-2.5 rounded-xl border border-line bg-page p-3.5">
              <ConfirmRow label="To">
                <span className="font-semibold">{data.recipient.name}</span> · {data.recipient.phoneMasked}
              </ConfirmRow>
              <ConfirmRow label="Brand">{data.recipient.brandLabel}</ConfirmRow>
              <ConfirmRow label="From number">Ending {data.recipient.sendingNumberEnding}</ConfirmRow>
              <ConfirmRow label="Template">
                <span className="capitalize">{prettyName(data.template.name)}</span> · {data.template.language} ·{' '}
                {CATEGORY_LABELS[data.template.category] ?? data.template.category}
              </ConfirmRow>
              {data.media?.chosen && <ConfirmRow label="Header file">{data.media.chosen.filename}</ConfirmRow>}
              <ConfirmRow label="Estimated cost">
                {formatMoney(data.estimate)}
                {data.estimate?.note && <span className="text-muted"> · {data.estimate.note}</span>}
                <span className="block text-[0.75rem] text-muted">Meta’s own report of the charge is kept with the message.</span>
              </ConfirmRow>
            </dl>
            {!data.canSend && (
              <Alert tone="error">Something changed: {data.problems[0]?.message ?? 'go back and check the template.'}</Alert>
            )}
            {sendError && <Alert tone="error">{sendError}</Alert>}
            <label className="flex cursor-pointer items-start gap-2.5 text-[0.875rem]">
              <Checkbox checked={checked} onChange={(event) => setChecked(event.target.checked)} className="mt-0.5" data-autofocus />
              <span>
                I’m sending this to <strong>{data.recipient.name}</strong> from <strong>{data.recipient.brandLabel}</strong>.
              </span>
            </label>
          </div>
          <TemplatePreview {...data.preview} file={data.media?.chosen && { ...data.media.chosen, url: fileLink }} title={data.recipient.name} />
        </form>
      )}
    </Dialog>
  )
}
