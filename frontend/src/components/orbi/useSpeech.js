import { useCallback, useEffect, useRef, useState } from 'react'

/**
 * Voice for Orbi, with the browser's own speech features (Web Speech API): nothing to install and
 * nothing to pay. Chrome, Edge, Safari and Android Chrome turn speech into text (Chrome does it
 * through Google's speech service; no audio reaches the CRM). Firefox can't, so `canListen` is false
 * there and the mic button is hidden.
 */
const Recognition = typeof window !== 'undefined' ? (window.SpeechRecognition ?? window.webkitSpeechRecognition) : null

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
      heard = Array.from(event.results)
        .map((result) => result[0].transcript)
        .join('')
      onTextRef.current(heard, false)
    }
    current.onerror = (event) => {
      if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
        setError('Allow the microphone for this site to talk to Orbi.')
      } else if (event.error === 'no-speech') {
        setError("I didn't hear anything. Tap the mic and try again.")
      } else if (event.error !== 'aborted') {
        setError('Voice is not working right now. Type instead.')
      }
    }
    current.onend = () => {
      setListening(false)
      recognition.current = null
      if (heard.trim()) onTextRef.current(heard.trim(), true)
    }
    setError('')
    recognition.current = current
    try {
      current.start()
      setListening(true)
    } catch {
      setError('Voice is not working right now. Type instead.')
    }
  }, [lang])

  useEffect(() => () => recognition.current?.abort(), [])

  return { canListen: Boolean(Recognition), listening, listen, stop, error, clearError: () => setError('') }
}

const synth = typeof window !== 'undefined' ? window.speechSynthesis : null

/** Plain words for reading aloud (no ** or list dashes). */
const spoken = (text) =>
  text
    .replace(/\*\*/g, '')
    .replace(/^\s*-\s+/gm, '')
    .replace(/\s+/g, ' ')
    .trim()

/** Reads Orbi's replies aloud, in the chosen language where the device has a voice for it. */
export function useSpeechOutput() {
  const [speaking, setSpeaking] = useState(false)

  const cancel = useCallback(() => {
    synth?.cancel()
    setSpeaking(false)
  }, [])

  const speak = useCallback((text, lang) => {
    if (!synth || !text) return
    synth.cancel()
    const utterance = new SpeechSynthesisUtterance(spoken(text))
    utterance.lang = lang
    const voice = synth.getVoices().find((item) => item.lang?.replace('_', '-') === lang)
    if (voice) utterance.voice = voice
    utterance.rate = 1.02
    utterance.onend = () => setSpeaking(false)
    utterance.onerror = () => setSpeaking(false)
    setSpeaking(true)
    synth.speak(utterance)
  }, [])

  useEffect(() => () => synth?.cancel(), [])

  return { canSpeak: Boolean(synth), speaking, speak, cancel }
}
