import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { cn } from '../../lib/cn'

const GAP = 6
const EDGE = 8

/**
 * A floating panel next to a button: menus, emoji picker, small forms.
 *
 *   const anchor = useRef(null)
 *   <button ref={anchor} onClick={() => setOpen((v) => !v)}>…</button>
 *   <Popover anchorRef={anchor} open={open} onClose={() => setOpen(false)}>…</Popover>
 *
 * It sits below the button (above when there is no room), stays inside the screen, and closes on
 * Escape, a click elsewhere, or when the page scrolls or resizes. When the button is inside an
 * open dialog, the panel is drawn inside that dialog (a dialog covers everything outside it).
 *
 * @param {'bottom-start'|'bottom-end'|'top-start'|'top-end'} placement
 */
export function Popover({ anchorRef, open, onClose, placement = 'bottom-end', className, children, ...props }) {
  const panelRef = useRef(null)
  const [position, setPosition] = useState(null)
  // Where the panel is drawn: inside an open dialog (it covers the rest of the page), else the page.
  const [host, setHost] = useState(null)
  const close = useRef(onClose)
  useEffect(() => {
    close.current = onClose
  }, [onClose])

  useLayoutEffect(() => {
    if (open) setHost(anchorRef.current?.closest('dialog') ?? document.body)
  }, [open, anchorRef])

  useLayoutEffect(() => {
    if (!open || !host) return
    const anchor = anchorRef.current?.getBoundingClientRect()
    const panel = panelRef.current?.getBoundingClientRect()
    if (!anchor || !panel) return
    const wantsTop = placement.startsWith('top')
    const roomBelow = window.innerHeight - anchor.bottom - GAP - EDGE
    const roomAbove = anchor.top - GAP - EDGE
    const below = wantsTop ? roomAbove < panel.height && roomBelow > roomAbove : roomBelow >= panel.height || roomBelow >= roomAbove
    const top = below ? anchor.bottom + GAP : anchor.top - GAP - panel.height
    const alignEnd = placement.endsWith('end')
    let left = alignEnd ? anchor.right - panel.width : anchor.left
    left = Math.max(EDGE, Math.min(left, window.innerWidth - panel.width - EDGE))
    setPosition({ top: Math.max(EDGE, top), left })
  }, [open, host, placement, anchorRef])

  useEffect(() => {
    if (!open) return undefined
    const onPointerDown = (event) => {
      if (panelRef.current?.contains(event.target) || anchorRef.current?.contains(event.target)) return
      close.current()
    }
    const onKeyDown = (event) => {
      if (event.key !== 'Escape') return
      event.stopPropagation()
      event.preventDefault() // keeps Escape from also closing a dialog behind
      close.current()
      anchorRef.current?.focus?.()
    }
    const onScroll = (event) => {
      if (!panelRef.current?.contains(event.target)) close.current()
    }
    const onResize = () => close.current()
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('scroll', onScroll, true)
    window.addEventListener('resize', onResize)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('resize', onResize)
    }
  }, [open, anchorRef])

  if (!open || !host) return null
  return createPortal(
    <div
      ref={panelRef}
      style={position ? { top: position.top, left: position.left } : { top: 0, left: 0, visibility: 'hidden' }}
      className={cn(
        'fixed z-[60] rounded-control border border-line bg-surface text-ink shadow-card starting:opacity-0',
        'transition-opacity duration-100',
        className,
      )}
      {...props}
    >
      {children}
    </div>,
    host,
  )
}
