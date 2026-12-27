import { useState } from 'react'
import { useAutomationSettings, useUpdateAutomationSettings } from '../../../api/automations'
import { TrashIcon } from '../../../components/icons'
import { useToast } from '../../../components/toast/useToast'
import { Alert } from '../../../components/ui/Alert'
import { Button } from '../../../components/ui/Button'
import { Dialog } from '../../../components/ui/Dialog'
import { FormField } from '../../../components/ui/FormField'
import { Input } from '../../../components/ui/Input'
import { Select } from '../../../components/ui/Select'
import { Skeleton } from '../../../components/ui/Skeleton'
import { Switch } from '../../../components/ui/Switch'
import { formatDateTime, titleCase } from './automationFormat'

const LIMITS = [
  { key: 'maxPerContactPerDay', label: 'Automated messages per person per day', min: 1, max: 20, hint: 'Across every automation of a brand.' },
  { key: 'maxPerContactPerWeek', label: 'Automated messages per person per week', min: 1, max: 50 },
  { key: 'shoppingGapHours', label: 'Hours between two shopping reminders to one person', min: 1, max: 336, hint: 'After a checkout, cart or browsing journey, no new one starts for this long. A checkout still replaces a cart or browsing reminder.' },
  { key: 'maxPerDay', label: 'Messages in 24 hours (everything together)', min: 1, max: 100000, hint: 'A ceiling on cost: above it, messages wait. Order updates count too.' },
  { key: 'messagesPerMinute', label: 'Messages per minute (whole server)', min: 1, max: 1200 },
  { key: 'maxAttempts', label: 'Tries for a temporary refusal', min: 1, max: 6, hint: 'Only refusals WhatsApp marks as temporary. A timeout is never resent.' },
  { key: 'freshnessHours', label: 'Ignore events older than (hours)', min: 1, max: 168, hint: 'After more than 2 hours off or down, nothing from the gap starts a journey.' },
  { key: 'maxLateHours', label: 'Give up on a message late by (hours)', min: 1, max: 168 },
]

function SwitchRow({ label, detail, checked, onChange, disabled }) {
  return (
    <li className="flex items-start justify-between gap-4 px-3.5 py-2.5">
      <span className="flex min-w-0 flex-col">
        <span className="text-[0.84375rem] font-semibold text-ink">{label}</span>
        {detail && <span className="text-[0.75rem] text-muted">{detail}</span>}
      </span>
      <Switch checked={checked} onChange={onChange} disabled={disabled} label={label} />
    </li>
  )
}

function SettingsForm({ settings, meta, update, onClose }) {
  const toast = useToast()
  const brandLabel = (key) => meta?.brands.find((brand) => brand.key === key)?.label ?? titleCase(key)
  const visibleBrands = meta?.brands.map((brand) => brand.key) ?? Object.keys(settings.brands)
  const triggers = meta?.triggers ?? []
  const [brands, setBrands] = useState(() => Object.fromEntries(visibleBrands.map((key) => [key, settings.brands[key]?.enabled ?? false])))
  const [triggerOn, setTriggerOn] = useState(() => Object.fromEntries(triggers.map((t) => [t.key, settings.triggers[t.key]?.enabled ?? false])))
  const [limits, setLimits] = useState(() => Object.fromEntries(LIMITS.map(({ key }) => [key, settings[key]])))
  const [separateApprover, setSeparateApprover] = useState(settings.separateApprover)
  const [removed, setRemoved] = useState([])
  const [added, setAdded] = useState([])
  const [draft, setDraft] = useState({ brand: visibleBrands[0] ?? '', trigger: triggers.find((t) => t.availability === 'available')?.key ?? '', note: '' })

  const cleared = [...settings.convertway.filter((entry) => !removed.some((r) => r.brand === entry.brand && r.trigger === entry.trigger)), ...added]
  const triggerLabel = (key) => triggers.find((t) => t.key === key)?.label ?? key

  const addClearance = () => {
    if (draft.note.trim().length < 5) return
    setAdded((list) => [...list.filter((e) => !(e.brand === draft.brand && e.trigger === draft.trigger)), { ...draft, note: draft.note.trim(), pending: true }])
    setDraft((d) => ({ ...d, note: '' }))
  }

  const save = async (event) => {
    event.preventDefault()
    const changedBrands = Object.fromEntries(
      Object.entries(brands).filter(([key, on]) => on !== (settings.brands[key]?.enabled ?? false)).map(([key, enabled]) => [key, { enabled }]),
    )
    const changedTriggers = Object.fromEntries(
      Object.entries(triggerOn).filter(([key, on]) => on !== (settings.triggers[key]?.enabled ?? false)).map(([key, enabled]) => [key, { enabled }]),
    )
    try {
      await update.mutateAsync({
        ...(Object.keys(changedBrands).length && { brands: changedBrands }),
        ...(Object.keys(changedTriggers).length && { triggers: changedTriggers }),
        ...((added.length || removed.length) && {
          convertway: {
            ...(added.length && { add: added.map(({ brand, trigger, note }) => ({ brand, trigger, note })) }),
            ...(removed.length && { remove: removed }),
          },
        }),
        ...Object.fromEntries(LIMITS.map(({ key }) => [key, Number(limits[key])])),
        separateApprover,
      })
      toast.success('Automation settings saved')
      onClose()
    } catch {
      // shown below
    }
  }

  return (
    <form id="automation-settings" onSubmit={save} className="flex flex-col gap-6">
      <Alert tone="info">
        Everything is off until switched on here. A journey only starts when its automation is on, its brand is on and its
        trigger is on. Switching off holds journeys that are waiting; nothing is lost.
      </Alert>
      <section className="flex flex-col gap-2">
        <h3 className="text-[0.9375rem] font-bold">Brands</h3>
        <ul className="flex flex-col divide-y divide-line-soft rounded-control border border-line">
          {visibleBrands.map((key) => {
            const info = meta?.brands.find((brand) => brand.key === key)
            const entry = settings.brands[key]
            return (
              <SwitchRow
                key={key}
                label={brandLabel(key)}
                detail={[
                  info && !info.independent && 'Not on its own Messaging account: can only dry-run',
                  entry?.at && `${entry.enabled ? 'On' : 'Off'} since ${formatDateTime(entry.at)}${entry.by ? ` (${entry.by})` : ''}`,
                ].filter(Boolean).join(' · ') || null}
                checked={brands[key]}
                onChange={(on) => setBrands((b) => ({ ...b, [key]: on }))}
              />
            )
          })}
        </ul>
      </section>
      <section className="flex flex-col gap-2">
        <h3 className="text-[0.9375rem] font-bold">Triggers</h3>
        <ul className="flex flex-col divide-y divide-line-soft rounded-control border border-line">
          {triggers.map((trigger) => (
            <SwitchRow
              key={trigger.key}
              label={trigger.label}
              detail={trigger.availability === 'available' ? null : 'Not available: the CRM doesn’t have this data yet'}
              checked={triggerOn[trigger.key]}
              onChange={(on) => setTriggerOn((t) => ({ ...t, [trigger.key]: on }))}
              disabled={trigger.availability !== 'available'}
            />
          ))}
        </ul>
      </section>
      <section className="flex flex-col gap-3">
        <div>
          <h3 className="text-[0.9375rem] font-bold">ConvertWay checked</h3>
          <p className="text-[0.8125rem] text-muted">
            So nobody gets the same message twice: before an automation sends for real, confirm for its brand and trigger
            that ConvertWay doesn’t send that message (or has been switched off for it). Chats ConvertWay still owns are
            always skipped.
          </p>
        </div>
        {cleared.length > 0 && (
          <ul className="flex flex-col divide-y divide-line-soft rounded-control border border-line">
            {cleared.map((entry) => (
              <li key={`${entry.brand}:${entry.trigger}`} className="flex items-start justify-between gap-3 px-3.5 py-2.5">
                <span className="flex min-w-0 flex-col">
                  <span className="text-[0.84375rem] font-semibold text-ink">{brandLabel(entry.brand)} · {triggerLabel(entry.trigger)}</span>
                  <span className="text-[0.75rem] text-muted">
                    “{entry.note}”{entry.pending ? ' · saved when you press Save' : entry.by ? ` · ${entry.by}, ${formatDateTime(entry.at)}` : ''}
                  </span>
                </span>
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label={`Remove ${brandLabel(entry.brand)} ${triggerLabel(entry.trigger)}`}
                  onClick={() => {
                    if (entry.pending) setAdded((list) => list.filter((e) => e !== entry))
                    else setRemoved((list) => [...list, { brand: entry.brand, trigger: entry.trigger }])
                  }}
                >
                  <TrashIcon size={16} />
                </Button>
              </li>
            ))}
          </ul>
        )}
        <div className="grid gap-2 sm:grid-cols-[10rem_14rem_1fr_auto] sm:items-end">
          <FormField id="cw-brand" label="Brand">
            <Select id="cw-brand" value={draft.brand} onChange={(e) => setDraft((d) => ({ ...d, brand: e.target.value }))}>
              {visibleBrands.map((key) => <option key={key} value={key}>{brandLabel(key)}</option>)}
            </Select>
          </FormField>
          <FormField id="cw-trigger" label="Trigger">
            <Select id="cw-trigger" value={draft.trigger} onChange={(e) => setDraft((d) => ({ ...d, trigger: e.target.value }))}>
              {triggers.filter((t) => t.availability === 'available').map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}
            </Select>
          </FormField>
          <FormField id="cw-note" label="How you checked">
            <Input id="cw-note" maxLength={300} placeholder="e.g. ConvertWay order flow switched off on 27 Dec" value={draft.note} onChange={(e) => setDraft((d) => ({ ...d, note: e.target.value }))} />
          </FormField>
          <Button variant="secondary" onClick={addClearance} disabled={draft.note.trim().length < 5}>Add</Button>
        </div>
      </section>
      <section className="flex flex-col gap-3">
        <h3 className="text-[0.9375rem] font-bold">Limits</h3>
        <div className="grid gap-3 sm:grid-cols-2">
          {LIMITS.map((limit) => (
            <FormField key={limit.key} id={`alimit-${limit.key}`} label={limit.label} hint={limit.hint}>
              <Input id={`alimit-${limit.key}`} type="number" required min={limit.min} max={limit.max} step={1} value={limits[limit.key]} onChange={(e) => setLimits((l) => ({ ...l, [limit.key]: e.target.value }))} />
            </FormField>
          ))}
        </div>
      </section>
      <section className="flex items-start justify-between gap-4 rounded-control border border-line px-4 py-3">
        <div>
          <h3 className="text-[0.9375rem] font-bold">Someone else approves</h3>
          <p className="text-[0.8125rem] text-muted">The person who built, last changed or sent an automation for approval can’t approve it.</p>
        </div>
        <Switch checked={separateApprover} onChange={setSeparateApprover} label="Someone else approves" />
      </section>
      {update.isError && <Alert>{update.error.message}</Alert>}
    </form>
  )
}

export function AutomationSettingsDialog({ open, onClose, meta }) {
  const settings = useAutomationSettings({ enabled: open })
  const update = useUpdateAutomationSettings()
  const busy = update.isPending
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Automation switches and limits"
      description="Per brand and per trigger, plus how often one person may be messaged. Changes are recorded in Activity logs."
      size="lg"
      dismissOnBackdrop={false}
      busy={busy}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button type="submit" form="automation-settings" disabled={!settings.data} loading={busy}>Save</Button>
        </>
      }
    >
      {settings.isError ? (
        <Alert>{settings.error.message}</Alert>
      ) : settings.data ? (
        <SettingsForm settings={settings.data} meta={meta} update={update} onClose={onClose} />
      ) : (
        <Skeleton className="h-64 rounded-control" />
      )}
    </Dialog>
  )
}
