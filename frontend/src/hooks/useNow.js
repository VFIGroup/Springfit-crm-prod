import { useEffect, useState } from 'react'

/** The current time in ms, updated every `everyMs` (default a minute), for "5 h left" labels. */
export function useNow(everyMs = 60_000) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), everyMs)
    return () => clearInterval(timer)
  }, [everyMs])
  return now
}
