import { useEffect, useState } from 'react'
import { usePreviewAudience, useUpdateCampaign } from '../../../api/campaigns'
import { useToast } from '../../../components/toast/useToast'
import { ChevronLeftIcon, ChevronRightIcon, RefreshIcon } from '../../../components/icons'
import { Alert } from '../../../components/ui/Alert'
import { Button } from '../../../components/ui/Button'
import { FormField } from '../../../components/ui/FormField'
import { Input } from '../../../components/ui/Input'
import { Select } from '../../../components/ui/Select'
import { fieldA11y } from '../../../lib/forms'
import { StepFooter } from './CampaignBits'
import { formatCount, variableId, variableLabel } from './campaignFormat'

const ATTRIBUTE_SOURCES = new Set(['customer_name', 'first_name', 'product', 'city', 'state', 'executive'])

function initialMappings(template, mappings) {
  return Object.fromEntries(
    (template?.variables ?? []).map((variable) => {
      const saved = mappings.find((m) => m.part === variable.part && m.key === variable.key)
      return [
        variableId(variable),
        { source: saved?.source ?? '', value: saved?.value ?? '', column: saved?.column ?? '', fallback: saved?.fallback ?? '' },
      ]
    }),
  )
}

/** The same checks as the server (campaign.variables.js → mappingProblems), to show them early. */
function problemsOf(template, state, columns) {
  const problems = {}
  for (const variable of template?.variables ?? []) {
    const id = variableId(variable)
    const m = state[id]
    if (!m?.source) problems[id] = 'Choose where this value comes from'
    else if (m.source === 'static' && !m.value.trim()) problems[id] = 'Type the text to use'
    else if (m.source === 'column' && !columns.includes(m.column)) problems[id] = 'Choose a column of an imported file'
  }
  return problems
}

function toBody(template, state) {
  return (template?.variables ?? [])
    .map((variable) => {
      const m = state[variableId(variable)]
      if (!m?.source) return null
      return {
        part: variable.part,
        key: variable.key,
        source: m.source,
        value: m.source === 'static' ? m.value.trim() : null,
        column: m.source === 'column' ? m.column : null,
        fallback: m.fallback.trim() || null,
      }
    })
    .filter(Boolean)
}

/** Step 4: where each blank's value comes from, with previews for real recipients. */
export function VariablesStep({ campaign, meta, onDone, onBack, onPreview }) {
  const toast = useToast()
  const update = useUpdateCampaign(campaign.id)
  const preview = usePreviewAudience(campaign.id)
  const template = campaign.template
  const variables = template?.variables ?? []
  const [state, setState] = useState(() => initialMappings(template, campaign.mappings ?? []))
  const [showErrors, setShowErrors] = useState(false)
  const [sample, setSample] = useState(0)
  const [error, setError] = useState('')
  const columns = preview.data?.columns ?? campaign.audience.columns ?? []
  const problems = problemsOf(template, state, columns)
  const body = toBody(template, state)
  const dirty = JSON.stringify(body) !== JSON.stringify(toBody(template, initialMappings(template, campaign.mappings ?? [])))
  const samples = !dirty ? (preview.data?.samples ?? []) : []
  const current = samples[Math.min(sample, samples.length - 1)]
  const missing = !dirty ? preview.data?.summary?.excluded?.missing_variable : null
  const invalid = !dirty ? preview.data?.summary?.excluded?.invalid_variable : null

  useEffect(() => {
    onPreview({
      template,
      headerMedia: campaign.headerMedia,
      values: current?.values,
      caption: current ? `Preview for ${current.phoneMasked}` : null,
    })
  }, [template, campaign.headerMedia, current, onPreview])

  const set = (id, changes) => setState((s) => ({ ...s, [id]: { ...s[id], ...changes } }))

  const saveMappings = async (extra = {}) => {
    if (dirty || Object.keys(extra).length) await update.mutateAsync({ ...(dirty && { mappings: body }), ...extra })
  }

  const runPreview = async () => {
    setError('')
    try {
      await saveMappings()
      await preview.mutateAsync()
      setSample(0)
    } catch (failure) {
      setError(failure.message)
    }
  }

  const save = async (next) => {
    setError('')
    if (next && Object.keys(problems).length) return setShowErrors(true)
    try {
      await saveMappings(next ? { step: 5 } : {})
      if (next) {
        // The review step shows the final count, with people missing a value left out.
        await preview.mutateAsync().catch(() => null)
        onDone(5)
      } else toast.success('Draft saved')
    } catch (failure) {
      setError(failure.message)
    }
  }

  if (!template) {
    return (
      <div className="flex flex-col gap-4">
        <Alert tone="warning">Choose a template first.</Alert>
        <StepFooter onBack={onBack} />
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-5">
      {variables.length === 0 ? (
        <p className="text-[0.875rem] text-muted">This template has no blanks: everyone gets the same message.</p>
      ) : (
        <>
          <p className="text-[0.875rem] text-muted">
            Choose what goes in each blank. Values come from the lead (or the imported file) for each person. Someone without a value gets the fallback; with no fallback, they are left out, so nobody gets a message with a gap.
          </p>
          <ul className="flex flex-col gap-3">
            {variables.map((variable) => {
              const id = variableId(variable)
              const m = state[id]
              const fid = `var-${id.replace(/\W/g, '-')}`
              const err = showErrors ? problems[id] : undefined
              return (
                <li key={id} className="grid gap-3 rounded-control border border-line p-4 md:grid-cols-[10rem_1fr_1fr]">
                  <div className="flex flex-col gap-0.5">
                    <span className="text-[0.875rem] font-bold text-ink">{variableLabel(variable)}</span>
                    {variable.example && <span className="text-[0.78125rem] text-muted">Example: {variable.example}</span>}
                  </div>
                  <div className="flex flex-col gap-3">
                    <FormField id={fid} label="Value from" error={err}>
                      <Select id={fid} value={m.source} onChange={(e) => set(id, { source: e.target.value })} {...fieldA11y(fid, err)}>
                        <option value="">Choose…</option>
                        {meta.variableSources.map((source) => (
                          <option key={source.key} value={source.key} disabled={source.key === 'column' && columns.length === 0}>
                            {source.label}{source.key === 'column' && columns.length === 0 ? ' (keep a column when importing a file)' : ''}
                          </option>
                        ))}
                      </Select>
                    </FormField>
                    {m.source === 'static' && (
                      <FormField id={`${fid}-value`} label="Text">
                        <Input id={`${fid}-value`} maxLength={1000} value={m.value} onChange={(e) => set(id, { value: e.target.value })} />
                      </FormField>
                    )}
                    {m.source === 'column' && (
                      <FormField id={`${fid}-column`} label="Column">
                        <Select id={`${fid}-column`} value={m.column} onChange={(e) => set(id, { column: e.target.value })}>
                          <option value="">Choose a column</option>
                          {columns.map((column) => <option key={column} value={column}>{column}</option>)}
                        </Select>
                      </FormField>
                    )}
                  </div>
                  {m.source && m.source !== 'static' && (
                    <FormField id={`${fid}-fallback`} label="If empty, use" hint={ATTRIBUTE_SOURCES.has(m.source) || m.source === 'column' ? 'Leave empty to leave such people out.' : undefined}>
                      <Input id={`${fid}-fallback`} maxLength={1000} placeholder={variable.part === 'body' && m.source.includes('name') ? 'e.g. there' : ''} value={m.fallback} onChange={(e) => set(id, { fallback: e.target.value })} {...fieldA11y(`${fid}-fallback`, null, { hasHint: true })} />
                    </FormField>
                  )}
                </li>
              )
            })}
          </ul>
        </>
      )}

      <section className="flex flex-col gap-3 rounded-control bg-page p-4" aria-live="polite">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="text-[0.9375rem] font-bold text-ink">Preview for real recipients</h3>
          <Button variant="soft" size="sm" onClick={runPreview} loading={preview.isPending || update.isPending} disabled={Object.keys(problems).length > 0}>
            <RefreshIcon size={16} /> {samples.length ? 'Refresh' : 'Show previews'}
          </Button>
        </div>
        {Object.keys(problems).length > 0 ? (
          <p className="text-[0.8125rem] text-muted">Fill every blank to see the message as people will get it.</p>
        ) : dirty ? (
          <p className="text-[0.8125rem] text-muted">Changed: refresh to see the new previews.</p>
        ) : samples.length > 0 ? (
          <div className="flex flex-col gap-2">
            <div className="flex items-center gap-2">
              <Button variant="ghost" size="sm" aria-label="Previous person" disabled={sample === 0} onClick={() => setSample((n) => n - 1)}><ChevronLeftIcon size={16} /></Button>
              <span className="text-[0.8125rem] text-ink-2 tabular-nums">Person {sample + 1} of {samples.length} · {current?.phoneMasked}</span>
              <Button variant="ghost" size="sm" aria-label="Next person" disabled={sample >= samples.length - 1} onClick={() => setSample((n) => n + 1)}><ChevronRightIcon size={16} /></Button>
            </div>
            <p className="rounded-control bg-surface p-3 text-[0.84375rem] whitespace-pre-line text-ink lg:hidden">{current?.text}</p>
            <p className="hidden text-[0.78125rem] text-muted lg:block">Shown in the preview on the right.</p>
          </div>
        ) : preview.isSuccess ? (
          <p className="text-[0.8125rem] text-muted">Nobody in the audience to preview.</p>
        ) : null}
        {missing > 0 && (
          <Alert tone="warning">
            {formatCount(missing)} {missing === 1 ? 'person has' : 'people have'} no value for a blank and will be left out. Add a fallback to include them.
          </Alert>
        )}
        {invalid > 0 && (
          <Alert tone="warning">
            {formatCount(invalid)} {invalid === 1 ? 'person has' : 'people have'} a value WhatsApp doesn’t accept there (too long, for example) and will be left out.
          </Alert>
        )}
      </section>
      {error && <Alert>{error}</Alert>}
      <StepFooter onBack={onBack} onSave={() => save(false)} onNext={() => save(true)} busy={update.isPending} />
    </div>
  )
}
