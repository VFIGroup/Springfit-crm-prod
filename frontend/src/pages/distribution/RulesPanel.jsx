import { useState } from 'react'
import { useUpdateDistributionSettings } from '../../api/distribution'
import { ClockIcon, InboxIcon, UsersIcon } from '../../components/icons'
import { useToast } from '../../components/toast/useToast'
import { Alert } from '../../components/ui/Alert'
import { Button } from '../../components/ui/Button'
import { Card } from '../../components/ui/Card'
import { Input } from '../../components/ui/Input'
import { Switch } from '../../components/ui/Switch'
import { cn } from '../../lib/cn'
import { focusRing } from '../../lib/styles'
import { DAY_LABELS, formatDay, istDateValue, istMidnight } from './distributionFormat'

const NOBODY_OPTIONS = [
  {
    key: 'central_queue',
    label: 'Keep in the central queue',
    hint: 'Admins see it under Unassigned and can assign it by hand.',
  },
  {
    key: 'team_queue',
    label: 'Put in the team’s queue',
    hint: 'The team’s lead sees it and can hand it out. It is still retried automatically.',
  },
]

function Section({ icon: Icon, title, description, children }) {
  return (
    <div className="grid gap-4 border-b border-line-soft py-5 first:pt-0 last:border-b-0 last:pb-0 md:grid-cols-[minmax(0,16rem)_1fr] md:gap-8">
      <div className="flex gap-3">
        <span className="flex size-9 flex-none items-center justify-center rounded-xl bg-lavender text-lavender-ink">
          <Icon size={18} />
        </span>
        <div className="flex flex-col gap-1">
          <h3 className="text-[0.9375rem] font-bold">{title}</h3>
          <p className="text-[0.8125rem] leading-relaxed text-muted">{description}</p>
        </div>
      </div>
      <div className="flex min-w-0 flex-col gap-3">{children}</div>
    </div>
  )
}

const fromSettings = (settings) => ({
  officeHours: { ...settings.officeHours },
  capOn: settings.maxOpenPerPerson !== null,
  cap: settings.maxOpenPerPerson ?? 40,
  whenNobodyAvailable: settings.whenNobodyAvailable,
  startDate: settings.startFrom ? istDateValue(new Date(settings.startFrom)) : '',
})

/** Office hours, the open-lead limit, what happens when nobody is free, and the start date. */
export function RulesPanel({ settings }) {
  const [form, setForm] = useState(() => fromSettings(settings))
  const [saved, setSaved] = useState(() => fromSettings(settings))
  const update = useUpdateDistributionSettings()
  const toast = useToast()
  const [error, setError] = useState('')

  const dirty = JSON.stringify(form) !== JSON.stringify(saved)
  const hours = form.officeHours
  const setHours = (changes) => setForm((current) => ({ ...current, officeHours: { ...current.officeHours, ...changes } }))
  const toggleDay = (day) =>
    setHours({ days: hours.days.includes(day) ? hours.days.filter((item) => item !== day) : [...hours.days, day].sort() })

  async function save() {
    setError('')
    if (hours.enabled && hours.days.length === 0) return setError('Pick at least one working day.')
    if (hours.enabled && hours.start === hours.end) return setError('Start and end time must be different.')
    if (form.capOn && (!Number.isInteger(Number(form.cap)) || Number(form.cap) < 1)) {
      return setError('The open-lead limit must be a whole number, 1 or more.')
    }
    if (settings.enabled && !form.startDate) return setError('Distribution is on, so it needs a start date.')
    try {
      const next = await update.mutateAsync({
        officeHours: { enabled: hours.enabled, days: hours.days, start: hours.start, end: hours.end },
        maxOpenPerPerson: form.capOn ? Number(form.cap) : null,
        whenNobodyAvailable: form.whenNobodyAvailable,
        ...(form.startDate && { startFrom: istMidnight(form.startDate) }),
      })
      const fresh = fromSettings(next)
      setForm(fresh)
      setSaved(fresh)
      toast.success('Rules saved', 'Distribution uses them from the next lead.')
    } catch (err) {
      setError(err.message)
    }
  }

  return (
    <Card className="gap-0">
      <Section
        icon={ClockIcon}
        title="Office hours"
        description="Leads that arrive outside these hours wait and are shared out when the next shift starts. India time."
      >
        <label className="flex w-fit items-center gap-3">
          <Switch checked={hours.enabled} onChange={(enabled) => setHours({ enabled })} label="Follow office hours" />
          <span className="text-[0.84375rem] font-semibold">{hours.enabled ? 'Only during office hours' : 'Any time, 24×7'}</span>
        </label>
        <div className={cn('flex flex-col gap-3 transition-opacity', !hours.enabled && 'pointer-events-none opacity-45')}>
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Working days">
            {DAY_LABELS.map((label, day) => {
              const on = hours.days.includes(day)
              return (
                <button
                  key={label}
                  type="button"
                  aria-pressed={on}
                  onClick={() => toggleDay(day)}
                  className={cn(
                    'h-9 w-12 cursor-pointer rounded-xl border text-[0.8125rem] font-semibold transition-colors',
                    on ? 'border-accent bg-accent text-white' : 'border-line bg-surface text-ink-3 hover:text-ink',
                    focusRing,
                  )}
                >
                  {label}
                </button>
              )
            })}
          </div>
          <div className="flex flex-wrap items-center gap-2 text-[0.84375rem]">
            <Input
              type="time"
              aria-label="Shift starts"
              value={hours.start}
              onChange={(event) => setHours({ start: event.target.value })}
              className="h-10 w-32"
            />
            <span className="text-muted">to</span>
            <Input
              type="time"
              aria-label="Shift ends"
              value={hours.end}
              onChange={(event) => setHours({ end: event.target.value })}
              className="h-10 w-32"
            />
            {hours.start > hours.end && <span className="text-xs text-muted">runs past midnight</span>}
          </div>
        </div>
      </Section>

      <Section
        icon={UsersIcon}
        title="Open-lead limit"
        description="Stop giving new leads to someone who already has this many open leads, so nobody is overloaded."
      >
        <label className="flex w-fit items-center gap-3">
          <Switch checked={form.capOn} onChange={(capOn) => setForm((current) => ({ ...current, capOn }))} label="Limit open leads" />
          <span className="text-[0.84375rem] font-semibold">{form.capOn ? 'Limit per person' : 'No limit'}</span>
        </label>
        {form.capOn && (
          <div className="flex items-center gap-2 text-[0.84375rem]">
            <Input
              type="number"
              min={1}
              max={5000}
              aria-label="Open leads per person"
              value={form.cap}
              onChange={(event) => setForm((current) => ({ ...current, cap: event.target.value }))}
              className="h-10 w-28"
            />
            <span className="text-muted">open leads per person</span>
          </div>
        )}
      </Section>

      <Section
        icon={InboxIcon}
        title="When nobody is available"
        description="If a brand’s team has nobody free (or no team takes the brand), the lead waits. Choose where."
      >
        <div role="radiogroup" aria-label="When nobody is available" className="grid gap-2 sm:grid-cols-2">
          {NOBODY_OPTIONS.map((option) => {
            const selected = form.whenNobodyAvailable === option.key
            return (
              <button
                key={option.key}
                type="button"
                role="radio"
                aria-checked={selected}
                onClick={() => setForm((current) => ({ ...current, whenNobodyAvailable: option.key }))}
                className={cn(
                  'flex cursor-pointer flex-col gap-1 rounded-xl border px-3.5 py-3 text-left transition-all',
                  selected ? 'border-focus bg-lavender/60 shadow-[0_0_0_3px_var(--color-focus-ring)]' : 'border-line hover:bg-page',
                  focusRing,
                )}
              >
                <span className={cn('text-[0.84375rem] font-bold', selected ? 'text-accent' : 'text-ink')}>{option.label}</span>
                <span className="text-xs leading-snug text-muted">{option.hint}</span>
              </button>
            )
          })}
        </div>
      </Section>

      <Section
        icon={ClockIcon}
        title="Start date"
        description="Only leads that enquired on or after this date are distributed. Older leads are never touched."
      >
        <div className="flex flex-wrap items-center gap-3">
          <Input
            type="date"
            aria-label="Start date"
            value={form.startDate}
            max={istDateValue()}
            onChange={(event) => setForm((current) => ({ ...current, startDate: event.target.value }))}
            className="h-10 w-48"
          />
          {settings.startFrom && (
            <span className="text-xs text-muted">Currently from {formatDay(settings.startFrom)}</span>
          )}
        </div>
        {settings.enabled && form.startDate !== saved.startDate && form.startDate < saved.startDate && (
          <p className="text-xs text-sun-ink">
            An earlier date means waiting leads from that date are shared out as well once you save.
          </p>
        )}
      </Section>

      {error && <Alert className="mt-4">{error}</Alert>}
      <div className="mt-5 flex flex-wrap items-center justify-end gap-2 border-t border-line-soft pt-4">
        {dirty && <span className="mr-auto text-xs font-medium text-muted">Unsaved changes</span>}
        <Button variant="ghost" disabled={!dirty || update.isPending} onClick={() => setForm(saved)}>
          Discard
        </Button>
        <Button disabled={!dirty} loading={update.isPending} onClick={save}>
          Save rules
        </Button>
      </div>
    </Card>
  )
}
