import { useRef, useState } from 'react'
import { AlertIcon, CheckIcon, ClockSmallIcon, CopyIcon, DoubleCheckIcon, ForwardIcon, InfoIcon, MoreIcon, PencilIcon, PinIcon, PlusIcon, ReplyIcon, SmileIcon, TrashIcon } from '../../components/icons'
import { EmojiPicker } from '../../components/ui/EmojiPicker'
import { Menu } from '../../components/ui/Menu'
import { Popover } from '../../components/ui/Popover'
import { cn } from '../../lib/cn'
import { formatDateTime } from '../../lib/format'
import { focusRing } from '../../lib/styles'
import { ChatAttachments } from './ChatAttachments'
import { ChatAvatar } from './ChatAvatar'
import { clockTime, crmLinksIn, EDIT_WINDOW_MS, linkify, MAX_MESSAGE_CHARS, QUICK_REACTIONS } from './chatFormat'
import { LinkPreview } from './LinkPreview'

function ToolbarButton({ label, onClick, buttonRef, children, active }) {
  return (
    <button
      ref={buttonRef}
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className={cn(
        'flex size-8 cursor-pointer items-center justify-center rounded-lg text-ink-2 transition-colors hover:bg-page hover:text-ink',
        active && 'bg-page text-ink',
        focusRing,
      )}
    >
      {children}
    </button>
  )
}

const escapeRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Plain text with the names of tagged people (@Name) picked out. */
function WithMentions({ text, mentions, me, mine }) {
  if (!mentions?.length) return text
  const names = [...new Set(mentions.map((person) => person.name))].sort((a, b) => b.length - a.length)
  const pattern = new RegExp(`(@(?:${names.map(escapeRegex).join('|')}))`, 'g')
  return text.split(pattern).map((piece, index) => {
    if (index % 2 === 0) return piece
    const tagged = mentions.find((person) => `@${person.name}` === piece)
    const forMe = tagged?.id === me
    return (
      <span
        key={index}
        className={cn('rounded px-1 font-semibold', mine ? 'bg-accent-hover text-white' : forMe ? 'bg-accent text-white' : 'bg-accent-tint text-accent-ink')}
      >
        {piece}
      </span>
    )
  })
}

/** Text with clickable links and tagged names. */
function MessageText({ text, mine, mentions, me }) {
  return (
    <>
      {linkify(text).map((part, index) =>
        part.href ? (
          <a
            key={index}
            href={part.href}
            target="_blank"
            rel="noopener noreferrer"
            className={cn('underline underline-offset-2', mine ? 'text-white' : 'text-accent-ink')}
          >
            {part.text}
          </a>
        ) : (
          <span key={index}>
            <WithMentions text={part.text} mentions={mentions} me={me} mine={mine} />
          </span>
        ),
      )}
    </>
  )
}

/** "You deleted this message", "Asha deleted this message", or the plain line when we don't know who. */
function deletedNote(message, me) {
  const by = message.deletedBy
  if (!by) return 'This message was deleted'
  return by.id === me ? 'You deleted this message' : `${by.name} deleted this message`
}

function Ticks({ message, seen }) {
  if (message.status === 'sending') return <ClockSmallIcon size={13} aria-label="Sending" />
  if (message.status === 'failed') return <AlertIcon size={13} aria-label="Not sent" />
  return seen ? <DoubleCheckIcon size={14} aria-label="Seen" /> : <CheckIcon size={13} aria-label="Sent" />
}

/** The row of quick reactions, with "+" for the full picker. */
function ReactionPicker({ anchorRef, open, onClose, onPick }) {
  const [more, setMore] = useState(false)
  const moreRef = useRef(null)
  return (
    <Popover anchorRef={anchorRef} open={open} onClose={() => { setMore(false); onClose() }} placement="top-start" className="p-1">
      {more ? (
        <EmojiPicker onPick={(emoji) => { setMore(false); onClose(); onPick(emoji) }} />
      ) : (
        <div className="flex items-center gap-0.5">
          {QUICK_REACTIONS.map((emoji) => (
            <button
              key={emoji}
              type="button"
              onClick={() => { onClose(); onPick(emoji) }}
              aria-label={`React ${emoji}`}
              className={cn('flex size-9 cursor-pointer items-center justify-center rounded-lg text-xl transition-transform hover:scale-125 hover:bg-page', focusRing)}
            >
              {emoji}
            </button>
          ))}
          <button
            ref={moreRef}
            type="button"
            onClick={() => setMore(true)}
            aria-label="More reactions"
            className={cn('flex size-9 cursor-pointer items-center justify-center rounded-lg text-muted hover:bg-page hover:text-ink', focusRing)}
          >
            <PlusIcon size={16} />
          </button>
        </div>
      )}
    </Popover>
  )
}

/**
 * One message: bubble, quoted reply, photos and files, reactions, time and ticks. A toolbar
 * (react, reply, more) shows on hover or focus, and when the bubble is tapped on a phone.
 */
export function MessageBubble({ row, conversation, me, highlighted, actions }) {
  const { message, startsRun, endsRun } = row
  const mine = message.sender?.id === me
  const isGroup = conversation.type === 'group'
  const pending = message.status === 'sending' || message.status === 'failed'
  const [active, setActive] = useState(false)
  const [reacting, setReacting] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  const reactRef = useRef(null)
  const moreRef = useRef(null)
  const [openedAt] = useState(Date.now)

  const names = new Map(conversation.members.map((member) => [member.id, member.id === me ? 'You' : member.name]))
  const others = conversation.members.filter((member) => member.id !== me)
  const seen = mine && others.length > 0 && others.every((member) => new Date(member.lastReadAt) >= new Date(message.createdAt))
  const iAmAdmin = conversation.members.find((member) => member.id === me)?.role === 'admin'
  const canEdit = mine && !message.deleted && !pending && message.text !== '' && openedAt - new Date(message.createdAt) < EDIT_WINDOW_MS
  const canDelete = !message.deleted && !pending && (mine || (isGroup && iAmAdmin))

  if (message.kind === 'system') {
    return (
      <div data-message-id={message.id} className="flex justify-center px-4 py-2">
        <span className="rounded-full bg-line-soft px-3 py-1 text-center text-[0.75rem] text-muted">{message.text}</span>
      </div>
    )
  }

  const startEdit = () => {
    setDraft(message.text)
    setEditing(true)
  }
  async function saveEdit() {
    const text = draft.trim()
    if (!text || text === message.text) return setEditing(false)
    setEditing(false)
    await actions.edit(message.id, text)
  }

  const menuItems = [
    { key: 'copy', label: 'Copy text', icon: CopyIcon, hidden: !message.text, onSelect: () => navigator.clipboard?.writeText(message.text) },
    { key: 'forward', label: 'Forward', icon: ForwardIcon, hidden: pending, onSelect: () => actions.forward(message) },
    { key: 'pin', label: message.pinned ? 'Unpin' : 'Pin', icon: PinIcon, hidden: pending, onSelect: () => actions.pin(message) },
    { key: 'info', label: 'Message info', icon: InfoIcon, hidden: !mine || pending, onSelect: () => actions.info(message) },
  ]
  const hasMenu = menuItems.some((item) => !item.hidden)
  const toolbarShown = active || reacting || menuOpen

  const bubble = mine ? 'bg-accent text-white' : 'border border-line bg-surface text-ink'
  const radius = mine
    ? cn('rounded-2xl', !startsRun && 'rounded-tr-md', !endsRun && 'rounded-br-md')
    : cn('rounded-2xl', !startsRun && 'rounded-tl-md', !endsRun && 'rounded-bl-md')

  return (
    <div
      data-message-id={message.id}
      className={cn('group flex gap-2 px-3 sm:px-5', mine ? 'justify-end' : 'justify-start', startsRun ? 'pt-3' : 'pt-0.5')}
    >
      {isGroup && !mine && (
        <span className="w-8.5 flex-none self-end">
          {endsRun && <ChatAvatar person={message.sender} size="sm" showOnline={false} />}
        </span>
      )}
      <div className={cn('relative flex max-w-[82%] min-w-0 flex-col sm:max-w-[72%]', mine ? 'items-end' : 'items-start')}>
        {isGroup && !mine && startsRun && (
          <span className="mb-0.5 px-1 text-[0.75rem] font-semibold text-ink-3">{message.sender?.name}</span>
        )}

        <div className="relative max-w-full">
          {/* Hover toolbar */}
          {!pending && !message.deleted && !editing && (
            <div
              className={cn(
                // Beside the bubble on wide screens (never over the text); above it on phones.
                'absolute z-10 items-center gap-0.5 rounded-control border border-line bg-surface p-0.5 shadow-card',
                mine
                  ? '-top-9 right-2 sm:top-1/2 sm:right-full sm:mr-2 sm:-translate-y-1/2'
                  : '-top-9 left-2 sm:top-1/2 sm:left-full sm:ml-2 sm:-translate-y-1/2',
                toolbarShown ? 'flex' : 'hidden group-focus-within:flex group-hover:flex',
              )}
            >
              <ToolbarButton label="React" buttonRef={reactRef} onClick={() => setReacting((v) => !v)} active={reacting}>
                <SmileIcon size={17} />
              </ToolbarButton>
              <ToolbarButton label="Reply" onClick={() => actions.reply(message)}>
                <ReplyIcon size={17} />
              </ToolbarButton>
              {canEdit && (
                <ToolbarButton label="Edit message" onClick={startEdit}>
                  <PencilIcon size={17} />
                </ToolbarButton>
              )}
              {canDelete && (
                <ToolbarButton label="Delete message" onClick={() => actions.remove(message)}>
                  <TrashIcon size={17} className="text-rose-ink" />
                </ToolbarButton>
              )}
              {hasMenu && (
                <ToolbarButton label="More" buttonRef={moreRef} onClick={() => setMenuOpen((v) => !v)} active={menuOpen}>
                  <MoreIcon size={17} />
                </ToolbarButton>
              )}
            </div>
          )}
          <ReactionPicker
            anchorRef={reactRef}
            open={reacting}
            onClose={() => setReacting(false)}
            onPick={(emoji) => actions.react(message.id, emoji)}
          />
          <Menu anchorRef={moreRef} open={menuOpen} onClose={() => setMenuOpen(false)} items={menuItems} placement={mine ? 'bottom-end' : 'bottom-start'} />

          <div
            onClick={(event) => {
              if (event.target.closest('a,button,img,textarea')) return
              setActive((v) => !v)
            }}
            className={cn(
              'flex max-w-full flex-col gap-1.5 px-3.5 py-2 text-[0.90625rem] leading-relaxed transition-shadow',
              message.deleted ? 'border border-dashed border-line text-muted italic' : bubble,
              radius,
              highlighted && 'ring-2 ring-focus ring-offset-2 ring-offset-page',
              message.status === 'sending' && 'opacity-80',
            )}
          >
            {message.forwarded && !message.deleted && (
              <span className={cn('flex items-center gap-1 text-[0.71875rem] italic', mine ? 'text-white' : 'text-muted')}>
                <ForwardIcon size={12} /> Forwarded
              </span>
            )}
            {message.replyTo && !message.deleted && (
              <button
                type="button"
                onClick={() => actions.jump(message.replyTo.id)}
                className={cn(
                  'flex max-w-full cursor-pointer flex-col rounded-lg border-l-[3px] px-2.5 py-1 text-left text-[0.78125rem]',
                  mine ? 'border-white bg-accent-hover' : 'border-accent-ink bg-page',
                  focusRing,
                )}
              >
                <span className="font-semibold">{message.replyTo.sender?.id === me ? 'You' : (message.replyTo.sender?.name ?? 'Message')}</span>
                <span className="line-clamp-2 break-words">{message.replyTo.deleted ? 'This message was deleted' : message.replyTo.preview}</span>
              </button>
            )}

            {message.deleted ? (
              <span>{deletedNote(message, me)}</span>
            ) : (
              <>
                <ChatAttachments files={message.attachments} mine={mine} />
                {editing ? (
                  <div className="flex w-72 max-w-full flex-col gap-2">
                    <textarea
                      autoFocus
                      value={draft}
                      maxLength={MAX_MESSAGE_CHARS}
                      onChange={(event) => setDraft(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === 'Escape') setEditing(false)
                        if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                          event.preventDefault()
                          saveEdit()
                        }
                      }}
                      rows={3}
                      aria-label="Edit message"
                      className="w-full resize-none rounded-lg border border-field-line bg-field p-2 text-[0.875rem] text-ink outline-none focus:border-focus focus:ring-3 focus:ring-focus-ring"
                    />
                    <div className="flex justify-end gap-2 text-[0.78125rem] font-semibold">
                      <button type="button" onClick={() => setEditing(false)} className={cn('cursor-pointer rounded-lg px-2.5 py-1 hover:bg-page/20', focusRing)}>
                        Cancel
                      </button>
                      <button type="button" onClick={saveEdit} className={cn('cursor-pointer rounded-lg bg-surface px-2.5 py-1 text-accent-ink', focusRing)}>
                        Save
                      </button>
                    </div>
                  </div>
                ) : (
                  message.text && (
                    <p className="break-words whitespace-pre-wrap">
                      <MessageText text={message.text} mine={mine} mentions={message.mentions} me={me} />
                    </p>
                  )
                )}
                {!editing && message.text && crmLinksIn(message.text).map((link) => <LinkPreview key={`${link.type}${link.id}`} link={link} />)}
              </>
            )}

            <span
              className={cn(
                'flex items-center gap-1 self-end text-[0.6875rem] leading-none',
                mine && !message.deleted ? 'text-white' : 'text-muted',
              )}
            >
              {message.pinned && !message.deleted && <PinIcon size={12} aria-label="Pinned" />}
              {message.editedAt && !message.deleted && <span>Edited</span>}
              <time dateTime={message.createdAt} title={formatDateTime(message.createdAt)}>
                {clockTime(message.createdAt)}
              </time>
              {mine && !message.deleted && <Ticks message={message} seen={seen} />}
            </span>
          </div>
        </div>

        {message.reactions.length > 0 && (
          <div className={cn('relative z-10 -mt-1.5 flex flex-wrap gap-1 px-1', mine ? 'justify-end' : 'justify-start')}>
            {message.reactions.map((reaction) => {
              const minePicked = reaction.users.includes(me)
              return (
                <button
                  key={reaction.emoji}
                  type="button"
                  onClick={() => actions.react(message.id, reaction.emoji)}
                  title={reaction.users.map((userId) => names.get(userId) ?? 'Former colleague').join(', ')}
                  aria-label={`${reaction.emoji} ${reaction.users.length}, ${minePicked ? 'remove yours' : 'add yours'}`}
                  aria-pressed={minePicked}
                  className={cn(
                    'flex cursor-pointer items-center gap-1 rounded-full border px-2 py-0.5 text-[0.78125rem] shadow-xs transition-colors',
                    minePicked ? 'border-accent-ink bg-accent-tint text-accent-ink' : 'border-line bg-surface text-ink-2 hover:bg-page',
                    focusRing,
                  )}
                >
                  <span className="text-sm leading-none">{reaction.emoji}</span>
                  {reaction.users.length > 1 && <span className="font-semibold">{reaction.users.length}</span>}
                </button>
              )
            })}
          </div>
        )}

        {message.status === 'failed' && (
          <div className="mt-1 flex items-center gap-2 px-1 text-[0.75rem] text-rose-ink">
            <AlertIcon size={14} />
            Not sent.
            <button type="button" onClick={() => actions.retry(message)} className={cn('cursor-pointer font-semibold underline', focusRing)}>
              Retry
            </button>
          </div>
        )}
      </div>
    </div>
  )
}
