import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router'
import { useOpenDirectChat } from '../../api/chat'
import {
  feedbackScreenshotLink,
  useHelpContact,
  useHelpFaq,
  useMarkWhatsNewSeen,
  useMyFeedback,
  useRateBotAnswer,
  useSendFeedback,
  useShareBotQuestion,
  useWhatsNew,
} from '../../api/help'
import { useOrbiAsk, useOrbiStatus } from '../../api/orbi'
import { useAuth } from '../../auth/useAuth'
import { PageHeader } from '../../components/PageHeader'
import {
  ChatIcon,
  CloseIcon,
  HelpIcon,
  LightbulbIcon,
  MapIcon,
  SearchIcon,
  SparkleIcon,
  SendIcon,
  ThumbDownIcon,
  ThumbUpIcon,
} from '../../components/icons'
import { OrbiText } from '../../components/orbi/OrbiText'
import { openTour } from '../../components/tour/tourEvents'
import { useToast } from '../../components/toast/useToast'
import { Button } from '../../components/ui/Button'
import { Card, CardHeader } from '../../components/ui/Card'
import { FormField } from '../../components/ui/FormField'
import { Input } from '../../components/ui/Input'
import { Pill } from '../../components/ui/Pill'
import { Select } from '../../components/ui/Select'
import { Skeleton } from '../../components/ui/Skeleton'
import { Textarea } from '../../components/ui/Textarea'
import { cn } from '../../lib/cn'
import { formatDate, formatRelativeTime } from '../../lib/format'
import { focusRing } from '../../lib/styles'
import { FEEDBACK_STATUS, FEEDBACK_TYPES } from './helpFormat'

/** "Message the developer": opens (or starts) the direct chat with the help contact in Messages. */
function useMessageDeveloper() {
  const { user } = useAuth()
  const contact = useHelpContact()
  const openDirect = useOpenDirectChat()
  const navigate = useNavigate()
  const toast = useToast()
  const person = contact.data
  return {
    person,
    isSelf: Boolean(person && person.id === user?.id),
    pending: openDirect.isPending,
    async open() {
      try {
        const chat = await openDirect.mutateAsync(person.id)
        navigate(`/messages/${chat.id}`)
      } catch (error) {
        toast.error("Couldn't open the chat", error.message)
      }
    },
  }
}

function MessageDeveloperButton({ developer, variant = 'secondary', size, className }) {
  if (!developer.person || developer.isSelf) return null
  return (
    <Button variant={variant} size={size} className={cn('gap-2', className)} loading={developer.pending} onClick={developer.open}>
      <ChatIcon size={16} />
      Message {developer.person.name.split(' ')[0]} (developer)
    </Button>
  )
}

// ---- FAQs ----------------------------------------------------------------------------------------

function Faqs() {
  const faq = useHelpFaq()
  const [query, setQuery] = useState('')
  const searchId = useId()
  const groups = useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean)
    if (!faq.data || words.length === 0) return faq.data ?? []
    return faq.data
      .map((group) => ({
        ...group,
        questions: group.questions.filter((entry) => {
          const text = `${entry.question} ${entry.answer}`.toLowerCase()
          return words.every((word) => text.includes(word))
        }),
      }))
      .filter((group) => group.questions.length > 0)
  }, [faq.data, query])

  return (
    <Card className="gap-4">
      <CardHeader title="Questions and answers" subtitle="The questions people ask most, for the parts of the CRM you use." />
      <div className="relative">
        <SearchIcon size={16} className="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 text-muted" />
        <label htmlFor={searchId} className="sr-only">
          Search the questions
        </label>
        <Input
          id={searchId}
          type="search"
          className="pl-10"
          placeholder="Search, e.g. password, WhatsApp, call-back"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      </div>
      {faq.isPending && <Skeleton className="h-48 w-full rounded-control" />}
      {faq.data && groups.length === 0 && (
        <p className="text-[0.84375rem] text-muted">Nothing matches. Try other words, or ask the help bot.</p>
      )}
      <div className="flex flex-col gap-5">
        {groups.map((group) => (
          <section key={group.key} className="flex flex-col gap-1.5">
            <h3 className="text-[0.6875rem] font-bold tracking-widest text-muted uppercase">{group.title}</h3>
            <div className="flex flex-col divide-y divide-line-soft rounded-control border border-line">
              {group.questions.map((entry) => (
                <details key={entry.id} className="group" open={query.length > 2}>
                  <summary
                    className={cn(
                      'flex cursor-pointer list-none items-center justify-between gap-3 px-4 py-3 text-[0.875rem] font-semibold',
                      '[&::-webkit-details-marker]:hidden',
                      focusRing,
                    )}
                  >
                    {entry.question}
                    <span aria-hidden="true" className="text-muted transition-transform group-open:rotate-45">
                      +
                    </span>
                  </summary>
                  <div className="px-4 pb-3.5 text-[0.84375rem] text-ink-2">
                    <OrbiText text={entry.answer} />
                  </div>
                </details>
              ))}
            </div>
          </section>
        ))}
      </div>
    </Card>
  )
}

// ---- The help bot ----------------------------------------------------------------------------------

const newId = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`)

function HelpBot({ developer }) {
  const status = useOrbiStatus()
  const ask = useOrbiAsk()
  const rateAnswer = useRateBotAnswer()
  const shareQuestion = useShareBotQuestion()
  const toast = useToast()
  const [messages, setMessages] = useState([])
  const [draft, setDraft] = useState('')
  const listRef = useRef(null)
  const inputId = useId()

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: 'smooth' })
  }, [messages, ask.isPending])

  function send(event) {
    event.preventDefault()
    const text = draft.trim()
    if (!text || ask.isPending) return
    const next = [...messages.filter((message) => !message.error), { id: newId(), role: 'user', text }]
    setMessages(next)
    setDraft('')
    ask.mutate(
      { mode: 'help', page: '/help', messages: next.map(({ role, text: body }) => ({ role, text: body })) },
      {
        onSuccess: (data) =>
          setMessages((current) => [
            ...current,
            {
              id: newId(),
              role: 'assistant',
              text: data.text,
              needPerson: Boolean(data.needPerson),
              runId: data.runId ?? null,
              question: text,
            },
          ]),
        onError: (error) =>
          setMessages((current) => [
            ...current,
            { id: newId(), role: 'assistant', text: error.message, error: true, needPerson: true, question: text },
          ]),
      },
    )
  }

  const update = (id, changes) =>
    setMessages((current) => current.map((message) => (message.id === id ? { ...message, ...changes } : message)))
  const rate = (message, value) => {
    update(message.id, { rating: value })
    // Counted for the developer (no text is kept); a failure here isn't worth bothering anyone.
    if (message.runId) rateAnswer.mutate({ runId: message.runId, value })
  }
  const share = (message) =>
    shareQuestion.mutate(
      { runId: message.runId, question: message.question, answer: message.error ? undefined : message.text },
      {
        onSuccess: () => update(message.id, { shared: true }),
        onError: (error) => toast.error("Couldn't send it", error.message),
      },
    )

  if (status.data && !status.data.helpBot) {
    return (
      <Card className="gap-3">
        <CardHeader title="Ask the help bot" />
        <p className="text-[0.84375rem] text-muted">The help bot isn’t set up yet. Use the questions and answers, or message the developer.</p>
      </Card>
    )
  }

  return (
    <Card className="gap-3 px-5 py-5">
      <CardHeader
        title="Ask the help bot"
        subtitle="“How do I…?” questions about the CRM, in English or Hindi."
        action={
          messages.length > 0 && (
            <Button variant="ghost" size="sm" onClick={() => setMessages([])}>
              New question
            </Button>
          )
        }
      />
      <div ref={listRef} className="flex max-h-[26rem] min-h-28 flex-col gap-3 overflow-y-auto" aria-live="polite">
        {messages.length === 0 && (
          <p className="text-[0.84375rem] text-muted">For example: “How do I transfer a lead?” or “Why can’t I type in a WhatsApp chat?”</p>
        )}
        {messages.map((message) =>
          message.role === 'user' ? (
            <p key={message.id} className="ml-auto max-w-[85%] rounded-2xl rounded-br-md bg-accent px-3.5 py-2 text-[0.84375rem] text-white">
              {message.text}
            </p>
          ) : (
            <div key={message.id} className="flex max-w-[92%] flex-col gap-2">
              <div
                className={cn(
                  'rounded-2xl rounded-bl-md px-3.5 py-2.5 text-[0.84375rem]',
                  message.error ? 'bg-rose text-rose-ink' : 'bg-page text-ink-2',
                )}
              >
                <OrbiText text={message.text} />
              </div>
              {!message.error && !message.needPerson && (
                <div className="flex items-center gap-1 text-[0.75rem] text-muted">
                  {message.rating ? (
                    <span>{message.rating === 'up' ? 'Glad it helped.' : 'Sorry about that.'}</span>
                  ) : (
                    <>
                      <span className="mr-1">Did this help?</span>
                      <button type="button" aria-label="Yes, it helped" className={cn('rounded-md p-1 hover:bg-page', focusRing)} onClick={() => rate(message, 'up')}>
                        <ThumbUpIcon size={15} />
                      </button>
                      <button type="button" aria-label="No, it didn't help" className={cn('rounded-md p-1 hover:bg-page', focusRing)} onClick={() => rate(message, 'down')}>
                        <ThumbDownIcon size={15} />
                      </button>
                    </>
                  )}
                </div>
              )}
              {(message.needPerson || message.rating === 'down') && (
                <div className="flex flex-wrap items-center gap-2">
                  <MessageDeveloperButton developer={developer} variant="soft" size="sm" className="w-fit" />
                  {message.question &&
                    (message.shared ? (
                      <span className="text-[0.75rem] text-muted">Sent to the developer. Thank you!</span>
                    ) : (
                      <Button
                        variant="ghost"
                        size="sm"
                        className="w-fit"
                        loading={shareQuestion.isPending && shareQuestion.variables?.question === message.question}
                        onClick={() => share(message)}
                      >
                        Send this question to the developer
                      </Button>
                    ))}
                </div>
              )}
            </div>
          ),
        )}
        {ask.isPending && <p className="text-[0.8125rem] text-muted">Looking it up…</p>}
      </div>
      <form onSubmit={send} className="flex items-end gap-2">
        <label htmlFor={inputId} className="sr-only">
          Your question
        </label>
        <Input
          id={inputId}
          value={draft}
          maxLength={2000}
          placeholder="Type your question"
          onChange={(event) => setDraft(event.target.value)}
        />
        <Button type="submit" aria-label="Ask" disabled={!draft.trim() || ask.isPending} className="flex-none px-3.5">
          <SendIcon size={17} />
        </Button>
      </form>
    </Card>
  )
}

// ---- Feedback ---------------------------------------------------------------------------------------

const SCREENSHOT_TYPES = ['image/png', 'image/jpeg', 'image/webp']
const MAX_SCREENSHOT = 5 * 1024 * 1024

function FeedbackForm({ defaultPage }) {
  const send = useSendFeedback()
  const toast = useToast()
  const ids = useId()
  const [form, setForm] = useState({ type: 'suggestion', title: '', details: '', page: defaultPage ?? '' })
  const [screenshot, setScreenshot] = useState(null)
  const preview = useMemo(() => (screenshot ? URL.createObjectURL(screenshot) : null), [screenshot])
  useEffect(() => () => preview && URL.revokeObjectURL(preview), [preview])

  function pick(file) {
    if (!file) return
    if (!SCREENSHOT_TYPES.includes(file.type)) return toast.error('Only PNG, JPEG or WebP pictures')
    if (file.size > MAX_SCREENSHOT) return toast.error('The picture is too large', '5 MB at most.')
    setScreenshot(file)
  }

  async function submit(event) {
    event.preventDefault()
    try {
      await send.mutateAsync({ ...form, title: form.title.trim(), details: form.details.trim(), page: form.page.trim(), screenshot })
      toast.success('Thank you!', 'Your feedback went to the developer. You can follow it below.')
      setForm({ type: form.type, title: '', details: '', page: '' })
      setScreenshot(null)
    } catch (error) {
      toast.error("Couldn't send", error.message)
    }
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-4" onPaste={(event) => pick([...event.clipboardData.files].find((file) => file.type.startsWith('image/')))}>
      <div className="grid gap-4 sm:grid-cols-[12rem_1fr]">
        <FormField id={`${ids}-type`} label="What is it?">
          <Select id={`${ids}-type`} value={form.type} onChange={(event) => setForm({ ...form, type: event.target.value })}>
            {FEEDBACK_TYPES.map((type) => (
              <option key={type.key} value={type.key}>
                {type.label}
              </option>
            ))}
          </Select>
        </FormField>
        <FormField id={`${ids}-title`} label="In a few words">
          <Input
            id={`${ids}-title`}
            required
            minLength={3}
            maxLength={120}
            placeholder="e.g. Send WhatsApp offers to many leads at once"
            value={form.title}
            onChange={(event) => setForm({ ...form, title: event.target.value })}
          />
        </FormField>
      </div>
      <FormField id={`${ids}-details`} label="Details" hint="What happened, what you expected, or how it would help you.">
        <Textarea
          id={`${ids}-details`}
          rows={4}
          maxLength={4000}
          value={form.details}
          onChange={(event) => setForm({ ...form, details: event.target.value })}
        />
      </FormField>
      <div className="grid gap-4 sm:grid-cols-2">
        <FormField id={`${ids}-page`} label="Which page? (optional)">
          <Input
            id={`${ids}-page`}
            maxLength={200}
            placeholder="e.g. Leads, WhatsApp, My day"
            value={form.page}
            onChange={(event) => setForm({ ...form, page: event.target.value })}
          />
        </FormField>
        <FormField id={`${ids}-shot`} label="Screenshot (optional)" hint="Choose a picture, or paste one here (Ctrl+V).">
          {screenshot ? (
            <div className="flex items-center gap-3 rounded-control border border-line px-3 py-2">
              <img src={preview} alt="" className="size-10 rounded-md object-cover" />
              <span className="min-w-0 flex-1 truncate text-[0.8125rem]">{screenshot.name || 'Pasted picture'}</span>
              <button type="button" aria-label="Remove the picture" className={cn('rounded-md p-1 text-muted hover:bg-page', focusRing)} onClick={() => setScreenshot(null)}>
                <CloseIcon size={16} />
              </button>
            </div>
          ) : (
            <Input id={`${ids}-shot`} type="file" accept={SCREENSHOT_TYPES.join(',')} onChange={(event) => pick(event.target.files?.[0])} />
          )}
        </FormField>
      </div>
      <div>
        <Button type="submit" loading={send.isPending} className="gap-2">
          <SendIcon size={16} />
          Send feedback
        </Button>
      </div>
    </form>
  )
}

function MyFeedback() {
  const mine = useMyFeedback()
  const toast = useToast()
  async function openShot(id) {
    try {
      window.open(await feedbackScreenshotLink(id), '_blank', 'noopener')
    } catch (error) {
      toast.error("Couldn't open the picture", error.message)
    }
  }
  if (mine.isPending) return <Skeleton className="h-24 w-full rounded-control" />
  if (!mine.data?.length) return <p className="text-[0.84375rem] text-muted">Nothing sent yet.</p>
  return (
    <ul className="flex flex-col divide-y divide-line-soft rounded-control border border-line">
      {mine.data.map((item) => {
        const status = FEEDBACK_STATUS[item.status] ?? FEEDBACK_STATUS.new
        return (
          <li key={item.id} className="flex flex-col gap-1.5 px-4 py-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[0.875rem] font-semibold">{item.title}</span>
              <Pill tone={status.tone} size="sm">
                {status.label}
              </Pill>
              <span className="text-[0.75rem] text-muted">
                {FEEDBACK_TYPES.find((type) => type.key === item.type)?.label} · {formatRelativeTime(item.createdAt)}
              </span>
              {item.hasScreenshot && (
                <button type="button" className={cn('text-[0.75rem] font-semibold text-accent-ink hover:underline', focusRing)} onClick={() => openShot(item.id)}>
                  Picture
                </button>
              )}
            </div>
            {item.details && <p className="line-clamp-3 text-[0.8125rem] whitespace-pre-wrap text-ink-2">{item.details}</p>}
            {item.reply && (
              <p className="rounded-xl bg-page px-3 py-2 text-[0.8125rem] whitespace-pre-wrap text-ink-2">
                <span className="font-semibold text-ink">{item.repliedBy?.name ?? 'Developer'}:</span> {item.reply}
              </p>
            )}
          </li>
        )
      })}
    </ul>
  )
}

// ---- What's new ------------------------------------------------------------------------------------

const SHOWN_NOTES = 3

function WhatsNewCard() {
  const notes = useWhatsNew()
  const [showAll, setShowAll] = useState(false)
  // The notes that were new when the page opened keep their "New" tag for this visit.
  const [newIds, setNewIds] = useState(null)
  const items = notes.data?.items ?? []
  if (notes.data && !newIds) setNewIds(new Set(items.filter((item) => item.isNew).map((item) => item.id)))
  const unseen = notes.data?.unseen ?? 0
  const { mutate: markSeen } = useMarkWhatsNewSeen()

  // Opening Help clears the "new" count in the sidebar.
  useEffect(() => {
    if (unseen > 0) markSeen()
  }, [unseen, markSeen])

  if (notes.isPending || items.length === 0) return null
  const shown = showAll ? items : items.slice(0, SHOWN_NOTES)
  return (
    <Card className="gap-3 px-5 py-5">
      <CardHeader title="What’s new" subtitle="Recent changes to the CRM." />
      <ul className="flex flex-col gap-3">
        {shown.map((note) => (
          <li key={note.id} className="flex flex-col gap-1 border-t border-line pt-3 first:border-t-0 first:pt-0">
            <div className="flex flex-wrap items-center gap-2">
              <SparkleIcon size={14} className="flex-none text-accent-ink" />
              <h3 className="text-[0.875rem] font-semibold text-ink">{note.title}</h3>
              {newIds?.has(note.id) && (
                <Pill tone="mint" size="sm">
                  New
                </Pill>
              )}
            </div>
            <p className="text-[0.75rem] text-muted">{formatDate(note.publishedAt)}</p>
            <div className="text-[0.8125rem] text-ink-2">
              <OrbiText text={note.body} />
            </div>
          </li>
        ))}
      </ul>
      {items.length > SHOWN_NOTES && (
        <Button variant="ghost" size="sm" className="w-fit" onClick={() => setShowAll((value) => !value)}>
          {showAll ? 'Show less' : `Show all ${items.length}`}
        </Button>
      )}
    </Card>
  )
}

// ---- Page -------------------------------------------------------------------------------------------

export function HelpPage() {
  const developer = useMessageDeveloper()
  const [params] = useSearchParams()
  const feedbackRef = useRef(null)
  const wantsFeedback = params.get('tab') === 'feedback'
  // The questions load above the form, so jump to it only once they're on the page.
  const faqReady = !useHelpFaq().isPending

  useEffect(() => {
    if (wantsFeedback && faqReady) feedbackRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }, [wantsFeedback, faqReady])

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Help"
        eyebrow="Answers, a help bot, and a direct line to the developer"
        actions={
          <>
            <Button variant="ghost" className="gap-2" onClick={openTour}>
              <MapIcon size={16} />
              Take the tour
            </Button>
            <Button variant="secondary" className="gap-2" onClick={() => feedbackRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })}>
              <LightbulbIcon size={16} />
              Send feedback
            </Button>
            <MessageDeveloperButton developer={developer} variant="primary" />
          </>
        }
      />

      <div className="grid items-start gap-6 lg:grid-cols-5">
        <div className="lg:col-span-3">
          <Faqs />
        </div>
        <div className="flex flex-col gap-6 lg:col-span-2">
          <WhatsNewCard />
          <HelpBot developer={developer} />
          {developer.person && !developer.isSelf && (
            <Card className="gap-3 px-5 py-5">
              <div className="flex items-start gap-3">
                <span className="flex size-9 flex-none items-center justify-center rounded-xl bg-lavender text-lavender-ink">
                  <HelpIcon size={18} />
                </span>
                <div className="flex flex-col gap-1">
                  <h2 className="text-[1rem] font-bold">Still stuck?</h2>
                  <p className="text-[0.8125rem] text-muted">
                    Message {developer.person.name} in Messages. Add a screenshot if something looks wrong.
                  </p>
                </div>
              </div>
              <MessageDeveloperButton developer={developer} className="w-fit" />
            </Card>
          )}
        </div>
      </div>

      <div ref={feedbackRef} className="grid scroll-mt-6 items-start gap-6 lg:grid-cols-5">
        <Card className="gap-4 lg:col-span-3">
          <CardHeader
            title="Send feedback"
            subtitle="A suggestion, an idea to make the CRM better, or a problem. It goes straight to the developer."
          />
          <FeedbackForm defaultPage={params.get('from') ?? ''} />
        </Card>
        <Card className="gap-4 lg:col-span-2">
          <CardHeader title="My feedback" subtitle="What you sent, and the developer’s answer." />
          <MyFeedback />
        </Card>
      </div>
    </div>
  )
}
