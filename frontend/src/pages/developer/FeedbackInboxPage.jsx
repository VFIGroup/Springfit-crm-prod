import { useEffect, useId, useState } from 'react'
import { useChatPeople } from '../../api/chat'
import { useAuth } from '../../auth/useAuth'
import { feedbackScreenshotLink, useFeedbackInbox, useHelpContact, useSetHelpContact, useUpdateFeedback } from '../../api/help'
import { PageHeader } from '../../components/PageHeader'
import { LightbulbIcon } from '../../components/icons'
import { useToast } from '../../components/toast/useToast'
import { Button } from '../../components/ui/Button'
import { Card } from '../../components/ui/Card'
import { EmptyState } from '../../components/ui/EmptyState'
import { FormField } from '../../components/ui/FormField'
import { Pagination } from '../../components/ui/Pagination'
import { Pill } from '../../components/ui/Pill'
import { Select } from '../../components/ui/Select'
import { Skeleton } from '../../components/ui/Skeleton'
import { Textarea } from '../../components/ui/Textarea'
import { useUrlParams } from '../../hooks/useUrlParams'
import { cn } from '../../lib/cn'
import { formatDateTime, formatRelativeTime } from '../../lib/format'
import { focusRing } from '../../lib/styles'
import { FEEDBACK_STATUS, FEEDBACK_STATUS_ORDER, FEEDBACK_TYPES } from '../help/helpFormat'

const typeLabel = (key) => FEEDBACK_TYPES.find((type) => type.key === key)?.label ?? key

function FeedbackItem({ item, highlighted }) {
  const update = useUpdateFeedback()
  const toast = useToast()
  const ids = useId()
  const [reply, setReply] = useState(item.reply ?? '')
  const status = FEEDBACK_STATUS[item.status] ?? FEEDBACK_STATUS.new

  async function save(changes, done) {
    try {
      await update.mutateAsync({ id: item.id, ...changes })
      if (done) toast.success(done)
    } catch (error) {
      toast.error("Couldn't save", error.message)
    }
  }

  async function openShot() {
    try {
      window.open(await feedbackScreenshotLink(item.id), '_blank', 'noopener')
    } catch (error) {
      toast.error("Couldn't open the picture", error.message)
    }
  }

  return (
    <Card id={`feedback-${item.id}`} className={cn('gap-3 px-5 py-4.5', highlighted && 'ring-2 ring-accent')}>
      <div className="flex flex-wrap items-center gap-2">
        <Pill tone={item.type === 'problem' ? 'rose' : item.type === 'suggestion' ? 'lavender' : 'sky'} size="sm">
          {typeLabel(item.type)}
        </Pill>
        <h2 className="text-[0.96875rem] font-bold">{item.title}</h2>
        <Pill tone={status.tone} size="sm">
          {status.label}
        </Pill>
      </div>
      <p className="text-[0.78125rem] text-muted">
        {[item.from?.name, item.from?.role, item.from?.team].filter(Boolean).join(' · ')}
        {' · '}
        <span title={formatDateTime(item.createdAt)}>{formatRelativeTime(item.createdAt)}</span>
        {item.page && ` · about ${item.page}`}
      </p>
      {item.details && <p className="text-[0.875rem] whitespace-pre-wrap text-ink-2">{item.details}</p>}
      {item.hasScreenshot && (
        <button type="button" className={cn('w-fit text-[0.8125rem] font-semibold text-accent-ink hover:underline', focusRing)} onClick={openShot}>
          Open the screenshot
        </button>
      )}
      <div className="grid gap-3 border-t border-line pt-3 sm:grid-cols-[11rem_1fr]">
        <FormField id={`${ids}-status`} label="Status">
          <Select
            id={`${ids}-status`}
            value={item.status}
            disabled={update.isPending}
            onChange={(event) => save({ status: event.target.value })}
          >
            {FEEDBACK_STATUS_ORDER.map((key) => (
              <option key={key} value={key}>
                {FEEDBACK_STATUS[key].label}
              </option>
            ))}
          </Select>
        </FormField>
        <FormField id={`${ids}-reply`} label="Reply" hint="The sender sees it under My feedback and gets a notification.">
          <Textarea id={`${ids}-reply`} rows={2} maxLength={2000} value={reply} onChange={(event) => setReply(event.target.value)} />
        </FormField>
      </div>
      {reply.trim() !== (item.reply ?? '') && (
        <div className="flex justify-end">
          <Button size="sm" loading={update.isPending} onClick={() => save({ reply }, 'Reply sent')}>
            Send reply
          </Button>
        </div>
      )}
    </Card>
  )
}

function HelpContactCard() {
  const { user } = useAuth()
  const contact = useHelpContact()
  const people = useChatPeople('')
  const setContact = useSetHelpContact()
  const toast = useToast()
  const id = useId()
  return (
    <Card className="gap-2 px-5 py-4">
      <FormField
        id={id}
        label="“Message the developer” opens a chat with"
        hint="Shown on the Help page and in the welcome email. You can also choose yourself."
      >
        <Select
          id={id}
          value={contact.data?.id ?? ''}
          disabled={setContact.isPending || !people.data}
          onChange={async (event) => {
            try {
              const saved = await setContact.mutateAsync(event.target.value)
              toast.success('Help contact saved', saved.name)
            } catch (error) {
              toast.error("Couldn't save", error.message)
            }
          }}
        >
          {[
            ...(user ? [{ id: user.id, name: `${user.name} (you)` }] : []),
            ...(contact.data && contact.data.id !== user?.id && !people.data?.some((person) => person.id === contact.data.id)
              ? [contact.data]
              : []),
            ...(people.data ?? []).filter((person) => person.id !== user?.id),
          ].map((person) => (
            <option key={person.id} value={person.id}>
              {person.name}
            </option>
          ))}
        </Select>
      </FormField>
    </Card>
  )
}

/** Developer → Feedback: everything sent from the Help page, newest first. */
export function FeedbackInboxPage() {
  const [params, update] = useUrlParams()
  const status = params.get('status') ?? ''
  const type = params.get('type') ?? ''
  const page = Number(params.get('page') ?? 1)
  const highlighted = params.get('item')
  const inbox = useFeedbackInbox({ status: status || undefined, type: type || undefined, page, limit: 20 })
  const data = inbox.data
  const typeId = useId()

  useEffect(() => {
    if (highlighted && data) document.getElementById(`feedback-${highlighted}`)?.scrollIntoView({ block: 'center' })
  }, [highlighted, data])

  return (
    <div className="flex flex-col gap-5">
      <PageHeader title="Feedback" eyebrow="Developer · from the Help page" />
      <HelpContactCard />
      <div className="flex flex-wrap items-center gap-2">
        {['', ...FEEDBACK_STATUS_ORDER].map((key) => {
          const active = status === key
          const count = key ? data?.counts?.[key] : undefined
          return (
            <button
              key={key || 'all'}
              type="button"
              aria-pressed={active}
              onClick={() => update({ status: key })}
              className={cn(
                'rounded-full border px-3 py-1.5 text-[0.8125rem] font-semibold transition-colors',
                active ? 'border-accent bg-accent-tint text-accent-ink' : 'border-line bg-surface text-ink-2 hover:bg-page',
                focusRing,
              )}
            >
              {key ? FEEDBACK_STATUS[key].label : 'All'}
              {count ? ` · ${count}` : ''}
            </button>
          )
        })}
        <label htmlFor={typeId} className="sr-only">
          Type
        </label>
        <Select id={typeId} wrapperClassName="ml-auto w-44" value={type} onChange={(event) => update({ type: event.target.value })}>
          <option value="">Every type</option>
          {FEEDBACK_TYPES.map((item) => (
            <option key={item.key} value={item.key}>
              {item.label}
            </option>
          ))}
        </Select>
      </div>

      {inbox.isPending && <Skeleton className="h-40 w-full rounded-section" />}
      {data && data.items.length === 0 && (
        <Card>
          <EmptyState icon={LightbulbIcon} title="Nothing here" description="Feedback from the Help page shows up here, and you get an email for each one." />
        </Card>
      )}
      {data?.items.map((item) => (
        <FeedbackItem key={`${item.id}-${item.reply ?? ''}`} item={item} highlighted={item.id === highlighted} />
      ))}
      {data && data.total > data.limit && (
        <Pagination
          page={data.page}
          limit={data.limit}
          total={data.total}
          onPageChange={(next) => update({ page: String(next) })}
          itemLabel="items"
        />
      )}
    </div>
  )
}
