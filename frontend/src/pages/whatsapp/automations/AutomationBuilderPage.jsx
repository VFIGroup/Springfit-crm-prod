import { useMemo, useState } from 'react'
import { useNavigate, useParams } from 'react-router'
import { useAutomation, useAutomationMeta, useAutomationTemplates, useCreateAutomation, useUpdateAutomation } from '../../../api/automations'
import { PageHeader } from '../../../components/PageHeader'
import { AlertIcon, ChevronLeftIcon } from '../../../components/icons'
import { useToast } from '../../../components/toast/useToast'
import { Alert } from '../../../components/ui/Alert'
import { Button } from '../../../components/ui/Button'
import { Card, CardHeader } from '../../../components/ui/Card'
import { Checkbox } from '../../../components/ui/Checkbox'
import { EmptyState } from '../../../components/ui/EmptyState'
import { FormField } from '../../../components/ui/FormField'
import { Input } from '../../../components/ui/Input'
import { Pill } from '../../../components/ui/Pill'
import { Select } from '../../../components/ui/Select'
import { Skeleton } from '../../../components/ui/Skeleton'
import { Switch } from '../../../components/ui/Switch'
import { Textarea } from '../../../components/ui/Textarea'
import { cn } from '../../../lib/cn'
import { focusRing } from '../../../lib/styles'
import { AutomationModeBanner, FlowView } from './AutomationBits'
import { AVAILABILITY_INFO, findStep, flatSteps, newStep, titleCase, updateList, updateStep } from './automationFormat'
import { StepEditor } from './StepEditor'

/** Where a step sits: the path of its list and its index in it. */
function locate(steps, id, path = []) {
  for (let index = 0; index < steps.length; index += 1) {
    const step = steps[index]
    if (step.id === id) return { path, index, length: steps.length }
    if (step.type === 'condition') {
      for (const branch of ['yes', 'no']) {
        const found = locate(step[branch] ?? [], id, [...path, step.id, branch])
        if (found) return found
      }
    }
  }
  return null
}

/** What the server would say on submit, checked here so the flow can point at it. */
function stepProblems(steps, triggerInfo, templates) {
  const out = {}
  for (const step of flatSteps(steps)) {
    if (step.type === 'send') {
      const template = templates.find((item) => item.id === step.send?.templateId)
      if (!step.send?.templateId) out[step.id] = 'Choose a template.'
      else if (templates.length && !template) out[step.id] = 'That template is no longer approved.'
      else if (template && triggerInfo && !triggerInfo.categories.includes(template.category))
        out[step.id] = `${titleCase(template.category.toLowerCase())} templates aren’t allowed for this trigger.`
    }
    if (step.type === 'condition') {
      const value = step.condition?.value
      if (!step.condition?.field) out[step.id] = 'Choose what to check.'
      else if (Array.isArray(value) && value.length === 0) out[step.id] = 'Choose at least one value.'
      else if (value === null || value === '') out[step.id] = 'Enter a value.'
    }
  }
  return out
}

const SHOPPING_DELAY = {
  abandoned_checkout: 'Minutes after they stop at the checkout',
  cart_reminder: 'Minutes after the last change to the cart',
  browse_reminder: 'Minutes after they looked at a product',
}

function TriggerConfig({ info, config, onChange }) {
  if (!info) return null
  const spec = info.config ?? {}
  const number = (name, label, hint) => (
    <FormField id={`cfg-${name}`} label={label} hint={hint}>
      <Input id={`cfg-${name}`} type="number" min={spec[name].min} max={spec[name].max} value={config[name] ?? spec[name].default} onChange={(e) => onChange({ ...config, [name]: Number(e.target.value) })} />
    </FormField>
  )
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {spec.delayDays && number('delayDays', info.key === 'post_purchase_feedback' ? 'Days after the order ships' : 'Days after a paid order', `${spec.delayDays.min}–${spec.delayDays.max} days${spec.delayDays.min === 0 ? '; 0 sends at once' : ''}`)}
      {spec.delayMinutes && number('delayMinutes', SHOPPING_DELAY[info.key] ?? 'Minutes to wait', `${spec.delayMinutes.min}–${spec.delayMinutes.max} minutes; more messages can follow with Wait steps`)}
      {spec.minutesBefore && number('minutesBefore', 'Minutes before the follow-up time', '0 sends at the follow-up time')}
      {spec.inactiveDays &&
        number(
          'inactiveDays',
          info.key === 'win_back' ? 'Days since their last paid order' : 'Days without any activity',
          `${spec.inactiveDays.min}–${spec.inactiveDays.max} days; ${info.key === 'win_back' ? 'a new order starts the count again' : 'closed leads are left alone'}`,
        )}
      {spec.toStatuses && (
        <fieldset className="col-span-full flex flex-col gap-1.5">
          <legend className="mb-1 text-[0.8125rem] font-semibold text-ink">When the lead becomes (none = any change)</legend>
          <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
            {spec.toStatuses.values.map((value) => {
              const list = config.toStatuses ?? []
              return (
                <label key={value} className="flex items-center gap-2 text-[0.8125rem] text-ink-2">
                  <Checkbox checked={list.includes(value)} onChange={(e) => onChange({ ...config, toStatuses: e.target.checked ? [...list, value] : list.filter((v) => v !== value) })} />
                  {titleCase(value)}
                </label>
              )
            })}
          </div>
        </fieldset>
      )}
      {spec.keywords && (
        <>
          <FormField id="cfg-keywords" label="Keywords (comma separated)" hint="Up to 20. Stop requests never start a journey.">
            <Input
              id="cfg-keywords"
              placeholder="e.g. price, offer, demo"
              value={(config.keywords ?? []).join(', ')}
              onChange={(e) => onChange({ ...config, keywords: e.target.value.split(',').map((word) => word.trimStart()).filter((word, i, all) => word || i === all.length - 1) })}
            />
          </FormField>
          <FormField id="cfg-match" label="Match">
            <Select id="cfg-match" value={config.match ?? 'exact'} onChange={(e) => onChange({ ...config, match: e.target.value })}>
              <option value="exact">The whole message is the keyword</option>
              <option value="contains">The message contains the keyword</option>
            </Select>
          </FormField>
        </>
      )}
    </div>
  )
}

function TriggerPicker({ meta, value, onChange, locked }) {
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      {meta.triggerGroups.map((group) => (
        <fieldset key={group.key} className="flex flex-col gap-2" disabled={locked}>
          <legend className="mb-1 text-[0.8125rem] font-bold text-ink">{group.label}</legend>
          {meta.triggers
            .filter((trigger) => trigger.group === group.key)
            .map((trigger) => {
              const selected = value === trigger.key
              const available = trigger.availability === 'available'
              return (
                <label
                  key={trigger.key}
                  className={cn(
                    'flex cursor-pointer items-start gap-3 rounded-control border px-3.5 py-2.5',
                    selected ? 'border-accent bg-accent-tint' : 'border-line hover:border-accent',
                    !available && !selected && 'opacity-75',
                    focusRing,
                  )}
                >
                  <input type="radio" name="trigger" value={trigger.key} checked={selected} onChange={() => onChange(trigger)} className="mt-1 accent-[var(--color-accent)]" />
                  <span className="flex min-w-0 flex-col gap-0.5">
                    <span className="flex flex-wrap items-center gap-2">
                      <span className="text-[0.84375rem] font-semibold text-ink">{trigger.label}</span>
                      {!available && <Pill tone={AVAILABILITY_INFO[trigger.availability].tone} size="sm">{AVAILABILITY_INFO[trigger.availability].label}</Pill>}
                    </span>
                    <span className="text-[0.78125rem] text-ink-2">{trigger.description}</span>
                    {selected && trigger.needs && <span className="text-[0.75rem] text-muted">{trigger.needs}</span>}
                    {selected && trigger.note && <span className="text-[0.75rem] text-muted">{trigger.note}</span>}
                  </span>
                </label>
              )
            })}
        </fieldset>
      ))}
    </div>
  )
}

function BuilderForm({ meta, automation }) {
  const navigate = useNavigate()
  const toast = useToast()
  const create = useCreateAutomation()
  const update = useUpdateAutomation(automation?.id)
  const mutation = automation ? update : create
  const brands = meta.brands
  const [form, setForm] = useState(() => ({
    name: automation?.name ?? '',
    description: automation?.description ?? '',
    brand: automation?.brand ?? (brands.find((brand) => brand.independent) ?? brands[0])?.key ?? '',
    trigger: automation ? { type: automation.trigger.type, config: automation.trigger.config } : { type: '', config: {} },
    steps: automation?.steps ?? [],
    quietHours: automation?.quietHours ?? { enabled: false, start: '21:00', end: '09:00' },
    cooldownHours: automation?.frequency?.cooldownHours ?? 24,
  }))
  const [selectedId, setSelectedId] = useState(null)
  const templates = useAutomationTemplates(form.brand)
  const templateList = useMemo(() => templates.data ?? [], [templates.data])
  const triggerInfo = meta.triggers.find((trigger) => trigger.key === form.trigger.type) ?? null
  const problems = useMemo(() => stepProblems(form.steps, triggerInfo, templateList), [form.steps, triggerInfo, templateList])
  const selected = selectedId ? findStep(form.steps, selectedId) : null
  const where = selectedId ? locate(form.steps, selectedId) : null
  const set = (patch) => setForm((current) => ({ ...current, ...patch }))
  const setSteps = (fn) => setForm((current) => ({ ...current, steps: fn(current.steps) }))
  const changingWhileOn = automation && ['active'].includes(automation.status)

  const addStep = (path, index, type) => {
    const step = newStep(type)
    setSteps((steps) => updateList(steps, path, (list) => [...list.slice(0, index), step, ...list.slice(index)]))
    setSelectedId(step.id)
  }
  const moveStep = (offset) => {
    if (!where) return
    setSteps((steps) =>
      updateList(steps, where.path, (list) => {
        const next = [...list]
        const [item] = next.splice(where.index, 1)
        next.splice(where.index + offset, 0, item)
        return next
      }),
    )
  }

  const save = async (event) => {
    event.preventDefault()
    if (!form.trigger.type) {
      toast.error('Choose what starts the automation')
      return
    }
    const body = {
      name: form.name.trim(),
      description: form.description.trim(),
      trigger: form.trigger,
      steps: form.steps,
      quietHours: form.quietHours,
      frequency: { cooldownHours: Number(form.cooldownHours) },
      ...(!automation && { brand: form.brand }),
    }
    try {
      const saved = await mutation.mutateAsync(body)
      toast.success(automation ? 'Automation saved' : 'Automation created (switched off)')
      navigate(`/whatsapp/automations/${saved.id}`)
    } catch {
      // shown below
    }
  }

  return (
    <form onSubmit={save} className="flex flex-col gap-5">
      <PageHeader
        title={automation ? `Edit ${automation.name}` : 'Create automation'}
        eyebrow="Saved as a draft. It needs approval, then someone switches it on."
        actions={
          <>
            <Button variant="ghost" onClick={() => navigate(automation ? `/whatsapp/automations/${automation.id}` : '/whatsapp/automations')}>
              <ChevronLeftIcon size={18} /> Back
            </Button>
            <Button type="submit" loading={mutation.isPending} disabled={changingWhileOn}>Save draft</Button>
          </>
        }
      />
      <AutomationModeBanner serverMode={meta.serverMode} />
      {changingWhileOn && <Alert tone="warning">This automation is on. Pause it before changing it.</Alert>}
      {automation && ['approved', 'pending_approval', 'paused'].includes(automation.status) && (
        <Alert tone="info">
          Changing what it sends or when puts it back to draft: it needs approval again
          {automation.status === 'paused' ? ', and journeys waiting in it are ended' : ''}. Renaming alone doesn’t.
        </Alert>
      )}
      {mutation.isError && <Alert>{mutation.error.message}</Alert>}

      <Card className="gap-4">
        <CardHeader title="Basics" />
        <div className="grid gap-3 md:grid-cols-[1fr_14rem]">
          <FormField id="a-name" label="Name">
            <Input id="a-name" required minLength={3} maxLength={120} placeholder="e.g. Durfi order confirmation" value={form.name} onChange={(e) => set({ name: e.target.value })} data-autofocus />
          </FormField>
          <FormField id="a-brand" label="Brand" hint={automation ? 'Can’t be changed after creating.' : 'Sends from this brand’s own number.'}>
            <Select
              id="a-brand"
              value={form.brand}
              disabled={Boolean(automation)}
              onChange={(e) => set({ brand: e.target.value, steps: updateStepTemplates(form.steps) })}
            >
              {brands.map((brand) => (
                <option key={brand.key} value={brand.key}>{brand.label}{brand.independent ? '' : ' (dry run only)'}</option>
              ))}
            </Select>
          </FormField>
        </div>
        <FormField id="a-desc" label="Description (optional)">
          <Textarea id="a-desc" rows={2} maxLength={1000} value={form.description} onChange={(e) => set({ description: e.target.value })} />
        </FormField>
      </Card>

      <Card className="gap-4">
        <CardHeader title="When it starts" subtitle="Only things that happen after it is switched on start a journey. Past orders and leads are never enrolled." />
        <TriggerPicker
          meta={meta}
          value={form.trigger.type}
          onChange={(trigger) => {
            const config = Object.fromEntries(Object.entries(trigger.config ?? {}).filter(([, spec]) => spec.default !== undefined).map(([key, spec]) => [key, spec.default]))
            set({ trigger: { type: trigger.key, config }, quietHours: { ...form.quietHours, enabled: trigger.quietHoursDefault } })
          }}
        />
        {triggerInfo && triggerInfo.availability !== 'available' && (
          <Alert tone="warning">This trigger isn’t available yet, so this automation can be saved as a draft but never sent for approval or switched on.</Alert>
        )}
        <TriggerConfig info={triggerInfo} config={form.trigger.config} onChange={(config) => set({ trigger: { ...form.trigger, config } })} />
      </Card>

      <Card className="gap-4">
        <CardHeader title="Steps" subtitle="Messages, waits and If/else checks, top to bottom. Press a step to change it." />
        <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,26rem)]">
          <FlowView
            trigger={form.trigger}
            triggerInfo={triggerInfo}
            steps={form.steps}
            editable
            selectedId={selectedId}
            onSelect={setSelectedId}
            onAdd={addStep}
            problems={problems}
            context={{ templates: templateList, fields: meta.conditionFields }}
            className="rounded-section bg-page p-4"
          />
          <aside aria-label="Selected step" className="lg:sticky lg:top-4 lg:self-start">
            <div className="rounded-section border border-line p-4">
              <StepEditor
                step={selected}
                problem={selected ? problems[selected.id] : null}
                meta={meta}
                templates={templateList}
                templatesLoading={templates.isLoading}
                triggerInfo={triggerInfo}
                brand={form.brand}
                canMove={{ up: where ? where.index > 0 : false, down: where ? where.index < where.length - 1 : false }}
                onMove={moveStep}
                onChange={(next) => setSteps((steps) => updateStep(steps, next.id, () => next))}
                onDelete={() => {
                  setSteps((steps) => updateStep(steps, selectedId, () => null))
                  setSelectedId(null)
                }}
              />
            </div>
          </aside>
        </div>
      </Card>

      <Card className="gap-4">
        <CardHeader title="Sending rules" subtitle="Consent, the do-not-contact list and the daily and weekly limits in Settings always apply too." />
        <div className="grid gap-4 md:grid-cols-2">
          <div className="flex flex-col gap-3 rounded-control border border-line p-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-[0.875rem] font-bold">Quiet hours (India time)</h3>
                <p className="text-[0.78125rem] text-muted">Messages due in these hours wait until they end. Order updates usually don’t need them.</p>
              </div>
              <Switch checked={form.quietHours.enabled} onChange={(enabled) => set({ quietHours: { ...form.quietHours, enabled } })} label="Quiet hours" />
            </div>
            {form.quietHours.enabled && (
              <div className="grid grid-cols-2 gap-3">
                <FormField id="q-start" label="From">
                  <Input id="q-start" type="time" required value={form.quietHours.start} onChange={(e) => set({ quietHours: { ...form.quietHours, start: e.target.value } })} />
                </FormField>
                <FormField id="q-end" label="Until">
                  <Input id="q-end" type="time" required value={form.quietHours.end} onChange={(e) => set({ quietHours: { ...form.quietHours, end: e.target.value } })} />
                </FormField>
              </div>
            )}
          </div>
          <div className="flex flex-col gap-3 rounded-control border border-line p-4">
            <h3 className="text-[0.875rem] font-bold">Don’t repeat within</h3>
            <FormField id="cooldown" label="Hours" hint="One person gets at most one message from this automation in this time (0 = no limit).">
              <Input id="cooldown" type="number" min={0} max={2160} value={form.cooldownHours} onChange={(e) => set({ cooldownHours: e.target.value })} />
            </FormField>
          </div>
        </div>
      </Card>
    </form>
  )
}

/** Templates belong to a brand: switching brand clears the chosen templates. */
function updateStepTemplates(steps) {
  return steps.map((step) => {
    if (step.type === 'send') return { ...step, send: { templateId: null, mapping: {} } }
    if (step.type === 'condition') return { ...step, yes: updateStepTemplates(step.yes ?? []), no: updateStepTemplates(step.no ?? []) }
    return step
  })
}

/** WhatsApp → Automations → Create / Edit. */
export function AutomationBuilderPage() {
  const { id } = useParams()
  const meta = useAutomationMeta()
  const automation = useAutomation(id, { enabled: Boolean(id) })
  if (meta.isError || automation.isError) {
    const error = meta.error ?? automation.error
    return <EmptyState icon={AlertIcon} tone="rose" title="Can’t open the builder" description={error.message} />
  }
  if (!meta.data || (id && !automation.data)) return <Skeleton className="h-[32rem] rounded-section" />
  if (meta.data.brands.length === 0) {
    return <EmptyState icon={AlertIcon} title="No brands to automate" description="You don’t work with any brand’s WhatsApp." />
  }
  return <BuilderForm key={id ?? 'new'} meta={meta.data} automation={id ? automation.data : null} />
}
