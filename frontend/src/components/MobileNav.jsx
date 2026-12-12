import { useEffect, useRef } from 'react'
import { cn } from '../lib/cn'
import { focusRing } from '../lib/styles'
import { BrandMark } from './BrandMark'
import { MenuIcon } from './icons'
import { Sidebar } from './Sidebar'

const MENU_ID = 'mobile-menu'

/** Top bar with the logo and a menu button. Only on screens narrower than 1024px. */
export function MobileTopBar({ menuOpen, onOpenMenu }) {
  return (
    <div className="sticky top-0 z-20 bg-page px-4 pt-4 pb-1 lg:hidden">
      <div className="flex items-center justify-between rounded-section border border-line bg-surface py-2 pr-2 pl-4 shadow-card">
        <BrandMark />
        <button
          type="button"
          onClick={onOpenMenu}
          aria-label="Open menu"
          aria-expanded={menuOpen}
          aria-controls={MENU_ID}
          className={cn(
            'flex size-11 cursor-pointer items-center justify-center rounded-control text-ink-2 transition-colors hover:bg-page',
            focusRing,
          )}
        >
          <MenuIcon />
        </button>
      </div>
    </div>
  )
}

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
      id={MENU_ID}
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
