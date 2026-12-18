import { useEffect, useImperativeHandle, useRef, useState } from 'react'
import { sendTyping, uploadChatFile } from '../../api/chat'
import { CloseIcon, FileIcon, PaperclipIcon, SendIcon, SmileIcon, AlertIcon } from '../../components/icons'
import { useToast } from '../../components/toast/useToast'
import { EmojiPicker } from '../../components/ui/EmojiPicker'
import { Popover } from '../../components/ui/Popover'
import { Spinner } from '../../components/ui/Spinner'
import { cn } from '../../lib/cn'
import { prepareUpload } from '../../lib/compressImage'
import { focusRing } from '../../lib/styles'
import { AiAssist } from './AiAssist'
import { ChatAvatar } from './ChatAvatar'
import { fileSize, MAX_FILES, MAX_MESSAGE_CHARS, previewFor } from './chatFormat'

const MAX_UPLOAD_BYTES = 4 * 1024 * 1024
const TYPING_GAP_MS = 3000
const draftKey = (conversationId) => `vfi-chat-draft:${conversationId}`

function readDraft(conversationId) {
  try {
    return localStorage.getItem(draftKey(conversationId)) ?? ''
  } catch {
    return ''
  }
}

function saveDraft(conversationId, text) {
  try {
    if (text) localStorage.setItem(draftKey(conversationId), text)
    else localStorage.removeItem(draftKey(conversationId))
  } catch {
    // storage blocked: the draft just isn't kept
  }
}

/** The "@word" being typed at the cursor, if any: where it starts and what has been typed after the @. */
function mentionAt(value, caret) {
  const match = /(^|\s)@([^\s@]{0,30})$/.exec(value.slice(0, caret))
  return match ? { start: caret - match[2].length - 1, query: match[2] } : null
}

/** Phones: Enter starts a new line and the button sends. Computers: Enter sends. */
const enterSends = () => !window.matchMedia('(pointer: coarse)').matches

function Attachment({ item, onRemove }) {
  return (
    <div className="relative flex h-16 min-w-0 max-w-52 items-center gap-2 overflow-hidden rounded-xl border border-line bg-page pr-8 pl-1.5">
      {item.previewUrl ? (
        <img src={item.previewUrl} alt="" className="size-12 flex-none rounded-lg object-cover" />
      ) : (
        <span className="flex size-12 flex-none items-center justify-center rounded-lg bg-rose text-rose-ink">
          <FileIcon size={20} />
        </span>
      )}
      <span className="flex min-w-0 flex-col text-[0.75rem]">
        <span className="truncate font-semibold">{item.name || 'File'}</span>
        <span className={cn('flex items-center gap-1', item.status === 'error' ? 'text-rose-ink' : 'text-muted')}>
          {item.status === 'uploading' && <Spinner size={12} />}
          {item.status === 'error' ? (
            <>
              <AlertIcon size={12} />
              {item.error}
            </>
          ) : item.status === 'uploading' ? (
            'Uploading…'
          ) : (
            fileSize(item.bytes)
          )}
        </span>
      </span>
      <button
        type="button"
        onClick={onRemove}
        aria-label={`Remove ${item.name || 'file'}`}
        className={cn('absolute top-1 right-1 flex size-6 cursor-pointer items-center justify-center rounded-full text-muted hover:bg-line-soft hover:text-ink', focusRing)}
      >
        <CloseIcon size={13} />
      </button>
    </div>
  )
}

/**
 * Where a message is written: grows as you type, Enter sends (Shift+Enter for a new line), the
 * draft is kept per chat, photos and PDFs can be attached, pasted or dropped, and emoji added.
 * `ref.addFiles(fileList)` lets the whole chat pane accept dropped files.
 */
export function Composer({ ref, conversation, me, replyTo, onCancelReply, onSend, disabledReason }) {
  const toast = useToast()
  const [text, setText] = useState(() => readDraft(conversation.id))
  const [files, setFiles] = useState([])
  const [emojiOpen, setEmojiOpen] = useState(false)
  const field = useRef(null)
  const picker = useRef(null)
  const fileInput = useRef(null)
  const lastTyping = useRef(0)
  const assist = useRef(null)
  const [mention, setMention] = useState(null) // { start, query } while choosing someone to tag
  const [choice, setChoice] = useState(0)
  const [tagged, setTagged] = useState([]) // [{ id, name }] chosen from the list

  // Grow with the text, up to about 8 lines.
  useEffect(() => {
    const element = field.current
    if (!element) return
    element.style.height = 'auto'
    element.style.height = `${Math.min(element.scrollHeight, 200)}px`
  }, [text])

  // Keep the draft (after a short pause, not on every key).
  useEffect(() => {
    const timer = setTimeout(() => saveDraft(conversation.id, text), 300)
    return () => clearTimeout(timer)
  }, [conversation.id, text])

  // Replying puts the cursor in the box.
  useEffect(() => {
    if (replyTo) field.current?.focus()
  }, [replyTo])

  async function addFiles(list) {
    const chosen = [...list]
    if (chosen.length === 0) return
    const room = MAX_FILES - files.length
    if (chosen.length > room) toast.info(`Up to ${MAX_FILES} files per message`, room > 0 ? `Added the first ${room}.` : undefined)
    for (const file of chosen.slice(0, Math.max(room, 0))) {
      const localId = crypto.randomUUID()
      const isImage = file.type.startsWith('image/')
      const entry = { localId, name: file.name, mime: file.type, bytes: file.size, status: 'uploading', previewUrl: isImage ? URL.createObjectURL(file) : null }
      setFiles((current) => [...current, entry])
      try {
        const blob = await prepareUpload(file, { maxBytes: MAX_UPLOAD_BYTES })
        const saved = await uploadChatFile(conversation.id, blob, file.name)
        setFiles((current) => current.map((item) => (item.localId === localId ? { ...item, ...saved, status: 'done' } : item)))
      } catch (error) {
        setFiles((current) => current.map((item) => (item.localId === localId ? { ...item, status: 'error', error: error.message?.slice(0, 40) || 'Not sent' } : item)))
        toast.error('Could not add the file', error.message)
      }
    }
  }
  useImperativeHandle(ref, () => ({ addFiles }))

  // Only groups tag people (in a direct chat the other person is the only one who can read it).
  const candidates =
    mention && conversation.type === 'group'
      ? conversation.members
          .filter((member) => member.id !== me && member.active !== false && member.name.toLowerCase().includes(mention.query.toLowerCase()))
          .slice(0, 6)
      : []

  function pickMention(person) {
    const element = field.current
    const caret = element?.selectionStart ?? text.length
    const insert = `@${person.name} `
    setText((current) => `${current.slice(0, mention.start)}${insert}${current.slice(caret)}`)
    setTagged((current) => (current.some((item) => item.id === person.id) ? current : [...current, { id: person.id, name: person.name }]))
    setMention(null)
    requestAnimationFrame(() => {
      element?.focus()
      element?.setSelectionRange(mention.start + insert.length, mention.start + insert.length)
    })
  }

  const uploading = files.some((item) => item.status === 'uploading')
  const ready = files.filter((item) => item.status === 'done')
  const canSend = !disabledReason && !uploading && (text.trim().length > 0 || ready.length > 0)

  function send() {
    if (!canSend) return
    onSend({
      clientId: crypto.randomUUID(),
      text: text.trim(),
      replyTo,
      // Only people whose @name is still in the message are tagged.
      mentions: tagged.filter((person) => text.includes(`@${person.name}`)),
      files: ready.map(({ id, name, mime, bytes, previewUrl }) => ({ id, name, mime, bytes, previewUrl })),
    })
    setText('')
    saveDraft(conversation.id, '')
    setFiles([])
    setTagged([])
    setMention(null)
    onCancelReply()
    field.current?.focus()
  }

  function onChange(event) {
    const value = event.target.value
    setText(value)
    setMention(mentionAt(value, event.target.selectionStart ?? value.length))
    setChoice(0)
    const now = Date.now()
    if (value.trim() && now - lastTyping.current > TYPING_GAP_MS) {
      lastTyping.current = now
      sendTyping(conversation.id)
    }
  }

  function onKeyDown(event) {
    if (candidates.length > 0) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        setChoice((current) => (current + (event.key === 'ArrowDown' ? 1 : candidates.length - 1)) % candidates.length)
        return
      }
      if ((event.key === 'Enter' || event.key === 'Tab') && !event.nativeEvent.isComposing) {
        event.preventDefault()
        pickMention(candidates[Math.min(choice, candidates.length - 1)])
        return
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        setMention(null)
        return
      }
    }
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && enterSends()) {
      event.preventDefault()
      send()
    }
    if (event.key === 'Escape' && replyTo) onCancelReply()
    // Ctrl/Cmd + Shift + E: ✨ improve my message
    if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === 'e') {
      event.preventDefault()
      assist.current?.toggle()
    }
  }

  /** The AI's version replaces the draft, with a way back. */
  function applyAi(improved) {
    const before = text
    setText(improved)
    toast.info('Message updated', 'Check it, then send.', { label: 'Undo', onClick: () => setText(before) })
    requestAnimationFrame(() => field.current?.focus())
  }

  function onPaste(event) {
    const pasted = [...event.clipboardData.files]
    if (pasted.length > 0) {
      event.preventDefault()
      addFiles(pasted)
    }
  }

  function insertEmoji(emoji) {
    const element = field.current
    const start = element?.selectionStart ?? text.length
    const end = element?.selectionEnd ?? text.length
    setText((current) => `${current.slice(0, start)}${emoji}${current.slice(end)}`)
    requestAnimationFrame(() => {
      element?.focus()
      element?.setSelectionRange(start + emoji.length, start + emoji.length)
    })
  }

  const showCount = text.length > MAX_MESSAGE_CHARS - 500

  return (
    <div className="flex flex-col gap-2 border-t border-line bg-surface px-3 pt-3 pb-3 sm:px-5">
      {replyTo && (
        <div className="flex items-start gap-3 rounded-xl border-l-[3px] border-accent-ink bg-page px-3 py-2">
          <div className="flex min-w-0 flex-1 flex-col text-[0.78125rem]">
            <span className="font-semibold text-accent-ink">Replying to {replyTo.sender?.name ?? 'message'}</span>
            <span className="truncate text-ink-3">{previewFor(replyTo)}</span>
          </div>
          <button type="button" onClick={onCancelReply} aria-label="Cancel reply" className={cn('flex size-6 flex-none cursor-pointer items-center justify-center rounded-full text-muted hover:bg-line-soft', focusRing)}>
            <CloseIcon size={14} />
          </button>
        </div>
      )}

      {files.length > 0 && (
        <div className="flex gap-2 overflow-x-auto pb-1">
          {files.map((item) => (
            <Attachment key={item.localId} item={item} onRemove={() => setFiles((current) => current.filter((candidate) => candidate.localId !== item.localId))} />
          ))}
        </div>
      )}

      {disabledReason ? (
        <p className="rounded-xl bg-page px-4 py-3 text-center text-[0.84375rem] text-muted">{disabledReason}</p>
      ) : (
        <div className="flex items-end gap-1.5">
          <button
            type="button"
            onClick={() => fileInput.current?.click()}
            aria-label="Attach a photo or PDF"
            title="Attach a photo or PDF"
            className={cn('flex size-10 flex-none cursor-pointer items-center justify-center rounded-full text-ink-3 transition-colors hover:bg-page hover:text-ink', focusRing)}
          >
            <PaperclipIcon size={20} />
          </button>
          <input
            ref={fileInput}
            type="file"
            multiple
            accept="image/*,application/pdf"
            className="sr-only"
            tabIndex={-1}
            onChange={(event) => {
              addFiles(event.target.files)
              event.target.value = ''
            }}
          />
          <div className="relative flex min-w-0 flex-1 items-end rounded-[1.375rem] border border-field-line bg-field pr-1 transition-colors focus-within:border-focus focus-within:bg-surface focus-within:ring-3 focus-within:ring-focus-ring">
            {candidates.length > 0 && (
              <ul
                role="listbox"
                aria-label="Tag a person"
                className="absolute bottom-full left-0 z-30 mb-2 w-72 max-w-full overflow-hidden rounded-xl border border-line bg-surface p-1 shadow-card"
              >
                {candidates.map((person, index) => (
                  <li key={person.id} role="option" aria-selected={index === choice}>
                    <button
                      type="button"
                      // Keep focus in the box: choosing must not blur the textarea.
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => pickMention(person)}
                      onMouseEnter={() => setChoice(index)}
                      className={cn('flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2 py-1.5 text-left', index === choice ? 'bg-accent-tint' : 'hover:bg-page')}
                    >
                      <ChatAvatar person={person} size="sm" showOnline={false} />
                      <span className="flex min-w-0 flex-col">
                        <span className="truncate text-[0.84375rem] font-semibold">{person.name}</span>
                        {person.team && <span className="truncate text-[0.71875rem] text-muted">{person.team}</span>}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <textarea
              ref={field}
              value={text}
              rows={1}
              maxLength={MAX_MESSAGE_CHARS}
              onChange={onChange}
              onKeyDown={onKeyDown}
              onClick={(event) => setMention(mentionAt(text, event.target.selectionStart ?? text.length))}
              onPaste={onPaste}
              placeholder="Write a message"
              aria-label="Message"
              className="max-h-50 min-h-11 min-w-0 flex-1 resize-none self-center bg-transparent px-4 py-2.5 text-[0.90625rem] leading-normal text-ink outline-none placeholder:text-muted"
            />
            <AiAssist ref={assist} text={text} onApply={applyAi} />
            <button
              ref={picker}
              type="button"
              onClick={() => setEmojiOpen((open) => !open)}
              aria-label="Add an emoji"
              aria-expanded={emojiOpen}
              className={cn('mb-1 flex size-9 flex-none cursor-pointer items-center justify-center rounded-full text-ink-3 transition-colors hover:bg-page hover:text-ink', focusRing)}
            >
              <SmileIcon size={20} />
            </button>
            <Popover anchorRef={picker} open={emojiOpen} onClose={() => setEmojiOpen(false)} placement="top-end">
              <EmojiPicker onPick={insertEmoji} />
            </Popover>
          </div>
          <button
            type="button"
            onClick={send}
            disabled={!canSend}
            aria-label="Send message"
            className={cn(
              'flex size-11 flex-none cursor-pointer items-center justify-center rounded-full bg-accent text-white shadow-accent transition-all hover:bg-accent-hover active:scale-95 disabled:cursor-not-allowed disabled:opacity-40 disabled:shadow-none',
              focusRing,
            )}
          >
            <SendIcon size={19} />
          </button>
        </div>
      )}
      {showCount && !disabledReason && (
        <p className={cn('px-2 text-right text-[0.71875rem]', text.length >= MAX_MESSAGE_CHARS ? 'text-rose-ink' : 'text-muted')}>
          {text.length.toLocaleString()} / {MAX_MESSAGE_CHARS.toLocaleString()}
        </p>
      )}
    </div>
  )
}
