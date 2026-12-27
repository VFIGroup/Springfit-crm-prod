import { useEffect, useRef, useState } from 'react'
import { Link, Navigate, useNavigate, useParams, useSearchParams } from 'react-router'
import {
  useCampaign,
  useCampaignMedia,
  useCampaignMeta,
  useCampaignTemplates,
  useCreateCampaign,
  useSubmitCampaign,
  useUploadCampaignMedia,
  useUpdateCampaign,
} from '../../../api/campaigns'
import { PageHeader } from '../../../components/PageHeader'
import { useToast } from '../../../components/toast/useToast'
import { AlertIcon, CheckIcon, ChevronLeftIcon, NoteIcon } from '../../../components/icons'
import { Alert } from '../../../components/ui/Alert'
import { Button } from '../../../components/ui/Button'
import { Card } from '../../../components/ui/Card'
import { EmptyState } from '../../../components/ui/EmptyState'
import { FormField } from '../../../components/ui/FormField'
import { Input } from '../../../components/ui/Input'
import { Pill } from '../../../components/ui/Pill'
import { Select } from '../../../components/ui/Select'
import { Skeleton } from '../../../components/ui/Skeleton'
import { Textarea } from '../../../components/ui/Textarea'
import { cn } from '../../../lib/cn'
import { fieldA11y, formErrorsFrom } from '../../../lib/forms'
import { focusRing } from '../../../lib/styles'
import { HeaderFilePicker } from '../HeaderFilePicker'
import { AudienceStep } from './AudienceStep'
import { ServerModeBanner, StepFooter, TemplatePreview } from './CampaignBits'
import { formatCount, formatInr, formatRate, HEADER_LABELS, kolkataLocal, PURPOSE_LABELS, variableLabel } from './campaignFormat'
import { VariablesStep } from './VariablesStep'

const STEPS = [
  { n: 1, label: 'Details' },
  { n: 2, label: 'Template' },
  { n: 3, label: 'Audience' },
  { n: 4, label: 'Personalise' },
  { n: 5, label: 'Review' },
]
const MEDIA = new Set(['IMAGE', 'VIDEO', 'DOCUMENT'])

function Stepper({ step, reached, onStep }) {
  const list = useRef(null)
  // On a phone not every step fits: keep the open one in view.
  useEffect(() => {
    list.current?.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest', inline: 'center' })
  }, [step])
  return (
    <nav aria-label="Campaign steps">
      <ol ref={list} className="flex gap-1 overflow-x-auto rounded-control border border-line bg-surface p-1 shadow-xs scrollbar-thin">
        {STEPS.map(({ n, label }) => {
          const current = n === step
          const done = n < reached && !current
          const open = n <= reached
          return (
            <li key={n} className="flex-1">
              <button
                type="button"
                disabled={!open}
                aria-current={current ? 'step' : undefined}
                onClick={() => onStep(n)}
                className={cn(
                  'flex h-11 w-full min-w-28 items-center justify-center gap-2 rounded-[10px] px-3 text-[0.84375rem] font-semibold whitespace-nowrap transition-colors',
                  focusRing,
                  current ? 'bg-accent text-white' : open ? 'text-ink-2 hover:bg-page' : 'text-muted opacity-60',
                )}
              >
                <span
                  aria-hidden
                  className={cn(
                    'grid size-6 place-items-center rounded-full text-[0.75rem] font-bold',
                    current ? 'bg-white/20' : done ? 'bg-mint text-mint-ink' : 'bg-page text-muted', // theme-ok: on the accent fill
                  )}
                >
                  {done ? <CheckIcon size={14} /> : n}
                </span>
                {label}
              </button>
            </li>
          )
        })}
      </ol>
    </nav>
  )
}

// ---- Step 1: details ----

function DetailsStep({ campaign, meta, onDone }) {
  const navigate = useNavigate()
  const toast = useToast()
  const create = useCreateCampaign()
  const update = useUpdateCampaign(campaign?.id)
  const brands = meta.brands
  const [form, setForm] = useState(() => ({
    name: campaign?.name ?? '',
    description: campaign?.description ?? '',
    brand: campaign?.brand ?? (brands.length === 1 ? brands[0].key : ''),
    purpose: campaign?.purpose ?? 'marketing',
  }))
  const [errors, setErrors] = useState({})
  const [formError, setFormError] = useState('')
  const busy = create.isPending || update.isPending
  const brand = brands.find((b) => b.key === form.brand)
  const purposeChangeDropsTemplate = campaign?.template && campaign.purpose !== form.purpose

  const save = async (next) => {
    const problems = {}
    if (form.name.trim().length < 3) problems.name = 'Give the campaign a name (3 characters or more)'
    if (!form.brand) problems.brand = 'Choose the brand that sends it'
    setErrors(problems)
    if (Object.keys(problems).length) return
    setFormError('')
    try {
      if (!campaign) {
        const created = await create.mutateAsync({
          name: form.name.trim(),
          brand: form.brand,
          purpose: form.purpose,
          description: form.description.trim() || undefined,
        })
        toast.success('Draft created')
        navigate(`/whatsapp/campaigns/${created.id}/edit?step=${next ? 2 : 1}`, { replace: true })
        return
      }
      await update.mutateAsync({
        name: form.name.trim(),
        description: form.description.trim(),
        purpose: form.purpose,
        ...(next && { step: 2 }),
      })
      if (next) onDone(2)
      else toast.success('Draft saved')
    } catch (error) {
      const { formError: message, fieldErrors } = formErrorsFrom(error)
      setErrors(fieldErrors)
      setFormError(message)
    }
  }

  return (
    <form className="flex flex-col gap-5" onSubmit={(event) => { event.preventDefault(); save(true) }} noValidate>
      <FormField id="cmp-name" label="Campaign name" error={errors.name} hint="Only your team sees this.">
        <Input id="cmp-name" maxLength={120} value={form.name} placeholder="e.g. New year mattress offer" onChange={(e) => setForm({ ...form, name: e.target.value })} data-autofocus {...fieldA11y('cmp-name', errors.name, { hasHint: true })} />
      </FormField>
      <FormField id="cmp-brand" label="Brand" error={errors.brand} hint={campaign ? 'The brand can’t change once the draft exists. Duplicate the campaign for another brand.' : 'Messages go from this brand’s own WhatsApp number.'}>
        <Select id="cmp-brand" value={form.brand} disabled={Boolean(campaign)} onChange={(e) => setForm({ ...form, brand: e.target.value })} {...fieldA11y('cmp-brand', errors.brand, { hasHint: true })}>
          <option value="">Choose a brand</option>
          {brands.map((b) => (
            <option key={b.key} value={b.key}>{b.label}{b.canSend ? '' : ' (can’t send yet)'}</option>
          ))}
        </Select>
      </FormField>
      {brand && !brand.canSend && (
        <Alert tone="warning">
          {brand.problem ?? `${brand.label} has no WhatsApp number connected.`} You can still build and approve the campaign; it can’t be sent until this is fixed.
        </Alert>
      )}
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-2 text-[0.8125rem] font-semibold text-ink-2">Purpose</legend>
        <div className="grid gap-3 sm:grid-cols-2">
          {[
            { key: 'marketing', text: 'Offers, launches, festive greetings, catalogues. Customers can stop these at any time.' },
            { key: 'utility', text: 'Updates about something the customer asked for: an order, a visit, a service request.' },
          ].map((option) => (
            <label key={option.key} className={cn('flex cursor-pointer gap-3 rounded-control border p-4 transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-accent', form.purpose === option.key ? 'border-accent bg-accent-tint' : 'border-line hover:bg-page')}>
              <input type="radio" name="purpose" value={option.key} checked={form.purpose === option.key} onChange={() => setForm({ ...form, purpose: option.key })} className="mt-1 size-4 accent-accent" />
              <span className="flex flex-col gap-1">
                <span className="font-semibold text-ink">{PURPOSE_LABELS[option.key]}</span>
                <span className="text-[0.8125rem] text-muted">{option.text}</span>
              </span>
            </label>
          ))}
        </div>
        {purposeChangeDropsTemplate && <p className="text-[0.8125rem] text-peach-ink">The chosen template is for {PURPOSE_LABELS[campaign.purpose].toLowerCase()} messages, so it will be removed.</p>}
      </fieldset>
      <FormField id="cmp-description" label="Notes (optional)" hint="Why this campaign, for the approver.">
        <Textarea id="cmp-description" rows={3} maxLength={1000} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
      </FormField>
      {formError && <Alert>{formError}</Alert>}
      <StepFooter onSave={() => save(false)} onNext={() => save(true)} nextLabel={campaign ? 'Continue' : 'Create draft'} busy={busy}>
        {!campaign && <Button variant="ghost" onClick={() => navigate('/whatsapp/campaigns')}>Cancel</Button>}
      </StepFooter>
    </form>
  )
}

// ---- Step 2: template ----

function TemplateCard({ template, selected, onSelect }) {
  const variables = template.variables?.length ?? 0
  return (
    <label className={cn('flex cursor-pointer flex-col gap-2 rounded-control border p-4 transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-accent', !template.supported && 'cursor-not-allowed opacity-60', selected ? 'border-accent bg-accent-tint' : 'border-line hover:bg-page')}>
      <span className="flex items-start gap-3">
        <input type="radio" name="template" value={template.id} checked={selected} disabled={!template.supported} onChange={onSelect} className="mt-1 size-4 accent-accent" />
        <span className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="truncate font-semibold text-ink">{template.name}</span>
          <span className="line-clamp-2 text-[0.8125rem] text-muted">{template.body}</span>
        </span>
      </span>
      <span className="flex flex-wrap gap-1.5 pl-7">
        <Pill size="sm" tone="plain">{template.language}</Pill>
        {template.header && <Pill size="sm" tone="sky">{HEADER_LABELS[template.header.format]}</Pill>}
        <Pill size="sm" tone={variables ? 'lavender' : 'neutral'}>{variables ? `${variables} blank${variables > 1 ? 's' : ''}` : 'No blanks'}</Pill>
        {template.buttons?.length > 0 && <Pill size="sm" tone="neutral">{template.buttons.length} button{template.buttons.length > 1 ? 's' : ''}</Pill>}
        {!template.supported && <Pill size="sm" tone="rose">Can’t be sent from the CRM</Pill>}
      </span>
      {!template.supported && template.problems?.[0] && <span className="pl-7 text-[0.78125rem] text-muted">{template.problems[0]}</span>}
    </label>
  )
}

function HeaderFile({ campaign, meta, format, media, onChoose }) {
  const files = useCampaignMedia(campaign.brand, format)
  const upload = useUploadCampaignMedia(campaign.brand)
  return (
    <div className="rounded-control border border-line p-4">
      <HeaderFilePicker
        media={{ format, ...meta.headerMedia[format] }}
        files={files}
        upload={upload}
        mediaId={media?.mediaId}
        onChoose={(file) => onChoose({ mediaId: file.id, kind: format, filename: file.filename })}
      />
      <p className="mt-2 text-[0.78125rem] text-muted">The same file goes to everyone.</p>
    </div>
  )
}

function TemplateStep({ campaign, meta, onDone, onBack, onPreview }) {
  const toast = useToast()
  const templates = useCampaignTemplates(campaign.brand, campaign.purpose)
  const update = useUpdateCampaign(campaign.id)
  const [chosen, setChosen] = useState(campaign.template?.id ?? '')
  const [media, setMedia] = useState(campaign.headerMedia ?? null)
  const [error, setError] = useState('')
  const template = templates.data?.find((t) => t.id === chosen) ?? (campaign.template?.id === chosen ? campaign.template : null)
  const format = template?.header?.format
  const needsMedia = MEDIA.has(format)
  // A file picked for another kind of header (photo, then a document template) doesn't count.
  const file = needsMedia && media && (!media.kind || media.kind === format) ? media : null

  useEffect(() => {
    onPreview({ template, headerMedia: file })
  }, [template, file, onPreview])

  const save = async (next) => {
    setError('')
    if (next && !template) return setError('Choose a template.')
    if (next && needsMedia && !file) return setError(`Choose the ${HEADER_LABELS[format].toLowerCase()} shown at the top of the message.`)
    try {
      await update.mutateAsync({
        ...(chosen !== (campaign.template?.id ?? '') && { templateId: chosen || null }),
        ...(needsMedia && { headerMedia: file ? { mediaId: file.mediaId } : null }),
        ...(next && { step: 3 }),
      })
      if (next) onDone(3)
      else toast.success('Draft saved')
    } catch (failure) {
      setError(failure.message)
    }
  }

  return (
    <div className="flex flex-col gap-5">
      <p className="text-[0.875rem] text-muted">
        Approved {PURPOSE_LABELS[campaign.purpose].toLowerCase()} templates of {campaign.brandLabel}. WhatsApp only lets businesses start a conversation with an approved template.
      </p>
      {templates.isPending ? (
        <div className="grid gap-3 md:grid-cols-2">{Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-28 rounded-control" />)}</div>
      ) : templates.isError ? (
        <EmptyState icon={AlertIcon} tone="rose" title="Can’t load templates" description={templates.error.message} action={<Button variant="secondary" onClick={() => templates.refetch()}>Try again</Button>} />
      ) : templates.data.length === 0 ? (
        <EmptyState icon={NoteIcon} title={`No approved ${PURPOSE_LABELS[campaign.purpose].toLowerCase()} templates`} description={`Templates are written and sent to WhatsApp for approval in WhatsApp → Templates. Once one for ${campaign.brandLabel} is approved, it shows here.`} />
      ) : (
        <div role="radiogroup" aria-label="Templates" className="grid gap-3 md:grid-cols-2">
          {templates.data.map((t) => (
            <TemplateCard key={t.id} template={t} selected={chosen === t.id} onSelect={() => { setChosen(t.id); setError('') }} />
          ))}
        </div>
      )}
      {needsMedia && <HeaderFile key={format} campaign={campaign} meta={meta} format={format} media={file} onChoose={(picked) => { setMedia(picked); setError('') }} />}
      {chosen && campaign.template && chosen !== campaign.template.id && campaign.mappings?.length > 0 && (
        <Alert tone="info">Changing the template clears the personalisation you set up for the old one.</Alert>
      )}
      {error && <Alert>{error}</Alert>}
      <StepFooter onBack={onBack} onSave={() => save(false)} onNext={() => save(true)} busy={update.isPending} />
    </div>
  )
}

// ---- Step 5: review ----

function Row({ label, onChange, children }) {
  return (
    <div className="grid gap-1 py-2.5 sm:grid-cols-[11rem_1fr_auto] sm:gap-4">
      <dt className="text-[0.8125rem] font-semibold text-muted">{label}</dt>
      <dd className="min-w-0 text-[0.875rem] text-ink">{children}</dd>
      {onChange && (
        <div className="sm:-my-1">
          <Button variant="ghost" size="sm" onClick={onChange} aria-label={`Change ${label.toLowerCase()}`}>Change</Button>
        </div>
      )}
    </div>
  )
}

function ReviewStep({ campaign, meta, onBack, onStep }) {
  const navigate = useNavigate()
  const toast = useToast()
  const update = useUpdateCampaign(campaign.id)
  const submit = useSubmitCampaign()
  const cost = campaign.cost
  const summary = campaign.audience.summary
  const [later, setLater] = useState(() => Boolean(campaign.schedule?.mode === 'later' && campaign.schedule.at && new Date(campaign.schedule.at) > new Date()))
  const [at, setAt] = useState(() => (campaign.schedule?.at ? kolkataLocal(new Date(campaign.schedule.at)) : kolkataLocal(new Date(Date.now() + 60 * 60_000))))
  const [budget, setBudget] = useState(cost?.budgetCap ?? '')
  const [problem, setProblem] = useState(null)
  const brand = meta.brands.find((b) => b.key === campaign.brand)
  const busy = update.isPending || submit.isPending
  const pending = campaign.approval.status === 'pending'
  const budgetNumber = budget === '' ? null : Number(budget)
  const budgetInvalid = budgetNumber !== null && (!Number.isFinite(budgetNumber) || budgetNumber <= 0)
  const [minAt] = useState(() => kolkataLocal(new Date(Date.now() + 2 * 60_000)))
  const sourceLabel = Object.fromEntries(meta.variableSources.map((s) => [s.key, s.label]))

  const persist = () =>
    update.mutateAsync({
      schedule: later ? { mode: 'later', at, timezone: 'Asia/Kolkata' } : { mode: 'now', timezone: 'Asia/Kolkata' },
      budgetCap: cost?.available ? budgetNumber : null,
    })

  const saveDraft = async () => {
    if (budgetInvalid) return
    try {
      await persist()
      toast.success('Draft saved')
      navigate(`/whatsapp/campaigns/${campaign.id}`)
    } catch (error) {
      setProblem({ message: error.message })
    }
  }

  const sendForApproval = async () => {
    if (budgetInvalid) return
    setProblem(null)
    try {
      await persist()
      await submit.mutateAsync(campaign.id)
      toast.success('Sent for approval')
      navigate(`/whatsapp/campaigns/${campaign.id}`)
    } catch (error) {
      setProblem({ message: error.message, details: error.details })
    }
  }

  const excluded = Object.entries(summary?.excluded ?? {}).filter(([, n]) => n > 0)
  return (
    <div className="flex flex-col gap-5">
      <ServerModeBanner meta={meta} />
      {brand && !brand.canSend && <Alert tone="warning">{brand.problem ?? `${brand.label} can’t send yet.`} It can be approved now and launched once that is fixed.</Alert>}
      <dl className="divide-y divide-line-soft rounded-control border border-line px-4">
        <Row label="Campaign" onChange={() => onStep(1)}>
          <span className="font-semibold">{campaign.name}</span> · {campaign.brandLabel} · {PURPOSE_LABELS[campaign.purpose]}
          {campaign.description && <p className="mt-1 text-[0.8125rem] text-muted">{campaign.description}</p>}
        </Row>
        <Row label="Template" onChange={() => onStep(2)}>
          {campaign.template ? <>{campaign.template.name} <span className="text-muted">({campaign.template.language}, {campaign.template.category.toLowerCase()})</span></> : <span className="text-rose-ink">Not chosen</span>}
        </Row>
        <Row label="Audience" onChange={() => onStep(3)}>
          {summary ? (
            <>
              <span className="font-semibold">{formatCount(summary.eligible)} people</span> will get it
              {summary.excludedTotal > 0 && <> · {formatCount(summary.excludedTotal)} left out</>}
              {excluded.length > 0 && (
                <ul className="mt-1.5 flex flex-wrap gap-1.5">
                  {excluded.map(([reason, n]) => <li key={reason}><Pill size="sm" tone="neutral">{meta.exclusionReasons[reason] ?? reason}: {formatCount(n)}</Pill></li>)}
                </ul>
              )}
              <p className="mt-1 text-[0.78125rem] text-muted">Counted again, with consent and opt-outs rechecked, when it is sent for approval and before every message.</p>
            </>
          ) : (
            <span className="text-peach-ink">Not counted yet</span>
          )}
        </Row>
        <Row label="Personalisation" onChange={() => onStep(4)}>
          {campaign.template?.variables?.length ? (
            <ul className="flex flex-col gap-0.5">
              {campaign.template.variables.map((v) => {
                const m = campaign.mappings.find((x) => x.part === v.part && x.key === v.key)
                return (
                  <li key={`${v.part}.${v.key}`}>
                    <span className="text-muted">{variableLabel(v)}:</span>{' '}
                    {m ? (m.source === 'static' ? `“${m.value}”` : m.source === 'column' ? `column “${m.column}”` : sourceLabel[m.source]) : <span className="text-rose-ink">not set</span>}
                    {m?.fallback && <span className="text-muted"> (else “{m.fallback}”)</span>}
                  </li>
                )
              })}
            </ul>
          ) : (
            'No blanks to fill'
          )}
        </Row>
        <Row label="Estimated cost">
          {cost?.available ? (
            <>
              <span className="font-semibold">{formatInr(cost.estimate)}</span>
              <span className="text-muted"> · {formatRate(cost.rate)} per {cost.category.toLowerCase()} message{cost.rates.length > 1 ? ' in India, other countries at their own rate' : ''}{cost.rateNote ? ` (${cost.rateNote})` : ''}, before GST</span>
              <p className="mt-1 text-[0.78125rem] text-muted">An estimate. Meta charges only for delivered messages; its invoice is the final word.</p>
            </>
          ) : (
            <span className="text-peach-ink">{cost?.unpriced ? `Not available: no rate is known for ${formatCount(cost.unpriced)} of these people. Count the audience again; if it stays, you’ll be asked to confirm sending without an estimate.` : 'Not available: no rate is known. You’ll be asked to confirm sending without an estimate.'}</span>
          )}
        </Row>
      </dl>

      <section className="grid gap-4 md:grid-cols-2">
        <fieldset className="flex flex-col gap-3 rounded-control border border-line p-4">
          <legend className="px-1 text-[0.875rem] font-bold">When</legend>
          {[{ key: false, label: 'Send as soon as it is launched' }, { key: true, label: 'Schedule for later' }].map((option) => (
            <label key={String(option.key)} className="flex items-center gap-2.5 text-[0.875rem]">
              <input type="radio" name="when" checked={later === option.key} onChange={() => setLater(option.key)} className="size-4 accent-accent" />
              {option.label}
            </label>
          ))}
          {later && (
            <FormField id="cmp-at" label="Date and time (India, IST)" hint="Up to 90 days ahead. Asia/Kolkata time, whatever your device’s clock says.">
              <Input id="cmp-at" type="datetime-local" min={minAt} value={at} onChange={(e) => setAt(e.target.value)} {...fieldA11y('cmp-at', null, { hasHint: true })} />
            </FormField>
          )}
        </fieldset>
        <fieldset className="flex flex-col gap-3 rounded-control border border-line p-4">
          <legend className="px-1 text-[0.875rem] font-bold">Budget (optional)</legend>
          <FormField id="cmp-budget" label="Stop sending at (₹)" error={budgetInvalid ? 'Enter an amount above 0' : undefined} hint={cost?.available ? 'The campaign pauses before it would go over. Unconfirmed messages count as spent.' : 'Needs a rate for this category first.'}>
            <Input id="cmp-budget" type="number" inputMode="decimal" min={1} step="1" disabled={!cost?.available} placeholder="No limit" value={budget} onChange={(e) => setBudget(e.target.value)} {...fieldA11y('cmp-budget', budgetInvalid, { hasHint: true })} />
          </FormField>
        </fieldset>
      </section>

      <Alert tone="info">
        Next: someone with approval rights checks it{meta.settings?.separateApprover ? ' (not you, if you built or changed it)' : ''}. Then a person with launch rights confirms the final count and cost and sends it. Changing anything after approval needs a new approval.
      </Alert>
      {problem && (
        <Alert>
          {problem.message}
          {Array.isArray(problem.details) && problem.details.length > 0 && (
            <ul className="mt-1 list-disc pl-5">
              {problem.details.map((d) => <li key={`${d.field}-${d.message}`}>{meta.exclusionReasons[d.field] ? `${meta.exclusionReasons[d.field]}: ${d.message}` : d.message}</li>)}
            </ul>
          )}
        </Alert>
      )}
      <StepFooter onBack={onBack} onSave={saveDraft} onNext={pending ? () => navigate(`/whatsapp/campaigns/${campaign.id}`) : sendForApproval} nextLabel={pending ? 'Open campaign' : 'Send for approval'} busy={busy} nextDisabled={budgetInvalid} />
    </div>
  )
}

// ---- The page ----

function PreviewPanel({ campaign, preview }) {
  const template = preview?.template ?? campaign?.template
  const summary = campaign?.audience?.summary
  return (
    <aside aria-label="Preview" className="flex flex-col gap-4 lg:sticky lg:top-4">
      <Card className="gap-3 p-4">
        <h2 className="text-[0.875rem] font-bold text-ink">What customers see</h2>
        {template ? (
          <TemplatePreview template={template} brand={campaign?.brand} values={preview?.values} headerMedia={preview?.headerMedia ?? campaign?.headerMedia} />
        ) : (
          <div className="grid h-48 place-items-center rounded-section bg-chat-wall text-center text-[0.8125rem] text-bubble-meta">Choose a template to see the message</div>
        )}
        {preview?.caption && <p className="text-[0.78125rem] text-muted">{preview.caption}</p>}
        {template && !preview?.values && template.variables?.length > 0 && <p className="text-[0.78125rem] text-muted">Highlighted blanks are filled in for each person in step 4.</p>}
      </Card>
      {campaign && (
        <Card className="gap-2 p-4 text-[0.8125rem]">
          <h2 className="text-[0.875rem] font-bold text-ink">Summary</h2>
          <p><span className="text-muted">Brand:</span> {campaign.brandLabel}</p>
          <p><span className="text-muted">Purpose:</span> {PURPOSE_LABELS[campaign.purpose]}</p>
          <p><span className="text-muted">Recipients:</span> {summary ? formatCount(summary.eligible) : 'not counted yet'}</p>
          <p><span className="text-muted">Estimated cost:</span> {!summary ? 'not counted yet' : (formatInr(campaign.cost?.estimate) ?? 'unknown')}</p>
        </Card>
      )}
    </aside>
  )
}

/** WhatsApp → Campaigns → Create / Edit: five steps, saved as a draft along the way. */
export function CampaignWizardPage() {
  const { id } = useParams()
  const [params, setParams] = useSearchParams()
  const meta = useCampaignMeta()
  const campaign = useCampaign(id)
  const [preview, setPreview] = useState(null)
  const data = campaign.data
  const reached = data ? Math.max(data.step ?? 1, 1) : 1
  const asked = Number(params.get('step') ?? (data ? Math.min(reached, 5) : 1))
  const step = Math.min(Math.max(asked, 1), id ? Math.max(reached, 1) : 1)

  const goTo = (n) => {
    setPreview(null)
    setParams({ step: String(n) }, { replace: false })
  }

  // A new step starts at the top (only the content area scrolls: see check-layout.mjs).
  useEffect(() => {
    document.querySelector('main')?.scrollTo?.({ top: 0 })
  }, [step])

  if (meta.isError || campaign.isError) {
    const error = meta.error ?? campaign.error
    return <EmptyState icon={AlertIcon} tone="rose" title="Can’t open this campaign" description={error.message} action={<Link to="/whatsapp/campaigns" className="font-semibold text-accent-ink underline">Back to campaigns</Link>} />
  }
  if (meta.isPending || (id && campaign.isPending)) {
    return (
      <div className="flex flex-col gap-4" aria-busy="true">
        <Skeleton className="h-10 w-64" />
        <Skeleton className="h-12 rounded-control" />
        <Skeleton className="h-96 rounded-2xl" />
      </div>
    )
  }
  if (data && !data.can?.edit) return <Navigate to={`/whatsapp/campaigns/${data.id}`} replace />

  const title = data ? data.name : 'Create campaign'
  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title={title}
        eyebrow={
          <Link to={data ? `/whatsapp/campaigns/${data.id}` : '/whatsapp/campaigns'} className="inline-flex items-center gap-1 hover:text-accent-ink">
            <ChevronLeftIcon size={16} /> {data ? 'Campaign' : 'Campaigns'}
          </Link>
        }
        badge={data && data.approval.status !== 'none' ? <Pill tone={data.approval.status === 'approved' ? 'mint' : data.approval.status === 'pending' ? 'peach' : 'rose'}>{data.approval.status === 'approved' ? 'Approved' : data.approval.status === 'pending' ? 'Waiting for approval' : 'Changes asked'}</Pill> : null}
      />
      <Stepper step={step} reached={data ? reached : 1} onStep={goTo} />
      {data?.approval.status === 'rejected' && data.approval.note && <Alert tone="warning">Changes asked by {data.approval.decidedBy?.name ?? 'the approver'}: “{data.approval.note}”</Alert>}
      {data?.approval.status === 'approved' && <Alert tone="info">This version is approved. Any change you save here needs a new approval.</Alert>}
      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <Card className="min-w-0 gap-5 p-5 sm:p-6">
          <h2 className="text-[1.0625rem] font-bold text-ink">{STEPS[step - 1].n}. {STEPS[step - 1].label}</h2>
          {step === 1 && <DetailsStep key={data?.id ?? 'new'} campaign={data} meta={meta.data} onDone={goTo} />}
          {step === 2 && data && <TemplateStep campaign={data} meta={meta.data} onDone={goTo} onBack={() => goTo(1)} onPreview={setPreview} />}
          {step === 3 && data && <AudienceStep campaign={data} meta={meta.data} onDone={goTo} onBack={() => goTo(2)} />}
          {step === 4 && data && <VariablesStep campaign={data} meta={meta.data} onDone={goTo} onBack={() => goTo(3)} onPreview={setPreview} />}
          {step === 5 && data && <ReviewStep campaign={data} meta={meta.data} onBack={() => goTo(4)} onStep={goTo} />}
        </Card>
        <PreviewPanel campaign={data} preview={preview} />
      </div>
    </div>
  )
}
