import { useState } from 'react'
import { useUpdateDistributionSettings } from '../../api/distribution'
import { CalendarIcon, ClockIcon, InboxIcon, SlidersIcon, UsersIcon } from '../../components/icons'
import { useToast } from '../../components/toast/useToast'
import { useConfirm } from '../../components/confirm/useConfirm'
import { Alert } from '../../components/ui/Alert'
import { Button } from '../../components/ui/Button'
import { Card } from '../../components/ui/Card'
import { Input } from '../../components/ui/Input'
import { Switch } from '../../components/ui/Switch'
import { cn } from '../../lib/cn'
import { formatRelativeTime } from '../../lib/format'
import { focusRing } from '../../lib/styles'
import { DAY_LABELS, formatStart } from './distributionFormat'

const NOBODY_OPTIONS = [
  {
    key: 'central_queue',
    label: 'Keep in Unassigned',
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
    <div className="grid gap-4 py-5 first:pt-0 last:pb-0 md:grid-cols-[minmax(0,17rem)_1fr] md:gap-8">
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

function SwitchRow({ checked, onChange, label, text }) {
  return (
    <label className="flex w-fit items-center gap-3">
      <Switch checked={checked} onChange={onChange} label={label} />
      <span className="text-[0.84375rem] font-semibold">{text}</span>
    </label>
  )
}

/** A form over some of the settings, with Discard / Save. */
function useSettingsForm(settings, fromSettings, toChanges, validate) {
  const [form, setForm] = useState(() => fromSettings(settings))
  const [saved, setSaved] = useState(() => fromSettings(settings))
  const update = useUpdateDistributionSettings()
  const toast = useToast()
  const confirm = useConfirm()
  const [error, setError] = useState('')

  async function save() {
    setError('')
    const problem = validate(form)
    if (problem) return setError(problem)
    const ok = await confirm({
      title: 'Save these distribution rules?',
      body: 'Distribution uses them from the next lead, for every team.',
      confirmLabel: 'Save rules',
    })
    if (!ok) return
    try {
      const next = fromSettings(await update.mutateAsync(toChanges(form)))
      setForm(next)
      setSaved(next)
      toast.success('Saved', 'Distribution uses this from the next lead.')
    } catch (err) {
      setError(err.message)
    }
  }

  const set = (changes) => setForm((current) => ({ ...current, ...changes }))
  const dirty = JSON.stringify(form) !== JSON.stringify(saved)
  return { form, set, save, error, dirty, busy: update.isPending, discard: () => setForm(saved) }
}

function SaveBar({ form: { error, dirty, busy, discard, save }, label }) {
  return (
    <>
      {error && <Alert className="mt-4">{error}</Alert>}
      <div className="mt-5 flex flex-wrap items-center justify-end gap-2 border-t border-line-soft pt-4">
        {dirty && <span className="mr-auto text-xs font-medium text-muted">Unsaved changes</span>}
        <Button variant="ghost" disabled={!dirty || busy} onClick={discard}>
          Discard
        </Button>
        <Button disabled={!dirty} loading={busy} onClick={save}>
          {label}
        </Button>
      </div>
    </>
  )
}

const assignmentFrom = (settings) => ({
  onlineOnly: settings.onlineOnly,
  capOn: settings.maxOpenPerPerson !== null,
  cap: settings.maxOpenPerPerson ?? 40,
  whenNobodyAvailable: settings.whenNobodyAvailable,
})

/** Who can be picked: online only, the open-lead limit, and where leads wait when nobody can. */
export function AssignmentRules({ settings }) {
  const rules = useSettingsForm(
    settings,
    assignmentFrom,
    (form) => ({
      onlineOnly: form.onlineOnly,
      maxOpenPerPerson: form.capOn ? Number(form.cap) : null,
      whenNobodyAvailable: form.whenNobodyAvailable,
    }),
    (form) =>
      form.capOn && (!Number.isInteger(Number(form.cap)) || Number(form.cap) < 1)
        ? 'The open-lead limit must be a whole number, 1 or more.'
        : null,
  )
  const { form, set } = rules

  return (
    <Card className="gap-0">
      <div className="flex flex-col divide-y divide-line-soft">
        <Section
          icon={UsersIcon}
          title="Only people who are online"
          description="Give leads only to people who have the CRM open, so nobody gets a lead while away. Someone counts as online for 90 seconds after closing it."
        >
          <SwitchRow
            checked={form.onlineOnly}
            onChange={(onlineOnly) => set({ onlineOnly })}
            label="Only people who are online"
            text={form.onlineOnly ? 'Online people only' : 'Everyone in the rotation, online or not'}
          />
          {!form.onlineOnly && (
            <p className="text-xs text-muted">Leads may go to people who aren’t at work right now.</p>
          )}
        </Section>

        <Section
          icon={SlidersIcon}
          title="Open-lead limit"
          description="Stop giving new leads to someone who already has this many open leads, so nobody is overloaded."
        >
          <SwitchRow
            checked={form.capOn}
            onChange={(capOn) => set({ capOn })}
            label="Limit open leads"
            text={form.capOn ? 'Limit per person' : 'No limit'}
          />
          {form.capOn && (
            <div className="flex items-center gap-2 text-[0.84375rem]">
              <Input
                type="number"
                min={1}
                max={5000}
                aria-label="Open leads per person"
                value={form.cap}
                onChange={(event) => set({ cap: event.target.value })}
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
                  onClick={() => set({ whenNobodyAvailable: option.key })}
                  className={cn(
                    'flex cursor-pointer flex-col gap-1 rounded-xl border px-3.5 py-3 text-left transition-all',
                    selected ? 'border-focus bg-lavender/60 shadow-[0_0_0_3px_var(--color-focus-ring)]' : 'border-line hover:bg-page',
                    focusRing,
                  )}
                >
                  <span className={cn('text-[0.84375rem] font-bold', selected ? 'text-accent-ink' : 'text-ink')}>{option.label}</span>
                  <span className="text-xs leading-snug text-muted">{option.hint}</span>
                </button>
              )
            })}
          </div>
        </Section>
      </div>

      <SaveBar form={rules} label="Save rules" />
    </Card>
  )
}

const scheduleFrom = (settings) => ({ officeHours: { ...settings.officeHours } })

/** The start date (changed through its dialog) and office hours. */
export function ScheduleRules({ settings, onChangeStart }) {
  const schedule = useSettingsForm(
    settings,
    scheduleFrom,
    ({ officeHours: { enabled, days, start, end } }) => ({ officeHours: { enabled, days, start, end } }),
    ({ officeHours: hours }) => {
      if (hours.enabled && hours.days.length === 0) return 'Pick at least one working day.'
      if (hours.enabled && hours.start === hours.end) return 'Start and end time must be different.'
      return null
    },
  )
  const hours = schedule.form.officeHours
  const setHours = (changes) => schedule.set({ officeHours: { ...hours, ...changes } })
  const toggleDay = (day) =>
    setHours({ days: hours.days.includes(day) ? hours.days.filter((item) => item !== day) : [...hours.days, day].sort() })

  return (
    <Card className="gap-0">
      <div className="flex flex-col divide-y divide-line-soft">
        <Section
          icon={CalendarIcon}
          title="Start date"
          description="Only leads received from this moment on are routed. Older leads are never touched: they stay in Unassigned for manual assignment."
        >
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-control border border-line bg-page/60 px-4 py-3.5">
            <div className="flex flex-col gap-0.5">
              <span className="text-[1.0625rem] font-bold">
                {settings.startFrom ? formatStart(settings.startFrom) : 'Not set yet'}
              </span>
              <span className="text-xs text-muted">
                {settings.enabled && settings.enabledAt
                  ? `Switched on ${formatRelativeTime(settings.enabledAt)}${settings.enabledBy ? ` by ${settings.enabledBy.name}` : ''} · India time`
                  : settings.startFrom
                    ? 'Used when you switch on · India time'
                    : 'You pick it when you switch on'}
              </span>
            </div>
            <Button variant="secondary" onClick={onChangeStart}>
              {settings.startFrom ? 'Change' : 'Set start date'}
            </Button>
          </div>
        </Section>

        <Section
          icon={ClockIcon}
          title="Office hours"
          description="Leads are routed round the clock. Outside these hours nobody is notified; each person gets one summary of their new leads when the office opens. India time."
        >
          <SwitchRow
            checked={hours.enabled}
            onChange={(enabled) => setHours({ enabled })}
            label="Quiet outside office hours"
            text={hours.enabled ? 'Notifications only during office hours' : 'Notify any time, 24×7'}
          />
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
                className="h-10 w-36"
              />
              <span className="text-muted">to</span>
              <Input
                type="time"
                aria-label="Shift ends"
                value={hours.end}
                onChange={(event) => setHours({ end: event.target.value })}
                className="h-10 w-36"
              />
              {hours.start > hours.end && <span className="text-xs text-muted">runs past midnight</span>}
            </div>
          </div>
        </Section>
      </div>

      <SaveBar form={schedule} label="Save schedule" />
    </Card>
  )
}
