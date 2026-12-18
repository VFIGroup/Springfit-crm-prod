import { useEffect, useRef } from 'react'
import { cn } from '../../lib/cn'
import { focusRing } from '../../lib/styles'
import { Popover } from './Popover'

/**
 * A small action menu in a Popover.
 *
 *   <Menu anchorRef={ref} open={open} onClose={close} items={[
 *     { key: 'edit', label: 'Edit', icon: PencilIcon, onSelect: edit },
 *     { key: 'delete', label: 'Delete', icon: TrashIcon, onSelect: remove, tone: 'danger' },
 *   ]} />
 *
 * Arrow keys move between items; an item with `hidden: true` is left out.
 */
export function Menu({ anchorRef, open, onClose, items, placement = 'bottom-end', className }) {
  const listRef = useRef(null)
  const shown = items.filter((item) => !item.hidden)

  useEffect(() => {
    if (open) listRef.current?.querySelector('[role=menuitem]')?.focus({ preventScroll: true })
  }, [open])

  function onKeyDown(event) {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    event.preventDefault()
    const buttons = [...listRef.current.querySelectorAll('[role=menuitem]')]
    const index = buttons.indexOf(document.activeElement)
    const next = event.key === 'ArrowDown' ? (index + 1) % buttons.length : (index - 1 + buttons.length) % buttons.length
    buttons[next]?.focus()
  }

  return (
    <Popover anchorRef={anchorRef} open={open} onClose={onClose} placement={placement} className={cn('min-w-44 p-1.5', className)}>
      <div ref={listRef} role="menu" onKeyDown={onKeyDown} className="flex flex-col">
        {shown.map(({ key, label, icon: Icon, onSelect, tone }) => (
          <button
            key={key}
            type="button"
            role="menuitem"
            onClick={() => {
              onClose()
              onSelect()
            }}
            className={cn(
              'flex cursor-pointer items-center gap-2.5 rounded-lg px-3 py-2 text-left text-[0.84375rem] font-medium transition-colors hover:bg-page',
              tone === 'danger' ? 'text-rose-ink' : 'text-ink-2',
              focusRing,
            )}
          >
            {Icon && <Icon size={16} className="flex-none" />}
            {label}
          </button>
        ))}
      </div>
    </Popover>
  )
}
