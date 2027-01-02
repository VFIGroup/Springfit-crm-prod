import { useId, useLayoutEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { cn } from '../../lib/cn'
import { focusRing } from '../../lib/styles'
import { CloseIcon } from '../icons'

const SIZES = {
  sm: 'sm:max-w-md',
  md: 'sm:max-w-lg',
  lg: 'sm:max-w-2xl',
  xl: 'sm:max-w-3xl',
}

const PLACEMENTS = {
  // Centred card
  center:
    'm-auto max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] starting:open:scale-95 starting:open:opacity-0',
  // Panel sliding in from the right (details / side forms)
  right:
    'my-3 mr-3 ml-auto h-[calc(100dvh-1.5rem)] max-h-[calc(100dvh-1.5rem)] w-[calc(100%-1.5rem)] starting:open:translate-x-6 starting:open:opacity-0',
}

/**
 * Modal built on the native <dialog>: the browser traps focus, makes the page behind inert,
 * closes on Escape and returns focus to the button that opened it.
 *
 *   <Dialog open={open} onClose={() => setOpen(false)} title="Add user" footer={<Button>Save</Button>}>
 *     …fields…
 *   </Dialog>
 *
 * When it opens, focus goes to the element marked `data-autofocus` (e.g. a form's first field),
 * or to the dialog itself, so no button looks pre-selected.
 *
 * Content is only rendered while open, so forms start fresh every time. It's fine to mount the
 * dialog only when needed (`{show && <Dialog open …/>}`); it closes properly when unmounted.
 *
 * @param {'center'|'right'} placement
 * @param {boolean} dismissOnBackdrop  Close when clicking outside (off for forms with typed data)
 * @param {boolean} busy               Blocks closing while something is saving
 */
export function Dialog({
  open,
  onClose,
  title,
  description,
  footer,
  size = 'md',
  placement = 'center',
  dismissOnBackdrop = true,
  busy = false,
  className,
  children,
}) {
  const dialogRef = useRef(null)
  const titleId = useId()
  const descriptionId = useId()

  useLayoutEffect(() => {
    const dialog = dialogRef.current
    if (open && !dialog.open) {
      dialog.showModal()
      ;(dialog.querySelector('[data-autofocus]') ?? dialog).focus()
    }
    // Runs when `open` turns false and when the dialog unmounts: closing (rather than just
    // removing it) lets the browser hand focus back to whatever opened it.
    return () => {
      if (dialog.open) dialog.close()
    }
  }, [open])

  const requestClose = () => {
    if (!busy) onClose()
  }

  return createPortal(
    <dialog
      ref={dialogRef}
      tabIndex={-1}
      aria-labelledby={titleId}
      aria-describedby={description ? descriptionId : undefined}
      // Escape: keep React in control of whether the dialog is open. React also passes on the event of
      // a dialog opened from inside this one: that Escape isn't for us.
      onCancel={(event) => {
        if (event.target !== dialogRef.current) return
        event.preventDefault()
        requestClose()
      }}
      // If the browser closed it on its own (e.g. a forced Escape), sync our state. The `close`
      // event arrives asynchronously, so ignore it if the dialog is open again by then: that
      // happens when React re-runs effects (Strict Mode in development) and we close + reopen.
      onClose={() => {
        if (open && !dialogRef.current?.open) onClose()
      }}
      onClick={(event) => {
        if (event.target === dialogRef.current && dismissOnBackdrop) requestClose()
      }}
      className={cn(
        'overflow-hidden rounded-section border border-line bg-surface p-0 text-ink shadow-card outline-none',
        'transition duration-200 ease-out',
        'backdrop:bg-scrim/35 backdrop:backdrop-blur-[2px] dark:backdrop:bg-scrim/60',
        PLACEMENTS[placement],
        SIZES[size],
        className,
      )}
    >
      {open && (
        <div className={cn('flex flex-col', placement === 'right' ? 'h-full' : 'max-h-[calc(100dvh-2rem)]')}>
          <header className="flex flex-none items-start justify-between gap-4 border-b border-line-soft px-6 py-5">
            <div className="flex min-w-0 flex-col gap-1">
              <h2 id={titleId} className="text-lg font-bold tracking-[-0.01em]">
                {title}
              </h2>
              {description && (
                <p id={descriptionId} className="text-[0.84375rem] leading-snug text-muted">
                  {description}
                </p>
              )}
            </div>
            <button
              type="button"
              onClick={requestClose}
              disabled={busy}
              aria-label="Close"
              className={cn(
                '-mt-1 -mr-2 flex size-10 flex-none cursor-pointer items-center justify-center rounded-xl text-muted transition-colors hover:bg-page hover:text-ink disabled:cursor-not-allowed disabled:opacity-50',
                focusRing,
              )}
            >
              <CloseIcon size={19} />
            </button>
          </header>

          <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5 scrollbar-thin">{children}</div>

          {footer && (
            <footer className="flex flex-none flex-wrap items-center justify-end gap-2.5 border-t border-line-soft bg-page/60 px-6 py-4">
              {footer}
            </footer>
          )}
        </div>
      )}
    </dialog>,
    document.body,
  )
}
