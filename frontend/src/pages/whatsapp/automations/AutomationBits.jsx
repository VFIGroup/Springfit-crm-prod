import { useState } from 'react'
import { BoltIcon, ClockIcon, CloseIcon, FlagIcon, PlusIcon, SendIcon, ShuffleIcon } from '../../../components/icons'
import { Alert } from '../../../components/ui/Alert'
import { Pill } from '../../../components/ui/Pill'
import { cn } from '../../../lib/cn'
import { focusRing } from '../../../lib/styles'
import { describeStep, describeTrigger, STATUS_INFO, STEP_LABELS } from './automationFormat'

export { KpiTile, TemplatePreview } from '../campaigns/CampaignBits'

export function AutomationStatusPill({ status, mode, size = 'md' }) {
  const info = STATUS_INFO[status] ?? { label: status, tone: 'neutral' }
  return (
    <Pill tone={info.tone} size={size}>
      {status === 'active' && <span aria-hidden className="mr-1.5 size-1.5 animate-pulse rounded-full bg-current" />}
      {info.label}
      {status === 'active' && mode === 'dry_run' && ' · dry run'}
    </Pill>
  )
}

/** What this server does with automations: off (build and approve only) or dry run (sends nothing). */
export function AutomationModeBanner({ serverMode, className }) {
  if (!serverMode || serverMode === 'live') return null
  return (
    <Alert tone={serverMode === 'off' ? 'info' : 'warning'} className={className}>
      {serverMode === 'off'
        ? 'Automations are switched off on this server. They can be built, checked and approved, but no journey starts and nothing is sent.'
        : 'Dry-run server: journeys start and run through every step, but nothing is sent to WhatsApp and nothing is charged.'}
    </Alert>
  )
}

const STEP_ICONS = { send: SendIcon, wait: ClockIcon, condition: ShuffleIcon, end: FlagIcon }
const STEP_TONES = {
  send: 'bg-mint text-mint-ink',
  wait: 'bg-sky text-sky-ink',
  condition: 'bg-lavender text-lavender-ink',
  end: 'bg-page text-muted',
}
const ADDABLE = ['send', 'wait', 'condition', 'end']

function Connector() {
  return <span aria-hidden className="mx-auto block h-5 w-px bg-line" />
}

function AddStep({ onAdd, label }) {
  const [open, setOpen] = useState(false)
  if (!open) {
    return (
      <div className="flex flex-col items-center">
        <Connector />
        <button
          type="button"
          onClick={() => setOpen(true)}
          aria-label={label}
          title={label}
          className={cn(
            'flex size-7 items-center justify-center rounded-full border border-dashed border-line bg-surface text-muted hover:border-accent hover:text-accent-ink',
            focusRing,
          )}
        >
          <PlusIcon size={14} />
        </button>
      </div>
    )
  }
  return (
    <div className="flex flex-col items-center">
      <Connector />
      <div role="group" aria-label={label} className="flex flex-wrap items-center justify-center gap-1.5 rounded-control border border-line bg-surface p-1.5 shadow-xs">
        {ADDABLE.map((type) => {
          const Icon = STEP_ICONS[type]
          return (
            <button
              key={type}
              type="button"
              onClick={() => {
                onAdd(type)
                setOpen(false)
              }}
              className={cn('flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-[0.78125rem] font-semibold text-ink-2 hover:bg-page', focusRing)}
            >
              <Icon size={14} /> {STEP_LABELS[type]}
            </button>
          )
        })}
        <button type="button" onClick={() => setOpen(false)} aria-label="Close" className={cn('rounded-md p-1.5 text-muted hover:bg-page', focusRing)}>
          <CloseIcon size={14} />
        </button>
      </div>
    </div>
  )
}

function StepNode({ step, selected, problem, onSelect, context }) {
  const Icon = STEP_ICONS[step.type]
  const Tag = onSelect ? 'button' : 'div'
  return (
    <Tag
      {...(onSelect && { type: 'button', onClick: () => onSelect(step.id), 'aria-pressed': selected })}
      className={cn(
        'mx-auto flex w-full max-w-[19rem] items-start gap-2.5 rounded-control border bg-surface px-3 py-2.5 text-left',
        selected ? 'border-accent ring-2 ring-accent/30' : problem ? 'border-rose-ink/50' : 'border-line',
        onSelect && 'hover:border-accent',
        onSelect && focusRing,
      )}
    >
      <span className={cn('mt-0.5 flex size-7 flex-none items-center justify-center rounded-lg', STEP_TONES[step.type])}>
        <Icon size={15} />
      </span>
      <span className="flex min-w-0 flex-col">
        <span className="text-[0.71875rem] font-bold tracking-[0.06em] text-muted uppercase">{STEP_LABELS[step.type]}</span>
        <span className="text-[0.8125rem] leading-snug break-words text-ink">{describeStep(step, context)}</span>
        {problem && <span className="mt-0.5 text-[0.75rem] text-rose-ink">{problem}</span>}
      </span>
    </Tag>
  )
}

function FlowList({ steps, path, editable, selectedId, onSelect, onAdd, problems, context }) {
  const ended = steps.at(-1)?.type === 'end'
  return (
    <div className="flex min-w-0 flex-col">
      {steps.map((step, index) => (
        <div key={step.id} className="flex flex-col">
          {editable ? (
            <AddStep label={`Add a step before step ${index + 1}`} onAdd={(type) => onAdd(path, index, type)} />
          ) : (
            <Connector />
          )}
          <StepNode
            step={step}
            selected={selectedId === step.id}
            problem={problems?.[step.id]}
            onSelect={onSelect}
            context={context}
          />
          {step.type === 'condition' && (
            <div className="mt-0 grid grid-cols-2 gap-3 border-t border-dashed border-line pt-1 sm:gap-5">
              {['yes', 'no'].map((branch) => (
                <div key={branch} className="flex min-w-0 flex-col">
                  <span className={cn('mx-auto mt-1 rounded-full px-2 py-0.5 text-[0.6875rem] font-bold uppercase', branch === 'yes' ? 'bg-mint text-mint-ink' : 'bg-rose text-rose-ink')}>
                    {branch === 'yes' ? 'Yes' : 'No'}
                  </span>
                  <FlowList
                    steps={step[branch] ?? []}
                    path={[...path, step.id, branch]}
                    editable={editable}
                    selectedId={selectedId}
                    onSelect={onSelect}
                    onAdd={onAdd}
                    problems={problems}
                    context={context}
                  />
                  {!editable && (step[branch] ?? []).length === 0 && (
                    <p className="mt-2 text-center text-[0.75rem] text-muted">Carries on below</p>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      ))}
      {editable && !ended && (
        <AddStep label={path.length ? `Add a step to the ${path.at(-1) === 'yes' ? 'Yes' : 'No'} branch` : 'Add a step'} onAdd={(type) => onAdd(path, steps.length, type)} />
      )}
    </div>
  )
}

/**
 * The journey drawn top to bottom: the trigger, then each step; an If/else splits into Yes and No
 * side by side, and a branch that runs out carries on with the steps under the If/else.
 */
export function FlowView({ trigger, triggerInfo, steps, editable = false, selectedId, onSelect, onAdd, problems, context, className }) {
  return (
    <div className={cn('overflow-x-auto scrollbar-thin', className)}>
      <div className="mx-auto flex min-w-[18rem] flex-col pb-2">
        <div className="mx-auto flex w-full max-w-[19rem] items-start gap-2.5 rounded-control border border-accent/40 bg-accent-tint px-3 py-2.5">
          <span className="mt-0.5 flex size-7 flex-none items-center justify-center rounded-lg bg-surface text-accent-ink">
            <BoltIcon size={15} />
          </span>
          <span className="flex min-w-0 flex-col">
            <span className="text-[0.71875rem] font-bold tracking-[0.06em] text-accent-ink uppercase">When</span>
            <span className="text-[0.8125rem] font-semibold text-ink">{triggerInfo?.label ?? 'Choose a trigger'}</span>
            {triggerInfo && <span className="text-[0.75rem] text-ink-2">{describeTrigger(trigger, triggerInfo)}</span>}
          </span>
        </div>
        <FlowList
          steps={steps ?? []}
          path={[]}
          editable={editable}
          selectedId={selectedId}
          onSelect={onSelect}
          onAdd={onAdd}
          problems={problems}
          context={context}
        />
        {!editable && (steps ?? []).length === 0 && <p className="mt-3 text-center text-[0.8125rem] text-muted">No steps yet.</p>}
      </div>
    </div>
  )
}

/** Readiness checks as a list of ticks and crosses. */
export function ChecksList({ checks }) {
  return (
    <ul className="flex flex-col gap-1.5">
      {checks.map((check) => {
        const soft = !check.ok && ['brand_switch', 'trigger_switch', 'deliveries_seen'].includes(check.key)
        return (
          <li key={check.key} className="flex items-start gap-2 text-[0.8125rem]">
            <span
              aria-hidden
              className={cn(
                'mt-0.5 flex size-4 flex-none items-center justify-center rounded-full text-[0.625rem] font-bold',
                check.ok ? 'bg-mint text-mint-ink' : soft ? 'bg-sun text-sun-ink' : 'bg-rose text-rose-ink',
              )}
            >
              {check.ok ? '✓' : soft ? '!' : '×'}
            </span>
            <span className={check.ok ? 'text-ink-2' : 'text-ink'}>
              <span className="sr-only">{check.ok ? 'Done: ' : soft ? 'Note: ' : 'Missing: '}</span>
              {check.message}
            </span>
          </li>
        )
      })}
    </ul>
  )
}
