import { useId, useState } from 'react'
import { useAnnouncementPreview, useAnnouncements, useSendAnnouncement, useSendAnnouncementTest } from '../../api/help'
import { useConfirm } from '../../components/confirm/useConfirm'
import { MailIcon } from '../../components/icons'
import { useToast } from '../../components/toast/useToast'
import { Alert } from '../../components/ui/Alert'
import { Button } from '../../components/ui/Button'
import { Card, CardHeader } from '../../components/ui/Card'
import { Checkbox } from '../../components/ui/Checkbox'
import { EmptyState } from '../../components/ui/EmptyState'
import { FormField } from '../../components/ui/FormField'
import { Input } from '../../components/ui/Input'
import { Pill } from '../../components/ui/Pill'
import { Skeleton } from '../../components/ui/Skeleton'
import { Textarea } from '../../components/ui/Textarea'
import { useDebouncedValue } from '../../hooks/useDebouncedValue'
import { cn } from '../../lib/cn'
import { formatDateTime } from '../../lib/format'
import { focusRing } from '../../lib/styles'

const number = new Intl.NumberFormat('en-IN')
// Emails are white in every theme, so the preview is too.
const EMAIL_FRAME = 'h-[36rem] w-full rounded-control border border-line bg-white' // theme-ok: an email
const LIMITS = { subject: 150, body: 5000, buttonLabel: 40, buttonUrl: 500 }
const STATUS = {
  sending: { label: 'Sending', tone: 'sky' },
  sent: { label: 'Sent', tone: 'mint' },
  stopped: { label: 'Stopped', tone: 'rose' },
}
const EMPTY = { subject: '', body: '', buttonLabel: '', buttonUrl: '' }

/** The draft as the API takes it (empty optional fields left out). */
function toDraft(form, roleIds) {
  return {
    subject: form.subject.trim(),
    body: form.body.trim(),
    ...(form.buttonUrl.trim() ? { buttonUrl: form.buttonUrl.trim(), buttonLabel: form.buttonLabel.trim() || undefined } : {}),
    ...(roleIds.length ? { roleIds } : {}),
  }
}

function AudienceChoice({ roles, everyone, roleIds, onEveryone, onRoles }) {
  const toggle = (id) => onRoles(roleIds.includes(id) ? roleIds.filter((item) => item !== id) : [...roleIds, id])
  return (
    <fieldset className="flex flex-col gap-2.5">
      <legend className="mb-2 text-[0.8125rem] font-semibold text-ink-2">Who gets it</legend>
      <div role="radiogroup" className="flex flex-wrap gap-2">
        {[
          { key: true, label: 'Everyone' },
          { key: false, label: 'Chosen roles' },
        ].map((option) => (
          <button
            key={option.label}
            type="button"
            role="radio"
            aria-checked={everyone === option.key}
            onClick={() => onEveryone(option.key)}
            className={cn(
              'cursor-pointer rounded-xl border px-3.5 py-2 text-[0.84375rem] font-semibold transition-colors',
              focusRing,
              everyone === option.key ? 'border-focus bg-accent-tint text-accent-ink' : 'border-line bg-surface text-ink-2 hover:border-field-line hover:text-ink',
            )}
          >
            {option.label}
          </button>
        ))}
      </div>
      {!everyone && (
        <div className="grid gap-x-4 gap-y-2 rounded-xl border border-line p-3 sm:grid-cols-2">
          {roles.map((role) => (
            <label key={role.id} className="flex items-center gap-2 text-[0.8125rem] text-ink-2">
              <Checkbox checked={roleIds.includes(role.id)} onChange={() => toggle(role.id)} />
              {role.name}
            </label>
          ))}
        </div>
      )}
    </fieldset>
  )
}

function History({ items }) {
  if (!items.length) {
    return <EmptyState icon={MailIcon} title="Nothing sent yet" description="Announcements you send show here with how many people got them." />
  }
  return (
    <ul className="flex flex-col">
      {items.map((item) => {
        const status = STATUS[item.status] ?? STATUS.sent
        return (
          <li key={item.id} className="flex flex-col gap-1 border-b border-line-soft py-3 last:border-0">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold text-ink">{item.subject}</span>
              <Pill size="sm" tone={status.tone}>
                {status.label}
              </Pill>
            </div>
            <span className="text-[0.78125rem] text-muted">
              {formatDateTime(item.createdAt)}
              {item.sentBy && ` by ${item.sentBy}`} · {item.roles.length ? item.roles.map((role) => role.name).join(', ') : 'Everyone'} ·{' '}
              {item.status === 'sending'
                ? `${number.format(item.sent)} of ${number.format(item.total)} so far`
                : `${number.format(item.sent)} of ${number.format(item.total)} sent`}
              {item.failed > 0 && `, ${item.failed} failed`}
              {item.onWhatsNew && ' · On What’s new'}
            </span>
          </li>
        )
      })}
    </ul>
  )
}

/**
 * Developer → Emails → Announcements: write an update or a rollout note, preview it, send yourself
 * a test, then send it to everyone or chosen roles. Sent emails are listed below.
 */
export function AnnouncementsPanel() {
  const id = useId()
  const list = useAnnouncements()
  const data = list.data
  const test = useSendAnnouncementTest()
  const send = useSendAnnouncement()
  const confirm = useConfirm()
  const toast = useToast()
  const [form, setForm] = useState(EMPTY)
  const [everyone, setEveryone] = useState(true)
  const [roleIds, setRoleIds] = useState([])
  const [whatsNew, setWhatsNew] = useState(false)
  const [error, setError] = useState('')

  const chosen = everyone ? [] : roleIds
  const ready = form.subject.trim().length >= 3 && form.body.trim().length >= 3 && (everyone || roleIds.length > 0)
  const draft = toDraft(form, chosen)
  const previewDraft = useDebouncedValue(ready ? draft : null, 500)
  const preview = useAnnouncementPreview(previewDraft)
  const recipients = preview.data?.recipients

  const set = (key) => (event) => {
    setForm((current) => ({ ...current, [key]: event.target.value }))
    setError('')
  }

  function check() {
    if (form.subject.trim().length < 3) return 'Write a subject.'
    if (form.body.trim().length < 3) return 'Write the message.'
    if (!everyone && roleIds.length === 0) return 'Choose at least one role, or send to everyone.'
    return ''
  }

  async function sendTest() {
    const problem = check()
    if (problem) return setError(problem)
    try {
      const result = await test.mutateAsync(draft)
      toast.success('Test sent', `Check ${result.to}.`)
    } catch (err) {
      setError(err.message)
    }
  }

  async function sendAll() {
    const problem = check()
    if (problem) return setError(problem)
    const who = everyone ? 'everyone' : `${roleIds.length} ${roleIds.length === 1 ? 'role' : 'roles'}`
    const done = await confirm({
      title: `Send “${form.subject.trim()}” to ${recipients ? number.format(recipients) : who} people?`,
      body: 'It can’t be taken back once it goes out. Send yourself a test first if you haven’t.',
      confirmLabel: 'Send',
      action: () => send.mutateAsync({ ...draft, ...(everyone && whatsNew ? { whatsNew: true } : {}) }),
    })
    if (done) {
      toast.success('Sending', 'It goes out in the background; progress shows below.')
      setForm(EMPTY)
      setWhatsNew(false)
    }
  }

  return (
    <div className="flex flex-col gap-6">
      {list.isError && <Alert>{list.error.message}</Alert>}
      {data && !data.emailOn && <Alert tone="warning">Email isn’t set up on the server, so nothing can be sent.</Alert>}

      <div className="grid gap-6 xl:grid-cols-2">
        <Card className="gap-5">
          <CardHeader title="New announcement" subtitle="An important update or a rollout, by email to staff." />
          <FormField id={`${id}-subject`} label="Subject">
            <Input id={`${id}-subject`} value={form.subject} maxLength={LIMITS.subject} onChange={set('subject')} placeholder="e.g. New: record what was sold on every sale" />
          </FormField>
          <FormField
            id={`${id}-body`}
            label="Message"
            hint="A blank line starts a new paragraph. Start lines with “- ” for a list. **Two stars** make text bold."
          >
            <Textarea
              id={`${id}-body`}
              rows={9}
              value={form.body}
              maxLength={LIMITS.body}
              onChange={set('body')}
              placeholder={'From today, marking a lead **Sale** asks what was bought and the price.\n\n- Your sales are in My customers\n- Managers see their team’s'}
            />
          </FormField>
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField id={`${id}-link`} label="Button link (optional)" hint="A CRM page like /leads, or https://…">
              <Input id={`${id}-link`} value={form.buttonUrl} maxLength={LIMITS.buttonUrl} onChange={set('buttonUrl')} placeholder="/my-customers" />
            </FormField>
            <FormField id={`${id}-label`} label="Button text">
              <Input
                id={`${id}-label`}
                value={form.buttonLabel}
                maxLength={LIMITS.buttonLabel}
                onChange={set('buttonLabel')}
                placeholder="Open the CRM"
                disabled={!form.buttonUrl.trim()}
              />
            </FormField>
          </div>
          {data && (
            <AudienceChoice
              roles={data.roles}
              everyone={everyone}
              roleIds={roleIds}
              onEveryone={(value) => {
                setEveryone(value)
                setError('')
              }}
              onRoles={(ids) => {
                setRoleIds(ids)
                setError('')
              }}
            />
          )}
          <label className={cn('flex items-center gap-2 text-[0.8125rem]', everyone ? 'text-ink-2' : 'text-muted')}>
            <Checkbox checked={everyone && whatsNew} disabled={!everyone} onChange={(event) => setWhatsNew(event.target.checked)} />
            Also put it on What’s new in the Help tab {!everyone && '(only when sending to everyone)'}
          </label>
          {error && (
            <p role="alert" className="text-[0.8125rem] font-medium text-rose-ink">
              {error}
            </p>
          )}
          <div className="flex flex-wrap items-center gap-3">
            <Button variant="secondary" loading={test.isPending} onClick={sendTest}>
              Send me a test
            </Button>
            <Button onClick={sendAll} disabled={!data?.emailOn || data?.sending || !ready || recipients === 0}>
              {recipients ? `Send to ${number.format(recipients)} people` : 'Send'}
            </Button>
            {data?.sending && <span className="text-[0.8125rem] text-muted">Another announcement is still going out.</span>}
          </div>
        </Card>

        <Card className="gap-4">
          <CardHeader
            title="Preview"
            subtitle={
              recipients !== undefined && ready
                ? `${number.format(recipients)} ${recipients === 1 ? 'person has' : 'people have'} an email address and will get it.`
                : 'Write a subject and a message to see the email.'
            }
          />
          {preview.isError && ready ? (
            <Alert>{preview.error.message}</Alert>
          ) : preview.data && ready ? (
            <>
              <p className="text-[0.8125rem] text-muted">
                <span className="font-semibold text-ink">Subject:</span> {preview.data.subject}
              </p>
              <iframe title="Announcement preview" srcDoc={preview.data.html} sandbox="" className={EMAIL_FRAME} />
            </>
          ) : (
            <Skeleton className={cn('h-96 w-full rounded-control', !ready && 'animate-none')} />
          )}
        </Card>
      </div>

      <Card className="gap-2">
        <CardHeader title="Sent" subtitle="The last 50 announcements." />
        {data ? <History items={data.items} /> : <Skeleton className="h-24 w-full rounded-control" />}
      </Card>
    </div>
  )
}
