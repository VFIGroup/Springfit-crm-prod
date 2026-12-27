import { useState } from 'react'
import { useAutomationSamples, usePreviewAutomation } from '../../../api/automations'
import { Alert } from '../../../components/ui/Alert'
import { Button } from '../../../components/ui/Button'
import { FormField } from '../../../components/ui/FormField'
import { Pill } from '../../../components/ui/Pill'
import { Select } from '../../../components/ui/Select'
import { Skeleton } from '../../../components/ui/Skeleton'
import { TemplatePreview } from './AutomationBits'
import { formatInr, STEP_LABELS, titleCase } from './automationFormat'

const KINDS = {
  order: { one: 'order', many: 'orders', pick: 'Preview with order' },
  lead: { one: 'lead', many: 'leads', pick: 'Preview with lead' },
  shopping: { one: 'shopper', many: 'shoppers with a cart, checkout or product view', pick: 'Preview with shopper' },
}

/**
 * What the journey would do for one real lead, order or shopper right now: which way each If/else goes, each
 * message filled in, and what would stop it. Sends and saves nothing.
 */
export function PreviewPanel({ automation }) {
  const samples = useAutomationSamples(automation.id)
  const preview = usePreviewAutomation(automation.id)
  const [subjectId, setSubjectId] = useState('')
  if (samples.isError) return <Alert>{samples.error.message}</Alert>
  if (!samples.data) return <Skeleton className="h-40 rounded-control" />
  const { kind, items, note } = samples.data
  const result = preview.data
  const words = KINDS[kind] ?? KINDS.lead
  return (
    <div className="flex flex-col gap-4">
      <Alert tone="info">Preview sends nothing and changes nothing. Activity logs record who previewed which {words.one}.</Alert>
      {note && <Alert tone="warning">{note}</Alert>}
      {items.length === 0 ? (
        !note && <p className="text-[0.84375rem] text-muted">No recent {words.many} of {automation.brandLabel} to preview with.</p>
      ) : (
        <div className="flex flex-wrap items-end gap-2">
          <FormField id="preview-subject" label={words.pick}>
            <Select id="preview-subject" value={subjectId} onChange={(e) => setSubjectId(e.target.value)} wrapperClassName="w-80 max-w-full">
              <option value="">Choose…</option>
              {items.map((item) => <option key={item.id} value={item.id}>{item.title} · {item.detail}</option>)}
            </Select>
          </FormField>
          <Button disabled={!subjectId} loading={preview.isPending} onClick={() => preview.mutate({ kind, subjectId })}>Preview</Button>
        </div>
      )}
      {preview.isError && <Alert>{preview.error.message}</Alert>}
      {result && (
        <section aria-label="Preview result" className="flex flex-col gap-3">
          <h3 className="text-[0.875rem] font-bold text-ink">
            {result.subject.title}{result.subject.phoneMasked ? ` · ${result.subject.phoneMasked}` : ''}
          </h3>
          {result.path.length === 0 && <p className="text-[0.8125rem] text-muted">The journey has no steps.</p>}
          <ol className="flex flex-col gap-3">
            {result.path.map((entry, index) => (
              <li key={`${entry.stepId}-${index}`} className="flex flex-col gap-2 rounded-control border border-line px-3.5 py-3">
                <span className="flex flex-wrap items-center gap-2 text-[0.8125rem]">
                  <span className="font-semibold text-ink">{index + 1}. {STEP_LABELS[entry.type]}</span>
                  {entry.type === 'wait' && <span className="text-ink-2">{entry.detail}</span>}
                  {entry.type === 'condition' && (
                    <>
                      <Pill tone={entry.outcome === 'yes' ? 'mint' : 'neutral'} size="sm">{entry.outcome === 'yes' ? 'Yes' : 'No'}</Pill>
                      <span className="text-ink-2">value now: {Array.isArray(entry.value) ? entry.value.join(', ') : String(entry.value ?? 'empty')}</span>
                    </>
                  )}
                  {entry.type === 'send' && entry.template && <span className="text-ink-2">{entry.template.name} · {titleCase(String(entry.template.category ?? '').toLowerCase())}</span>}
                  {entry.type === 'send' && entry.estimate !== null && entry.estimate !== undefined && <span className="text-muted">est. {formatInr(entry.estimate)}</span>}
                </span>
                {entry.type === 'send' && entry.skip && <Alert tone="warning">Wouldn’t send: {entry.skip.label}</Alert>}
                {entry.type === 'send' && entry.notes?.map((text) => <Alert key={text} tone="info">{text}</Alert>)}
                {entry.type === 'send' && entry.preview && <TemplatePreview template={entry.preview} label="Message as it would be sent" />}
              </li>
            ))}
          </ol>
        </section>
      )}
    </div>
  )
}
