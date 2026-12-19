import { useEffect, useRef, useState } from 'react'
import { cn } from '../../lib/cn'

/**
 * A number that counts smoothly to its new value (instantly with reduced motion).
 *
 * @param {number} from       Start here on first show (e.g. 0 to count up); default: no first animation
 * @param {number} decimals   Digits after the point while counting (e.g. 1 for "48.5")
 */
export function AnimatedNumber({ value, from, decimals = 0, format = (n) => n.toLocaleString('en-IN'), className }) {
  const [shown, setShown] = useState(from ?? value)
  // What is on screen right now: each change counts from there (also when one arrives mid-count).
  const onScreen = useRef(from ?? value)
  useEffect(() => {
    if (typeof value !== 'number') return undefined
    const start = onScreen.current
    if (typeof start !== 'number' || start === value || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      onScreen.current = value
      setShown(value)
      return undefined
    }
    const scale = 10 ** decimals
    const began = performance.now()
    let frame
    const tick = (now) => {
      // A frame can be stamped just before `began`: never go below 0.
      const progress = Math.min(1, Math.max(0, (now - began) / 700))
      const eased = 1 - (1 - progress) ** 3
      const next = progress === 1 ? value : Math.round((start + (value - start) * eased) * scale) / scale
      onScreen.current = next
      setShown(next)
      if (progress < 1) frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [value, decimals])
  return <span className={cn('tabular-nums', className)}>{typeof value === 'number' ? format(shown) : value}</span>
}
