import { useMemo, useState } from 'react'
import { useAudienceConfig } from '../../../api/audience'
import {
  useAudienceLeadSearch,
  useAudienceSegments,
  useCampaignImports,
  usePreviewAudience,
  useUpdateCampaign,
} from '../../../api/campaigns'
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
import { ImportWizard } from '../audience/ImportsTab'
import { StepFooter } from './CampaignBits'
import { formatCount, formatInr, formatShortDate } from './campaignFormat'

const EMPTY = { leadFilters: null, leadIds: [], segmentIds: [], excludeSegmentIds: [], importIds: [] }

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
    excludeSegmentIds: selection.excludeSegmentIds ?? [],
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
    excludeSegmentIds: selection.excludeSegmentIds,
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
  const set = (changes) => onChange({ ...filters, ...changes })
  const chosen = people.filter((p) => filters.assignedTo.includes(p.id))
  return (
    <div className="flex flex-col gap-4">
      <div className="grid gap-3 sm:grid-cols-2">
        <FormField id="aud-city" label="City">
          <Input id="aud-city" maxLength={60} placeholder="Any city" value={filters.city} onChange={(e) => set({ city: e.target.value })} />
        </FormField>
        <FormField id="aud-state" label="State">
          <Input id="aud-state" maxLength={60} placeholder="Any state" value={filters.state} onChange={(e) => set({ state: e.target.value })} />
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

const pickedClass = (on) =>
  cn('flex h-full cursor-pointer items-start gap-2.5 rounded-control border p-3 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-accent', on ? 'border-accent bg-accent-tint' : 'border-line hover:bg-page')

/** Segments to tick; `other` are the ones picked in the opposite list (send to / leave out). */
function SegmentPicker({ label, segments, value, other, onChange }) {
  return (
    <ul aria-label={label} className="grid max-h-72 gap-2 overflow-y-auto scrollbar-thin sm:grid-cols-2">
      {segments.map((segment) => {
        const on = value.includes(segment.id)
        const taken = other.includes(segment.id)
        return (
          <li key={segment.id}>
            <label className={cn(pickedClass(on), taken && 'cursor-not-allowed opacity-60')}>
              <Checkbox checked={on} disabled={taken} onChange={() => onChange(on ? value.filter((id) => id !== segment.id) : [...value, segment.id])} className="mt-0.5" />
              <span className="min-w-0">
                <span className="block truncate text-[0.875rem] font-semibold text-ink">{segment.name}</span>
                <span className="text-[0.78125rem] text-muted">
                  {formatCount(segment.counts.contacts)} people, {formatCount(segment.counts.eligible)} can be messaged · {segment.type === 'dynamic' ? 'updates itself' : 'fixed list'}
                </span>
              </span>
            </label>
          </li>
        )
      })}
    </ul>
  )
}

function Imports({ campaign, value, onChange, wizard, setWizard }) {
  const { can } = useAuth()
  const canImport = can(P.AUDIENCE_VIEW) && can(P.AUDIENCE_IMPORT)
  const imports = useCampaignImports(campaign.id)
  const config = useAudienceConfig(undefined, { enabled: canImport })
  const known = new Set((imports.data ?? []).map((item) => item.id))
  // Picked earlier, and not among the latest ones any more.
  const older = value.filter((id) => !known.has(id))

  if (wizard && config.data) {
    return (
      <ImportWizard
        config={config.data}
        initialBrand={campaign.brand}
        fixedBrand
        onDone={(done) => {
          setWizard(false)
          if (!done) return
          imports.refetch()
          if (done.options.consent !== 'opt_out') onChange([...value, done.id].slice(-10))
        }}
      />
    )
  }
  return (
    <div className="flex flex-col gap-3">
      {imports.isPending ? (
        <Spinner />
      ) : imports.isError ? (
        <Alert>{imports.error.message}</Alert>
      ) : imports.data.length === 0 ? (
        <p className="text-[0.8125rem] text-muted">No imported files for {campaign.brandLabel} yet.</p>
      ) : (
        <ul aria-label="Imported files" className="grid max-h-72 gap-2 overflow-y-auto scrollbar-thin sm:grid-cols-2">
          {imports.data.map((item) => {
            const on = value.includes(item.id)
            return (
              <li key={item.id}>
                <label className={cn(pickedClass(on), !on && value.length >= 10 && 'cursor-not-allowed opacity-60')}>
                  <Checkbox checked={on} disabled={!on && value.length >= 10} onChange={() => onChange(on ? value.filter((id) => id !== item.id) : [...value, item.id])} className="mt-0.5" />
                  <span className="min-w-0">
                    <span className="block truncate text-[0.875rem] font-semibold text-ink">{item.fileName}</span>
                    <span className="block text-[0.78125rem] text-muted">{formatCount(item.contacts)} people · {formatShortDate(item.importedAt)}</span>
                    {item.columns.length > 0 && <span className="block text-[0.78125rem] text-muted">Columns: {item.columns.join(', ')} (until {formatShortDate(item.columnsUntil)})</span>}
                  </span>
                </label>
              </li>
            )
          })}
        </ul>
      )}
      {older.length > 0 && (
        <p className="flex flex-wrap items-center gap-2 text-[0.8125rem] text-ink-2">
          {older.length === 1 ? 'And an older import.' : `And ${older.length} older imports.`}
          <Button size="sm" variant="ghost" onClick={() => onChange(value.filter((id) => known.has(id)))}>Remove</Button>
        </p>
      )}
      {canImport ? (
        <Button variant="secondary" className="self-start" onClick={() => setWizard(true)} loading={config.isPending} disabled={config.isError}>
          <UploadIcon size={18} /> Import a CSV or Excel file
        </Button>
      ) : (
        <p className="text-[0.78125rem] text-muted">Someone who may import contacts adds files under WhatsApp → Audience & Segments → Imports.</p>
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
      {result.summary.eligible === 0 && <Alert tone="warning">Nobody in this audience can be sent the campaign. Widen the choice, or record the consent of people who agreed to hear from you (Audience & Segments).</Alert>}
    </section>
  )
}

/** Step 3: who gets it. Audience & Segments decides consent, opt-outs and duplicates. */
export function AudienceStep({ campaign, meta, onDone, onBack }) {
  const toast = useToast()
  const update = useUpdateCampaign(campaign.id)
  const count = usePreviewAudience(campaign.id)
  const segments = useAudienceSegments(campaign.id)
  const saved = useMemo(() => fromCampaign(campaign.audience.selection), [campaign.audience.selection])
  const [selection, setSelection] = useState(saved)
  const [names, setNames] = useState({})
  // While a file is being imported, only the import's own buttons show: "Continue" would drop it.
  const [importing, setImporting] = useState(false)
  const [error, setError] = useState('')
  const dirty = JSON.stringify(toBody(selection)) !== JSON.stringify(toBody(saved))
  const empty = isEmpty(selection)
  const result = count.data && !dirty ? count.data : null
  const lastSummary = !dirty && !result && campaign.audience.summary ? { summary: campaign.audience.summary, cost: { available: campaign.cost?.available, estimate: campaign.cost?.estimate } } : null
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
        // Counting also learns the files' columns, which step 4 can use.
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
        Only people who agreed to WhatsApp messages from {campaign.brandLabel} are included. An enquiry, a chat or an imported file is not consent by itself: it is recorded, with proof, in Audience & Segments. Opted-out and do-not-contact numbers and repeats are always left out, and everyone is checked again just before their message.
      </Alert>

      <Section title="Segments" description="Saved groups of people, from Audience & Segments." active={selection.segmentIds.length > 0} aside={selection.segmentIds.length > 0 && <Pill tone="sky">{selection.segmentIds.length} picked</Pill>}>
        {segments.isPending ? (
          <Spinner />
        ) : segments.isError ? (
          <Alert>{segments.error.message}</Alert>
        ) : segments.data.length === 0 ? (
          <p className="text-[0.8125rem] text-muted">No segments for {campaign.brandLabel} yet. They are made under WhatsApp → Audience & Segments.</p>
        ) : (
          <SegmentPicker label="Segments to send to" segments={segments.data} value={selection.segmentIds} other={selection.excludeSegmentIds} onChange={(segmentIds) => set({ segmentIds })} />
        )}
      </Section>

      <Section
        title="Leads that match"
        description={`${campaign.brandLabel} leads, by city, status, source, executive or date.`}
        active={Boolean(selection.leadFilters)}
        aside={<Switch checked={Boolean(selection.leadFilters)} onChange={(on) => set({ leadFilters: on ? { city: '', state: '', status: [], source: [], assignedTo: [], from: '', to: '' } : null })} label="Use leads that match" />}
      >
        {selection.leadFilters && <LeadFilters filters={selection.leadFilters} meta={meta} brandLabel={campaign.brandLabel} onChange={(leadFilters) => set({ leadFilters })} />}
      </Section>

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

      <Section title="Imported files" description="People from a spreadsheet, such as an exhibition or a dealer’s list." active={selection.importIds.length > 0} aside={selection.importIds.length > 0 && <Pill tone="sky">{selection.importIds.length} picked</Pill>}>
        <Imports campaign={campaign} value={selection.importIds} onChange={(importIds) => set({ importIds })} wizard={importing} setWizard={setImporting} />
      </Section>

      {segments.data?.length > 0 && (
        <Section title="Leave out" description="People in these segments don’t get it, even if they are in a group above." active={selection.excludeSegmentIds.length > 0} aside={selection.excludeSegmentIds.length > 0 && <Pill tone="peach">{selection.excludeSegmentIds.length} left out</Pill>}>
          <SegmentPicker label="Segments to leave out" segments={segments.data} value={selection.excludeSegmentIds} other={selection.segmentIds} onChange={(excludeSegmentIds) => set({ excludeSegmentIds })} />
        </Section>
      )}

      {!importing && (
      <div className="flex flex-wrap items-center gap-3">
        <Button variant="soft" onClick={runCount} loading={count.isPending || update.isPending} disabled={empty}>
          <UsersIcon size={18} /> Count recipients
        </Button>
        {dirty && <span className="text-[0.8125rem] text-muted">Changed: count again to see the new numbers.</span>}
      </div>
      )}
      {(result || lastSummary) && <CountResult result={result ?? lastSummary} meta={meta} />}
      {error && <Alert>{error}</Alert>}
      {importing ? (
        <p className="text-[0.8125rem] text-muted">Finish or cancel the import to go on.</p>
      ) : (
        <StepFooter onBack={onBack} onSave={() => save(false)} onNext={() => save(true)} busy={update.isPending} nextDisabled={empty} />
      )}
    </div>
  )
}
