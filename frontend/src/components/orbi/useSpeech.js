import { useCallback, useEffect, useRef, useState } from 'react'

/**
 * Voice for Orbi, with the browser's own speech features (Web Speech API): nothing to install and
 * nothing to pay. Chrome, Edge, Safari and Android Chrome turn speech into text (Chrome does it
 * through Google's speech service; no audio reaches the CRM). Firefox can't, so `canListen` is false
 * there and the mic button is hidden.
 */
const Recognition = typeof window !== 'undefined' ? (window.SpeechRecognition ?? window.webkitSpeechRecognition) : null

/** Whether this browser can turn speech into text (no in Firefox). */
export const canRecognizeSpeech = Boolean(Recognition)

export const VOICE_LANGUAGES = [
  { key: 'en-IN', short: 'EN', label: 'English' },
  { key: 'hi-IN', short: 'हि', label: 'Hindi' },
]

/**
 * listen(): starts the mic. `onText(text, final)` gets the words as they are heard, and once more
 * with final = true when the person stops talking.
 */
export function useSpeechInput({ lang, onText }) {
  const [listening, setListening] = useState(false)
  const [error, setError] = useState('')
  const recognition = useRef(null)
  const onTextRef = useRef(onText)
  useEffect(() => {
    onTextRef.current = onText
  }, [onText])

  const stop = useCallback(() => recognition.current?.stop(), [])

  const listen = useCallback(() => {
    if (!Recognition) return
    recognition.current?.abort()
    const current = new Recognition()
    current.lang = lang
    current.interimResults = true
    current.continuous = false
    current.maxAlternatives = 1
    let heard = ''
    current.onresult = (event) => {
      if (recognition.current !== current) return
      heard = Array.from(event.results)
        .map((result) => result[0].transcript)
        .join('')
      onTextRef.current(heard, false)
    }
    current.onerror = (event) => {
      if (recognition.current !== current) return
      heard = ''
      if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
        setError('Allow the microphone for this site to talk to Orbi.')
      } else if (event.error === 'no-speech') {
        setError("I didn't hear anything. Tap the mic and try again.")
      } else if (event.error !== 'aborted') {
        setError('Voice is not working right now. Type instead.')
      }
    }
    current.onend = () => {
      if (recognition.current !== current) return
      setListening(false)
      recognition.current = null
      if (heard.trim()) onTextRef.current(heard.trim(), true)
      // Nothing usable heard: clear the half-heard words from the box.
      else onTextRef.current('', false)
    }
    setError('')
    recognition.current = current
    try {
      current.start()
      setListening(true)
    } catch {
      recognition.current = null
      setListening(false)
      setError('Voice is not working right now. Type instead.')
    }
  }, [lang])

  const abort = useCallback(() => {
    const session = recognition.current
    recognition.current = null
    session?.abort()
    setListening(false)
  }, [])
  useEffect(() => {
    const hide = () => { if (document.hidden) abort() }
    document.addEventListener('visibilitychange', hide)
    return () => {
      document.removeEventListener('visibilitychange', hide)
      abort()
    }
  }, [abort])

  return { canListen: Boolean(Recognition), listening, listen, stop, abort, error, clearError: () => setError('') }
}

const synth = typeof window !== 'undefined' ? window.speechSynthesis : null

/** Plain words for reading aloud (no ** or list dashes). */
const spoken = (text) =>
  text
    .replace(/\*\*/g, '')
    .replace(/^\s*-\s+/gm, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/([^.!?।\s]) *\n+/g, '$1. ')
    .replace(/\s+/g, ' ')
    .trim()

/** Reads Orbi's replies aloud, in the chosen language where the device has a voice for it. */
export function useSpeechOutput() {
  const [speaking, setSpeaking] = useState(false)
  // Chrome may drop an utterance nobody holds on to (then "end" never fires), and stops long
  // speech after about 15 seconds without saying so. So: keep a reference, and check the speech
  // engine itself twice a second while speaking.
  const utteranceRef = useRef(null)

  const cancel = useCallback(() => {
    synth?.cancel()
    utteranceRef.current = null
    setSpeaking(false)
  }, [])

  useEffect(() => {
    if (!speaking || !synth) return undefined
    let quiet = 0
    const timer = setInterval(() => {
      quiet = synth.speaking || synth.pending ? 0 : quiet + 1
      if (quiet >= 2) {
        utteranceRef.current = null
        setSpeaking(false)
      }
    }, 500)
    return () => clearInterval(timer)
  }, [speaking])

  const speak = useCallback((text, lang) => {
    if (!synth || !text) return
    synth.cancel()
    const utterance = new SpeechSynthesisUtterance(spoken(text))
    utterance.lang = lang
    const voices = synth.getVoices()
    const rank = (voice) => {
      const locale = voice.lang?.replace('_', '-').toLowerCase()
      if (!locale || locale.split('-')[0] !== lang.split('-')[0]) return -1
      const quality = /natural|neural|premium|enhanced/i.test(voice.name) ? 8 : /google/i.test(voice.name) ? 3 : 0
      return quality + (locale === lang.toLowerCase() ? 5 : 0)
    }
    const voice = voices.filter((item) => rank(item) >= 0).sort((a, b) => rank(b) - rank(a))[0]
    if (voice) utterance.voice = voice
    utterance.rate = 0.98
    const done = () => {
      if (utteranceRef.current !== utterance) return
      utteranceRef.current = null
      setSpeaking(false)
    }
    utterance.onend = done
    utterance.onerror = done
    utteranceRef.current = utterance
    setSpeaking(true)
    synth.speak(utterance)
  }, [])

  useEffect(() => () => synth?.cancel(), [])

  return { canSpeak: Boolean(synth), speaking, speak, cancel }
}

// The browser's speech service rarely writes "Orbi" as one word it knows, so the usual ways it
// hears it count too ("Orbit", "Orby", "Arby"…), after "hey", "hi", "hello" or "ok". The phrase must
// start what was said (one filler word like "uh" or "so" may come first), so a sentence that only
// mentions Orbi in the middle doesn't trigger it.
const WAKE_GREETING = String.raw`(?:hey|hi|hii|hello|ok|okay|हे|हाय|हेलो|ओके)`
const WAKE_NAME = String.raw`(?:orbi|orby|orbie|orbee|orbit|orbits|orbis|orbe|arbi|arby|aurby|ourbi|ऑर्बी|ओर्बी|ऑर्बि|ओरबी|ऑर्बिट)`
const WAKE = new RegExp(
  String.raw`^(?:(?:uh|um|so|okay|ok|and|haan|अरे)[\s,]+)?${WAKE_GREETING}[\s,]+${WAKE_NAME}(?=$|[\s,.!?।])[\s,.!?।]*(.*)$`,
  'i',
)

// An empty command opens the mic for a follow-up. Null means ignore this utterance.
export function wakeCommand(transcript) {
  return transcript.trim().match(WAKE)?.[1] ?? null
}

// Browser recognition may run remotely. Only a final, prefixed command reaches the CRM.
// Listens in a loop while enabled and not paused: each session that ends (silence, a network blip,
// after a wake) starts again, and a check every 10 seconds restarts it if the browser dropped it.
// It only gives up (onFailure) when the microphone was never usable; once it has worked, errors just
// mean waiting a little longer before trying again.
export function useWakePhrase({ enabled, paused, lang, onWake, onFailure }) {
  const callbacks = useRef({})
  useEffect(() => { callbacks.current = { onWake, onFailure } })
  useEffect(() => {
    if (!Recognition || !enabled || paused) return
    let current
    let timer
    let errors = 0
    let worked = false
    let stopped = false
    function stop() {
      clearTimeout(timer)
      const previous = current
      current = null
      previous?.abort()
    }
    function later(ms) {
      clearTimeout(timer)
      timer = setTimeout(start, ms)
    }
    function start() {
      if (stopped || document.hidden || current) return
      const session = new Recognition()
      current = session
      session.lang = lang
      session.continuous = true
      session.onstart = () => {
        worked = true
      }
      session.onresult = (event) => {
        if (session !== current || document.hidden) return
        errors = 0
        for (const result of Array.from(event.results).slice(event.resultIndex)) {
          if (!result.isFinal) continue
          const command = wakeCommand(result[0].transcript)
          if (command !== null) {
            stop()
            callbacks.current.onWake(command)
            // Listen again soon, even if nothing else changes (Orbi pauses it while answering).
            later(2500)
            return
          }
        }
      }
      session.onerror = (event) => {
        if (session !== current) return
        if (event.error === 'no-speech' || event.error === 'aborted') return
        errors += 1
        const blocked = ['not-allowed', 'service-not-allowed', 'audio-capture'].includes(event.error)
        if (blocked && !worked) {
          stopped = true
          stop()
          callbacks.current.onFailure()
        }
      }
      session.onend = () => {
        if (session !== current) return
        current = null
        later(errors ? Math.min(10_000, 1000 * errors) : 300)
      }
      try {
        session.start()
      } catch {
        current = null
        errors += 1
        later(Math.min(10_000, 1000 * errors))
      }
    }
    const visibility = () => (document.hidden ? stop() : start())
    const heartbeat = setInterval(() => {
      if (!current && !document.hidden) start()
    }, 10_000)
    document.addEventListener('visibilitychange', visibility)
    window.addEventListener('focus', start)
    start()
    return () => {
      stopped = true
      clearInterval(heartbeat)
      document.removeEventListener('visibilitychange', visibility)
      window.removeEventListener('focus', start)
      stop()
    }
  }, [enabled, paused, lang])
}
