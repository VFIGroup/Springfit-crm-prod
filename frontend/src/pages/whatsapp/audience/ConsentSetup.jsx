import { useState } from 'react'
import { useConsentSettings, useConsentWordings, useCreateWording, useRetireWording, useUpdateConsentSettings } from '../../../api/audience'
import { useAuth } from '../../../auth/useAuth'
import { AlertIcon, PlusIcon } from '../../../components/icons'
import { useToast } from '../../../components/toast/useToast'
import { Alert } from '../../../components/ui/Alert'
import { Button } from '../../../components/ui/Button'
import { Card, CardHeader } from '../../../components/ui/Card'
import { ConfirmDialog } from '../../../components/ui/ConfirmDialog'
import { Dialog } from '../../../components/ui/Dialog'
import { EmptyState } from '../../../components/ui/EmptyState'
import { FormField } from '../../../components/ui/FormField'
import { Input } from '../../../components/ui/Input'
import { Pill } from '../../../components/ui/Pill'
import { Select } from '../../../components/ui/Select'
import { Skeleton } from '../../../components/ui/Skeleton'
import { Switch } from '../../../components/ui/Switch'
import { Textarea } from '../../../components/ui/Textarea'
import { P } from '../../../constants/permissions'
import { formatDate } from '../../../lib/format'
import { labelsFrom } from './audienceFormat'

const CHANNEL_HINT = {
  whatsapp_button: 'Sent in an open WhatsApp chat with two reply buttons. Only a “Yes” tap opts someone in.',
  website_form: 'The words next to the WhatsApp checkbox on the brand’s website forms. The form sends the version number with each submission.',
  meta_lead_form: 'The words of a custom consent checkbox on a Meta lead form. Match the checkbox key you gave it in Meta.',
}

/** A new wording version for one brand and channel (the old one is retired, never changed). */
function WordingDialog({ open, onClose, brand, channel, config, current }) {
  const toast = useToast()
  const labels = labelsFrom(config)
  const create = useCreateWording()
  const button = channel === 'whatsapp_button'
  const meta = channel === 'meta_lead_form'
  const [text, setText] = useState(current?.text ?? '')
  const [yesLabel, setYesLabel] = useState(current?.yesLabel ?? 'Yes, send offers')
  const [noLabel, setNoLabel] = useState(current?.noLabel ?? 'No thanks')
  const [checkboxKey, setCheckboxKey] = useState(current?.checkboxKey ?? '')
  const [formIds, setFormIds] = useState((current?.formIds ?? []).join(', '))
  const [note, setNote] = useState('')
  const [problems, setProblems] = useState([])
  const maxText = config?.limits?.wordingText ?? 1024
  const maxButton = config?.limits?.wordingButton ?? 20

  async function save() {
    setProblems([])
    try {
      await create.mutateAsync({
        brand,
        channel,
        text: text.trim(),
        ...(button && { yesLabel: yesLabel.trim(), noLabel: noLabel.trim() }),
        ...(meta && {
          checkboxKey: checkboxKey.trim(),
          formIds: formIds.split(/[\s,]+/).filter(Boolean),
        }),
        ...(note.trim() && { note: note.trim() }),
      })
      toast.success('Wording saved', current ? `Version ${current.version + 1} is now in use` : 'Version 1 is now in use')
      onClose()
    } catch (error) {
      if (error.details?.length) setProblems(error.details.map((detail) => detail.message))
      else setProblems([error.message])
    }
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      busy={create.isPending}
      dismissOnBackdrop={false}
      size="lg"
      title={`${current ? 'New version' : 'Wording'}: ${config?.consentChannels?.find((item) => item.key === channel)?.label ?? channel}`}
      description={`${labels.brand(brand)}. Saved wording is never changed: each save is a new version, kept with every consent it collected.`}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={create.isPending}>Cancel</Button>
          <Button onClick={save} loading={create.isPending} disabled={!text.trim() || (meta && !checkboxKey.trim())}>Save version {current ? current.version + 1 : 1}</Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {problems.length > 0 && (
          <Alert>
            <ul className="flex list-disc flex-col gap-0.5 pl-4">
              {problems.map((problem) => <li key={problem}>{problem}</li>)}
            </ul>
          </Alert>
        )}
        <FormField
          id="wording-text"
          label="What the person sees"
          hint={`Say it is ${labels.brand(brand)}, that it is about WhatsApp messages (offers, news), and how to stop (reply STOP). ${text.length}/${maxText}`}
        >
          <Textarea id="wording-text" rows={4} maxLength={maxText} value={text} onChange={(event) => setText(event.target.value)} data-autofocus />
        </FormField>
        {button && (
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField id="wording-yes" label="“Yes” button" hint={`Up to ${maxButton} characters`}>
              <Input id="wording-yes" value={yesLabel} maxLength={maxButton} onChange={(event) => setYesLabel(event.target.value)} />
            </FormField>
            <FormField id="wording-no" label="“No” button" hint="Not “Stop”: that would opt them out">
              <Input id="wording-no" value={noLabel} maxLength={maxButton} onChange={(event) => setNoLabel(event.target.value)} />
            </FormField>
          </div>
        )}
        {meta && (
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField id="wording-key" label="Checkbox key" hint="The key of the custom consent checkbox in the Meta form">
              <Input id="wording-key" value={checkboxKey} maxLength={100} onChange={(event) => setCheckboxKey(event.target.value)} />
            </FormField>
            <FormField id="wording-forms" label="Form ids (optional)" hint="Leave empty for every form of this brand">
              <Input id="wording-forms" value={formIds} onChange={(event) => setFormIds(event.target.value)} placeholder="1234567890, 2345678901" />
            </FormField>
          </div>
        )}
        {button && text.trim() && (
          <div className="flex flex-col gap-2 rounded-xl border border-line-soft bg-page/60 p-4" aria-label="Preview">
            <span className="text-[0.75rem] font-semibold text-muted uppercase">Preview</span>
            <div className="max-w-sm rounded-2xl rounded-tl-sm bg-surface px-3.5 py-2.5 text-[0.875rem] shadow-xs">{text.trim()}</div>
            <div className="flex max-w-sm gap-2">
              {[yesLabel, noLabel].map((label) => (
                <span key={label} className="flex-1 rounded-xl bg-surface px-3 py-2 text-center text-[0.8125rem] font-semibold text-accent-ink shadow-xs">{label || '—'}</span>
              ))}
            </div>
          </div>
        )}
        <FormField id="wording-note" label="Note (optional)" hint="Why this version, who approved the words">
          <Input id="wording-note" value={note} maxLength={300} onChange={(event) => setNote(event.target.value)} />
        </FormField>
      </div>
    </Dialog>
  )
}

function BrandSettings({ settings, manage, brandLabel }) {
  const toast = useToast()
  const update = useUpdateConsentSettings()
  const [confirmAuto, setConfirmAuto] = useState(false)

  async function save(body, message) {
    try {
      await update.mutateAsync({ brand: settings.brand, ...body })
      toast.success(message)
    } catch (error) {
      toast.error('Couldn’t save', error.message)
    }
  }

  return (
    <div className="flex flex-col gap-3">
      <label className="flex items-start justify-between gap-4">
        <span className="flex flex-col">
          <span className="text-[0.875rem] font-semibold">Staff can ask in chats</span>
          <span className="text-[0.8125rem] text-muted">“Ask for marketing consent” in an open WhatsApp chat</span>
        </span>
        <Switch checked={settings.manualPrompts} disabled={!manage || update.isPending} label={`Staff consent requests for ${brandLabel}`} onChange={(on) => save({ manualPrompts: on }, on ? 'Staff can ask again' : 'Staff requests switched off')} />
      </label>
      <label className="flex items-start justify-between gap-4">
        <span className="flex flex-col">
          <span className="text-[0.875rem] font-semibold">Ask automatically</span>
          <span className="text-[0.8125rem] text-muted">Once staff have replied and the chat has been quiet for 15 minutes; never twice within the waiting period</span>
        </span>
        <Switch
          checked={settings.autoPrompts}
          disabled={!manage || update.isPending || (!settings.autoPrompts && !settings.channels.whatsapp_button)}
          label={`Automatic consent requests for ${brandLabel}`}
          onChange={(on) => (on ? setConfirmAuto(true) : save({ autoPrompts: false }, 'Automatic requests switched off'))}
        />
      </label>
      <FormField id={`cooldown-${settings.brand}`} label="Wait before asking the same person again">
        <Select
          id={`cooldown-${settings.brand}`}
          value={String(settings.cooldownDays)}
          disabled={!manage || update.isPending}
          onChange={(event) => save({ cooldownDays: Number(event.target.value) }, 'Waiting period saved')}
          wrapperClassName="max-w-48"
        >
          {[...new Set([7, 14, 30, 60, 90, 180, 365, settings.cooldownDays])].sort((a, b) => a - b).map((days) => (
            <option key={days} value={days}>{days} days</option>
          ))}
        </Select>
      </FormField>
      {confirmAuto && (
        <ConfirmDialog
          open
          title={`Ask ${brandLabel}’s chats automatically?`}
          confirmLabel="Switch on"
          busy={update.isPending}
          onConfirm={async () => {
            await save({ autoPrompts: true }, 'Automatic requests switched on')
            setConfirmAuto(false)
          }}
          onClose={() => setConfirmAuto(false)}
        >
          The CRM will send the consent request by itself in open chats where staff have replied and nothing has happened for 15
          minutes. Each request is a free-form message inside the 24-hour window. You can switch it off at any time.
        </ConfirmDialog>
      )}
    </div>
  )
}

/** Audience → Consent → Wording & settings: per brand, the words of each channel and the switches. */
export function ConsentSetup({ brand, config }) {
  const { can } = useAuth()
  const manage = can(P.AUDIENCE_CONSENT_MANAGE)
  const labels = labelsFrom(config)
  const wordings = useConsentWordings({ brand: brand || undefined })
  const settings = useConsentSettings()
  const retire = useRetireWording()
  const toast = useToast()
  const [editing, setEditing] = useState(null)
  const [retiring, setRetiring] = useState(null)
  const [showOld, setShowOld] = useState(false)
  const brands = (config?.brands ?? []).filter((item) => !brand || item.key === brand)
  const channels = config?.consentChannels ?? []
  const all = wordings.data?.wordings ?? []

  if (wordings.isError) return <EmptyState icon={AlertIcon} tone="rose" title="Can’t load the wording" description={wordings.error.message} />

  return (
    <div className="flex flex-col gap-5">
      <Alert tone="info">
        Marketing consent is per brand and only counts with the exact words the person saw. Replies and utility messages never need it.
        {!manage && ' Only people who manage consent can change the wording or switches.'}
      </Alert>
      {brands.map((item) => {
        const brandSettings = settings.data?.settings.find((row) => row.brand === item.key)
        return (
          <Card key={item.key} className="gap-5">
            <CardHeader title={item.label} subtitle="Consent wording per channel, and how consent requests are sent" />
            <div className="grid gap-5 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
              <div className="flex flex-col gap-3">
                {channels.map((channel) => {
                  const versions = all.filter((row) => row.brand === item.key && row.channel === channel.key).sort((a, b) => b.version - a.version)
                  const active = versions.find((row) => row.status === 'active')
                  const old = versions.filter((row) => row.status !== 'active')
                  return (
                    <section key={channel.key} aria-label={`${item.label}: ${channel.label}`} className="flex flex-col gap-2 rounded-xl border border-line-soft p-4">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="flex items-center gap-2">
                          <span className="text-[0.875rem] font-semibold">{channel.label}</span>
                          {active ? <Pill size="sm" tone="mint">Version {active.version}</Pill> : <Pill size="sm" tone="neutral">Not set</Pill>}
                        </span>
                        {manage && (
                          <span className="flex gap-1">
                            {active && <Button size="sm" variant="ghost" onClick={() => setRetiring(active)}>Retire</Button>}
                            <Button size="sm" variant={active ? 'secondary' : 'primary'} onClick={() => setEditing({ brand: item.key, channel: channel.key, current: active ?? versions[0] })}>
                              {!active && <PlusIcon size={15} />} {active ? 'New version' : 'Write wording'}
                            </Button>
                          </span>
                        )}
                      </div>
                      <p className="text-[0.8125rem] text-muted">{CHANNEL_HINT[channel.key]}</p>
                      {wordings.isPending ? (
                        <Skeleton className="h-10 rounded-lg" />
                      ) : active ? (
                        <div className="flex flex-col gap-1 text-[0.84375rem]">
                          <span className="text-ink-2">“{active.text}”</span>
                          <span className="text-[0.75rem] text-muted">
                            {active.yesLabel && `Buttons: ${active.yesLabel} · ${active.noLabel} · `}
                            {active.checkboxKey && `Checkbox key: ${active.checkboxKey}${active.formIds.length ? ` · forms ${active.formIds.join(', ')}` : ' · every form'} · `}
                            Saved {formatDate(active.createdAt)}{active.createdBy && ` by ${active.createdBy}`}
                          </span>
                        </div>
                      ) : (
                        <span className="text-[0.8125rem] text-muted">No wording: this channel collects no consent for {item.label}.</span>
                      )}
                      {showOld && old.length > 0 && (
                        <ol className="mt-1 flex flex-col gap-1.5 border-l-2 border-line-soft pl-3 text-[0.8125rem]" aria-label="Earlier versions">
                          {old.map((row) => (
                            <li key={row.id} className="flex flex-col">
                              <span className="text-muted">Version {row.version} · retired {formatDate(row.retiredAt)}</span>
                              <span className="text-ink-2">“{row.text}”</span>
                            </li>
                          ))}
                        </ol>
                      )}
                    </section>
                  )
                })}
              </div>
              <div className="flex flex-col gap-3 rounded-xl border border-line-soft p-4">
                <h3 className="text-[0.875rem] font-bold">Consent requests</h3>
                {brandSettings ? <BrandSettings settings={brandSettings} manage={manage} brandLabel={item.label} /> : <Skeleton className="h-32 rounded-lg" />}
                {brandSettings && !brandSettings.channels.whatsapp_button && (
                  <p className="text-[0.8125rem] text-muted">Write the WhatsApp consent request wording first: nothing can be asked without it.</p>
                )}
              </div>
            </div>
          </Card>
        )
      })}
      {all.some((row) => row.status !== 'active') && (
        <Button variant="ghost" className="self-start" onClick={() => setShowOld(!showOld)}>{showOld ? 'Hide earlier versions' : 'Show earlier versions'}</Button>
      )}
      {editing && <WordingDialog open onClose={() => setEditing(null)} brand={editing.brand} channel={editing.channel} current={editing.current} config={config} />}
      {retiring && (
        <ConfirmDialog
          open
          tone="danger"
          title={`Retire version ${retiring.version}?`}
          confirmLabel="Retire"
          busy={retire.isPending}
          onConfirm={async () => {
            try {
              await retire.mutateAsync(retiring.id)
              toast.success('Wording retired')
            } catch (error) {
              toast.error('Couldn’t retire', error.message)
            }
            setRetiring(null)
          }}
          onClose={() => setRetiring(null)}
        >
          {labels.brand(retiring.brand)} stops collecting consent on this channel until a new version is saved. Consent already given
          with it stays valid.
        </ConfirmDialog>
      )}
    </div>
  )
}
