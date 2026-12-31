import { ArrowDownIcon, ArrowUpIcon, TrashIcon } from '../../../components/icons'
import { Alert } from '../../../components/ui/Alert'
import { Button } from '../../../components/ui/Button'
import { Checkbox } from '../../../components/ui/Checkbox'
import { FormField } from '../../../components/ui/FormField'
import { Input } from '../../../components/ui/Input'
import { Select } from '../../../components/ui/Select'
import { Skeleton } from '../../../components/ui/Skeleton'
import { TemplatePreview } from './AutomationBits'
import { OP_LABELS, STEP_LABELS, titleCase } from './automationFormat'

// Some fields only make sense for some journeys, triggers (suggestions) or brands.
const sourceFits = (source, triggerInfo, brand) =>
  !triggerInfo ||
  ((!source.subjects || source.subjects.includes(triggerInfo.subject)) &&
    (!source.triggers || source.triggers.includes(triggerInfo.key)) &&
    (!source.brands || source.brands.includes(brand)))

function SendEditor({ step, onChange, templates, templatesLoading, triggerInfo, variableSources }) {
  const send = step.send ?? {}
  const template = templates.find((item) => item.id === send.templateId)
  const allowed = triggerInfo?.categories ?? []
  const subject = triggerInfo?.subject
  const set = (patch) => onChange({ ...step, send: { ...send, ...patch } })
  const setSlot = (slot, patch) => {
    const current = send.mapping?.[slot] ?? {}
    const next = { ...current, ...patch }
    if (!next.source) delete next.source
    if (!next.fallback) delete next.fallback
    const mapping = { ...(send.mapping ?? {}) }
    if (Object.keys(next).length) mapping[slot] = next
    else delete mapping[slot]
    set({ mapping })
  }
  if (templatesLoading) return <Skeleton className="h-40 rounded-control" />
  return (
    <div className="flex flex-col gap-4">
      <FormField
        id={`tpl-${step.id}`}
        label="Template"
        hint={`This trigger may send ${allowed.map((c) => c.toLowerCase()).join(' or ')} templates. Only templates Meta approved for the brand’s own account are listed.`}
      >
        <Select
          id={`tpl-${step.id}`}
          value={send.templateId ?? ''}
          onChange={(e) => {
            const chosen = templates.find((item) => item.id === e.target.value)
            set({
              templateId: chosen?.id ?? null,
              name: chosen?.name ?? null,
              language: chosen?.language ?? null,
              category: chosen?.category ?? null,
              mapping: {},
            })
          }}
        >
          <option value="">Choose a template</option>
          {templates.map((item) => (
            <option key={item.id} value={item.id} disabled={!allowed.includes(item.category) || !item.sendable}>
              {item.name} ({item.language}) · {item.category.toLowerCase()}
              {!allowed.includes(item.category) ? ' – not allowed here' : !item.sendable ? ' – can’t be sent' : ''}
            </option>
          ))}
        </Select>
      </FormField>
      {templates.length === 0 && <Alert tone="info">This brand has no approved templates yet (WhatsApp → Templates).</Alert>}
      {template && (
        <>
          {template.category === 'MARKETING' && (
            <Alert tone="info">Marketing: sent only to people with valid marketing consent, checked again just before each send.</Alert>
          )}
          {subject === 'shopping' && template.sendable && !template.slots.some((slot) => slot.kind === 'url') && (
            <Alert tone="info">This template has no link button with a blank, so the message can’t lead back to the person’s own cart or checkout.</Alert>
          )}
          {template.problems.length > 0 && <Alert tone="warning">{template.problems.join(' ')}</Alert>}
          <TemplatePreview template={template.preview} label="Template preview (Meta’s example values)" />
          {template.media && (
            <p className="text-[0.78125rem] text-muted">
              Header {template.media.toLowerCase()}: the file saved with the template is used.
            </p>
          )}
          {template.slots.length > 0 && (
            <section className="flex flex-col gap-3">
              <h4 className="text-[0.8125rem] font-bold text-ink">Values for the blanks</h4>
              {template.slots.map((slot) => {
                const own = send.mapping?.[slot.slot] ?? {}
                return (
                  <div key={slot.slot} className="grid gap-2 rounded-control border border-line-soft p-3 [overflow-wrap:anywhere] sm:grid-cols-2 *:min-w-0">
                    <FormField
                      id={`src-${step.id}-${slot.slot}`}
                      label={slot.label}
                      hint={slot.example ? `Example: ${slot.example}` : undefined}
                    >
                      <Select id={`src-${step.id}-${slot.slot}`} value={own.source ?? ''} onChange={(e) => setSlot(slot.slot, { source: e.target.value })}>
                        <option value="">{slot.mappedTo ? 'As saved with the template' : subject === 'shopping' && slot.kind === 'url' ? 'The link back to what they left' : 'Best guess from the label'}</option>
                        {variableSources.map((source) => (
                          <option key={source.key} value={source.key}>
                            {source.group}: {subject === 'order' && source.orderLabel ? source.orderLabel : source.label}
                          </option>
                        ))}
                      </Select>
                    </FormField>
                    <FormField id={`fb-${step.id}-${slot.slot}`} label="If it’s empty, use" hint="Without one, the message isn’t sent when the value is missing.">
                      <Input id={`fb-${step.id}-${slot.slot}`} maxLength={300} placeholder="e.g. there" value={own.fallback ?? ''} onChange={(e) => setSlot(slot.slot, { fallback: e.target.value })} />
                    </FormField>
                  </div>
                )
              })}
            </section>
          )}
        </>
      )}
    </div>
  )
}

function WaitEditor({ step, onChange, units }) {
  const wait = step.wait ?? { amount: 1, unit: 'days' }
  return (
    <div className="grid grid-cols-2 gap-3">
      <FormField id={`wait-${step.id}`} label="Wait for" hint="1 minute to 90 days">
        <Input id={`wait-${step.id}`} type="number" min={1} max={wait.unit === 'days' ? 90 : wait.unit === 'hours' ? 2160 : 129600} value={wait.amount} onChange={(e) => onChange({ ...step, wait: { ...wait, amount: Number(e.target.value) } })} />
      </FormField>
      <FormField id={`unit-${step.id}`} label="Unit">
        <Select id={`unit-${step.id}`} value={wait.unit} onChange={(e) => onChange({ ...step, wait: { ...wait, unit: e.target.value } })}>
          {units.map((unit) => <option key={unit} value={unit}>{titleCase(unit)}</option>)}
        </Select>
      </FormField>
      <p className="col-span-2 text-[0.78125rem] text-muted">
        After a wait the journey checks again that it still applies (an order cancelled, a lead that moved on) before sending.
      </p>
    </div>
  )
}

function ConditionEditor({ step, onChange, fields, ops }) {
  const condition = step.condition ?? {}
  const field = fields.find((item) => item.key === condition.field)
  const set = (patch) => onChange({ ...step, condition: { ...condition, ...patch } })
  return (
    <div className="flex flex-col gap-3">
      <FormField id={`field-${step.id}`} label="Check">
        <Select
          id={`field-${step.id}`}
          value={condition.field ?? ''}
          onChange={(e) => {
            const next = fields.find((item) => item.key === e.target.value)
            set({ field: next?.key ?? null, op: next ? ops[next.type][0] : null, value: next?.type === 'boolean' ? true : next?.type === 'enum' ? [] : null })
          }}
        >
          <option value="">Choose…</option>
          {fields.map((item) => <option key={item.key} value={item.key}>{item.label}</option>)}
        </Select>
      </FormField>
      {field && (
        <>
          {field.type !== 'boolean' && (
            <FormField id={`op-${step.id}`} label="How">
              <Select id={`op-${step.id}`} value={condition.op ?? ''} onChange={(e) => set({ op: e.target.value })}>
                {ops[field.type].map((op) => <option key={op} value={op}>{OP_LABELS[op]}</option>)}
              </Select>
            </FormField>
          )}
          {field.type === 'boolean' && (
            <FormField id={`val-${step.id}`} label="Is">
              <Select id={`val-${step.id}`} value={condition.value ? 'true' : 'false'} onChange={(e) => set({ op: 'is', value: e.target.value === 'true' })}>
                <option value="true">Yes</option>
                <option value="false">No</option>
              </Select>
            </FormField>
          )}
          {field.type === 'number' && (
            <FormField id={`val-${step.id}`} label="Value">
              <Input id={`val-${step.id}`} type="number" value={condition.value ?? ''} onChange={(e) => set({ value: e.target.value === '' ? null : Number(e.target.value) })} />
            </FormField>
          )}
          {field.type === 'text' && (
            <FormField id={`val-${step.id}`} label="Text">
              <Input id={`val-${step.id}`} maxLength={120} value={condition.value ?? ''} onChange={(e) => set({ value: e.target.value })} />
            </FormField>
          )}
          {field.type === 'enum' && (
            <fieldset className="flex flex-col gap-1.5">
              <legend className="mb-1 text-[0.8125rem] font-semibold text-ink">Values</legend>
              <div className="grid grid-cols-2 gap-1.5">
                {field.values.map((value) => {
                  const list = Array.isArray(condition.value) ? condition.value : []
                  return (
                    <label key={value} className="flex items-center gap-2 text-[0.8125rem] text-ink-2">
                      <Checkbox checked={list.includes(value)} onChange={(e) => set({ value: e.target.checked ? [...list, value] : list.filter((v) => v !== value) })} />
                      {titleCase(value)}
                    </label>
                  )
                })}
              </div>
            </fieldset>
          )}
          <p className="text-[0.78125rem] text-muted">Checked when the journey reaches this step, with the latest data.</p>
        </>
      )}
    </div>
  )
}

/** The form for the selected step, with move and delete. */
export function StepEditor({ step, problem, onChange, onDelete, onMove, canMove, meta, templates, templatesLoading, triggerInfo, brand }) {
  if (!step) {
    return (
      <p className="text-[0.84375rem] text-muted">
        Choose a step in the flow to change it, or press + to add one. A journey ends after its last step.
      </p>
    )
  }
  const subject = triggerInfo?.subject === 'message' ? 'lead' : triggerInfo?.subject
  const fields = (meta?.conditionFields ?? []).filter((field) => !subject || field.subjects.includes(subject))
  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-[0.9375rem] font-bold text-ink">{STEP_LABELS[step.type]}</h3>
        <div className="flex items-center gap-1">
          <Button variant="ghost" size="sm" aria-label="Move up" disabled={!canMove.up} onClick={() => onMove(-1)}><ArrowUpIcon size={16} /></Button>
          <Button variant="ghost" size="sm" aria-label="Move down" disabled={!canMove.down} onClick={() => onMove(1)}><ArrowDownIcon size={16} /></Button>
          <Button variant="ghost" size="sm" aria-label="Delete step" onClick={onDelete}><TrashIcon size={16} /></Button>
        </div>
      </div>
      {problem && <Alert tone="warning">{problem}</Alert>}
      {step.type === 'send' && (
        <SendEditor step={step} onChange={onChange} templates={templates} templatesLoading={templatesLoading} triggerInfo={triggerInfo} variableSources={(meta?.variableSources ?? []).filter((source) => sourceFits(source, triggerInfo, brand))} />
      )}
      {step.type === 'wait' && <WaitEditor step={step} onChange={onChange} units={meta?.waitUnits ?? ['minutes', 'hours', 'days']} />}
      {step.type === 'condition' && <ConditionEditor step={step} onChange={onChange} fields={fields} ops={meta?.conditionOps ?? {}} />}
      {step.type === 'end' && <p className="text-[0.84375rem] text-muted">The journey stops here. Steps after an If/else don’t run for this branch.</p>}
    </div>
  )
}
