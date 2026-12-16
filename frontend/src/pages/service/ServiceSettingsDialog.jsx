import { useState } from 'react'
import { useTeams } from '../../api/org'
import { useSaveServiceSettings, useServiceSettings } from '../../api/service'
import { PhoneField } from '../../components/PhoneField'
import { CloseIcon, PlusIcon } from '../../components/icons'
import { useToast } from '../../components/toast/useToast'
import { Alert } from '../../components/ui/Alert'
import { Button } from '../../components/ui/Button'
import { Dialog } from '../../components/ui/Dialog'
import { FormField } from '../../components/ui/FormField'
import { Input } from '../../components/ui/Input'
import { Select } from '../../components/ui/Select'
import { Skeleton } from '../../components/ui/Skeleton'
import { Switch } from '../../components/ui/Switch'
import { phoneOk } from '../../lib/phone'
import { useServiceLookups } from './serviceFormat'

const whole = (value) => value.replace(/\D/g, '').slice(0, 3)

/** Service rules for Service Managers. Every save is logged. */
export function ServiceSettingsDialog({ onClose }) {
  const lookups = useServiceLookups()
  const settings = useServiceSettings()
  if (!settings.data || !lookups.config) {
    return (
      <Dialog open onClose={onClose} title="Service settings" size="lg">
        <Skeleton className="h-80" />
      </Dialog>
    )
  }
  return <SettingsForm settings={settings.data} brands={lookups.config.brands} categories={lookups.config.ticketCategories} onClose={onClose} />
}

const initialForm = (data, brands) => ({
  customerEmails: data.customerEmails,
  slaHours: Object.fromEntries(Object.entries(data.slaHours).map(([key, value]) => [key, String(value)])),
  firstResponseHours: String(data.firstResponseHours),
  reopenWindowDays: String(data.reopenWindowDays),
  brandTeams: { ...data.brandTeams },
  careLines: Object.fromEntries(brands.map((brand) => [brand.key, { phone: data.careLines[brand.key]?.phone ?? '', email: data.careLines[brand.key]?.email ?? '' }])),
  factories: [...(data.factories ?? [])],
})

function SettingsForm({ settings, brands, categories, onClose }) {
  const teams = useTeams()
  const save = useSaveServiceSettings()
  const toast = useToast()
  const [form, setForm] = useState(() => initialForm(settings, brands))
  const [problem, setProblem] = useState(null)
  const [newFactory, setNewFactory] = useState('')
  const addFactory = () => {
    const name = newFactory.trim()
    if (name.length < 2 || form.factories.some((item) => item.toLowerCase() === name.toLowerCase())) return
    setForm((c) => ({ ...c, factories: [...c.factories, name] }))
    setNewFactory('')
  }
  const carePhonesOk = brands.every((brand) => phoneOk(form.careLines[brand.key]?.phone ?? '', { optional: true, tollFree: true }))

  const queueTeams = (teams.data ?? []).filter((team) => team.isActive !== false && team.kind !== 'ivr_desk')

  const submit = (event) => {
    event.preventDefault()
    setProblem(null)
    save.mutate(
      {
        customerEmails: form.customerEmails,
        slaHours: Object.fromEntries(Object.entries(form.slaHours).map(([key, value]) => [key, Number(value) || 1])),
        firstResponseHours: Number(form.firstResponseHours) || 1,
        reopenWindowDays: Number(form.reopenWindowDays) || 1,
        brandTeams: Object.fromEntries(brands.map((brand) => [brand.key, form.brandTeams[brand.key] || null])),
        careLines: form.careLines,
        factories: form.factories,
      },
      {
        onSuccess: () => {
          toast.success('Service settings saved')
          onClose()
        },
        onError: (error) => setProblem(error.details?.[0] ? `${error.details[0].field}: ${error.details[0].message}` : error.message),
      },
    )
  }

  return (
    <Dialog
      open
      onClose={onClose}
      title="Service settings"
      description="For tickets from now on. Changes are logged."
      size="lg"
      busy={save.isPending}
      dismissOnBackdrop={false}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button type="submit" form="service-settings" loading={save.isPending} disabled={!carePhonesOk || form.factories.length === 0}>Save</Button></>}
    >
      <form id="service-settings" onSubmit={submit} noValidate className="flex flex-col gap-6">
          {problem && <Alert>{problem}</Alert>}

          <section className="flex items-start justify-between gap-4 rounded-control border border-line p-4">
            <span className="flex flex-col gap-0.5">
              <span className="text-[0.875rem] font-semibold">Email customers about their tickets</span>
              <span className="text-[0.78125rem] text-muted">When a ticket is logged, and the message you write when it closes. Only customers with an email who haven’t turned them off. Each email has a link to stop them.</span>
            </span>
            <Switch checked={form.customerEmails} onChange={(on) => setForm((c) => ({ ...c, customerEmails: on }))} label="Email customers" />
          </section>

          <section className="flex flex-col gap-3">
            <h3 className="text-[0.875rem] font-semibold">Time to resolve, in hours</h3>
            <p className="-mt-2 text-[0.78125rem] text-muted">Counted round the clock. It pauses while a ticket waits for packed images or for the customer. Overdue tickets are escalated to service managers.</p>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              {categories.map((category) => (
                <FormField key={category.key} id={`sla-${category.key}`} label={category.label}>
                  <Input id={`sla-${category.key}`} inputMode="numeric" value={form.slaHours[category.key] ?? ''} onChange={(event) => setForm((c) => ({ ...c, slaHours: { ...c.slaHours, [category.key]: whole(event.target.value) } }))} />
                </FormField>
              ))}
            </div>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              <FormField id="first-response" label="First call within (hours)">
                <Input id="first-response" inputMode="numeric" value={form.firstResponseHours} onChange={(event) => setForm((c) => ({ ...c, firstResponseHours: whole(event.target.value) }))} />
              </FormField>
              <FormField id="reopen-days" label="Can reopen for (days)">
                <Input id="reopen-days" inputMode="numeric" value={form.reopenWindowDays} onChange={(event) => setForm((c) => ({ ...c, reopenWindowDays: whole(event.target.value) }))} />
              </FormField>
            </div>
          </section>

          <section className="flex flex-col gap-3">
            <h3 className="text-[0.875rem] font-semibold">Factories</h3>
            <p className="-mt-2 text-[0.78125rem] text-muted">Picked on a ticket’s product details. Keep at least one.</p>
            <ul className="flex flex-wrap gap-2">
              {form.factories.map((name) => (
                <li key={name} className="flex items-center gap-1 rounded-full border border-line bg-page py-1 pr-1 pl-3 text-[0.8125rem] font-semibold">
                  {name}
                  <button
                    type="button"
                    onClick={() => setForm((c) => ({ ...c, factories: c.factories.filter((item) => item !== name) }))}
                    disabled={form.factories.length === 1}
                    aria-label={`Remove ${name}`}
                    className="flex size-6 cursor-pointer items-center justify-center rounded-full text-muted hover:bg-surface hover:text-rose-ink disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <CloseIcon size={13} />
                  </button>
                </li>
              ))}
            </ul>
            <div className="flex gap-2">
              <Input
                aria-label="New factory"
                placeholder="e.g. VFI - Bhiwadi"
                value={newFactory}
                maxLength={80}
                onChange={(event) => setNewFactory(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    addFactory()
                  }
                }}
                className="max-w-xs"
              />
              <Button variant="secondary" onClick={addFactory} disabled={newFactory.trim().length < 2}>
                <PlusIcon size={16} /> Add
              </Button>
            </div>
          </section>

          <section className="flex flex-col gap-3">
            <h3 className="text-[0.875rem] font-semibold">Queues and care lines per brand</h3>
            <p className="-mt-2 text-[0.78125rem] text-muted">New unassigned tickets wait in the brand’s team queue. Care lines (company numbers) are shown at the bottom of customer emails.</p>
            <ul className="flex flex-col gap-4">
              {brands.map((brand) => (
                <li key={brand.key} className="grid gap-3 rounded-control border border-line-soft p-3 sm:grid-cols-3">
                  <FormField id={`team-${brand.key}`} label={`${brand.label} queue`}>
                    <Select id={`team-${brand.key}`} value={form.brandTeams[brand.key] ?? ''} onChange={(event) => setForm((c) => ({ ...c, brandTeams: { ...c.brandTeams, [brand.key]: event.target.value } }))}>
                      <option value="">Sales team</option>
                      {queueTeams.map((team) => <option key={team.id} value={team.id}>{team.name}</option>)}
                    </Select>
                  </FormField>
                  <PhoneField
                    id={`care-phone-${brand.key}`}
                    label="Care phone"
                    optional
                    tollFree
                    hint={null}
                    placeholder="1800 123 4567"
                    value={form.careLines[brand.key]?.phone ?? ''}
                    onChange={(value) => setForm((c) => ({ ...c, careLines: { ...c.careLines, [brand.key]: { ...c.careLines[brand.key], phone: value } } }))}
                  />
                  <FormField id={`care-email-${brand.key}`} label="Care email">
                    <Input id={`care-email-${brand.key}`} type="email" value={form.careLines[brand.key]?.email ?? ''} onChange={(event) => setForm((c) => ({ ...c, careLines: { ...c.careLines, [brand.key]: { ...c.careLines[brand.key], email: event.target.value } } }))} />
                  </FormField>
                </li>
              ))}
            </ul>
          </section>
      </form>
    </Dialog>
  )
}
