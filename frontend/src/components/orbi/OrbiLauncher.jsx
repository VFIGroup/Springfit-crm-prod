import { useCallback, useEffect, useRef, useState } from 'react'
import { useLocation } from 'react-router'
import { useOrbiStatus } from '../../api/orbi'
import { useAuth } from '../../auth/useAuth'
import { cn } from '../../lib/cn'
import { focusRing } from '../../lib/styles'
import { CloseIcon } from '../icons'
import { useToast } from '../toast/useToast'
import { OrbiMark } from './OrbiIcons'
import { OrbiPanel } from './OrbiPanel'
import { canUseHeyOrbi, setWakeOn, useWakeOn } from './wakeStore'

const SEEN_KEY = 'vfi.orbiSeen'

// Pages with a message box or an action bar along the bottom edge: the button sits higher there so
// it never covers their buttons. (Keep in step with those pages' bottom bars.)
const RAISED = [
  // Message boxes: Messages and the WhatsApp inbox.
  { test: /^\/messages(\/|$)/, className: 'bottom-28 lg:bottom-24' },
  { test: /^\/whatsapp\/?$/, className: 'bottom-28 lg:bottom-24' },
  // Sticky Save / Submit bars.
  { test: /^\/whatsapp\/ai\/?$/, className: 'bottom-24' },
  { test: /^\/beat-plans\/[^/]+/, className: 'bottom-28' },
  { test: /^\/visits\/travel-plans/, className: 'bottom-28' },
  { test: /^\/customers\/import/, className: 'bottom-36' },
  // Ticket pages have a bottom action bar on phones and tablets only.
  { test: /^\/tickets(\/|$)/, className: 'bottom-24 lg:bottom-5' },
]

function readSeen() {
  try {
    return localStorage.getItem(SEEN_KEY) === '1'
  } catch {
    return true
  }
}

/**
 * The round Orbi button at the bottom right of every page, and the window it opens
 * (OrbiPanel). Hidden when Orbi is switched off or not set up.
 */
export function OrbiLauncher() {
  const status = useOrbiStatus()
  const { user } = useAuth()
  const toast = useToast()
  // "Hey Orbi" is switched on or off in the Account window (wakeStore).
  // Developers only for now: for anyone else it never listens, even if it was switched on before.
  const wakeSwitchedOn = useWakeOn(user?.id)
  const wake = canUseHeyOrbi(user) && wakeSwitchedOn && Boolean(status.data?.available)
  const onWakeFailure = useCallback(() => {
    setWakeOn(user?.id, false)
    toast.error('Hey Orbi stopped', 'The microphone isn’t available. Allow it for this site, then switch Hey Orbi on again in your Account.')
  }, [user?.id, toast])
  const [open, setOpen] = useState(false)
  const [seen, setSeen] = useState(readSeen)
  const { pathname } = useLocation()
  const buttonRef = useRef(null)

  const close = useCallback(() => {
    setOpen(false)
    buttonRef.current?.focus()
  }, [])

  function toggle() {
    setOpen((current) => !current)
    if (!seen) {
      setSeen(true)
      try {
        localStorage.setItem(SEEN_KEY, '1')
      } catch {
        // storage blocked: the welcome pulse shows again next time
      }
    }
  }

  // Ctrl/⌘ + J opens and closes Orbi from anywhere (not while another dialog is open).
  useEffect(() => {
    if (!status.data?.available) return undefined
    const onKey = (event) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'j' && !document.querySelector('dialog[open]')) {
        event.preventDefault()
        setOpen((current) => !current)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [status.data?.available])

  if (!status.data?.available) return null
  // Raised only while closed: the open window sits above the normal spot (and covers that box anyway).
  const raised = open ? null : RAISED.find((page) => page.test.test(pathname))

  return (
    <>
      <OrbiPanel wake={wake} onWakeFailure={onWakeFailure} onOpen={() => setOpen(true)} open={open} onClose={close} status={status.data} />
      <button
        ref={buttonRef}
        type="button"
        onClick={toggle}
        aria-expanded={open}
        title={open ? 'Close Orbi' : wake ? 'Ask Orbi (Ctrl+J) · listening for “Hey Orbi”' : 'Ask Orbi (Ctrl+J)'}
        className={cn(
          'group fixed right-4 z-40 grid size-14 place-items-center rounded-full transition-[transform,bottom] duration-200 ease-out hover:scale-105 active:scale-95 motion-reduce:transition-none sm:right-5',
          raised ? raised.className : 'bottom-4 sm:bottom-5',
          // On a phone the open window covers the screen and has its own close button.
          open && 'max-sm:hidden',
          focusRing,
        )}
      >
        {/* "Hey Orbi" is listening (switched on in the Account window). */}
        {wake && !open && (
          <span
            title="Listening for “Hey Orbi”"
            className="absolute top-0.5 right-0.5 z-10 size-3 rounded-full bg-mint-solid ring-2 ring-surface"
          />
        )}
        {/* A soft brand-coloured halo; it pulses until the first time Orbi is opened. */}
        <span
          aria-hidden="true"
          className={cn(
            'absolute -inset-1 rounded-full bg-[conic-gradient(from_200deg,var(--color-orbi-1),var(--color-orbi-2),var(--color-orbi-3),var(--color-orbi-1))] opacity-35 blur-md transition-opacity group-hover:opacity-60',
            !seen && !open && 'motion-safe:animate-pulse',
          )}
        />
        {open ? (
          <span className="relative grid size-14 place-items-center rounded-full border border-line/70 bg-surface/80 text-ink shadow-card backdrop-blur-xl">
            <CloseIcon size={22} />
          </span>
        ) : (
          <OrbiMark size={56} animated className="relative shadow-[0_10px_28px_-10px_rgb(124_92_255/0.6)]" />
        )}
        <span className="sr-only">{open ? 'Close Orbi' : 'Ask Orbi, your CRM helper'}</span>
      </button>
    </>
  )
}
