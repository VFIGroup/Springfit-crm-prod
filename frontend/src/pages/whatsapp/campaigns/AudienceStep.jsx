import { useMemo, useRef, useState } from 'react'
import { useAudienceLeadSearch, useAudienceSegments, useImportAudience, usePreviewAudience, useUpdateCampaign } from '../../../api/campaigns'
import { useAssignees } from '../../../api/leads'
import { useAuth } from '../../../auth/useAuth'
import { SearchField } from '../../../components/SearchField'
import { useToast } from '../../../components/toast/useToast'
import { CheckCircleIcon, PlusIcon, UploadIcon, UsersIcon, CloseIcon } from '../../../components/icons'
import { Alert } from '../../../components/ui/Alert'
import { Button } from '../../../components/ui/Button'
import { Checkbox } from '../../../components/ui/Checkbox'
import { FormField } from '../../../components/ui/FormField'
import { Input } from '../../../components/ui/Input'
import { Pill } from '../../../components/ui/Pill'
import { SearchSelect } from '../../../components/ui/SearchSelect'
import { Spinner } from '../../../components/ui/Spinner'
import { Switch } from '../../../components/ui/Switch'
import { P } from '../../../constants/permissions'
import { useDebouncedValue } from '../../../hooks/useDebouncedValue'
import { cn } from '../../../lib/cn'
import { focusRing } from '../../../lib/styles'
import { StepFooter } from './CampaignBits'
import { formatCount, formatDateTime, formatInr } from './campaignFormat'

const EMPTY = { leadFilters: null, leadIds: [], segmentIds: [], importIds: [] }

function fromCampaign(selection) {
  if (!selection) return EMPTY
  const filters = selection.leadFilters
  return {
    leadFilters: filters
      ? {
          city: filters.city ?? '',
          state: filters.state ?? '',
          status: filters.status ?? [],
          source: filters.source ?? [],
          assignedTo: (filters.assignedTo ?? []).map(String),
          from: filters.from ? String(filters.from).slice(0, 10) : '',
          to: filters.to ? String(filters.to).slice(0, 10) : '',
        }
      : null,
    leadIds: (selection.leadIds ?? []).map(String),
    segmentIds: selection.segmentIds ?? [],
    importIds: selection.importIds ?? [],
  }
}

/** What the API takes: empty filters left out. */
function toBody(selection) {
  const f = selection.leadFilters
  return {
    leadFilters: f
      ? Object.fromEntries(
          Object.entries({
            city: f.city.trim(),
            state: f.state.trim(),
            status: f.status,
            source: f.source,
            assignedTo: f.assignedTo,
            from: f.from,
            to: f.to,
          }).filter(([, v]) => (Array.isArray(v) ? v.length : v)),
        )
      : null,
    leadIds: selection.leadIds,
    segmentIds: selection.segmentIds,
    importIds: selection.importIds,
  }
}

const isEmpty = (s) => !s.leadFilters && !s.leadIds.length && !s.segmentIds.length && !s.importIds.length

function Section({ title, description, aside, children, active }) {
  return (
    <section className={cn('flex flex-col gap-4 rounded-control border p-4 transition-colors', active ? 'border-accent/40' : 'border-line')}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="text-[0.9375rem] font-bold text-ink">{title}</h3>
          {description && <p className="text-[0.8125rem] text-muted">{description}</p>}
        </div>
        {aside}
      </div>
      {children}
    </section>
  )
}

function ChipToggles({ label, options, value, onChange }) {
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-2 text-[0.8125rem] font-semibold text-ink-2">{label}</legend>
      <div className="flex flex-wrap gap-1.5">
        {options.map((option) => {
          const on = value.includes(option.key)
          return (
            <button
              key={option.key}
              type="button"
              aria-pressed={on}
              onClick={() => onChange(on ? value.filter((k) => k !== option.key) : [...value, option.key])}
              className={cn('h-8 rounded-full border px-3 text-[0.8125rem] font-semibold transition-colors', focusRing, on ? 'border-accent bg-accent-tint text-accent-ink' : 'border-line text-ink-2 hover:bg-page')}
            >
              {option.label}
            </button>
          )
        })}
      </div>
    </fieldset>
  )
}

function LeadFilters({ filters, meta, onChange, brandLabel }) {
  const { can } = useAuth()
  // The list of executives comes from Leads → Assign, so it needs that permission.
  const canPickPeople = can(P.LEAD_ASSIGN)
  const assignees = useAssignees('', { enabled: canPickPeople })
  const people = assignees.data?.users ?? []
  const stateSupported = meta.sources.audience.capabilities.leadFilters.includes('state')
  const set = (changes) => onChange({ ...filters, ...changes })
  const chosen = people.filter((p) => filters.assignedTo.includes(p.id))
  return (
    <div className="flex flex-col gap-4">
      <div className="grid gap-3 sm:grid-cols-2">
        <FormField id="aud-city" label="City">
          <Input id="aud-city" maxLength={60} placeholder="Any city" value={filters.city} onChange={(e) => set({ city: e.target.value })} />
        </FormField>
        <FormField id="aud-state" label="State" hint={stateSupported ? undefined : 'Comes with the Audience & Segments module.'}>
          <Input id="aud-state" maxLength={60} placeholder={stateSupported ? 'Any state' : 'Not available yet'} disabled={!stateSupported} value={filters.state} onChange={(e) => set({ state: e.target.value })} {...(!stateSupported && { 'aria-describedby': 'aud-state-hint' })} />
        </FormField>
        <FormField id="aud-from" label="Enquired from">
          <Input id="aud-from" type="date" max={filters.to || undefined} value={filters.from} onChange={(e) => set({ from: e.target.value })} />
        </FormField>
        <FormField id="aud-to" label="Enquired until">
          <Input id="aud-to" type="date" min={filters.from || undefined} value={filters.to} onChange={(e) => set({ to: e.target.value })} />
        </FormField>
      </div>
      <ChipToggles label="Lead status (any)" options={meta.leadStatuses} value={filters.status} onChange={(status) => set({ status })} />
      <ChipToggles label="Source (any)" options={meta.leadSources} value={filters.source} onChange={(source) => set({ source })} />
      {canPickPeople && (
      <div className="flex flex-col gap-2">
        <span className="text-[0.8125rem] font-semibold text-ink-2">Sales executive (any)</span>
        <div className="flex flex-wrap items-center gap-1.5">
          {chosen.map((person) => (
            <Pill key={person.id} tone="lavender">
              {person.name}
              <button type="button" aria-label={`Remove ${person.name}`} className={cn('-mr-1 ml-1 rounded-full', focusRing)} onClick={() => set({ assignedTo: filters.assignedTo.filter((id) => id !== person.id) })}>
                <CloseIcon size={13} />
              </button>
            </Pill>
          ))}
          <div className="w-60">
            <SearchSelect
              label="Add a sales executive"
              placeholder="Add a sales executive"
              value=""
              options={people.filter((p) => !filters.assignedTo.includes(p.id)).map((p) => ({ value: p.id, label: p.name, hint: p.team?.name }))}
              onChange={(id) => id && set({ assignedTo: [...filters.assignedTo, id].slice(0, 50) })}
            />
          </div>
        </div>
      </div>
      )}
      <p className="text-[0.78125rem] text-muted">Only {brandLabel} leads you can see in Leads are used. With no filter, that is all of them.</p>
    </div>
  )
}

function LeadPicker({ campaignId, picked, names, onAdd, onRemove }) {
  const [q, setQ] = useState('')
  const search = useDebouncedValue(q.trim(), 300)
  const results = useAudienceLeadSearch(campaignId, search)
  return (
    <div className="flex flex-col gap-3">
      <SearchField label="Search leads by name" placeholder="Search leads by name" value={q} onChange={(e) => setQ(e.target.value)} className="h-10 max-w-none flex-none" />
      <ul aria-label="Matching leads" className="flex max-h-56 flex-col overflow-y-auto rounded-control border border-line-soft scrollbar-thin">
        {results.isPending ? (
          <li className="grid h-16 place-items-center"><Spinner /></li>
        ) : results.data?.length === 0 ? (
          <li className="px-3 py-4 text-center text-[0.8125rem] text-muted">No leads found</li>
        ) : (
          results.data?.map((lead) => {
            const on = picked.includes(lead.id)
            return (
              <li key={lead.id} className="flex items-center justify-between gap-3 border-b border-line-soft px-3 py-2 last:border-0">
                <span className="min-w-0">
                  <span className="block truncate text-[0.875rem] font-semibold text-ink">{lead.name || 'No name'}</span>
                  <span className="text-[0.78125rem] text-muted">{[lead.phoneMasked, lead.city].filter(Boolean).join(' · ')}</span>
                </span>
                <Button size="sm" variant={on ? 'soft' : 'secondary'} onClick={() => (on ? onRemove(lead.id) : onAdd(lead))} aria-pressed={on}>
                  {on ? <><CheckCircleIcon size={16} /> Added</> : <><PlusIcon size={16} /> Add</>}
                </Button>
              </li>
            )
          })
        )}
      </ul>
      {picked.length > 0 && (
        <div className="flex flex-wrap gap-1.5" aria-label="Picked leads">
          {picked.map((id) => (
            <Pill key={id} tone="sky">
              {names[id] ?? 'Picked lead'}
              <button type="button" aria-label={`Remove ${names[id] ?? 'lead'}`} className={cn('-mr-1 ml-1 rounded-full', focusRing)} onClick={() => onRemove(id)}>
                <CloseIcon size={13} />
              </button>
            </Pill>
          ))}
        </div>
      )}
    </div>
  )
}

function FileImport({ campaign, meta, imports, onImported, onRemove, importIds }) {
  const toast = useToast()
  const upload = useImportAudience(campaign.id)
  const input = useRef(null)
  const [file, setFile] = useState(null)
  const [consent, setConsent] = useState(false)
  const caps = meta.sources.audience.capabilities.imports
  const send = async () => {
    if (!file) return
    try {
      const result = await upload.mutateAsync({ file, consentConfirmed: consent })
      onImported({ ...result, consentConfirmed: consent })
      setFile(null)
      setConsent(false)
      if (input.current) input.current.value = ''
      toast.success(`${formatCount(result.valid)} numbers read from ${result.filename}`)
    } catch {
      // shown below
    }
  }
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <input
          ref={input}
          type="file"
          accept={caps.formats.includes('xlsx') ? '.csv,.xlsx,.xls' : '.csv,text/csv'}
          aria-label="File to import"
          onChange={(e) => setFile(e.target.files?.[0] ?? null)}
          className={cn('max-w-full rounded-control border border-field-line bg-field text-[0.8125rem] file:mr-3 file:h-10 file:cursor-pointer file:border-0 file:bg-accent-tint file:px-4 file:font-semibold file:text-accent-ink', focusRing)}
        />
        <Button variant="secondary" onClick={send} disabled={!file} loading={upload.isPending}>
          <UploadIcon size={18} /> Upload
        </Button>
      </div>
      <p className="text-[0.78125rem] text-muted">
        {caps.formats.map((f) => f.toUpperCase()).join(', ')} · up to {formatCount(caps.maxRows)} rows and {Math.round(caps.maxBytes / 1024 / 1024)} MB. A column named phone (or mobile, number); name and other columns can fill the blanks in step 4.
        {!caps.formats.includes('xlsx') && ' Excel files: save as CSV first (Excel arrives with the Audience & Segments module).'}
      </p>
      <label className="flex items-start gap-2.5 text-[0.8125rem] text-ink-2">
        <Checkbox checked={consent} onChange={(e) => setConsent(e.target.checked)} className="mt-0.5" />
        <span>
          The file has a consent column, and everyone marked yes in it agreed to get WhatsApp messages from {campaign.brandLabel}. Without this, only people who have already chatted with {campaign.brandLabel} on WhatsApp are included.
        </span>
      </label>
      {upload.isError && <Alert>{upload.error.message}</Alert>}
      {importIds.length > 0 && (
        <ul className="flex flex-col gap-2" aria-label="Imported files">
          {importIds.map((importId) => {
            const info = imports[importId]
            return (
              <li key={importId} className="flex flex-wrap items-center justify-between gap-2 rounded-control bg-page px-3 py-2.5 text-[0.8125rem]">
                <span className="min-w-0">
                  <span className="font-semibold text-ink">{info?.filename ?? 'Imported file'}</span>
                  {info ? (
                    <span className="text-muted">
                      {' '}· {formatCount(info.valid)} usable of {formatCount(info.rows)} rows
                      {info.invalid > 0 && ` · ${formatCount(info.invalid)} invalid numbers`}
                      {info.duplicates > 0 && ` · ${formatCount(info.duplicates)} repeated`}
                      {info.consentColumn ? ` · consent from “${info.consentColumn}”${info.consentConfirmed === false ? ' (not confirmed)' : ''}` : ' · no consent column'}
                      {' '}· kept until {formatDateTime(info.expiresAt)}
                    </span>
                  ) : (
                    <span className="text-muted"> · uploaded earlier (files are kept 2 hours; upload again if the count says expired)</span>
                  )}
                  {info?.problems?.length > 0 && <span className="block text-peach-ink">{info.problems.slice(0, 3).join(' · ')}</span>}
                </span>
                <Button size="sm" variant="ghost" onClick={() => onRemove(importId)}>Remove</Button>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}

function CountResult({ result, meta }) {
  const excluded = Object.entries(result.summary.excluded ?? {}).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1])
  return (
    <section aria-live="polite" className="flex flex-col gap-3 rounded-control bg-page p-4">
      <div className="flex flex-wrap items-end gap-x-8 gap-y-3">
        <div>
          <p className="text-[0.75rem] font-semibold text-muted">Will get it</p>
          <p className="text-[1.75rem] leading-none font-bold text-mint-ink tabular-nums">{formatCount(result.summary.eligible)}</p>
        </div>
        <div>
          <p className="text-[0.75rem] font-semibold text-muted">Left out</p>
          <p className="text-[1.75rem] leading-none font-bold text-ink-2 tabular-nums">{formatCount(result.summary.excludedTotal)}</p>
        </div>
        <div>
          <p className="text-[0.75rem] font-semibold text-muted">Found</p>
          <p className="text-[1.75rem] leading-none font-bold text-ink-2 tabular-nums">{formatCount(result.summary.total)}</p>
        </div>
        <div>
          <p className="text-[0.75rem] font-semibold text-muted">Estimated cost</p>
          <p className="text-[1.125rem] font-bold text-ink tabular-nums">{result.cost.available ? formatInr(result.cost.estimate) : 'No rate set'}</p>
        </div>
      </div>
      {excluded.length > 0 && (
        <div>
          <p className="mb-1.5 text-[0.8125rem] font-semibold text-ink-2">Why people are left out</p>
          <ul className="flex flex-wrap gap-1.5">
            {excluded.map(([reason, n]) => (
              <li key={reason}><Pill tone={reason === 'no_consent' || reason === 'opted_out' || reason === 'blocked' ? 'peach' : 'neutral'}>{meta.exclusionReasons[reason] ?? reason}: {formatCount(n)}</Pill></li>
            ))}
          </ul>
        </div>
      )}
      {result.summary.eligible === 0 && <Alert tone="warning">Nobody in this audience can be sent the campaign. Widen the filters or add people who have agreed to hear from you.</Alert>}
    </section>
  )
}

/** Step 3: who gets it. The Audience provider decides consent, opt-outs and duplicates. */
export function AudienceStep({ campaign, meta, onDone, onBack }) {
  const toast = useToast()
  const update = useUpdateCampaign(campaign.id)
  const count = usePreviewAudience(campaign.id)
  const segments = useAudienceSegments(campaign.id)
  const saved = useMemo(() => fromCampaign(campaign.audience.selection), [campaign.audience.selection])
  const [selection, setSelection] = useState(saved)
  const [names, setNames] = useState({})
  const [imports, setImports] = useState({})
  const [error, setError] = useState('')
  const dirty = JSON.stringify(toBody(selection)) !== JSON.stringify(toBody(saved))
  const empty = isEmpty(selection)
  const result = count.data && !dirty ? count.data : null
  const lastSummary = !dirty && !result && campaign.audience.summary ? { summary: campaign.audience.summary, cost: { available: campaign.cost?.available, estimate: campaign.cost?.estimate } } : null
  const caps = meta.sources.audience.capabilities
  const set = (changes) => setSelection((s) => ({ ...s, ...changes }))

  const saveSelection = async () => {
    if (!dirty) return
    await update.mutateAsync({ selection: toBody(selection) })
  }

  const runCount = async () => {
    setError('')
    if (empty) return setError('Choose at least one group of people.')
    try {
      await saveSelection()
      await count.mutateAsync()
    } catch (failure) {
      setError(failure.message)
    }
  }

  const save = async (next) => {
    setError('')
    if (next && empty) return setError('Choose at least one group of people.')
    try {
      if (dirty) await update.mutateAsync({ selection: toBody(selection), ...(next && { step: 4 }) })
      else if (next) await update.mutateAsync({ step: 4 })
      if (next) {
        // Counting also learns the file's columns, which step 4 can use.
        await count.mutateAsync().catch(() => null)
        onDone(4)
      } else toast.success('Draft saved')
    } catch (failure) {
      setError(failure.message)
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <Alert tone="info">
        Only people who can be messaged are included: they have chatted with {campaign.brandLabel} on WhatsApp, or their consent is confirmed in an uploaded file. Opted-out and blocked numbers, invalid numbers and repeats are always left out, and everyone is checked again just before their message.
        {meta.sources.audience.mock && ' (Audience & Segments isn’t connected yet: these rules come from a stand-in.)'}
      </Alert>

      {caps.sources.includes('leads') && (
        <Section
          title="Leads that match"
          description={`${campaign.brandLabel} leads, by city, status, source, executive or date.`}
          active={Boolean(selection.leadFilters)}
          aside={<Switch checked={Boolean(selection.leadFilters)} onChange={(on) => set({ leadFilters: on ? { city: '', state: '', status: [], source: [], assignedTo: [], from: '', to: '' } : null })} label="Use leads that match" />}
        >
          {selection.leadFilters && <LeadFilters filters={selection.leadFilters} meta={meta} brandLabel={campaign.brandLabel} onChange={(leadFilters) => set({ leadFilters })} />}
        </Section>
      )}

      {caps.sources.includes('lead_ids') && (
        <Section title="Pick leads" description="Add people one by one." active={selection.leadIds.length > 0} aside={selection.leadIds.length > 0 && <Pill tone="sky">{selection.leadIds.length} picked</Pill>}>
          <LeadPicker
            campaignId={campaign.id}
            picked={selection.leadIds}
            names={names}
            onAdd={(lead) => {
              setNames((n) => ({ ...n, [lead.id]: lead.name || 'No name' }))
              set({ leadIds: [...selection.leadIds, lead.id].slice(0, 500) })
            }}
            onRemove={(id) => set({ leadIds: selection.leadIds.filter((x) => x !== id) })}
          />
        </Section>
      )}

      {caps.sources.includes('segments') && (
        <Section title="Saved segments" description="Groups kept by the Audience & Segments module." active={selection.segmentIds.length > 0}>
          {segments.isPending ? (
            <Spinner />
          ) : segments.isError ? (
            <Alert>{segments.error.message}</Alert>
          ) : segments.data.length === 0 ? (
            <p className="text-[0.8125rem] text-muted">No segments yet.</p>
          ) : (
            <ul className="grid gap-2 sm:grid-cols-2">
              {segments.data.map((segment) => (
                <li key={segment.id}>
                  <label className={cn('flex cursor-pointer items-start gap-2.5 rounded-control border p-3 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-accent', selection.segmentIds.includes(segment.id) ? 'border-accent bg-accent-tint' : 'border-line hover:bg-page')}>
                    <Checkbox checked={selection.segmentIds.includes(segment.id)} onChange={(e) => set({ segmentIds: e.target.checked ? [...selection.segmentIds, segment.id] : selection.segmentIds.filter((x) => x !== segment.id) })} className="mt-0.5" />
                    <span>
                      <span className="block text-[0.875rem] font-semibold text-ink">{segment.name}</span>
                      {segment.description && <span className="text-[0.78125rem] text-muted">{segment.description}</span>}
                    </span>
                  </label>
                </li>
              ))}
            </ul>
          )}
        </Section>
      )}

      {caps.sources.includes('imports') && (
        <Section title="Upload a list" description="Numbers from a spreadsheet, e.g. an exhibition or a dealer’s list." active={selection.importIds.length > 0}>
          <FileImport
            campaign={campaign}
            meta={meta}
            imports={imports}
            importIds={selection.importIds}
            onImported={(info) => {
              setImports((m) => ({ ...m, [info.importId]: info }))
              set({ importIds: [...selection.importIds, info.importId].slice(-10) })
            }}
            onRemove={(importId) => set({ importIds: selection.importIds.filter((x) => x !== importId) })}
          />
        </Section>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <Button variant="soft" onClick={runCount} loading={count.isPending || update.isPending} disabled={empty}>
          <UsersIcon size={18} /> Count recipients
        </Button>
        {dirty && <span className="text-[0.8125rem] text-muted">Changed: count again to see the new numbers.</span>}
      </div>
      {(result || lastSummary) && <CountResult result={result ?? lastSummary} meta={meta} />}
      {error && <Alert>{error}</Alert>}
      <StepFooter onBack={onBack} onSave={() => save(false)} onNext={() => save(true)} busy={update.isPending} nextDisabled={empty} />
    </div>
  )
}
