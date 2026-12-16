import { useQuery } from '@tanstack/react-query'
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  fetchWhatsAppFile,
  useLeadChat,
  useMarkChatRead,
  useSendWhatsAppFile,
  useSendWhatsAppTemplate,
  useSendWhatsAppText,
  useWhatsAppLive,
  useWhatsAppTemplates,
} from '../../api/whatsapp'
import { useAuth } from '../../auth/useAuth'
import {
  AlertIcon,
  CheckIcon,
  ClockIcon,
  DoubleCheckIcon,
  FileIcon,
  MapPinIcon,
  MegaphoneIcon,
  PaperclipIcon,
  SendIcon,
} from '../../components/icons'
import { useToast } from '../../components/toast/useToast'
import { Button } from '../../components/ui/Button'
import { Dialog } from '../../components/ui/Dialog'
import { FormField } from '../../components/ui/FormField'
import { Input } from '../../components/ui/Input'
import { Select } from '../../components/ui/Select'
import { Skeleton } from '../../components/ui/Skeleton'
import { Spinner } from '../../components/ui/Spinner'
import { Textarea } from '../../components/ui/Textarea'
import { P } from '../../constants/permissions'
import { cn } from '../../lib/cn'
import { formatDateTime, formatTime } from '../../lib/format'
import { focusRing } from '../../lib/styles'

// What the composer's paperclip accepts (the server checks again).
const FILE_TYPES = [
  'image/jpeg',
  'image/png',
  'application/pdf',
  'video/mp4',
  'audio/mpeg',
  'audio/ogg',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
].join(',')
const MAX_FILE_BYTES = 16 * 1024 * 1024
const MEDIA_LINK_STALE_MS = 8 * 60_000

const TYPE_LABELS = {
  image: 'Photo',
  video: 'Video',
  audio: 'Audio',
  document: 'Document',
  sticker: 'Sticker',
  location: 'Location',
  contacts: 'Contact card',
  reaction: 'Reaction',
  unsupported: 'A message WhatsApp can’t show here',
}

const dayFormat = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })

function hoursLeft(until) {
  const ms = new Date(until).getTime() - Date.now()
  if (ms <= 0) return null
  const hours = Math.floor(ms / 3_600_000)
  return hours >= 1 ? `${hours} h` : `${Math.max(1, Math.round(ms / 60_000))} min`
}

// ---- Message parts ----

function Ticks({ message }) {
  if (message.direction !== 'out') return null
  switch (message.status) {
    case 'pending':
      return <ClockIcon size={13} className="text-muted" aria-label="Sending" />
    case 'sent':
      return <CheckIcon size={13} className="text-muted" aria-label="Sent" />
    case 'delivered':
      return <DoubleCheckIcon size={14} className="text-muted" aria-label="Delivered" />
    case 'read':
      return <DoubleCheckIcon size={14} className="text-sky-ink" aria-label="Read" />
    case 'failed':
      return <AlertIcon size={13} className="text-rose-ink" aria-label="Not delivered" />
    default:
      return null
  }
}

/** Photos and voice notes show in the chat; other files open in a new tab. */
function Media({ message }) {
  const kind = message.type
  const inline = (kind === 'image' || kind === 'sticker' || kind === 'audio') && message.media?.available
  const link = useQuery({
    queryKey: ['whatsapp', 'media', message.id],
    queryFn: () => fetchWhatsAppFile(message.id),
    enabled: inline,
    staleTime: MEDIA_LINK_STALE_MS,
    retry: false,
  })
  const [opening, setOpening] = useState(false)
  const toast = useToast()

  if (!message.media) return null
  if (!message.media.available) {
    return (
      <span className="text-[0.78125rem] text-muted italic">
        {message.media.problem === 'too_large' ? 'File too big to keep in the CRM' : 'File not available'}
      </span>
    )
  }
  if (inline) {
    if (link.isPending) return <Skeleton className={kind === 'audio' ? 'h-10 w-56' : 'h-40 w-56 rounded-xl'} />
    if (link.isError) return <span className="text-[0.78125rem] text-muted italic">{link.error.message}</span>
    if (kind === 'audio') return <audio controls preload="none" src={link.data.url} className="h-10 w-60 max-w-full" />
    return (
      <a href={link.data.url} target="_blank" rel="noreferrer" className={cn('block w-fit', focusRing)}>
        <img
          src={link.data.url}
          alt={message.text || TYPE_LABELS[kind]}
          className={cn('max-h-64 max-w-full rounded-xl object-contain', kind === 'sticker' ? 'w-28' : 'w-60')}
        />
      </a>
    )
  }

  async function open() {
    // Open the tab first (pop-up blockers allow it only straight after a click), then point it at the file.
    const tab = window.open('', '_blank')
    setOpening(true)
    try {
      const file = await fetchWhatsAppFile(message.id)
      if (tab) tab.location.href = file.url
      else window.location.href = file.url
    } catch (error) {
      tab?.close()
      toast.error("Couldn't open the file", error.message)
    } finally {
      setOpening(false)
    }
  }

  return (
    <button
      type="button"
      onClick={open}
      className={cn(
        'flex w-60 max-w-full cursor-pointer items-center gap-2.5 rounded-xl border border-line bg-surface px-3 py-2.5 text-left',
        focusRing,
      )}
    >
      <span className="flex size-8 flex-none items-center justify-center rounded-lg bg-lavender text-lavender-ink">
        {opening ? <Spinner size={14} /> : <FileIcon size={16} />}
      </span>
      <span className="flex min-w-0 flex-col">
        <span className="truncate text-[0.8125rem] font-semibold text-ink">{message.filename ?? TYPE_LABELS[kind]}</span>
        <span className="text-[0.71875rem] text-muted">
          {TYPE_LABELS[kind]}
          {message.media.size ? ` · ${Math.max(1, Math.round(message.media.size / 1024))} KB` : ''}
        </span>
      </span>
    </button>
  )
}

function Bubble({ message, showSender }) {
  const out = message.direction === 'out'
  const location = message.location
  const hasMedia = Boolean(message.media)
  // A media message's text is its caption, shown under the file.
  const label = !message.text && !hasMedia && !location ? TYPE_LABELS[message.type] : null

  return (
    <li className={cn('flex flex-col gap-1', out ? 'items-end' : 'items-start')}>
      {message.referral && (
        <div className="flex max-w-[85%] items-center gap-2 rounded-xl border border-line bg-surface px-3 py-2 text-[0.78125rem] text-ink-2">
          <MegaphoneIcon size={14} className="flex-none text-peach-ink" />
          <span className="min-w-0">
            From the ad <span className="font-semibold text-ink">{message.referral.headline ?? ''}</span>
          </span>
        </div>
      )}
      <div
        className={cn(
          'flex max-w-[85%] flex-col gap-1.5 rounded-2xl px-3.5 py-2.5 text-[0.84375rem] leading-relaxed',
          out ? 'rounded-br-md bg-mint text-ink' : 'rounded-bl-md bg-page text-ink',
          message.status === 'failed' && 'ring-1 ring-rose-ink/40',
        )}
      >
        {message.type === 'template' && (
          <span className="text-[0.6875rem] font-bold tracking-wide text-mint-ink uppercase">Template</span>
        )}
        {hasMedia && <Media message={message} />}
        {location && (
          <a
            href={`https://www.google.com/maps?q=${location.latitude},${location.longitude}`}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-start gap-1.5 font-semibold text-accent-ink hover:underline"
          >
            <MapPinIcon size={15} className="mt-0.5 flex-none" />
            <span>{[location.name, location.address].filter(Boolean).join(', ') || 'Shared location'}</span>
          </a>
        )}
        {message.text && <p className="break-words whitespace-pre-wrap">{message.text}</p>}
        {label && <p className="text-muted italic">{label}</p>}
        <span className="flex items-center justify-end gap-1 self-end text-[0.6875rem] text-muted" title={formatDateTime(message.at)}>
          {formatTime(message.at)}
          <Ticks message={message} />
        </span>
      </div>
      {out && message.status === 'failed' && (
        <span className="max-w-[85%] text-right text-[0.71875rem] text-rose-ink">
          Not delivered{message.error?.title ? `: ${message.error.title}` : ''}
        </span>
      )}
      {out && showSender && message.sentBy && <span className="text-[0.6875rem] text-muted">{message.sentBy.name}</span>}
    </li>
  )
}

// ---- Sending ----

/** "Hi {{1}}, …" with the values typed so far. */
function fillTemplate(text, values) {
  return String(text ?? '').replace(/\{\{\s*(\w+)\s*\}\}/g, (match, key) => values?.[key] || match)
}

function TemplateDialog({ leadId, leadName, onClose }) {
  const templates = useWhatsAppTemplates()
  const send = useSendWhatsAppTemplate(leadId)
  const toast = useToast()
  const selectId = useId()
  const [choice, setChoice] = useState('')
  const [values, setValues] = useState({ header: {}, body: {} })
  const list = useMemo(() => templates.data?.templates ?? [], [templates.data])
  const template = list.find((item) => `${item.name}|${item.language}` === choice) ?? null

  function pick(value) {
    setChoice(value)
    const next = list.find((item) => `${item.name}|${item.language}` === value)
    // {{1}} is nearly always the customer's name: start with their first name.
    const firstName = (leadName ?? '').split(' ')[0]
    const prefill = (keys) => Object.fromEntries(keys.map((key) => [key, key === '1' || key === 'name' ? firstName : '']))
    setValues(next ? { header: prefill(next.params.header), body: prefill(next.params.body) } : { header: {}, body: {} })
  }

  const blanks = template
    ? [
        ...template.params.header.map((key) => ['header', key]),
        ...template.params.body.map((key) => ['body', key]),
      ]
    : []
  const ready = template && blanks.every(([part, key]) => values[part][key]?.trim())

  async function submit(event) {
    event.preventDefault()
    if (!ready) return
    try {
      await send.mutateAsync({ name: template.name, language: template.language, params: values })
      toast.success('Template sent')
      onClose()
    } catch (error) {
      toast.error("Couldn't send the template", error.message)
    }
  }

  return (
    <Dialog
      open
      onClose={onClose}
      busy={send.isPending}
      dismissOnBackdrop={false}
      title="Send a template"
      description="Approved WhatsApp templates can be sent at any time, also to people who haven't written to us."
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={send.isPending}>
            Cancel
          </Button>
          <Button type="submit" form={`${selectId}-form`} disabled={!ready} loading={send.isPending}>
            Send
          </Button>
        </>
      }
    >
      <form id={`${selectId}-form`} onSubmit={submit} className="flex flex-col gap-4">
        {templates.isPending && <Skeleton className="h-11 w-full" />}
        {templates.isError && <p className="text-[0.84375rem] text-rose-ink">{templates.error.message}</p>}
        {templates.data && !templates.data.configured && (
          <p className="text-[0.84375rem] text-muted">Templates aren't set up yet (WHATSAPP_WABA_ID is missing on the server).</p>
        )}
        {templates.data?.configured && list.length === 0 && (
          <p className="text-[0.84375rem] text-muted">
            No approved templates yet. Templates are created in WhatsApp Manager and appear here once Meta approves them.
          </p>
        )}
        {list.length > 0 && (
          <FormField id={selectId} label="Template">
            <Select id={selectId} value={choice} onChange={(event) => pick(event.target.value)} data-autofocus>
              <option value="">Choose a template…</option>
              {list.map((item) => (
                <option key={`${item.name}|${item.language}`} value={`${item.name}|${item.language}`}>
                  {item.name.replace(/_/g, ' ')} · {item.language}
                </option>
              ))}
            </Select>
          </FormField>
        )}
        {template && (
          <>
            {blanks.map(([part, key]) => (
              <FormField key={`${part}-${key}`} id={`${selectId}-${part}-${key}`} label={`${part === 'header' ? 'Title' : 'Message'} blank {{${key}}}`}>
                <Input
                  id={`${selectId}-${part}-${key}`}
                  value={values[part][key] ?? ''}
                  maxLength={1000}
                  onChange={(event) =>
                    setValues((current) => ({ ...current, [part]: { ...current[part], [key]: event.target.value } }))
                  }
                />
              </FormField>
            ))}
            <div className="flex flex-col gap-1.5 rounded-xl bg-mint px-3.5 py-3 text-[0.84375rem] leading-relaxed text-ink">
              {template.header && <p className="font-semibold">{fillTemplate(template.header, values.header)}</p>}
              <p className="whitespace-pre-wrap">{fillTemplate(template.body, values.body)}</p>
              {template.footer && <p className="text-[0.75rem] text-muted">{template.footer}</p>}
              {template.buttons.length > 0 && (
                <p className="text-[0.75rem] font-semibold text-mint-ink">{template.buttons.join(' · ')}</p>
              )}
            </div>
          </>
        )}
      </form>
    </Dialog>
  )
}

function FileDialog({ leadId, file, onClose }) {
  const send = useSendWhatsAppFile(leadId)
  const toast = useToast()
  const captionId = useId()
  const [caption, setCaption] = useState('')
  const preview = useMemo(() => (file.type.startsWith('image/') ? URL.createObjectURL(file) : null), [file])
  useEffect(() => () => preview && URL.revokeObjectURL(preview), [preview])

  async function submit(event) {
    event.preventDefault()
    try {
      await send.mutateAsync({ file, caption: caption.trim() })
      onClose()
    } catch (error) {
      toast.error("Couldn't send the file", error.message)
    }
  }

  return (
    <Dialog
      open
      onClose={onClose}
      busy={send.isPending}
      title="Send a file"
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={send.isPending}>
            Cancel
          </Button>
          <Button type="submit" form={`${captionId}-form`} loading={send.isPending}>
            Send
          </Button>
        </>
      }
    >
      <form id={`${captionId}-form`} onSubmit={submit} className="flex flex-col gap-4">
        {preview ? (
          <img src={preview} alt="" className="max-h-64 w-fit max-w-full rounded-xl object-contain" />
        ) : (
          <div className="flex items-center gap-2.5 rounded-xl border border-line px-3 py-2.5">
            <FileIcon size={18} className="text-muted" />
            <span className="truncate text-[0.84375rem] font-semibold">{file.name}</span>
          </div>
        )}
        {!file.type.startsWith('audio/') && (
          <FormField id={captionId} label="Caption (optional)">
            <Input id={captionId} value={caption} maxLength={1024} onChange={(event) => setCaption(event.target.value)} data-autofocus />
          </FormField>
        )}
      </form>
    </Dialog>
  )
}

function Composer({ leadId, leadName, chat }) {
  const toast = useToast()
  const sendText = useSendWhatsAppText(leadId)
  const fileInput = useRef(null)
  const textId = useId()
  const [text, setText] = useState('')
  const [file, setFile] = useState(null)
  const [templateOpen, setTemplateOpen] = useState(false)
  const windowLeft = chat.windowOpenUntil ? hoursLeft(chat.windowOpenUntil) : null

  async function submit(event) {
    event?.preventDefault()
    const message = text.trim()
    if (!message || sendText.isPending) return
    setText('')
    try {
      await sendText.mutateAsync(message)
    } catch (error) {
      setText(message) // nothing typed is lost
      toast.error("Couldn't send", error.message)
    }
  }

  function chooseFile(event) {
    const chosen = event.target.files?.[0]
    event.target.value = ''
    if (!chosen) return
    if (chosen.size > MAX_FILE_BYTES) {
      toast.error('File too big', 'WhatsApp files can be at most 16 MB.')
      return
    }
    setFile(chosen)
  }

  return (
    <div className="flex flex-col gap-2 border-t border-line pt-3">
      {windowLeft ? (
        <>
          <form onSubmit={submit} className="flex items-end gap-2">
            <label htmlFor={textId} className="sr-only">
              Message
            </label>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="size-10 flex-none p-0"
              aria-label="Attach a file"
              onClick={() => fileInput.current?.click()}
            >
              <PaperclipIcon size={18} />
            </Button>
            <Textarea
              id={textId}
              rows={1}
              value={text}
              maxLength={4096}
              onChange={(event) => setText(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) submit(event)
              }}
              placeholder="Write a message…"
              className="max-h-40 min-h-10 flex-1 resize-none bg-surface py-2"
            />
            <Button type="submit" size="sm" className="size-10 flex-none p-0" aria-label="Send" disabled={!text.trim()} loading={sendText.isPending}>
              <SendIcon size={17} />
            </Button>
            <input ref={fileInput} type="file" accept={FILE_TYPES} className="hidden" onChange={chooseFile} />
          </form>
          <div className="flex items-center justify-between gap-3 text-[0.71875rem] text-muted">
            <span>Enter to send · Shift + Enter for a new line · replies allowed for {windowLeft} more</span>
            <button type="button" className={cn('cursor-pointer font-semibold text-accent-ink hover:underline', focusRing)} onClick={() => setTemplateOpen(true)}>
              Template
            </button>
          </div>
        </>
      ) : (
        <div className="flex flex-wrap items-center gap-3 rounded-xl bg-sun px-3.5 py-3 text-sun-ink">
          <ClockIcon size={17} className="flex-none" />
          <p className="min-w-0 flex-1 text-[0.8125rem]">
            {chat.started
              ? 'More than 24 hours since their last message: WhatsApp only allows a template until they reply.'
              : "They haven't written to this number yet: start the chat with a template."}
          </p>
          <Button size="sm" variant="secondary" onClick={() => setTemplateOpen(true)}>
            Send a template
          </Button>
        </div>
      )}
      {templateOpen && <TemplateDialog leadId={leadId} leadName={leadName} onClose={() => setTemplateOpen(false)} />}
      {file && <FileDialog leadId={leadId} file={file} onClose={() => setFile(null)} />}
    </div>
  )
}

// ---- The chat ----

/**
 * A lead's WhatsApp chat: messages, and a composer for people who can work the lead.
 * Opening it marks the chat as read (for the lead's owner).
 *
 * @param {string} leadId
 * @param {string} leadName       to start templates with their first name
 * @param {string} brandLabel     for "No WhatsApp number for X"
 * @param {string} [className]    the message list's height (e.g. 'max-h-[28rem]' or 'flex-1')
 * @param {boolean} [live]        listen for new messages itself (off when the page already does)
 */
export function WhatsAppChat({ leadId, leadName, brandLabel, className, live = true }) {
  const { can } = useAuth()
  const query = useLeadChat(leadId)
  useWhatsAppLive({ enabled: live })
  const markRead = useMarkChatRead(leadId)
  const listRef = useRef(null)
  const lastIdRef = useRef(null)

  const pages = query.data?.pages
  const chat = pages?.[0]?.chat
  const messages = useMemo(() => (pages ? [...pages].reverse().flatMap((page) => page.messages) : []), [pages])
  const lastId = messages.at(-1)?.id ?? null

  // Mark as read when new customer messages are on screen.
  const unread = chat?.unread ?? 0
  const { mutate: markAsRead } = markRead
  useEffect(() => {
    if (unread > 0) markAsRead()
  }, [unread, lastId, markAsRead])

  // Stay at the bottom when a new message arrives (not when older ones are loaded above).
  useLayoutEffect(() => {
    const list = listRef.current
    if (!list || !lastId || lastId === lastIdRef.current) return
    lastIdRef.current = lastId
    list.scrollTop = list.scrollHeight
  }, [lastId])

  if (query.isPending) {
    return (
      <div className="flex flex-col gap-3" aria-busy="true" aria-label="Loading chat">
        <Skeleton className="h-12 w-3/5 rounded-2xl" />
        <Skeleton className="ml-auto h-12 w-1/2 rounded-2xl" />
      </div>
    )
  }
  if (query.isError) return <p className="text-[0.8125rem] text-muted">Couldn't load the chat: {query.error.message}</p>
  if (!chat.connected && !chat.started) {
    return <p className="text-[0.8125rem] text-muted">No WhatsApp number is connected for {brandLabel} yet.</p>
  }

  const dayOf = (message) => (message ? dayFormat.format(new Date(message.at)) : null)
  return (
    <div className="flex min-h-0 flex-col gap-3">
      <div ref={listRef} className={cn('flex min-h-0 flex-col overflow-y-auto pr-1', className)}>
        {query.hasNextPage && (
          <Button
            variant="ghost"
            size="sm"
            className="mb-2 self-center"
            loading={query.isFetchingNextPage}
            onClick={() => query.fetchNextPage()}
          >
            Show earlier messages
          </Button>
        )}
        {messages.length === 0 ? (
          <p className="py-6 text-center text-[0.8125rem] text-muted">No messages yet.</p>
        ) : (
          <ol className="flex flex-col gap-2.5">
            {messages.map((message, index) => {
              const day = dayOf(message)
              const newDay = day !== dayOf(messages[index - 1])
              const next = messages[index + 1]
              const showSender = message.direction === 'out' && (!next || next.direction !== 'out' || next.sentBy?.id !== message.sentBy?.id)
              return (
                <DayGroup key={message.id} day={newDay ? day : null}>
                  <Bubble message={message} showSender={showSender} />
                </DayGroup>
              )
            })}
          </ol>
        )}
      </div>
      {can(P.LEAD_UPDATE) &&
        (chat.connected ? (
          <Composer leadId={leadId} leadName={leadName} chat={chat} />
        ) : (
          <p className="border-t border-line pt-3 text-[0.78125rem] text-muted">
            {brandLabel}'s WhatsApp number is no longer connected, so replies can't be sent from the CRM.
          </p>
        ))}
    </div>
  )
}

function DayGroup({ day, children }) {
  if (!day) return children
  return (
    <>
      <li className="my-1 self-center rounded-full bg-page px-3 py-1 text-[0.6875rem] font-semibold text-muted">{day}</li>
      {children}
    </>
  )
}
