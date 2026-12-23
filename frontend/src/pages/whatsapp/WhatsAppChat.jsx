import { useQuery } from '@tanstack/react-query'
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  fetchWhatsAppFile,
  useLeadChat,
  useMarkChatRead,
  useRateAiMessage,
  useSuggestReply,
  useSummariseChat,
  useTakeOverChat,
  useSendWhatsAppFile,
  useSendWhatsAppReaction,
  useSendWhatsAppTemplate,
  useSendWhatsAppText,
  useWhatsAppLive,
  useWhatsAppTemplates,
} from '../../api/whatsapp'
import { useAuth } from '../../auth/useAuth'
import { useNow } from '../../hooks/useNow'
import {
  AlertIcon,
  CheckIcon,
  ChevronDownIcon,
  ClockIcon,
  CloseIcon,
  DoubleCheckIcon,
  FileIcon,
  MapPinIcon,
  MegaphoneIcon,
  PaperclipIcon,
  SendIcon,
  SparkleIcon,
} from '../../components/icons'
import { useToast } from '../../components/toast/useToast'
import { Button } from '../../components/ui/Button'
import { Dialog } from '../../components/ui/Dialog'
import { FormField } from '../../components/ui/FormField'
import { Input } from '../../components/ui/Input'
import { Select } from '../../components/ui/Select'
import { Skeleton } from '../../components/ui/Skeleton'
import { Spinner } from '../../components/ui/Spinner'
import { P } from '../../constants/permissions'
import { cn } from '../../lib/cn'
import { formatDateTime, formatTime } from '../../lib/format'
import { chatClosed, chatOpened } from '../../lib/openChats'
import { focusRing } from '../../lib/styles'

// What the paperclip accepts (the server checks again).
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
const QUICK_REACTIONS = ['👍', '❤️', '😂', '😮', '😢', '🙏']
// Closer than this to the bottom counts as "at the bottom" (new messages scroll into view).
const NEAR_BOTTOM_PX = 120
const MAX_INPUT_PX = 140

// The chat wall's faint dot pattern (colours from the theme).
const WALL_STYLE = {
  backgroundImage: 'radial-gradient(var(--color-chat-pattern) 1.1px, transparent 1.3px)',
  backgroundSize: '18px 18px',
}

const TYPE_LABELS = {
  image: 'Photo',
  video: 'Video',
  audio: 'Audio',
  document: 'Document',
  sticker: 'Sticker',
  location: 'Location',
  contacts: 'Contact card',
  unsupported: 'This message can’t be shown here',
}

const DAY_MS = 24 * 60 * 60 * 1000
const weekday = new Intl.DateTimeFormat('en-GB', { weekday: 'long' })
const fullDate = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
const startOfDay = (date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()

/** "Today", "Yesterday", "Monday" (this week), else "12 Dec 2026", like WhatsApp's date chips. */
function dayLabel(iso, today) {
  const day = startOfDay(new Date(iso))
  const days = Math.round((today - day) / DAY_MS)
  if (days === 0) return 'Today'
  if (days === 1) return 'Yesterday'
  if (days < 7) return weekday.format(new Date(iso))
  return fullDate.format(new Date(iso))
}

function hoursLeft(until) {
  const ms = new Date(until).getTime() - Date.now()
  if (ms <= 0) return null
  const hours = Math.floor(ms / 3_600_000)
  return hours >= 1 ? `${hours} h` : `${Math.max(1, Math.round(ms / 60_000))} min`
}

const quoteText = (message) =>
  message.text ?? message.filename ?? (message.location ? 'Location' : (TYPE_LABELS[message.type] ?? 'Message'))

// ---------------------------------------------------------------------------------------------
// Message parts
// ---------------------------------------------------------------------------------------------

function Ticks({ message }) {
  if (message.direction !== 'out') return null
  switch (message.status) {
    case 'pending':
      return <ClockIcon size={12} aria-label="Sending" />
    case 'sent':
      return <CheckIcon size={14} aria-label="Sent" />
    case 'delivered':
      return <DoubleCheckIcon size={16} aria-label="Delivered" />
    case 'read':
      return <DoubleCheckIcon size={16} className="text-tick-read" aria-label="Read" />
    case 'failed':
      return <AlertIcon size={13} className="text-rose-ink" aria-label="Not delivered" />
    default:
      return null
  }
}

/** Time and ticks, in the bubble's bottom-right corner. */
function Meta({ message, overlay = false }) {
  return (
    <span
      className={cn(
        'flex items-center gap-1 text-[0.6875rem] leading-none whitespace-nowrap',
        overlay ? 'rounded-full bg-black/45 px-1.5 py-1 text-white' : 'text-bubble-meta',
      )}
      title={formatDateTime(message.at)}
    >
      {formatTime(message.at)}
      <Ticks message={message} />
    </span>
  )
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

  if (!message.media.available) {
    return (
      <span className="block py-1 text-[0.8125rem] text-bubble-meta italic">
        {message.media.problem === 'too_large' ? 'File too big to keep in the CRM' : 'File not available'}
      </span>
    )
  }
  if (inline) {
    if (link.isPending) return <Skeleton className={kind === 'audio' ? 'h-10 w-60' : 'h-56 w-64 rounded-md'} />
    if (link.isError) return <span className="block py-1 text-[0.8125rem] text-bubble-meta italic">{link.error.message}</span>
    if (kind === 'audio') return <audio controls preload="none" src={link.data.url} className="h-10 w-64 max-w-full" />
    return (
      <a href={link.data.url} target="_blank" rel="noreferrer" className={cn('block', focusRing)}>
        <img
          src={link.data.url}
          alt={message.text || TYPE_LABELS[kind]}
          className={cn('max-h-80 max-w-full rounded-md object-cover', kind === 'sticker' ? 'w-32' : 'w-72')}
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
      className={cn('flex w-64 max-w-full cursor-pointer items-center gap-3 rounded-md bg-bubble-ink/[0.06] px-3 py-2.5 text-left', focusRing)}
    >
      <span className="flex size-9 flex-none items-center justify-center rounded-md bg-rose text-rose-ink">
        {opening ? <Spinner size={14} /> : <FileIcon size={18} />}
      </span>
      <span className="flex min-w-0 flex-col">
        <span className="truncate text-[0.84375rem] font-medium">{message.filename ?? TYPE_LABELS[kind]}</span>
        <span className="text-[0.71875rem] text-bubble-meta">
          {TYPE_LABELS[kind]}
          {message.media.size ? ` · ${Math.max(1, Math.round(message.media.size / 1024))} KB` : ''}
        </span>
      </span>
    </button>
  )
}

/** The message this one replies to, inside the bubble (or above the composer). Clicking jumps there. */
function Quote({ quote, customerName, onJump, onClear }) {
  const mine = quote.direction === 'out'
  return (
    <div className="flex overflow-hidden rounded-md bg-bubble-ink/[0.06]">
      <span className={cn('w-1 flex-none', mine ? 'bg-chat-unread' : 'bg-accent')} />
      <button
        type="button"
        disabled={!quote.id || !onJump}
        onClick={() => onJump?.(quote.id)}
        className="flex min-w-0 flex-1 cursor-pointer flex-col items-start gap-0.5 px-2.5 py-1.5 text-left disabled:cursor-default"
      >
        <span className="text-[0.75rem] font-semibold">{quote.deleted ? 'Message' : mine ? 'You' : customerName}</span>
        <span className="line-clamp-2 text-[0.8125rem] text-bubble-meta">
          {quote.deleted ? 'An older message' : (quote.text ?? TYPE_LABELS[quote.type] ?? 'Message')}
        </span>
      </button>
      {onClear && (
        <button type="button" onClick={onClear} aria-label="Cancel reply" className={cn('cursor-pointer px-2 text-bubble-meta', focusRing)}>
          <CloseIcon size={16} />
        </button>
      )}
    </div>
  )
}

function ReactionBar({ current, onPick, onClose, side }) {
  const ref = useRef(null)
  useEffect(() => {
    const away = (event) => !ref.current?.contains(event.target) && onClose()
    const escape = (event) => event.key === 'Escape' && onClose()
    document.addEventListener('mousedown', away)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('mousedown', away)
      document.removeEventListener('keydown', escape)
    }
  }, [onClose])
  return (
    <div
      ref={ref}
      role="menu"
      aria-label="React"
      className={cn(
        'absolute -top-12 z-20 flex gap-0.5 rounded-full bg-bubble-in p-1 shadow-lg ring-1 ring-black/5',
        side === 'out' ? 'right-0' : 'left-0',
      )}
    >
      {QUICK_REACTIONS.map((emoji) => (
        <button
          key={emoji}
          type="button"
          role="menuitem"
          onClick={() => onPick(current === emoji ? '' : emoji)}
          className={cn(
            'flex size-9 cursor-pointer items-center justify-center rounded-full text-[1.25rem] transition-transform hover:scale-125',
            current === emoji && 'bg-bubble-ink/10',
            focusRing,
          )}
          aria-label={current === emoji ? `Remove ${emoji}` : `React ${emoji}`}
        >
          {emoji}
        </button>
      ))}
    </div>
  )
}

function ReplyIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M9 14 4 9l5-5" />
      <path d="M4 9h10a6 6 0 0 1 6 6v5" />
    </svg>
  )
}

/** 👍 / 👎 on an AI message, to compare models (WhatsApp → AI assistant → Compare). */
function RateButtons({ message, onRate }) {
  const button = (value, emoji, label) => (
    <button
      type="button"
      onClick={() => onRate(message, message.rating === value ? 0 : value)}
      aria-label={label}
      aria-pressed={message.rating === value}
      title={label}
      className={cn(
        'flex size-8 cursor-pointer items-center justify-center rounded-full text-[0.875rem] shadow-sm',
        message.rating === value ? 'bg-bubble-out ring-2 ring-tick-read' : 'bg-bubble-in/90 grayscale',
        focusRing,
      )}
    >
      {emoji}
    </button>
  )
  return (
    <>
      {button(1, '👍', 'Good AI reply')}
      {button(-1, '👎', 'Bad AI reply')}
    </>
  )
}

function Bubble({ message, firstInGroup, senderLabel, customerName, canAct, onReply, onReact, onJump, flash, onRate }) {
  const out = message.direction === 'out'
  const [reacting, setReacting] = useState(false)
  const closeReacting = useCallback(() => setReacting(false), [])
  const hasMedia = Boolean(message.media)
  const imageOnly = hasMedia && (message.type === 'image' || message.type === 'sticker') && !message.text
  const label = !message.text && !hasMedia && !message.location ? (TYPE_LABELS[message.type] ?? 'Message') : null
  const hasText = Boolean(message.text || label)
  const reactions = [message.reactions?.customer, message.reactions?.business].filter(Boolean)
  const actionable = canAct && message.status !== 'failed' && message.type !== 'unsupported'

  return (
    <li
      id={`wa-msg-${message.id}`}
      className={cn(
        'group flex px-3 sm:px-[5%]',
        out ? 'justify-end' : 'justify-start',
        firstInGroup ? 'mt-2.5' : 'mt-0.5',
        reactions.length > 0 && 'mb-3.5',
      )}
    >
      <div className={cn('relative flex max-w-[85%] items-center gap-1.5 sm:max-w-[70%]', out && 'flex-row-reverse')}>
        <div
          className={cn(
            'relative min-w-[5.5rem] rounded-lg px-2 pt-1.5 pb-1 text-[0.90625rem] leading-[1.4] text-bubble-ink shadow-[0_1px_0.5px_rgba(11,20,26,0.13)] transition-shadow',
            out ? 'bg-bubble-out' : 'bg-bubble-in',
            firstInGroup && (out ? 'rounded-tr-none' : 'rounded-tl-none'),
            imageOnly && 'p-1',
            flash && 'ring-2 ring-tick-read',
          )}
        >
          {/* The little tail on the first bubble of a group */}
          {firstInGroup && (
            <span
              aria-hidden="true"
              className={cn(
                'absolute top-0 size-0 border-b-[10px] border-b-transparent',
                out ? '-right-2 border-l-[9px] border-l-bubble-out' : '-left-2 border-r-[9px] border-r-bubble-in',
              )}
            />
          )}

          {message.ai ? (
            <span className="mb-0.5 flex items-center gap-1 text-[0.75rem] font-semibold text-bubble-meta">
              <SparkleIcon size={13} />
              AI · {message.ai.label}
              {message.rating && <span className="ml-1">{message.rating === 1 ? '👍' : '👎'}</span>}
            </span>
          ) : message.origin === 'other_app' ? (
            <span className="mb-0.5 block text-[0.75rem] font-semibold text-bubble-meta">Sent from another app</span>
          ) : (
            senderLabel && <span className="mb-0.5 block text-[0.75rem] font-semibold text-bubble-meta">{senderLabel}</span>
          )}

          {message.referral && (
            <div className="mb-1 flex items-start gap-2 rounded-md bg-bubble-ink/[0.06] px-2.5 py-2 text-[0.8125rem]">
              <MegaphoneIcon size={15} className="mt-0.5 flex-none text-bubble-meta" />
              <span>
                <span className="block text-[0.75rem] text-bubble-meta">From your ad</span>
                <span className="font-semibold">{message.referral.headline ?? 'Click-to-WhatsApp ad'}</span>
              </span>
            </div>
          )}

          {message.replyTo && (
            <div className="mb-1">
              <Quote quote={message.replyTo} customerName={customerName} onJump={onJump} />
            </div>
          )}

          {message.type === 'template' && (
            <span className="mb-0.5 block text-[0.6875rem] font-semibold tracking-wide text-bubble-meta uppercase">Template</span>
          )}

          {hasMedia && (
            <div className="relative">
              <Media message={message} />
              {imageOnly && (
                <span className="absolute right-1.5 bottom-1.5">
                  <Meta message={message} overlay />
                </span>
              )}
            </div>
          )}

          {message.location && (
            <a
              href={`https://www.google.com/maps?q=${message.location.latitude},${message.location.longitude}`}
              target="_blank"
              rel="noreferrer"
              className={cn('flex items-start gap-2 rounded-md bg-bubble-ink/[0.06] px-2.5 py-2', focusRing)}
            >
              <MapPinIcon size={18} className="mt-0.5 flex-none text-rose-ink" />
              <span className="flex flex-col">
                <span className="font-semibold">{message.location.name || 'Location'}</span>
                {message.location.address && <span className="text-[0.8125rem] text-bubble-meta">{message.location.address}</span>}
              </span>
            </a>
          )}

          {hasText && (
            <p className={cn('break-words whitespace-pre-wrap', hasMedia && 'mt-1', label && 'text-bubble-meta italic')}>
              {message.text ?? label}
              {/* Room for the time, so the last line never runs under it */}
              <span aria-hidden="true" className={cn('inline-block', out ? 'w-[4.5rem]' : 'w-[3.25rem]')} />
            </p>
          )}
          {!imageOnly &&
            (hasText ? (
              <span className="absolute right-2 bottom-1">
                <Meta message={message} />
              </span>
            ) : (
              <span className="mt-1 flex justify-end">
                <Meta message={message} />
              </span>
            ))}

          {reactions.length > 0 && (
            <button
              type="button"
              disabled={!actionable || !message.reactions?.business}
              onClick={() => onReact(message, '')}
              title={message.reactions?.business ? 'Remove your reaction' : undefined}
              className={cn(
                'absolute -bottom-4 flex cursor-pointer items-center gap-0.5 rounded-full bg-bubble-in px-1.5 py-0.5 text-[0.875rem] leading-none shadow ring-2 ring-chat-wall disabled:cursor-default',
                out ? 'right-2' : 'left-2',
              )}
            >
              {reactions.map((emoji, index) => (
                <span key={index}>{emoji}</span>
              ))}
              {reactions.length > 1 && <span className="ml-0.5 text-[0.6875rem] text-bubble-meta">2</span>}
            </button>
          )}
        </div>

        {/* Rating an AI message works even when replies aren't possible */}
        {!actionable && message.ai && onRate && (
          <div className="flex flex-none items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100 [@media(hover:none)]:opacity-70">
            <RateButtons message={message} onRate={onRate} />
          </div>
        )}
        {/* Hover actions, like WhatsApp Web: react and reply */}
        {actionable && (
          <div className="relative flex flex-none items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100 [@media(hover:none)]:opacity-70">
            <button
              type="button"
              onClick={() => setReacting((open) => !open)}
              aria-label="React"
              className={cn('flex size-8 cursor-pointer items-center justify-center rounded-full bg-bubble-in/90 text-[1rem] shadow-sm', focusRing)}
            >
              🙂
            </button>
            <button
              type="button"
              onClick={() => onReply(message)}
              aria-label="Reply"
              className={cn('flex size-8 cursor-pointer items-center justify-center rounded-full bg-bubble-in/90 text-bubble-meta shadow-sm', focusRing)}
            >
              <ReplyIcon />
            </button>
            {message.ai && onRate && <RateButtons message={message} onRate={onRate} />}
            {reacting && (
              <ReactionBar
                side={message.direction}
                current={message.reactions?.business ?? null}
                onClose={closeReacting}
                onPick={(emoji) => {
                  setReacting(false)
                  onReact(message, emoji)
                }}
              />
            )}
          </div>
        )}
      </div>
    </li>
  )
}

// ---------------------------------------------------------------------------------------------
// Dialogs: templates and files
// ---------------------------------------------------------------------------------------------

/** "Hi {{1}}, …" with the values typed so far. */
function fillTemplate(text, values) {
  return String(text ?? '').replace(/\{\{\s*(\w+)\s*\}\}/g, (match, key) => values?.[key] || match)
}

function TemplateDialog({ leadId, leadName, onClose }) {
  const templates = useWhatsAppTemplates(leadId)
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
    ? [...template.params.header.map((key) => ['header', key]), ...template.params.body.map((key) => ['body', key])]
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
            <div className="rounded-xl bg-chat-wall p-3" style={WALL_STYLE}>
              <div className="ml-auto flex max-w-[90%] flex-col gap-1.5 rounded-lg rounded-tr-none bg-bubble-out px-3 py-2 text-[0.875rem] leading-relaxed text-bubble-ink shadow-sm">
                {template.header && <p className="font-semibold">{fillTemplate(template.header, values.header)}</p>}
                <p className="whitespace-pre-wrap">{fillTemplate(template.body, values.body)}</p>
                {template.footer && <p className="text-[0.75rem] text-bubble-meta">{template.footer}</p>}
                {template.buttons.length > 0 && (
                  <p className="border-t border-bubble-ink/10 pt-1.5 text-center text-[0.8125rem] font-semibold text-tick-read">
                    {template.buttons.join(' · ')}
                  </p>
                )}
              </div>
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
          <img src={preview} alt="" className="max-h-72 w-fit max-w-full rounded-xl object-contain" />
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

// ---------------------------------------------------------------------------------------------
// Composer
// ---------------------------------------------------------------------------------------------

/**
 * Auto-reply chats: "AI is chatting · Take over" until a person is in this enquiry, then a quiet
 * line saying the AI only steps in if the customer is left waiting.
 */
function AiChatStrip({ leadId, ai, onTakenOver }) {
  const toast = useToast()
  const takeOver = useTakeOverChat(leadId)
  const summarise = useSummariseChat(leadId)
  if (ai?.mode !== 'auto') return null

  async function press() {
    try {
      await takeOver.mutateAsync()
      onTakenOver()
    } catch (error) {
      toast.error("Couldn't take over", error.message)
      return
    }
    // A one-line summary so they can carry on without reading the whole chat (quietly skipped
    // if the AI can't be reached).
    if (ai.canSuggest) summarise.mutate()
  }

  if (ai.personInChat) {
    return (
      <div className="flex flex-col gap-1.5">
        {ai.summary ? (
          <p className="flex items-start gap-2 rounded-xl border border-line bg-page px-3 py-2 text-[0.8125rem] text-ink-2">
            <SparkleIcon size={14} className="mt-0.5 flex-none text-accent-ink" />
            <span>
              <span className="font-semibold text-ink">Summary: </span>
              {ai.summary.text}
            </span>
          </p>
        ) : (
          summarise.isPending && (
            <p className="flex items-center gap-2 px-1 text-[0.75rem] text-muted" role="status">
              <SparkleIcon size={13} className="flex-none animate-pulse text-accent-ink" />
              Writing a short summary of the chat…
            </p>
          )
        )}
        <p className="flex flex-wrap items-center gap-x-1.5 px-1 text-[0.75rem] text-muted">
          <SparkleIcon size={13} className="flex-none text-accent-ink" />
          <span>
            {ai.takenOverBy ? `${ai.takenOverBy} took over from the AI. ` : 'A person is in this chat. '}
            The AI steps in only if the customer waits {ai.waitMinutes} minutes.
          </span>
          {!ai.summary && !summarise.isPending && ai.canSuggest && (
            <button
              type="button"
              className={cn('rounded font-semibold text-accent-ink hover:underline', focusRing)}
              onClick={() =>
                summarise.mutate(undefined, {
                  onSuccess: (summary) =>
                    !summary && toast.info('Nothing to sum up yet', 'The chat has no details so far.'),
                  onError: (error) => toast.error("Couldn't write a summary", error.message),
                })
              }
            >
              Summarise chat
            </button>
          )}
        </p>
      </div>
    )
  }
  return (
    <div className="flex items-center gap-2.5 rounded-xl border border-line bg-page px-3 py-2">
      <SparkleIcon size={16} className="flex-none text-accent-ink" />
      <span className="min-w-0 flex-1 text-[0.8125rem] text-ink-2">
        <span className="font-semibold text-ink">AI is chatting with this customer.</span> Take over to reply
        yourself.
      </span>
      <Button size="sm" className="h-8 rounded-lg" loading={takeOver.isPending} onClick={press}>
        Take over
      </Button>
    </div>
  )
}

function Composer({ leadId, leadName, chat, replyTo, onClearReply, customerName, inputRef }) {
  const toast = useToast()
  const sendText = useSendWhatsAppText(leadId)
  const fileInput = useRef(null)
  const textId = useId()
  const [text, setText] = useState('')
  const [file, setFile] = useState(null)
  const [templateOpen, setTemplateOpen] = useState(false)
  const windowLeft = chat.windowOpenUntil ? hoursLeft(chat.windowOpenUntil) : null
  const suggest = useSuggestReply(leadId)
  const canSuggest = Boolean(chat.ai?.canSuggest)
  // The assistant's own suggestion for the last customer message (Suggest mode), until used or closed.
  const [dismissed, setDismissed] = useState(null)
  const autoSuggestion = chat.ai?.suggestion && chat.ai.suggestion.text !== dismissed ? chat.ai.suggestion : null

  async function askAi() {
    try {
      const suggestion = await suggest.mutateAsync()
      if (suggestion.text) {
        setText(suggestion.text)
        inputRef.current?.focus()
      } else toast.info('No reply needed', 'The AI thinks this message doesn’t need an answer.')
    } catch (error) {
      toast.error("The AI couldn't suggest a reply", error.message)
    }
  }

  // The box grows with what's typed, up to a few lines (like WhatsApp).
  useLayoutEffect(() => {
    const box = inputRef.current
    if (!box) return
    box.style.height = 'auto'
    box.style.height = `${Math.min(box.scrollHeight, MAX_INPUT_PX)}px`
  }, [text, inputRef])

  async function submit(event) {
    event?.preventDefault()
    const message = text.trim()
    if (!message || sendText.isPending) return
    const quoted = replyTo
    setText('')
    onClearReply()
    try {
      await sendText.mutateAsync({ text: message, replyTo: quoted?.id })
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

  if (!windowLeft) {
    return (
      <div className="flex flex-wrap items-center gap-3 border-t border-line bg-surface px-4 py-3">
        <ClockIcon size={18} className="flex-none text-muted" />
        <p className="min-w-0 flex-1 text-[0.8125rem] text-ink-2">
          {chat.started
            ? 'More than 24 hours since their last message: WhatsApp only allows a template until they reply.'
            : "They haven't written to this number yet: start the chat with a template."}
        </p>
        {chat.templateBlock ? (
          <p className="w-full text-[0.78125rem] text-sun-ink">{chat.templateBlock.message}</p>
        ) : (
          <Button size="sm" onClick={() => setTemplateOpen(true)}>
            Send a template
          </Button>
        )}
        {templateOpen && <TemplateDialog leadId={leadId} leadName={leadName} onClose={() => setTemplateOpen(false)} />}
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-2 border-t border-line bg-surface px-3 py-2.5">
      <AiChatStrip leadId={leadId} ai={chat.ai} onTakenOver={() => inputRef.current?.focus()} />
      {autoSuggestion && !text && (
        <div className="flex items-start gap-2.5 rounded-xl border border-line bg-page px-3 py-2">
          <SparkleIcon size={16} className="mt-0.5 flex-none text-accent-ink" />
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="text-[0.6875rem] font-semibold text-muted">AI suggestion · {autoSuggestion.model}</span>
            <p className="line-clamp-3 text-[0.84375rem] whitespace-pre-wrap text-ink">{autoSuggestion.text}</p>
          </div>
          <div className="flex flex-none items-center gap-1">
            <Button
              size="sm"
              variant="soft"
              onClick={() => {
                setText(autoSuggestion.text)
                setDismissed(autoSuggestion.text)
                inputRef.current?.focus()
              }}
            >
              Use
            </Button>
            <button
              type="button"
              onClick={() => setDismissed(autoSuggestion.text)}
              aria-label="Hide suggestion"
              className={cn('cursor-pointer rounded-lg p-1.5 text-muted hover:bg-surface hover:text-ink', focusRing)}
            >
              <CloseIcon size={15} />
            </button>
          </div>
        </div>
      )}
      {replyTo && (
        <Quote
          quote={{ id: replyTo.id, direction: replyTo.direction, type: replyTo.type, text: quoteText(replyTo) }}
          customerName={customerName}
          onClear={onClearReply}
        />
      )}
      <form onSubmit={submit} className="flex items-end gap-1.5">
        <button
          type="button"
          onClick={() => fileInput.current?.click()}
          aria-label="Attach a file"
          className={cn('flex size-10 flex-none cursor-pointer items-center justify-center rounded-full text-muted hover:bg-page hover:text-ink', focusRing)}
        >
          <PaperclipIcon size={20} />
        </button>
        {canSuggest && (
          <button
            type="button"
            onClick={askAi}
            disabled={suggest.isPending}
            aria-label="Suggest a reply with AI"
            title="Suggest a reply with AI"
            className={cn(
              'flex size-10 flex-none cursor-pointer items-center justify-center rounded-full text-accent-ink hover:bg-accent-tint disabled:cursor-default disabled:opacity-60',
              focusRing,
            )}
          >
            {suggest.isPending ? <Spinner size={16} /> : <SparkleIcon size={19} />}
          </button>
        )}
        <label htmlFor={textId} className="sr-only">
          Message
        </label>
        <textarea
          id={textId}
          ref={inputRef}
          rows={1}
          value={text}
          maxLength={4096}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) submit(event)
            if (event.key === 'Escape' && replyTo) onClearReply()
          }}
          placeholder="Type a message"
          className="min-h-10 flex-1 resize-none rounded-xl border border-line bg-field px-3.5 py-2.5 text-[0.90625rem] leading-snug text-ink outline-none placeholder:text-muted focus:border-focus"
        />
        <button
          type="submit"
          disabled={!text.trim() || sendText.isPending}
          aria-label="Send"
          className={cn(
            'flex size-10 flex-none cursor-pointer items-center justify-center rounded-full bg-chat-unread text-white transition-opacity disabled:cursor-default disabled:opacity-40',
            focusRing,
          )}
        >
          {sendText.isPending ? <Spinner size={16} /> : <SendIcon size={18} />}
        </button>
        <input ref={fileInput} type="file" accept={FILE_TYPES} className="hidden" onChange={chooseFile} />
      </form>
      <div className="flex items-center justify-between gap-3 px-1 text-[0.6875rem] text-muted">
        <span>Replies allowed for {windowLeft} more · Shift + Enter for a new line</span>
        {chat.templateBlock ? (
          <span title={chat.templateBlock.message}>Templates unavailable (no payment method)</span>
        ) : (
          <button type="button" className={cn('cursor-pointer font-semibold text-accent-ink hover:underline', focusRing)} onClick={() => setTemplateOpen(true)}>
            Send a template
          </button>
        )}
      </div>
      {templateOpen && <TemplateDialog leadId={leadId} leadName={leadName} onClose={() => setTemplateOpen(false)} />}
      {file && <FileDialog leadId={leadId} file={file} onClose={() => setFile(null)} />}
    </div>
  )
}

// ---------------------------------------------------------------------------------------------
// The chat
// ---------------------------------------------------------------------------------------------

/**
 * A lead's WhatsApp chat, made to look and behave like WhatsApp: the wall, bubbles with time and
 * ticks, reactions, replies, date chips. Opening it marks it read; while it's open, new messages
 * are read at once (no unread count, no pop-up).
 *
 * @param {string} leadId
 * @param {string} leadName       the customer's name (quotes, templates)
 * @param {string} brandLabel     for "No WhatsApp number for X"
 * @param {string} [className]    size of the whole chat (e.g. 'h-[32rem]' or 'flex-1')
 * @param {boolean} [live]        listen for new messages itself (off when the page already does)
 */
export function WhatsAppChat({ leadId, leadName, brandLabel, className, live = true }) {
  const { can } = useAuth()
  const query = useLeadChat(leadId)
  const markRead = useMarkChatRead(leadId)
  const react = useSendWhatsAppReaction(leadId)
  const rate = useRateAiMessage(leadId)
  const toast = useToast()
  useWhatsAppLive({ enabled: live })

  const listRef = useRef(null)
  const inputRef = useRef(null)
  const lastIdRef = useRef(null)
  const firstIdRef = useRef(null)
  const heightBeforeOlder = useRef(null)
  const atBottomRef = useRef(true)
  const [atBottom, setAtBottom] = useState(true)
  const [unseen, setUnseen] = useState(0)
  const [replyTo, setReplyTo] = useState(null)
  const [flashId, setFlashId] = useState(null)

  // This chat is on screen: new messages in it are read straight away (see useWhatsAppLive).
  useEffect(() => {
    chatOpened(leadId)
    return () => chatClosed(leadId)
  }, [leadId])

  const pages = query.data?.pages
  const chat = pages?.[0]?.chat
  const messages = useMemo(() => (pages ? [...pages].reverse().flatMap((page) => page.messages) : []), [pages])
  const lastMessage = messages.at(-1)
  const lastId = lastMessage?.id ?? null
  const lastDirection = lastMessage?.direction ?? null
  const firstId = messages[0]?.id ?? null
  const customerName = chat?.profileName || leadName || 'Customer'
  const canReply =
    can(P.LEAD_UPDATE) &&
    Boolean(chat?.connected) &&
    chat?.canSend !== false &&
    Boolean(chat?.windowOpenUntil && hoursLeft(chat.windowOpenUntil))

  const unread = chat?.unread ?? 0
  const { mutate: markAsRead } = markRead
  useEffect(() => {
    if (unread > 0) markAsRead()
  }, [unread, lastId, markAsRead])

  const scrollToBottom = useCallback((smooth = false) => {
    const list = listRef.current
    if (list) list.scrollTo({ top: list.scrollHeight, behavior: smooth ? 'smooth' : 'auto' })
    setUnseen(0)
  }, [])

  // Older messages loaded at the top: keep what's on screen where it was.
  useLayoutEffect(() => {
    const list = listRef.current
    if (!list || !firstId || firstId === firstIdRef.current) return
    const loadedOlder = firstIdRef.current !== null && heightBeforeOlder.current !== null
    firstIdRef.current = firstId
    if (loadedOlder) {
      list.scrollTop += list.scrollHeight - heightBeforeOlder.current
      heightBeforeOlder.current = null
    }
  }, [firstId])

  // A new message at the bottom: follow it if we were at the bottom (or sent it), otherwise leave
  // the reader where they are and count it on the "new messages" button.
  useLayoutEffect(() => {
    if (!lastId || lastId === lastIdRef.current) return
    const first = lastIdRef.current === null
    lastIdRef.current = lastId
    if (first || atBottomRef.current || lastDirection === 'out') scrollToBottom(!first)
    else setUnseen((count) => count + 1)
  }, [lastId, lastDirection, scrollToBottom])

  function onScroll() {
    const list = listRef.current
    if (!list) return
    const near = list.scrollHeight - list.scrollTop - list.clientHeight < NEAR_BOTTOM_PX
    atBottomRef.current = near
    setAtBottom(near)
    if (near) setUnseen(0)
    // Reached the top: load earlier messages.
    if (list.scrollTop < 60 && query.hasNextPage && !query.isFetchingNextPage) {
      heightBeforeOlder.current = list.scrollHeight
      query.fetchNextPage()
    }
  }

  const jumpTo = useCallback((messageId) => {
    const element = document.getElementById(`wa-msg-${messageId}`)
    if (!element) return
    element.scrollIntoView({ behavior: 'smooth', block: 'center' })
    setFlashId(messageId)
    setTimeout(() => setFlashId((current) => (current === messageId ? null : current)), 1600)
  }, [])

  const startReply = useCallback((message) => {
    setReplyTo(message)
    requestAnimationFrame(() => inputRef.current?.focus())
  }, [])

  const { mutate: sendReaction } = react
  const onReact = useCallback(
    (message, emoji) => {
      sendReaction(
        { messageId: message.id, emoji, previous: message.reactions?.business ?? null },
        { onError: (error) => toast.error("Couldn't react", error.message) },
      )
    },
    [sendReaction, toast],
  )

  const now = useNow()
  const { mutate: rateMessage } = rate
  const onRate = useCallback(
    (message, value) =>
      rateMessage({ messageId: message.id, value }, { onError: (error) => toast.error("Couldn't save the rating", error.message) }),
    [rateMessage, toast],
  )

  const today = startOfDay(new Date(now))
  const showMessages = chat && (chat.connected || chat.started)

  return (
    <div className={cn('flex min-h-0 flex-col overflow-hidden', className)}>
      <div className="relative flex min-h-0 flex-1 flex-col bg-chat-wall" style={WALL_STYLE}>
        <div ref={listRef} onScroll={onScroll} className="min-h-0 flex-1 overflow-y-auto py-3">
          {query.isPending && (
            <div className="flex flex-col gap-3 px-[5%] py-2" aria-busy="true" aria-label="Loading chat">
              <Skeleton className="h-12 w-3/5 rounded-lg" />
              <Skeleton className="ml-auto h-12 w-1/2 rounded-lg" />
              <Skeleton className="h-16 w-2/5 rounded-lg" />
            </div>
          )}
          {query.isError && (
            <p className="mx-auto mt-6 w-fit rounded-lg bg-bubble-in px-3 py-2 text-[0.8125rem] text-bubble-ink shadow-sm">
              Couldn't load the chat: {query.error.message}
            </p>
          )}
          {chat && !showMessages && (
            <p className="mx-auto mt-6 w-fit rounded-lg bg-bubble-in px-3 py-2 text-[0.8125rem] text-bubble-ink shadow-sm">
              No WhatsApp number is connected for {brandLabel} yet.
            </p>
          )}
          {showMessages && (
            <>
              {query.isFetchingNextPage && (
                <div className="flex justify-center py-2">
                  <Spinner size={18} />
                </div>
              )}
              {!query.hasNextPage && messages.length > 0 && (
                <p className="mx-auto mb-2 w-fit max-w-[85%] rounded-lg bg-sun px-3 py-1.5 text-center text-[0.71875rem] text-sun-ink">
                  Messages are kept in the CRM, encrypted. Only people who can see this lead can read them.
                </p>
              )}
              {messages.length === 0 ? (
                <p className="mx-auto mt-6 w-fit rounded-lg bg-bubble-in px-3 py-2 text-[0.8125rem] text-bubble-meta shadow-sm">
                  No messages yet
                </p>
              ) : (
                <ol aria-live="polite">
                  {messages.map((message, index) => {
                    const previous = messages[index - 1]
                    const day = dayLabel(message.at, today)
                    const newDay = !previous || day !== dayLabel(previous.at, today)
                    const firstInGroup = newDay || previous.direction !== message.direction
                    // Outgoing: name who sent it when it changes (several people may answer one chat).
                    const senderChanged =
                      message.direction === 'out' &&
                      message.sentBy &&
                      (firstInGroup || previous.sentBy?.id !== message.sentBy.id)
                    return (
                      <DayChip key={message.id} label={newDay ? day : null}>
                        <Bubble
                          message={message}
                          firstInGroup={firstInGroup}
                          senderLabel={senderChanged ? message.sentBy.name : null}
                          customerName={customerName}
                          canAct={canReply}
                          onReply={startReply}
                          onReact={onReact}
                          onJump={jumpTo}
                          flash={flashId === message.id}
                          onRate={can(P.LEAD_UPDATE) ? onRate : null}
                        />
                      </DayChip>
                    )
                  })}
                </ol>
              )}
            </>
          )}
        </div>

        {!atBottom && (
          <button
            type="button"
            onClick={() => scrollToBottom(true)}
            aria-label={unseen > 0 ? `${unseen} new messages` : 'Scroll to the latest message'}
            className={cn(
              'absolute right-4 bottom-4 flex h-10 min-w-10 cursor-pointer items-center justify-center gap-1 rounded-full bg-bubble-in px-2.5 text-bubble-meta shadow-lg',
              focusRing,
            )}
          >
            {unseen > 0 && (
              <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-chat-unread px-1.5 text-[0.6875rem] font-bold text-white">
                {unseen}
              </span>
            )}
            <ChevronDownIcon size={20} />
          </button>
        )}
      </div>

      {showMessages &&
        can(P.LEAD_UPDATE) &&
        (chat.connected && chat.canSend === false ? (
          <p className="border-t border-line bg-sun px-4 py-3 text-[0.8125rem] text-sun-ink">
            {chat.readOnly && <span className="font-semibold">Read-only chat. </span>}
            {chat.sendBlock?.message ?? `The CRM can't send from ${brandLabel}'s WhatsApp number right now. Please reply from ConvertWay for now.`}
          </p>
        ) : chat.connected ? (
          <Composer
            leadId={leadId}
            leadName={leadName}
            chat={chat}
            replyTo={replyTo}
            onClearReply={() => setReplyTo(null)}
            customerName={customerName}
            inputRef={inputRef}
          />
        ) : (
          <p className="border-t border-line bg-surface px-4 py-3 text-[0.8125rem] text-muted">
            {brandLabel}'s WhatsApp number is no longer connected, so replies can't be sent from the CRM.
          </p>
        ))}
    </div>
  )
}

function DayChip({ label, children }) {
  if (!label) return children
  return (
    <>
      <li className="sticky top-1 z-10 my-2 flex justify-center">
        <span className="rounded-lg bg-bubble-in px-3 py-1 text-[0.75rem] text-bubble-meta shadow-[0_1px_0.5px_rgba(11,20,26,0.13)]">
          {label}
        </span>
      </li>
      {children}
    </>
  )
}
