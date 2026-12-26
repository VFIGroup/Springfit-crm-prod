import { useId, useMemo, useRef, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router'
import {
  useBrandTemplateMedia,
  useCheckTemplateDraft,
  useDuplicateTemplate,
  useSaveTemplateDraft,
  useSubmitTemplateDraft,
  useTemplateDraft,
  useTemplateEditorOptions,
  useTemplateLibrary,
  useUploadBrandTemplateMedia,
} from '../../api/whatsapp'
import { AlertIcon, CheckIcon, ChevronLeftIcon, PlusIcon, TrashIcon, UploadIcon } from '../../components/icons'
import { PageHeader } from '../../components/PageHeader'
import { useToast } from '../../components/toast/useToast'
import { Alert } from '../../components/ui/Alert'
import { Button } from '../../components/ui/Button'
import { Card } from '../../components/ui/Card'
import { Checkbox } from '../../components/ui/Checkbox'
import { ConfirmDialog } from '../../components/ui/ConfirmDialog'
import { FormField } from '../../components/ui/FormField'
import { Input } from '../../components/ui/Input'
import { Pill } from '../../components/ui/Pill'
import { Select } from '../../components/ui/Select'
import { Skeleton } from '../../components/ui/Skeleton'
import { Textarea } from '../../components/ui/Textarea'
import { CATEGORY_LABELS } from '../../components/whatsapp/template-labels'
import { TemplatePreview } from '../../components/whatsapp/TemplatePreview'
import { useDebouncedValue } from '../../hooks/useDebouncedValue'
import { cn } from '../../lib/cn'
import { formatDateTime } from '../../lib/format'
import { focusRing } from '../../lib/styles'

// WhatsApp → Templates → New template / a draft: write a template, see Meta's rules as you type
// (checked by the server), preview it, save it as a draft, and send it to Meta for review.

const CATEGORY_HINTS = {
  MARKETING: 'Offers, launches, reminders to buy. Charged at the marketing rate.',
  UTILITY: 'Order, delivery, payment and service updates the customer expects. No offers.',
  AUTHENTICATION: 'One-time sign-in codes. Meta writes the text.',
}
const HEADER_FORMATS = [
  { key: 'NONE', label: 'None' },
  { key: 'TEXT', label: 'Text' },
  { key: 'IMAGE', label: 'Image' },
  { key: 'VIDEO', label: 'Video' },
  { key: 'DOCUMENT', label: 'Document' },
]
const BUTTON_KINDS = [
  { type: 'QUICK_REPLY', label: 'Quick reply' },
  { type: 'URL', label: 'Link' },
  { type: 'PHONE_NUMBER', label: 'Call' },
  { type: 'COPY_CODE', label: 'Copy code' },
]
const FILE_TYPES = { IMAGE: 'image/jpeg,image/png', VIDEO: 'video/mp4,video/3gpp', DOCUMENT: 'application/pdf' }
const STATUS_TONES = { APPROVED: 'mint', PENDING: 'sun', REJECTED: 'rose', PAUSED: 'peach', DISABLED: 'neutral' }

const EMPTY = (brand) => ({
  brand,
  name: '',
  language: 'en',
  category: 'UTILITY',
  parameterFormat: 'POSITIONAL',
  header: { format: 'NONE', text: '', media: null },
  body: '',
  footer: '',
  buttons: [],
  samples: {},
  auth: { securityRecommendation: true, codeExpirationMinutes: null, buttonText: '' },
})

const variablesIn = (text) => [...new Set([...String(text ?? '').matchAll(/\{\{\s*([^{}\s]*)\s*\}\}/g)].map((m) => m[1]))]

function fromDraft(draft) {
  return {
    brand: draft.brand,
    name: draft.name,
    language: draft.language,
    category: draft.category,
    parameterFormat: draft.parameterFormat,
    header: { format: draft.header.format, text: draft.header.text ?? '', media: draft.header.media?.id ?? null },
    body: draft.body ?? '',
    footer: draft.footer ?? '',
    buttons: draft.buttons.map((button) => ({ ...button, url: button.url ?? '', example: button.example ?? '', phone: button.phone ?? '' })),
    samples: draft.samples ?? {},
    auth: {
      securityRecommendation: draft.auth?.securityRecommendation !== false,
      codeExpirationMinutes: draft.auth?.codeExpirationMinutes ?? null,
      buttonText: draft.auth?.buttonText ?? '',
    },
  }
}

/** What the server stores: empty optional values left out. */
function toPayload(fields, { withBrand }) {
  return {
    ...(withBrand && { brand: fields.brand }),
    name: fields.name,
    language: fields.language,
    category: fields.category,
    parameterFormat: fields.parameterFormat,
    body: fields.body,
    footer: fields.footer,
    samples: fields.samples,
    header: { format: fields.header.format, text: fields.header.text ?? '', media: fields.header.media || null },
    buttons: fields.buttons.map((button) => ({
      type: button.type,
      text: button.text ?? '',
      url: button.type === 'URL' ? button.url || null : null,
      example: ['URL', 'COPY_CODE'].includes(button.type) ? button.example || null : null,
      phone: button.type === 'PHONE_NUMBER' ? button.phone || null : null,
    })),
    auth: {
      securityRecommendation: fields.auth?.securityRecommendation !== false,
      codeExpirationMinutes: fields.auth?.codeExpirationMinutes || null,
      buttonText: fields.auth?.buttonText ?? '',
    },
  }
}

function FieldError({ problems, field }) {
  const mine = problems.filter((item) => item.field === field)
  if (mine.length === 0) return null
  return (
    <ul className="flex flex-col gap-0.5">
      {mine.map((item, index) => (
        <li key={index} className="flex items-start gap-1 text-[0.78125rem] text-rose-ink">
          <AlertIcon className="mt-0.5 size-3.5 flex-none" aria-hidden="true" />
          {item.message}
        </li>
      ))}
    </ul>
  )
}

function Counter({ value, max }) {
  const over = value.length > max
  return <span className={cn('text-[0.75rem] tabular-nums', over ? 'font-semibold text-rose-ink' : 'text-muted')}>{value.length}/{max}</span>
}

function Segmented({ label, value, options, onChange, disabled }) {
  return (
    <div role="radiogroup" aria-label={label} className="flex w-fit max-w-full flex-wrap gap-1 rounded-control border border-line bg-surface p-1">
      {options.map((option) => (
        <button
          key={option.key}
          type="button"
          role="radio"
          aria-checked={value === option.key}
          disabled={disabled}
          onClick={() => onChange(option.key)}
          className={cn(
            'h-8 cursor-pointer rounded-[9px] px-3 text-[0.8125rem] font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-60',
            value === option.key ? 'bg-accent text-white' : 'text-ink-3 hover:text-ink',
            focusRing,
          )}
        >
          {option.label}
        </button>
      ))}
    </div>
  )
}

function SampleFile({ brand, format, value, onChange, problems, readOnly }) {
  const files = useBrandTemplateMedia(brand, format)
  const upload = useUploadBrandTemplateMedia(brand)
  const inputRef = useRef(null)
  const toast = useToast()

  async function chosen(event) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    try {
      const item = await upload.mutateAsync(file)
      onChange(item.id)
    } catch (error) {
      toast.error('Couldn’t upload the file', error.message)
    }
  }

  return (
    <div className="flex flex-col gap-2">
      <p className="text-[0.78125rem] text-muted">A sample file for Meta’s review. Each send can use another file.</p>
      {files.data?.length > 0 && (
        <ul className="flex max-h-40 flex-col gap-1 overflow-y-auto" aria-label="Sample files">
          {files.data.map((file) => (
            <li key={file.id}>
              <button
                type="button"
                disabled={readOnly}
                onClick={() => onChange(file.id)}
                aria-pressed={value === file.id}
                className={cn(
                  'flex w-full cursor-pointer items-center gap-2 rounded-lg border px-2.5 py-1.5 text-left text-[0.8125rem] disabled:cursor-default',
                  value === file.id ? 'border-accent bg-accent/10' : 'border-line hover:bg-page',
                  focusRing,
                )}
              >
                <span className={cn('grid size-4 flex-none place-items-center rounded-full border', value === file.id ? 'border-accent bg-accent text-surface' : 'border-line')}>
                  {value === file.id && <CheckIcon className="size-3" aria-hidden="true" />}
                </span>
                <span className="min-w-0 flex-1 truncate">{file.filename}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {!readOnly && (
        <>
          <input ref={inputRef} type="file" accept={FILE_TYPES[format]} className="sr-only" tabIndex={-1} aria-hidden="true" onChange={chosen} />
          <Button variant="secondary" size="sm" className="self-start" onClick={() => inputRef.current?.click()} loading={upload.isPending}>
            <UploadIcon className="size-4" aria-hidden="true" />
            Upload a sample
          </Button>
        </>
      )}
      <FieldError problems={problems} field="header.media" />
    </div>
  )
}

function ButtonEditor({ button, index, onChange, onRemove, problems, readOnly }) {
  const id = useId()
  const kind = BUTTON_KINDS.find((item) => item.type === button.type)
  const set = (patch) => onChange({ ...button, ...patch })
  const dynamic = button.type === 'URL' && /\{\{1\}\}$/.test(button.url ?? '')
  return (
    <li className="flex flex-col gap-2.5 rounded-xl border border-line bg-page p-3">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[0.8125rem] font-semibold">
          {kind?.label} button {index + 1}
        </span>
        {!readOnly && (
          <button
            type="button"
            onClick={onRemove}
            aria-label={`Remove ${kind?.label.toLowerCase()} button ${index + 1}`}
            className={cn('grid size-8 cursor-pointer place-items-center rounded-lg text-muted hover:bg-rose hover:text-rose-ink', focusRing)}
          >
            <TrashIcon className="size-4" aria-hidden="true" />
          </button>
        )}
      </div>
      {button.type !== 'COPY_CODE' && (
        <FormField id={`${id}-text`} label="Button text" labelAside={<Counter value={button.text ?? ''} max={25} />}>
          <Input id={`${id}-text`} value={button.text ?? ''} maxLength={40} disabled={readOnly} onChange={(event) => set({ text: event.target.value })} />
        </FormField>
      )}
      <FieldError problems={problems} field={`buttons.${index}.text`} />
      {button.type === 'URL' && (
        <>
          <FormField id={`${id}-url`} label="Web address" hint="End it with {{1}} for a part that changes per customer, e.g. https://shop.example.com/order/{{1}}">
            <Input id={`${id}-url`} value={button.url ?? ''} placeholder="https://" disabled={readOnly} onChange={(event) => set({ url: event.target.value })} />
          </FormField>
          <FieldError problems={problems} field={`buttons.${index}.url`} />
          {dynamic && (
            <>
              <FormField id={`${id}-example`} label="Sample ending">
                <Input id={`${id}-example`} value={button.example ?? ''} disabled={readOnly} onChange={(event) => set({ example: event.target.value })} />
              </FormField>
              <FieldError problems={problems} field={`buttons.${index}.example`} />
            </>
          )}
        </>
      )}
      {button.type === 'PHONE_NUMBER' && (
        <>
          <FormField id={`${id}-phone`} label="Phone number" hint="With the country code, e.g. +919876543210">
            <Input id={`${id}-phone`} value={button.phone ?? ''} inputMode="tel" disabled={readOnly} onChange={(event) => set({ phone: event.target.value })} />
          </FormField>
          <FieldError problems={problems} field={`buttons.${index}.phone`} />
        </>
      )}
      {button.type === 'COPY_CODE' && (
        <>
          <FormField id={`${id}-code`} label="Sample coupon code" hint="Up to 15 letters and numbers. Each send gives its own code.">
            <Input id={`${id}-code`} value={button.example ?? ''} maxLength={15} disabled={readOnly} onChange={(event) => set({ example: event.target.value })} />
          </FormField>
          <FieldError problems={problems} field={`buttons.${index}.example`} />
        </>
      )}
    </li>
  )
}

function previewOf(fields) {
  if (fields.category === 'AUTHENTICATION') {
    return {
      header: null,
      body: `*123456* is your verification code.${fields.auth?.securityRecommendation !== false ? ' For your security, do not share this code.' : ''}`,
      footer: fields.auth?.codeExpirationMinutes ? `This code expires in ${fields.auth.codeExpirationMinutes} minutes.` : null,
      buttons: [{ type: 'OTP', text: fields.auth?.buttonText || 'Copy code' }],
      variables: [],
    }
  }
  const variables = [
    ...variablesIn(fields.header.format === 'TEXT' ? fields.header.text : '').map((key) => ({ part: 'header', key, example: fields.samples[`header:${key}`] })),
    ...variablesIn(fields.body).map((key) => ({ part: 'body', key, example: fields.samples[`body:${key}`] })),
  ]
  return {
    header: fields.header.format === 'NONE' ? null : { format: fields.header.format, text: fields.header.text },
    body: fields.body,
    footer: fields.footer,
    buttons: fields.buttons.map((button) => ({
      type: button.type,
      text: button.type === 'COPY_CODE' ? 'Copy offer code' : button.text,
      url: button.url,
      phone: button.phone,
    })),
    variables,
  }
}

export function TemplateEditorPage() {
  const { draftId } = useParams()
  const [search] = useSearchParams()
  const navigate = useNavigate()
  const toast = useToast()
  const formId = useId()
  const options = useTemplateEditorOptions()
  const library = useTemplateLibrary({})
  const draft = useTemplateDraft(draftId)
  const save = useSaveTemplateDraft()
  const submit = useSubmitTemplateDraft()
  const duplicate = useDuplicateTemplate()
  const bodyRef = useRef(null)

  const [fields, setFields] = useState(() => (draftId ? null : EMPTY(search.get('brand') || '')))
  const [dirty, setDirty] = useState(false)
  // A field's problems show once it was changed, or after "Submit" (not on an empty form).
  const [touched, setTouched] = useState({})
  const [tried, setTried] = useState(false)
  const [showSamples, setShowSamples] = useState(true)
  const [confirming, setConfirming] = useState(false)
  const [submitError, setSubmitError] = useState(null)

  // A saved draft fills the form once (and again after another draft is opened).
  const [loadedId, setLoadedId] = useState(null)
  if (draft.data && loadedId !== draft.data.id) {
    setLoadedId(draft.data.id)
    setFields(fromDraft(draft.data))
    setDirty(false)
  }

  // A new template without ?brand= starts on the first brand with sending on.
  const brands = library.data?.brands ?? []
  if (fields && !fields.brand && brands.length) {
    const first = brands.find((item) => item.connected) ?? brands[0]
    setFields({ ...fields, brand: first.brand })
  }

  const saved = draft.data ?? null
  const readOnly = Boolean(saved && ['submitted', 'submitting'].includes(saved.status))
  const editing = Boolean(saved?.editOf)
  const debounced = useDebouncedValue(fields, 400)
  const payload = useMemo(() => (debounced ? { ...toPayload(debounced, { withBrand: true }), editOf: saved?.editOf?.metaId ?? null } : null), [debounced, saved])
  const check = useCheckTemplateDraft(payload, { enabled: Boolean(payload?.brand) && !readOnly })
  const problems = readOnly ? [] : (check.data?.problems ?? [])
  const warnings = readOnly ? [] : (check.data?.warnings ?? [])
  const checking = debounced !== fields || check.isFetching
  const shown = problems.filter((item) => tried || touched[item.field.split(/[.:]/)[0]])

  if (draftId && draft.isError) {
    return (
      <div className="flex flex-col gap-4">
        <Alert tone="error">{draft.error.message}</Alert>
        <Link to="/whatsapp/templates?view=drafts" className="text-accent-ink hover:underline">Back to drafts</Link>
      </div>
    )
  }
  if (!fields || options.isPending) {
    return (
      <div className="flex flex-col gap-4">
        <Skeleton className="h-10 w-64" />
        <Skeleton className="h-96 w-full" />
      </div>
    )
  }

  const set = (patch) => {
    setDirty(true)
    setTouched((current) => ({ ...current, ...Object.fromEntries(Object.keys(patch).map((key) => [key, true])) }))
    setFields((current) => ({ ...current, ...patch }))
  }
  const setHeader = (patch) => set({ header: { ...fields.header, ...patch } })
  const setSample = (key, value) => set({ samples: { ...fields.samples, [key]: value } })
  const languages = options.data?.languages ?? []
  const limits = options.data?.limits ?? { body: 1024, headerText: 60, footer: 60, buttons: 10 }
  const auth = fields.category === 'AUTHENTICATION'
  const headerVars = fields.header.format === 'TEXT' ? variablesIn(fields.header.text) : []
  const bodyVars = variablesIn(fields.body)
  const brandLabel = brands.find((item) => item.brand === fields.brand)?.label ?? fields.brand
  const counts = (type) => fields.buttons.filter((button) => button.type === type).length
  const canAdd = {
    QUICK_REPLY: fields.buttons.length < limits.buttons,
    URL: fields.buttons.length < limits.buttons && counts('URL') < 2,
    PHONE_NUMBER: fields.buttons.length < limits.buttons && counts('PHONE_NUMBER') < 1,
    COPY_CODE: fields.buttons.length < limits.buttons && counts('COPY_CODE') < 1 && fields.category === 'MARKETING',
  }

  function addBlank() {
    const textarea = bodyRef.current
    const existing = variablesIn(fields.body)
    const token =
      fields.parameterFormat === 'NAMED'
        ? `{{${existing.includes('customer_name') ? `value_${existing.length + 1}` : 'customer_name'}}}`
        : `{{${existing.filter((key) => /^\d+$/.test(key)).length + 1}}}`
    const start = textarea?.selectionStart ?? fields.body.length
    const end = textarea?.selectionEnd ?? fields.body.length
    set({ body: `${fields.body.slice(0, start)}${token}${fields.body.slice(end)}` })
    requestAnimationFrame(() => {
      textarea?.focus()
      textarea?.setSelectionRange(start + token.length, start + token.length)
    })
  }

  async function persist() {
    const result = await save.mutateAsync({ id: saved?.id, ...toPayload(fields, { withBrand: !saved }) })
    setDirty(false)
    if (!saved) {
      setLoadedId(result.id)
      navigate(`/whatsapp/templates/drafts/${result.id}`, { replace: true })
    }
    return result
  }

  async function onSave(event) {
    event?.preventDefault()
    try {
      await persist()
      toast.success('Draft saved')
    } catch (error) {
      toast.error('Couldn’t save the draft', error.message)
    }
  }

  async function onSubmit() {
    setSubmitError(null)
    try {
      const current = dirty || !saved ? await persist() : saved
      const result = await submit.mutateAsync(current.id)
      setConfirming(false)
      toast.success('Sent to Meta for review', `${brandLabel}: ${result.name} is ${String(result.library?.status ?? 'pending').toLowerCase()}.`)
    } catch (error) {
      setSubmitError(error.message)
    }
  }

  async function onDuplicate() {
    try {
      const copy = await duplicate.mutateAsync({ draftId: saved.id })
      navigate(`/whatsapp/templates/drafts/${copy.id}`)
      toast.success('Copied into a new draft')
    } catch (error) {
      toast.error('Couldn’t copy the template', error.message)
    }
  }

  const status = saved?.library?.status ?? (saved?.status === 'submitted' ? 'PENDING' : null)

  return (
    <div className="flex flex-col gap-5">
      <Link to={`/whatsapp/templates?brand=${fields.brand}&view=drafts`} className={cn('flex w-fit items-center gap-1 text-[0.84375rem] font-semibold text-accent-ink hover:underline', focusRing)}>
        <ChevronLeftIcon className="size-4" aria-hidden="true" />
        Templates
      </Link>
      <PageHeader
        eyebrow={`WhatsApp · ${brandLabel || 'Templates'}`}
        title={editing ? `Edit ${fields.name}` : saved ? fields.name || 'Untitled draft' : 'New template'}
        badge={
          saved && (
            <Pill tone={saved.status === 'failed' ? 'rose' : readOnly ? (STATUS_TONES[status] ?? 'sun') : 'neutral'} size="sm">
              {saved.status === 'failed' ? 'Meta refused it' : readOnly ? `Sent · ${String(status ?? 'pending').toLowerCase()}` : 'Draft'}
            </Pill>
          )
        }
        actions={
          readOnly ? (
            <Button variant="secondary" onClick={onDuplicate} loading={duplicate.isPending}>
              Duplicate
            </Button>
          ) : (
            <>
              <Button variant="secondary" type="submit" form={formId} loading={save.isPending} disabled={!dirty && Boolean(saved)}>
                {dirty || !saved ? 'Save draft' : 'Saved'}
              </Button>
              <Button
                onClick={() => {
                  if (problems.length > 0) {
                    setTried(true)
                    toast.error('Fix the template first', `${problems.length} thing${problems.length === 1 ? '' : 's'} to fix: see the fields marked in red.`)
                  } else setConfirming(true)
                }}
                disabled={checking}
              >
                {editing ? 'Send changes to Meta' : 'Submit to Meta'}
              </Button>
            </>
          )
        }
      />

      {readOnly && (
        <Alert tone={status === 'REJECTED' ? 'error' : status === 'APPROVED' ? 'success' : 'info'}>
          Sent to Meta {saved.submittedAt ? formatDateTime(saved.submittedAt) : ''}.{' '}
          {status === 'APPROVED'
            ? 'Approved: it can be sent from chats.'
            : status === 'REJECTED'
              ? `Rejected${saved.library?.rejectedReason ? ` (${saved.library.rejectedReason.replace(/_/g, ' ').toLowerCase()})` : ''}. Duplicate it to fix and send again.`
              : 'Meta usually reviews templates within minutes to a day; the status updates here on its own.'}
        </Alert>
      )}
      {saved?.status === 'failed' && saved.lastError && (
        <Alert tone="error">
          Meta didn’t take it: {saved.lastError.message}
          {saved.lastError.code && saved.lastError.code !== 'crm' && <span className="text-[0.8125rem]"> (code {saved.lastError.code})</span>}
        </Alert>
      )}
      {editing && !readOnly && (
        <Alert tone="info">
          Editing a template keeps its name, language and (once approved) category. Meta reviews the changes again; an approved template
          can be edited once a day and 10 times in 30 days.
        </Alert>
      )}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,24rem)]">
        <form id={formId} onSubmit={onSave} className="flex min-w-0 flex-col gap-5">
          <Card className="flex flex-col gap-4 p-5">
            <h2 className="text-[1rem] font-bold">Basics</h2>
            <div className="grid gap-4 sm:grid-cols-2">
              <FormField id={`${formId}-brand`} label="Brand">
                <Select id={`${formId}-brand`} value={fields.brand} disabled={Boolean(saved)} onChange={(event) => set({ brand: event.target.value, header: { ...fields.header, media: null } })}>
                  {brands.map((item) => (
                    <option key={item.brand} value={item.brand}>
                      {item.label}
                      {item.connected ? '' : ' (sending off)'}
                    </option>
                  ))}
                </Select>
              </FormField>
              <FormField id={`${formId}-language`} label="Language">
                <Select id={`${formId}-language`} value={fields.language} disabled={readOnly || editing} onChange={(event) => set({ language: event.target.value })}>
                  {languages.map((language) => (
                    <option key={language.code} value={language.code}>
                      {language.label} ({language.code})
                    </option>
                  ))}
                </Select>
              </FormField>
            </div>
            <FormField id={`${formId}-name`} label="Name" hint="Lowercase letters, numbers and _ (like order_update). Customers don’t see it." labelAside={<Counter value={fields.name} max={512} />}>
              <Input
                id={`${formId}-name`}
                value={fields.name}
                disabled={readOnly || editing}
                aria-invalid={shown.some((item) => item.field === 'name') || undefined}
                onChange={(event) => set({ name: event.target.value.toLowerCase().replace(/\s+/g, '_') })}
                data-autofocus
              />
            </FormField>
            <FieldError problems={shown} field="name" />
            <div className="flex flex-col gap-2">
              <span className="text-[0.84375rem] font-semibold">Category</span>
              <Segmented
                label="Category"
                value={fields.category}
                disabled={readOnly}
                options={Object.entries(CATEGORY_LABELS).map(([key, label]) => ({ key, label }))}
                onChange={(category) => set({ category, buttons: category === 'MARKETING' ? fields.buttons : fields.buttons.filter((button) => button.type !== 'COPY_CODE') })}
              />
              <p className="text-[0.78125rem] text-muted">{CATEGORY_HINTS[fields.category]}</p>
              <FieldError problems={shown} field="category" />
            </div>
          </Card>

          {auth ? (
            <Card className="flex flex-col gap-4 p-5">
              <h2 className="text-[1rem] font-bold">Sign-in code</h2>
              <p className="text-[0.84375rem] text-muted">
                Meta writes the message (“123456 is your verification code.”). The CRM can’t send these from chats: they are for sign-in systems.
              </p>
              <label className="flex cursor-pointer items-center gap-2.5 text-[0.875rem]">
                <Checkbox
                  checked={fields.auth.securityRecommendation !== false}
                  disabled={readOnly}
                  onChange={(event) => set({ auth: { ...fields.auth, securityRecommendation: event.target.checked } })}
                />
                Add “For your security, do not share this code.”
              </label>
              <div className="grid gap-4 sm:grid-cols-2">
                <FormField id={`${formId}-expiry`} label="Code expires after (minutes)" hint="Optional, 1 to 90">
                  <Input
                    id={`${formId}-expiry`}
                    type="number"
                    min={1}
                    max={90}
                    value={fields.auth.codeExpirationMinutes ?? ''}
                    disabled={readOnly}
                    onChange={(event) => set({ auth: { ...fields.auth, codeExpirationMinutes: event.target.value ? Number(event.target.value) : null } })}
                  />
                </FormField>
                <FormField id={`${formId}-otp`} label="Button text" hint="Optional (Copy code)">
                  <Input id={`${formId}-otp`} value={fields.auth.buttonText ?? ''} maxLength={25} disabled={readOnly} onChange={(event) => set({ auth: { ...fields.auth, buttonText: event.target.value } })} />
                </FormField>
              </div>
              <FieldError problems={shown} field="auth.codeExpirationMinutes" />
            </Card>
          ) : (
            <>
              <Card className="flex flex-col gap-4 p-5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-[1rem] font-bold">Message</h2>
                  <Segmented
                    label="Blanks"
                    value={fields.parameterFormat}
                    disabled={readOnly || editing}
                    options={[
                      { key: 'POSITIONAL', label: 'Numbered {{1}}' },
                      { key: 'NAMED', label: 'Named {{name}}' },
                    ]}
                    onChange={(parameterFormat) => set({ parameterFormat })}
                  />
                </div>
                <div className="flex flex-col gap-2">
                  <span className="text-[0.84375rem] font-semibold">Header (optional)</span>
                  <Segmented label="Header" value={fields.header.format} disabled={readOnly} options={HEADER_FORMATS} onChange={(format) => setHeader({ format, media: null })} />
                  {fields.header.format === 'TEXT' && (
                    <FormField id={`${formId}-header`} label="Header text" hint="One line, up to one blank." labelAside={<Counter value={fields.header.text} max={limits.headerText} />}>
                      <Input id={`${formId}-header`} value={fields.header.text} disabled={readOnly} onChange={(event) => setHeader({ text: event.target.value })} />
                    </FormField>
                  )}
                  <FieldError problems={shown} field="header.text" />
                  {['IMAGE', 'VIDEO', 'DOCUMENT'].includes(fields.header.format) && fields.brand && (
                    <SampleFile brand={fields.brand} format={fields.header.format} value={fields.header.media} readOnly={readOnly} problems={shown} onChange={(media) => setHeader({ media })} />
                  )}
                </div>
                <FormField
                  id={`${formId}-body`}
                  label="Body"
                  hint="*bold*, _italic_, ~strike~. Blanks can’t start or end the message."
                  labelAside={
                    <span className="flex items-center gap-3">
                      {!readOnly && (
                        <button type="button" onClick={addBlank} className={cn('flex cursor-pointer items-center gap-1 text-[0.8125rem] font-semibold text-accent-ink hover:underline', focusRing)}>
                          <PlusIcon className="size-3.5" aria-hidden="true" />
                          Add blank
                        </button>
                      )}
                      <Counter value={fields.body} max={limits.body} />
                    </span>
                  }
                >
                  <Textarea
                    ref={bodyRef}
                    id={`${formId}-body`}
                    rows={6}
                    value={fields.body}
                    disabled={readOnly}
                    aria-invalid={shown.some((item) => item.field === 'body') || undefined}
                    onChange={(event) => set({ body: event.target.value })}
                  />
                </FormField>
                <FieldError problems={shown} field="body" />
                <FormField id={`${formId}-footer`} label="Footer (optional)" hint="Small grey text, no blanks. E.g. Reply STOP to opt out." labelAside={<Counter value={fields.footer} max={limits.footer} />}>
                  <Input id={`${formId}-footer`} value={fields.footer} disabled={readOnly} onChange={(event) => set({ footer: event.target.value })} />
                </FormField>
                <FieldError problems={shown} field="footer" />
              </Card>

              {(headerVars.length > 0 || bodyVars.length > 0) && (
                <Card className="flex flex-col gap-3 p-5">
                  <div>
                    <h2 className="text-[1rem] font-bold">Samples</h2>
                    <p className="text-[0.8125rem] text-muted">Realistic values for Meta’s review. They aren’t sent to customers.</p>
                  </div>
                  <div className="grid gap-3 sm:grid-cols-2">
                    {[...headerVars.map((key) => ['header', key]), ...bodyVars.map((key) => ['body', key])].map(([part, key]) => (
                      <div key={`${part}:${key}`} className="flex flex-col gap-1">
                        <FormField id={`${formId}-s-${part}-${key}`} label={`${part === 'header' ? 'Header' : 'Body'} {{${key}}}`}>
                          <Input id={`${formId}-s-${part}-${key}`} value={fields.samples[`${part}:${key}`] ?? ''} disabled={readOnly} onChange={(event) => setSample(`${part}:${key}`, event.target.value)} />
                        </FormField>
                        <FieldError problems={shown} field={`samples.${part}:${key}`} />
                      </div>
                    ))}
                  </div>
                </Card>
              )}

              <Card className="flex flex-col gap-3 p-5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-[1rem] font-bold">Buttons (optional)</h2>
                  <span className="text-[0.78125rem] text-muted">
                    {fields.buttons.length}/{limits.buttons} · up to 2 links, 1 call, 1 copy code
                  </span>
                </div>
                {fields.buttons.length > 0 && (
                  <ul className="flex flex-col gap-2">
                    {fields.buttons.map((button, index) => (
                      <ButtonEditor
                        key={index}
                        index={index}
                        button={button}
                        readOnly={readOnly}
                        problems={shown}
                        onChange={(next) => set({ buttons: fields.buttons.map((item, i) => (i === index ? next : item)) })}
                        onRemove={() => set({ buttons: fields.buttons.filter((_, i) => i !== index) })}
                      />
                    ))}
                  </ul>
                )}
                <FieldError problems={shown} field="buttons" />
                {!readOnly && (
                  <div className="flex flex-wrap gap-2">
                    {BUTTON_KINDS.map((kind) => (
                      <Button
                        key={kind.type}
                        size="sm"
                        variant="secondary"
                        disabled={!canAdd[kind.type]}
                        title={kind.type === 'COPY_CODE' && fields.category !== 'MARKETING' ? 'Copy-code buttons are for marketing templates' : undefined}
                        onClick={() => set({ buttons: [...fields.buttons, { type: kind.type, text: '', url: '', example: '', phone: '' }] })}
                      >
                        <PlusIcon className="size-3.5" aria-hidden="true" />
                        {kind.label}
                      </Button>
                    ))}
                  </div>
                )}
              </Card>
            </>
          )}
        </form>

        <aside aria-label="Preview" className="min-w-0">
          <div className="sticky top-0 flex flex-col gap-3">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-[0.78125rem] font-semibold tracking-wide text-muted uppercase">Preview</h2>
              {!auth && (
                <label className="flex cursor-pointer items-center gap-2 text-[0.8125rem]">
                  <Checkbox checked={showSamples} onChange={(event) => setShowSamples(event.target.checked)} />
                  Show samples
                </label>
              )}
            </div>
            <TemplatePreview {...previewOf(fields)} showSamples={showSamples} title={brandLabel} />
            {!readOnly && (
              <Card className="flex flex-col gap-2 p-4" aria-live="polite">
                <h3 className="text-[0.84375rem] font-bold">Meta’s rules</h3>
                {checking && problems.length === 0 ? (
                  <p className="text-[0.8125rem] text-muted">Checking…</p>
                ) : problems.length === 0 ? (
                  <p className="flex items-center gap-1.5 text-[0.8125rem] text-mint-ink">
                    <CheckIcon className="size-4" aria-hidden="true" />
                    Ready to submit
                  </p>
                ) : (
                  <p className="text-[0.8125rem] text-rose-ink">
                    {problems.length} thing{problems.length === 1 ? '' : 's'} to fix before submitting
                  </p>
                )}
                {warnings.map((warning, index) => (
                  <p key={index} className="flex items-start gap-1.5 text-[0.78125rem] text-sun-ink">
                    <AlertIcon className="mt-0.5 size-3.5 flex-none" aria-hidden="true" />
                    {warning}
                  </p>
                ))}
              </Card>
            )}
          </div>
        </aside>
      </div>

      <ConfirmDialog
        open={confirming}
        onClose={() => !submit.isPending && setConfirming(false)}
        onConfirm={onSubmit}
        busy={submit.isPending || save.isPending}
        error={submitError}
        title={editing ? 'Send the changes to Meta?' : 'Submit this template to Meta?'}
        confirmLabel={editing ? 'Send changes' : 'Submit'}
      >
        <p className="text-[0.875rem]">
          <strong>{fields.name}</strong> ({fields.language}, {CATEGORY_LABELS[fields.category]}) goes to <strong>{brandLabel}</strong>’s WhatsApp account for
          Meta’s review. {editing ? 'Until Meta approves the changes, the template can’t be sent.' : 'It can be sent once Meta approves it.'}
        </p>
      </ConfirmDialog>
    </div>
  )
}
