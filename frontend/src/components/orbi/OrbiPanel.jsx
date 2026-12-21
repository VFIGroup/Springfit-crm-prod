import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { useLocation } from 'react-router'
import { useOrbiAsk } from '../../api/orbi'
import { useAuth } from '../../auth/useAuth'
import { cn } from '../../lib/cn'
import { focusRing } from '../../lib/styles'
import { CloseIcon, RefreshIcon, SendIcon } from '../icons'
import { OrbiBlocks } from './OrbiBlocks'
import { OrbiText } from './OrbiText'
import { MicIcon, OrbiMark, SpeakerIcon } from './OrbiIcons'
import { VOICE_LANGUAGES, useSpeechInput, useSpeechOutput, useWakePhrase } from './useSpeech'

/**
 * Orbi's window: the conversation, Orbi's answers with their charts, lists and drafts, and a box
 * to type or speak in. The conversation is kept in this browser only (per person; cleared when
 * they sign out, see auth/AuthProvider.jsx), and only its last few messages go to the server.
 */

const ORBI_STORAGE_PREFIX = 'vfi.orbi.'
const PREFS_KEY = 'vfi.orbiPrefs'
const KEEP_MESSAGES = 30


/** The lead open on screen, from the address (?lead=<id>, or ?chat=<id> in the WhatsApp inbox). */
function openLeadId(search) {
  const params = new URLSearchParams(search)
  const id = params.get('lead') ?? params.get('chat')
  return id && /^[a-f\d]{24}$/i.test(id) ? id : null
}

function readJson(key, fallback) {
  try {
    return JSON.parse(localStorage.getItem(key)) ?? fallback
  } catch {
    return fallback
  }
}
function writeJson(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // storage blocked or full: the conversation just won't survive a reload
  }
}

const newId = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`)


function Suggestions({ leads, onAsk, onPrefill }) {
  const items = [
    ...(leads
      ? [
          { label: 'Leads received today', ask: 'How many leads came in today, by source?' },
          { label: "What's on my day?", ask: "What's on my day?" },
          { label: 'Leads this week by day', ask: 'Show leads received in the last 7 days by day' },
        ]
      : []),
    { label: "Who's in the Amore team?", ask: "Who's in the Amore team?" },
    { label: 'Send a message', prefill: 'Send a message to ' },
    { label: 'How do I transfer a lead?', ask: 'How do I transfer a lead?' },
  ]
  return (
    <div className="flex flex-wrap gap-2">
      {items.map((item) => (
        <button
          key={item.label}
          type="button"
          onClick={() => (item.prefill ? onPrefill(item.prefill) : onAsk(item.ask))}
          className={cn(
            'rounded-full border border-line/70 bg-surface/70 px-3 py-1.5 backdrop-blur text-left text-[0.8125rem] font-medium text-ink-2 transition-colors hover:border-accent/40 hover:bg-accent-tint hover:text-accent-ink',
            focusRing,
          )}
        >
          {item.label}
        </button>
      ))}
    </div>
  )
}

function Thinking() {
  return (
    <div className="flex items-center gap-2 text-[0.8125rem] text-muted" role="status">
      <span className="flex gap-1" aria-hidden="true">
        {['bg-orbi-1', 'bg-orbi-2', 'bg-orbi-3'].map((colour, dot) => (
          <span
            key={dot}
            className={cn('size-1.5 rounded-full motion-safe:animate-bounce', colour)}
            style={{ animationDelay: `${dot * 140}ms` }}
          />
        ))}
      </span>
      Orbi is looking…
    </div>
  )
}

export function OrbiPanel({ open, onClose, status, wake, setWake, onOpen }) {
  const { user } = useAuth()
  const { pathname, search } = useLocation()
  const storageKey = `${ORBI_STORAGE_PREFIX}${user.id}`
  const [messages, setMessages] = useState(() => readJson(storageKey, []))
  const [draft, setDraft] = useState('')
  const [prefs, setPrefs] = useState(() => ({ speak: false, lang: 'en-IN', ...readJson(PREFS_KEY, {}) }))
  const ask = useOrbiAsk()
  const listRef = useRef(null)
  const inputRef = useRef(null)
  const inputId = useId()
  const titleId = useId()

  const speech = useSpeechOutput()
  const { cancel: stopSpeaking } = speech

  useEffect(() => writeJson(storageKey, messages.slice(-KEEP_MESSAGES)), [messages, storageKey])
  useEffect(() => writeJson(PREFS_KEY, prefs), [prefs])

  // Newest at the bottom, in view.
  useEffect(() => {
    if (!open) return
    const list = listRef.current
    list?.scrollTo({ top: list.scrollHeight, behavior: 'smooth' })
  }, [messages, ask.isPending, open])

  useEffect(() => {
    if (open) inputRef.current?.focus()
    else stopSpeaking()
  }, [open, stopSpeaking])

  // `before`: the conversation to add the question to (a retry drops the failed attempt first).
  const send = useCallback(
    (raw, before = messages, voice = false) => {
      const text = raw.trim()
      if (!text || ask.isPending) return
      const question = { id: newId(), role: 'user', text }
      const next = [...before.filter((message) => !message.error), question]
      setMessages(next)
      setDraft('')
      stopSpeaking()
      ask.mutate(
        {
          ...(voice && { voice: true }),
          messages: next.filter((message) => message.text).slice(-KEEP_MESSAGES).map(({ role, text: body }) => ({ role, text: body })),
          page: `${pathname}${search}`.slice(0, 200),
          // The lead open on screen (?lead= or the WhatsApp ?chat=), for "summarise this lead".
          ...(openLeadId(search) && { leadId: openLeadId(search) }),
        },
        {
          onSuccess: (data) => {
            const blocks = data.blocks.map((block) => (block.type === 'draft' ? { ...block, clientId: newId() } : block))
            setMessages((current) => [...current, { id: newId(), role: 'assistant', text: data.text, blocks }])
            if (prefs.speak && !document.hidden && inputRef.current?.getClientRects().length) speech.speak(data.text, prefs.lang)
          },
          onError: (error) => {
            setMessages((current) => [
              ...current,
              { id: newId(), role: 'assistant', text: '', error: error.message || 'Something went wrong. Try again.', retry: text },
            ])
          },
        },
      )
    },
    [ask, messages, pathname, search, prefs, speech, stopSpeaking],
  )

  const mic = useSpeechInput({
    lang: prefs.lang,
    onText: (heard, final) => {
      if (final) send(heard, messages, true)
      else setDraft(heard)
    },
  })

  const { abort: abortMic } = mic
  useEffect(() => {
    if (!open) abortMic()
  }, [open, abortMic])

  const [wakeError, setWakeError] = useState('')
  useWakePhrase({
    enabled: wake,
    paused: mic.listening || speech.speaking || ask.isPending || Boolean(draft),
    lang: prefs.lang,
    onWake: (command) => {
      onOpen()
      if (command) send(command, messages, true)
      else mic.listen()
    },
    onFailure: () => {
      setWake(false)
      setWakeError('Hey Orbi stopped. Check microphone access and try again.')
    },
  })

  function retry(message) {
    // Drop the failed answer and the question it was for, then ask again.
    const at = messages.findIndex((item) => item.id === message.id)
    const before = messages.slice(0, at).filter((item, index) => !(index === at - 1 && item.role === 'user'))
    send(message.retry, before)
  }

  function newChat() {
    stopSpeaking()
    setMessages([])
    setDraft('')
    inputRef.current?.focus()
  }

  function updateBlock(messageId, index, block) {
    setMessages((current) =>
      current.map((message) =>
        message.id === messageId
          ? { ...message, blocks: message.blocks.map((item, blockIndex) => (blockIndex === index ? block : item)) }
          : message,
      ),
    )
  }

  // On a phone the window covers the page, so close it when a link leads somewhere.
  const afterNavigate = () => {
    if (window.matchMedia?.('(max-width: 639px)').matches) onClose()
  }

  const onKeyDown = (event) => {
    if (event.key === 'Escape') {
      event.stopPropagation()
      onClose()
    }
  }

  const firstName = user.name?.split(' ')[0] ?? ''
  const lowOnQuestions = status?.left != null && status.left <= 10

  return (
    <section
      role="dialog"
      aria-modal="false"
      aria-labelledby={titleId}
      hidden={!open}
      onKeyDown={onKeyDown}
      className={cn(
        // Frosted glass: the page shows through, blurred. (The theme's surface colour, so it is white
        // glass on light themes and dark glass on dark ones.)
        'fixed z-40 isolate flex-col overflow-hidden bg-surface/80 shadow-[0_24px_60px_-20px_rgb(40_20_90/0.35)] backdrop-blur-2xl backdrop-saturate-150',
        open ? 'flex' : 'hidden',
        // Phones: the whole screen. Larger screens: a window at the bottom right.
        'inset-0 sm:inset-auto sm:right-5 sm:bottom-24 sm:h-[min(40rem,calc(100dvh-8rem))] sm:w-[26rem] sm:rounded-3xl sm:border sm:border-line/70',
        'motion-safe:animate-card-in',
      )}
    >
      {/* Soft colour glows behind the glass, drifting slowly. Decorative. */}
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 -z-10 overflow-hidden">
        <span className="absolute -top-24 -right-20 size-72 rounded-full bg-orbi-2/20 blur-3xl motion-safe:animate-orbi-drift" />
        <span className="absolute -bottom-28 -left-24 size-80 rounded-full bg-orbi-3/20 blur-3xl motion-safe:animate-orbi-drift [animation-delay:-7s]" />
        <span className="absolute top-1/3 left-1/3 size-48 rounded-full bg-orbi-1/10 blur-3xl" />
      </div>
      <header className="flex flex-none items-center gap-3 border-b border-line/50 bg-surface/40 px-4 py-3">
        <OrbiMark size={38} animated />
        <div className="min-w-0 flex-1">
          <h2 id={titleId} className="text-[0.9375rem] leading-tight font-bold text-ink">
            Orbi
          </h2>
          <p className="truncate text-xs text-muted">Your CRM helper</p>
        </div>
        {speech.canSpeak && (
          <button
            type="button"
            onClick={() => {
              if (prefs.speak) stopSpeaking()
              setPrefs((current) => ({ ...current, speak: !current.speak }))
            }}
            aria-pressed={prefs.speak}
            title={prefs.speak ? 'Stop reading answers aloud' : 'Read answers aloud'}
            className={cn(
              'grid size-9 place-items-center rounded-full transition-colors',
              prefs.speak ? 'bg-accent-tint text-accent-ink' : 'text-muted hover:bg-page hover:text-ink',
              focusRing,
            )}
          >
            <SpeakerIcon size={18} muted={!prefs.speak} />
            <span className="sr-only">{prefs.speak ? 'Reading answers aloud: on' : 'Reading answers aloud: off'}</span>
          </button>
        )}
        <button
          type="button"
          onClick={newChat}
          title="New chat"
          disabled={messages.length === 0}
          className={cn(
            'grid size-9 place-items-center rounded-full text-muted transition-colors hover:bg-page hover:text-ink disabled:opacity-40',
            focusRing,
          )}
        >
          <RefreshIcon size={17} />
          <span className="sr-only">New chat</span>
        </button>
        <button
          type="button"
          onClick={onClose}
          title="Close"
          className={cn('grid size-9 place-items-center rounded-full text-muted transition-colors hover:bg-page hover:text-ink', focusRing)}
        >
          <CloseIcon size={18} />
          <span className="sr-only">Close Orbi</span>
        </button>
      </header>

      <div ref={listRef} className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 py-4" aria-live="polite">
        {messages.length === 0 && (
          <div className="flex flex-col gap-5 pt-4">
            <div className="flex flex-col items-center gap-3 text-center">
              <OrbiMark size={72} animated />
              <div>
                <p className="text-lg font-bold text-ink">Hi {firstName}, how can I help?</p>
                <p className="mx-auto mt-1 max-w-72 text-[0.8125rem] text-ink-2">
                  Ask about your leads, find a colleague, write a message, or ask how to do something in the CRM.
                  {mic.canListen && ' Tap the mic to speak.'}
                </p>
              </div>
            </div>
            <Suggestions leads={status?.leads} onAsk={send} onPrefill={(text) => (setDraft(text), inputRef.current?.focus())} />
          </div>
        )}

        {messages.map((message) =>
          message.role === 'user' ? (
            <div key={message.id} className="flex justify-end">
              <p className="max-w-[85%] rounded-2xl rounded-br-md bg-accent px-3.5 py-2 text-[0.875rem] whitespace-pre-wrap text-white shadow-accent">
                {message.text}
              </p>
            </div>
          ) : (
            <div key={message.id} className="flex items-start gap-2.5">
              <OrbiMark size={28} />
              <div className="flex min-w-0 flex-1 flex-col gap-2">
                {message.error ? (
                  <div className="rounded-2xl rounded-tl-md border border-rose/40 bg-surface/85 px-3.5 py-2.5 text-[0.8125rem] text-ink backdrop-blur">
                    <p>{message.error}</p>
                    {message.retry && (
                      <button
                        type="button"
                        onClick={() => retry(message)}
                        className={cn('mt-1.5 text-xs font-semibold text-accent-ink hover:underline', focusRing)}
                      >
                        Try again
                      </button>
                    )}
                  </div>
                ) : (
                  <div className="self-start rounded-2xl rounded-tl-md border border-line/60 bg-surface/85 px-3.5 py-2.5 text-[0.875rem] leading-relaxed text-ink-2 shadow-[0_2px_10px_-6px_rgb(40_20_90/0.25)] backdrop-blur">
                    <OrbiText text={message.text} />
                  </div>
                )}
                <OrbiBlocks
                  blocks={message.blocks}
                  onBlockChange={(index, block) => updateBlock(message.id, index, block)}
                  onNavigate={afterNavigate}
                  onPickPerson={(person) => {
                    setDraft(`Send a message to ${person.name}: `)
                    inputRef.current?.focus()
                  }}
                />
              </div>
            </div>
          ),
        )}
        {ask.isPending && <Thinking />}
      </div>

      <form
        className="flex-none border-t border-line/50 bg-surface/50 px-3 pt-2.5 pb-[max(0.75rem,env(safe-area-inset-bottom))]"
        onSubmit={(event) => {
          event.preventDefault()
          send(draft)
        }}
      >
        {(mic.error || wakeError || lowOnQuestions) && (
          <p className="mb-2 px-1 text-xs text-muted" role="status">
            {mic.error || wakeError || `${status.left} question${status.left === 1 ? '' : 's'} left today.`}
          </p>
        )}
        <div className="flex items-end gap-2">
          <label htmlFor={inputId} className="sr-only">
            Ask Orbi
          </label>
          <textarea
            id={inputId}
            ref={inputRef}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault()
                send(draft)
              }
            }}
            rows={1}
            maxLength={2000}
            placeholder={mic.listening ? 'Listening…' : 'Ask Orbi anything…'}
            className="max-h-32 min-h-11 flex-1 resize-none rounded-2xl border border-field-line bg-field/80 px-3.5 py-2.5 text-[0.875rem] text-ink outline-none [field-sizing:content] placeholder:text-muted focus:border-focus focus:bg-surface focus:ring-3 focus:ring-focus-ring"
          />
          {mic.canListen && (
            <div className="flex flex-none flex-col items-center gap-1">
              <button
                type="button"
                onClick={() => {
                  stopSpeaking()
                  if (mic.listening) mic.stop()
                  else {
                    setWake(false)
                    mic.listen()
                  }
                }}
                aria-pressed={mic.listening}
                title={mic.listening ? 'Stop listening' : 'Speak'}
                className={cn(
                  'relative grid size-11 place-items-center rounded-full transition-colors',
                  mic.listening ? 'bg-rose-solid text-white' : 'bg-page text-ink-2 hover:bg-accent-tint hover:text-accent-ink',
                  focusRing,
                )}
              >
                {mic.listening && (
                  <span aria-hidden="true" className="absolute inset-0 rounded-full bg-rose-solid/50 motion-safe:animate-ping" />
                )}
                <MicIcon size={19} className="relative" />
                <span className="sr-only">{mic.listening ? 'Stop listening' : 'Speak your question'}</span>
              </button>
            </div>
          )}
          <button
            type="submit"
            disabled={!draft.trim() || ask.isPending}
            title="Send"
            className={cn(
              'grid size-11 flex-none place-items-center rounded-full bg-accent text-white shadow-accent transition-colors hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-50',
              focusRing,
            )}
          >
            <SendIcon size={18} />
            <span className="sr-only">Ask</span>
          </button>
        </div>
        {mic.canListen && (
          <div className="mt-1.5 flex items-center gap-1 px-1 text-[0.6875rem] text-muted">
            <span>Voice:</span>
            {VOICE_LANGUAGES.map((language) => (
              <button
                key={language.key}
                type="button"
                onClick={() => setPrefs((current) => ({ ...current, lang: language.key }))}
                aria-pressed={prefs.lang === language.key}
                title={language.label}
                className={cn(
                  'rounded-md px-1.5 py-0.5 font-semibold transition-colors',
                  prefs.lang === language.key ? 'bg-accent-tint text-accent-ink' : 'hover:text-ink',
                  focusRing,
                )}
              >
                {language.short}
              </button>
            ))}
            <button type="button" aria-pressed={wake} className={cn('shrink-0 rounded-md px-2 py-1 font-semibold', wake ? 'bg-accent-tint text-accent-ink' : 'bg-page', focusRing)}
              onClick={() => {
                setWakeError('')
                if (wake || window.confirm('Listen for “Hey Orbi” while this CRM tab is visible, even with the panel closed? Your browser may send surrounding audio to its speech service. Commands after the phrase are submitted automatically. Turn off here or reload to stop.')) setWake(!wake)
              }}>
              Hey Orbi {wake ? 'on' : 'off'}
            </button>
            <span className="ml-auto">Orbi can make mistakes. Check before acting.</span>
          </div>
        )}
      </form>
    </section>
  )
}
