import { useEffect, useRef } from 'react'
import { cn } from '../lib/cn'
import { Sidebar } from './Sidebar'

/** id of the slide-out menu; the header's menu button points at it (aria-controls). */
export const MOBILE_MENU_ID = 'mobile-menu'

/** Slide-out version of the sidebar for small screens. Closes on Escape, backdrop click or navigation. */
export function MobileMenu({ open, onClose }) {
  const panelRef = useRef(null)

  useEffect(() => {
    if (!open) return undefined
    panelRef.current?.focus()
    const closeOnEscape = (event) => {
      if (event.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', closeOnEscape)
    return () => document.removeEventListener('keydown', closeOnEscape)
  }, [open, onClose])

  return (
    <div
      id={MOBILE_MENU_ID}
      inert={!open}
      className={cn('fixed inset-0 z-40 lg:hidden', !open && 'pointer-events-none')}
    >
      <div
        aria-hidden="true"
        onClick={onClose}
        className={cn('absolute inset-0 bg-scrim/40 transition-opacity dark:bg-scrim/60 duration-200', open ? 'opacity-100' : 'opacity-0')}
      />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label="Main menu"
        tabIndex={-1}
        className={cn(
          'absolute inset-y-0 left-0 flex w-72 max-w-[85vw] outline-none transition-transform duration-200',
          open ? 'translate-x-0' : '-translate-x-full',
        )}
      >
        <Sidebar onNavigate={onClose} onClose={onClose} />
      </div>
    </div>
  )
}
