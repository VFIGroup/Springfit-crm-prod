import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { cn } from '../../lib/cn'
import { focusRing } from '../../lib/styles'
import { AlertIcon, BellIcon, CheckIcon, CloseIcon } from '../icons'
import { ToastContext } from './ToastContext'

const DURATION_MS = 4500
const INFO_DURATION_MS = 8000

const TONES = {
  success: { icon: CheckIcon, tile: 'bg-mint text-mint-ink' },
  error: { icon: AlertIcon, tile: 'bg-rose text-rose-ink' },
  info: { icon: BellIcon, tile: 'bg-lavender text-lavender-ink' },
}

function Toast({ toast, onDismiss }) {
  const { icon: Icon, tile } = TONES[toast.tone]
  return (
    <div
      role={toast.tone === 'error' ? 'alert' : 'status'}
      className="pointer-events-auto flex w-full items-start gap-3 rounded-control border border-line bg-surface p-3.5 shadow-card transition duration-200 ease-out starting:translate-y-2 starting:opacity-0"
    >
      <span className={cn('flex size-8 flex-none items-center justify-center rounded-xl', tile)}>
        <Icon size={17} />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5 pt-1">
        <span className="text-sm font-semibold">{toast.title}</span>
        {toast.description && <span className="text-[0.8125rem] text-muted">{toast.description}</span>}
        {toast.action && (
          <button
            type="button"
            onClick={() => {
              toast.action.onClick()
              onDismiss(toast.id)
            }}
            className={cn(
              'mt-1.5 w-fit cursor-pointer rounded-lg bg-accent-tint px-3 py-1 text-[0.78125rem] font-semibold text-accent-ink transition-colors hover:bg-lavender',
              focusRing,
            )}
          >
            {toast.action.label}
          </button>
        )}
      </div>
      <button
        type="button"
        onClick={() => onDismiss(toast.id)}
        aria-label="Dismiss notification"
        className={cn(
          'flex size-8 flex-none cursor-pointer items-center justify-center rounded-lg text-muted transition-colors hover:bg-page hover:text-ink',
          focusRing,
        )}
      >
        <CloseIcon size={16} />
      </button>
    </div>
  )
}

/** Renders notifications in the bottom-right corner (bottom on phones). Wrap the app once. */
export function ToastProvider({ children }) {
  const [toasts, setToasts] = useState([])
  const timers = useRef(new Map())
  const nextId = useRef(0)

  const dismiss = useCallback((id) => {
    clearTimeout(timers.current.get(id))
    timers.current.delete(id)
    setToasts((current) => current.filter((toast) => toast.id !== id))
  }, [])

  const show = useCallback(
    (tone, title, description, action) => {
      const id = ++nextId.current
      setToasts((current) => [...current.slice(-3), { id, tone, title, description, action }])
      timers.current.set(
        id,
        setTimeout(() => dismiss(id), tone === 'info' ? INFO_DURATION_MS : DURATION_MS),
      )
    },
    [dismiss],
  )

  // Clear pending timers if the provider ever unmounts.
  useEffect(() => {
    const pending = timers.current
    return () => pending.forEach((timer) => clearTimeout(timer))
  }, [])

  const value = useMemo(
    () => ({
      success: (title, description) => show('success', title, description),
      error: (title, description) => show('error', title, description),
      /** A heads-up (e.g. a new notification), optionally with one action: { label, onClick }. */
      info: (title, description, action) => show('info', title, description, action),
    }),
    [show],
  )

  return (
    <ToastContext value={value}>
      {children}
      <div
        aria-live="polite"
        className="pointer-events-none fixed inset-x-3 bottom-3 z-60 flex flex-col items-end gap-2.5 sm:inset-x-auto sm:right-5 sm:bottom-5 sm:w-95"
      >
        {toasts.map((toast) => (
          <Toast key={toast.id} toast={toast} onDismiss={dismiss} />
        ))}
      </div>
    </ToastContext>
  )
}
