import { useId, useMemo, useState } from 'react'
import {
  useFaqAdmin,
  useHelpBotStats,
  useHelpQuestions,
  useMoveFaq,
  useSaveFaq,
  useSaveWhatsNew,
  useUpdateHelpQuestion,
  useWhatsNewAdmin,
} from '../../api/help'
import { PageHeader } from '../../components/PageHeader'
import { ArrowDownIcon, ArrowUpIcon, HelpIcon, PencilIcon, PlusIcon, SearchIcon, SparkleIcon } from '../../components/icons'
import { OrbiText } from '../../components/orbi/OrbiText'
import { useToast } from '../../components/toast/useToast'
import { Button } from '../../components/ui/Button'
import { Card, CardHeader } from '../../components/ui/Card'
import { Checkbox } from '../../components/ui/Checkbox'
import { Dialog } from '../../components/ui/Dialog'
import { EmptyState } from '../../components/ui/EmptyState'
import { FormField } from '../../components/ui/FormField'
import { Input } from '../../components/ui/Input'
import { Pagination } from '../../components/ui/Pagination'
import { Pill } from '../../components/ui/Pill'
import { Select } from '../../components/ui/Select'
import { Skeleton } from '../../components/ui/Skeleton'
import { Textarea } from '../../components/ui/Textarea'
import { useUrlParams } from '../../hooks/useUrlParams'
import { cn } from '../../lib/cn'
import { formatDate, formatRelativeTime } from '../../lib/format'
import { focusRing } from '../../lib/styles'

const number = new Intl.NumberFormat('en-IN')

// Who a question or note is for: a few ready-made groups of permissions (anything else shows as
// "Custom" and is kept as it is).
const AUDIENCES = [
  { key: 'everyone', label: 'Everyone', permissions: [] },
  { key: 'leads', label: 'People who work leads', permissions: ['lead.view'] },
  { key: 'lead-update', label: 'People who update leads', permissions: ['lead.update'] },
  { key: 'ivr', label: 'IVR desk', permissions: ['ivr.desk.work', 'ivr.desk.manage'] },
  { key: 'field', label: 'Field staff', permissions: ['visit.field'] },
  { key: 'visits', label: 'Field managers', permissions: ['visit.view', 'visit.manage'] },
  { key: 'service', label: 'Service team', permissions: ['service.work', 'service.manage'] },
  { key: 'customers', label: 'Customers and warranties', permissions: ['customer.view', 'customer.manage'] },
  { key: 'admins', label: 'Admins (users and roles)', permissions: ['user.view', 'user.manage'] },
  { key: 'developer', label: 'Developer only', permissions: ['feedback.manage'] },
]

const sameSet = (a, b) => a.length === b.length && a.every((item) => b.includes(item))
function audienceOf(permissions = []) {
  return AUDIENCES.find((audience) => sameSet(audience.permissions, permissions)) ?? null
}
const audienceLabel = (permissions) => audienceOf(permissions)?.label ?? `Custom: ${permissions.join(', ')}`

/** "Who sees it": the ready-made groups, plus the item's own list when it's something else. */
function AudienceSelect({ id, value, onChange }) {
  const match = audienceOf(value)
  return (
    <Select
      id={id}
      value={match ? match.key : 'custom'}
      onChange={(event) => {
        const picked = AUDIENCES.find((audience) => audience.key === event.target.value)
        if (picked) onChange(picked.permissions)
      }}
    >
      {AUDIENCES.map((audience) => (
        <option key={audience.key} value={audience.key}>
          {audience.label}
        </option>
      ))}
      {!match && <option value="custom">Custom: {value.join(', ')}</option>}
    </Select>
  )
}

const ANSWER_HINT = 'Plain words, button names exactly as on screen. **Bold** for buttons; lines starting with "- " become a list.'

// ---- FAQs -------------------------------------------------------------------------------------------

function FaqDialog({ draft, groups, onClose, onSaved }) {
  const save = useSaveFaq()
  const toast = useToast()
  const ids = useId()
  const [form, setForm] = useState(() => ({
    group: draft.group ?? groups[0]?.key ?? '',
    question: draft.question ?? '',
    answer: draft.answer ?? '',
    permissions: draft.permissions ?? [],
  }))
  const set = (key) => (event) => setForm((current) => ({ ...current, [key]: event.target.value }))

  async function submit(event) {
    event.preventDefault()
    try {
      await save.mutateAsync({ id: draft.id, ...form })
      toast.success(draft.id ? 'Saved' : 'Question added', 'Staff see it on the Help page, and the help bot uses it.')
      onSaved?.()
      onClose()
    } catch (error) {
      toast.error("Couldn't save", error.message)
    }
  }

  return (
    <Dialog
      open
      onClose={onClose}
      busy={save.isPending}
      dismissOnBackdrop={false}
      size="lg"
      title={draft.id ? 'Edit question' : 'Add a question'}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={save.isPending}>
            Cancel
          </Button>
          <Button type="submit" form={`${ids}-form`} loading={save.isPending}>
            {draft.id ? 'Save' : 'Add question'}
          </Button>
        </>
      }
    >
      <form id={`${ids}-form`} onSubmit={submit} className="flex flex-col gap-4 px-6 py-5">
        <div className="grid gap-4 sm:grid-cols-2">
          <FormField id={`${ids}-group`} label="Group">
            <Select id={`${ids}-group`} value={form.group} onChange={set('group')}>
              {groups.map((group) => (
                <option key={group.key} value={group.key}>
                  {group.title}
                </option>
              ))}
            </Select>
          </FormField>
          <FormField id={`${ids}-who`} label="Who sees it">
            <AudienceSelect
              id={`${ids}-who`}
              value={form.permissions}
              onChange={(permissions) => setForm((current) => ({ ...current, permissions }))}
            />
          </FormField>
        </div>
        <FormField id={`${ids}-q`} label="Question">
          <Input id={`${ids}-q`} value={form.question} maxLength={200} required minLength={3} onChange={set('question')} data-autofocus />
        </FormField>
        <FormField id={`${ids}-a`} label="Answer" hint={ANSWER_HINT}>
          <Textarea id={`${ids}-a`} rows={8} value={form.answer} maxLength={4000} required minLength={3} onChange={set('answer')} />
        </FormField>
      </form>
    </Dialog>
  )
}

function FaqRow({ item, first, last, onEdit }) {
  const save = useSaveFaq()
  const move = useMoveFaq()
  const toast = useToast()
  const fail = (error) => toast.error("Couldn't save", error.message)
  return (
    <li className={cn('flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-start', item.hidden && 'opacity-60')}>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[0.875rem] font-semibold text-ink">{item.question}</span>
          {item.hidden && (
            <Pill tone="neutral" size="sm">
              Hidden
            </Pill>
          )}
        </div>
        <span className="text-[0.75rem] text-muted">{audienceLabel(item.permissions)}</span>
      </div>
      <div className="flex flex-none items-center gap-1">
        <Button
          variant="ghost"
          size="sm"
          aria-label={`Move up: ${item.question}`}
          disabled={first || move.isPending}
          onClick={() => move.mutate({ id: item.id, direction: 'up' }, { onError: fail })}
        >
          <ArrowUpIcon size={15} />
        </Button>
        <Button
          variant="ghost"
          size="sm"
          aria-label={`Move down: ${item.question}`}
          disabled={last || move.isPending}
          onClick={() => move.mutate({ id: item.id, direction: 'down' }, { onError: fail })}
        >
          <ArrowDownIcon size={15} />
        </Button>
        <Button variant="ghost" size="sm" className="gap-1.5" onClick={() => onEdit(item)}>
          <PencilIcon size={14} />
          Edit
        </Button>
        <Button
          variant="ghost"
          size="sm"
          loading={save.isPending}
          onClick={() => save.mutate({ id: item.id, hidden: !item.hidden }, { onError: fail })}
        >
          {item.hidden ? 'Show' : 'Hide'}
        </Button>
      </div>
    </li>
  )
}

function FaqTab({ onEdit }) {
  const faqs = useFaqAdmin()
  const [search, setSearch] = useState('')
  const [showHidden, setShowHidden] = useState(false)
  const searchId = useId()
  const hiddenId = useId()
  const data = faqs.data

  const groups = useMemo(() => {
    if (!data) return []
    const words = search.trim().toLowerCase()
    return data.groups
      .map((group) => {
        const all = data.items.filter((item) => item.group === group.key)
        const shown = all.filter(
          (item) =>
            (showHidden || !item.hidden) &&
            (!words || `${item.question} ${item.answer}`.toLowerCase().includes(words)),
        )
        return { ...group, all, shown }
      })
      .filter((group) => group.shown.length > 0)
  }, [data, search, showHidden])

  if (faqs.isPending) return <Skeleton className="h-64 w-full rounded-section" />
  const hiddenCount = data.items.filter((item) => item.hidden).length

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <label htmlFor={searchId} className="sr-only">
          Search the questions
        </label>
        <div className="relative w-full max-w-sm">
          <SearchIcon size={17} className="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 text-muted" />
          <Input id={searchId} value={search} placeholder="Search the questions" className="pl-10" onChange={(event) => setSearch(event.target.value)} />
        </div>
        {hiddenCount > 0 && (
          <label htmlFor={hiddenId} className="flex items-center gap-2 text-[0.84375rem] text-ink-2">
            <Checkbox id={hiddenId} checked={showHidden} onChange={(event) => setShowHidden(event.target.checked)} />
            Show hidden ({hiddenCount})
          </label>
        )}
        <Button className="ml-auto gap-2" onClick={() => onEdit({})}>
          <PlusIcon size={16} />
          Add a question
        </Button>
      </div>
      {groups.length === 0 && (
        <Card>
          <EmptyState icon={HelpIcon} title="No questions match" description="Try other words, or add a question." />
        </Card>
      )}
      {groups.map((group) => (
        <Card key={group.key} className="gap-0 p-0">
          <h2 className="border-b border-line px-4 py-3 text-[0.8125rem] font-bold tracking-wide text-muted uppercase">
            {group.title} <span className="font-semibold normal-case">· {group.shown.length}</span>
          </h2>
          <ul className="divide-y divide-line">
            {group.shown.map((item) => (
              <FaqRow
                key={item.id}
                item={item}
                first={group.all[0]?.id === item.id}
                last={group.all.at(-1)?.id === item.id}
                onEdit={onEdit}
              />
            ))}
          </ul>
        </Card>
      ))}
    </div>
  )
}

// ---- What's new -------------------------------------------------------------------------------------

function NoteDialog({ draft, onClose }) {
  const save = useSaveWhatsNew()
  const toast = useToast()
  const ids = useId()
  const [form, setForm] = useState(() => ({
    title: draft.title ?? '',
    body: draft.body ?? '',
    permissions: draft.permissions ?? [],
  }))
  const set = (key) => (event) => setForm((current) => ({ ...current, [key]: event.target.value }))

  async function submit(event) {
    event.preventDefault()
    try {
      await save.mutateAsync({ id: draft.id, ...form })
      toast.success(draft.id ? 'Saved' : 'Posted', draft.id ? undefined : 'Staff see a "new" tag on Help in the sidebar.')
      onClose()
    } catch (error) {
      toast.error("Couldn't save", error.message)
    }
  }

  return (
    <Dialog
      open
      onClose={onClose}
      busy={save.isPending}
      dismissOnBackdrop={false}
      size="lg"
      title={draft.id ? 'Edit note' : 'Post a note'}
      description={draft.id ? undefined : 'It goes out now, to everyone it’s for.'}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={save.isPending}>
            Cancel
          </Button>
          <Button type="submit" form={`${ids}-form`} loading={save.isPending}>
            {draft.id ? 'Save' : 'Post'}
          </Button>
        </>
      }
    >
      <form id={`${ids}-form`} onSubmit={submit} className="flex flex-col gap-4 px-6 py-5">
        <FormField id={`${ids}-title`} label="Title">
          <Input id={`${ids}-title`} value={form.title} maxLength={120} required minLength={3} onChange={set('title')} data-autofocus />
        </FormField>
        <FormField id={`${ids}-who`} label="Who sees it">
          <AudienceSelect
            id={`${ids}-who`}
            value={form.permissions}
            onChange={(permissions) => setForm((current) => ({ ...current, permissions }))}
          />
        </FormField>
        <FormField id={`${ids}-body`} label="What changed" hint={ANSWER_HINT}>
          <Textarea id={`${ids}-body`} rows={7} value={form.body} maxLength={4000} required minLength={3} onChange={set('body')} />
        </FormField>
      </form>
    </Dialog>
  )
}

function WhatsNewTab() {
  const notes = useWhatsNewAdmin()
  const save = useSaveWhatsNew()
  const toast = useToast()
  const [editing, setEditing] = useState(null)

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <p className="text-[0.84375rem] text-muted">Short notes after an update. They show on the Help page, newest first.</p>
        <Button className="ml-auto gap-2" onClick={() => setEditing({})}>
          <PlusIcon size={16} />
          Post a note
        </Button>
      </div>
      {notes.isPending && <Skeleton className="h-48 w-full rounded-section" />}
      {notes.data?.length === 0 && (
        <Card>
          <EmptyState icon={SparkleIcon} title="No notes yet" description="Post one after an update so staff know what changed." />
        </Card>
      )}
      {notes.data?.map((note) => (
        <Card key={note.id} className={cn('gap-2 px-5 py-4', note.hidden && 'opacity-60')}>
          <div className="flex flex-wrap items-start gap-2">
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-[0.9375rem] font-bold text-ink">{note.title}</h3>
                {note.hidden && (
                  <Pill tone="neutral" size="sm">
                    Hidden
                  </Pill>
                )}
              </div>
              <span className="text-[0.75rem] text-muted">
                {formatDate(note.publishedAt)} · {audienceLabel(note.permissions)}
              </span>
            </div>
            <Button variant="ghost" size="sm" className="gap-1.5" onClick={() => setEditing(note)}>
              <PencilIcon size={14} />
              Edit
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={() =>
                save.mutate(
                  { id: note.id, hidden: !note.hidden },
                  { onError: (error) => toast.error("Couldn't save", error.message) },
                )
              }
            >
              {note.hidden ? 'Show' : 'Hide'}
            </Button>
          </div>
          <div className="text-[0.84375rem] text-ink-2">
            <OrbiText text={note.body} />
          </div>
        </Card>
      ))}
      {editing && <NoteDialog draft={editing} onClose={() => setEditing(null)} />}
    </div>
  )
}

// ---- The help bot -----------------------------------------------------------------------------------

const QUESTION_STATUSES = [
  { key: 'new', label: 'New' },
  { key: 'added', label: 'Added to FAQ' },
  { key: 'dismissed', label: 'Dismissed' },
  { key: 'all', label: 'All' },
]
const REASONS = { cant_help: "Couldn't help", not_helpful: 'Not helpful (👎)', other: 'Sent by them' }
const percent = (part, whole) => (whole ? `${Math.round((part / whole) * 100)}%` : '–')

function Count({ label, value, hint }) {
  return (
    <div className="flex flex-col gap-1 rounded-control border border-line px-4 py-3.5">
      <span className="text-[0.75rem] font-semibold text-muted">{label}</span>
      <span className="text-2xl font-bold tabular-nums">{value}</span>
      {hint && <span className="text-[0.75rem] text-muted">{hint}</span>}
    </div>
  )
}

function BotTab({ onAddToFaq }) {
  const [params, update] = useUrlParams()
  const [days, setDays] = useState(30)
  const daysId = useId()
  const status = params.get('status') ?? 'new'
  const page = Number(params.get('page') ?? 1)
  const stats = useHelpBotStats(days)
  const questions = useHelpQuestions({ status: status === 'all' ? undefined : status, page, limit: 20 })
  const setStatus = useUpdateHelpQuestion()
  const toast = useToast()
  const s = stats.data
  const data = questions.data

  return (
    <div className="flex flex-col gap-5">
      <Card className="gap-4">
        <CardHeader
          title="How the help bot is doing"
          subtitle="Counts only. A question is kept only when the person presses “Send this question to the developer”."
          action={
            <>
              <label htmlFor={daysId} className="sr-only">
                Period
              </label>
              <Select id={daysId} variant="filter" wrapperClassName="w-40" value={days} onChange={(event) => setDays(Number(event.target.value))}>
                <option value={7}>Last 7 days</option>
                <option value={30}>Last 30 days</option>
                <option value={90}>Last 90 days</option>
              </Select>
            </>
          }
        />
        {stats.isPending ? (
          <Skeleton className="h-24 w-full rounded-control" />
        ) : (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
            <Count label="Questions asked" value={number.format(s.asked)} />
            <Count label="Couldn’t help" value={number.format(s.couldntHelp)} hint={`${percent(s.couldntHelp, s.asked)} of questions`} />
            <Count label="Helped 👍" value={number.format(s.up)} />
            <Count label="Didn’t help 👎" value={number.format(s.down)} />
            <Count label="Sent to you" value={number.format(s.shared)} hint={s.waiting ? `${number.format(s.waiting)} waiting` : 'None waiting'} />
          </div>
        )}
      </Card>

      <div className="flex flex-wrap items-center gap-2">
        {QUESTION_STATUSES.map((item) => {
          const active = status === item.key
          const count = data?.counts?.[item.key]
          return (
            <button
              key={item.key}
              type="button"
              aria-pressed={active}
              // "New" is the default, so it has no ?status= of its own.
              onClick={() => update({ status: item.key === 'new' ? '' : item.key })}
              className={cn(
                'rounded-full border px-3 py-1.5 text-[0.8125rem] font-semibold transition-colors',
                active ? 'border-accent bg-accent-tint text-accent-ink' : 'border-line bg-surface text-ink-2 hover:bg-page',
                focusRing,
              )}
            >
              {item.label}
              {count ? ` · ${count}` : ''}
            </button>
          )
        })}
      </div>

      {questions.isPending && <Skeleton className="h-40 w-full rounded-section" />}
      {data && data.items.length === 0 && (
        <Card>
          <EmptyState
            icon={HelpIcon}
            title="Nothing here"
            description="When the help bot can’t answer, people can send you their question. It shows up here."
          />
        </Card>
      )}
      {data?.items.map((item) => (
        <Card key={item.id} className="gap-3 px-5 py-4">
          <div className="flex flex-wrap items-start gap-2">
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <p className="text-[0.9375rem] font-semibold text-ink">“{item.question}”</p>
              <span className="text-[0.75rem] text-muted">
                {[item.user?.name, item.user?.role, formatRelativeTime(item.createdAt)].filter(Boolean).join(' · ')}
              </span>
            </div>
            <Pill tone={item.reason === 'cant_help' ? 'peach' : 'sun'} size="sm">
              {REASONS[item.reason] ?? item.reason}
            </Pill>
          </div>
          {item.answer && (
            <details className="rounded-control bg-page px-3.5 py-2.5 text-[0.8125rem] text-ink-2">
              <summary className={cn('cursor-pointer font-semibold text-ink-3', focusRing)}>The bot’s answer</summary>
              <div className="mt-2">
                <OrbiText text={item.answer} />
              </div>
            </details>
          )}
          <div className="flex flex-wrap items-center gap-2">
            {item.status !== 'added' && (
              <Button size="sm" variant="soft" className="gap-1.5" onClick={() => onAddToFaq(item)}>
                <PlusIcon size={14} />
                Add to FAQ
              </Button>
            )}
            {item.status === 'new' ? (
              <Button
                size="sm"
                variant="ghost"
                onClick={() =>
                  setStatus.mutate({ id: item.id, status: 'dismissed' }, { onError: (error) => toast.error("Couldn't save", error.message) })
                }
              >
                Dismiss
              </Button>
            ) : (
              <>
                <Pill tone={item.status === 'added' ? 'mint' : 'neutral'} size="sm">
                  {QUESTION_STATUSES.find((entry) => entry.key === item.status)?.label}
                </Pill>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() =>
                    setStatus.mutate({ id: item.id, status: 'new' }, { onError: (error) => toast.error("Couldn't save", error.message) })
                  }
                >
                  Back to new
                </Button>
              </>
            )}
          </div>
        </Card>
      ))}
      {data && data.total > data.limit && (
        <Pagination page={data.page} limit={data.limit} total={data.total} onPageChange={(next) => update({ page: String(next) })} itemLabel="questions" />
      )}
    </div>
  )
}

// ---- Page -------------------------------------------------------------------------------------------

const TABS = [
  { key: 'faq', label: 'Questions and answers' },
  { key: 'news', label: 'What’s new' },
  { key: 'bot', label: 'Help bot' },
]

/**
 * Developer → Help content: the Help page's FAQs and What's new (edited here; help-faq.md and
 * whats-new.md were the starting set), and what the help bot couldn't answer.
 */
export function HelpContentPage() {
  const [params, update] = useUrlParams()
  const tab = TABS.some((item) => item.key === params.get('tab')) ? params.get('tab') : 'faq'
  const faqs = useFaqAdmin()
  const setStatus = useUpdateHelpQuestion()
  // { draft, fromQuestion }: the question being added or edited.
  const [editing, setEditing] = useState(null)

  function addToFaq(question) {
    update({ tab: 'faq' })
    setEditing({ draft: { question: question.question }, fromQuestion: question.id })
  }

  return (
    <div className="flex flex-col gap-5">
      <PageHeader title="Help content" eyebrow="Developer · what staff see on the Help page" />
      <div
        role="tablist"
        aria-label="Help content"
        className="flex w-fit max-w-full gap-1 overflow-x-auto rounded-control border border-line bg-surface p-1 shadow-xs scrollbar-thin"
      >
        {TABS.map((item) => (
          <button
            key={item.key}
            type="button"
            role="tab"
            aria-selected={tab === item.key}
            onClick={() => update({ tab: item.key === 'faq' ? '' : item.key })}
            className={cn(
              'flex h-10 flex-none items-center rounded-[10px] px-4 text-[0.84375rem] font-semibold whitespace-nowrap transition-colors',
              focusRing,
              tab === item.key ? 'bg-accent text-white' : 'text-ink-3 hover:text-ink',
            )}
          >
            {item.label}
          </button>
        ))}
      </div>

      {tab === 'faq' && <FaqTab onEdit={(item) => setEditing({ draft: item })} />}
      {tab === 'news' && <WhatsNewTab />}
      {tab === 'bot' && <BotTab onAddToFaq={addToFaq} />}

      {editing && faqs.data && (
        <FaqDialog
          draft={editing.draft}
          groups={faqs.data.groups}
          onClose={() => setEditing(null)}
          onSaved={() => editing.fromQuestion && setStatus.mutate({ id: editing.fromQuestion, status: 'added' })}
        />
      )}
    </div>
  )
}
