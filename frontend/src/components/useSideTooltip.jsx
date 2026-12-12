import { useState } from 'react'

const NO_TOOLTIP = { triggerProps: {}, tooltip: () => null }

/**
 * Label shown to the right of an icon-only item in the collapsed sidebar, on hover or
 * keyboard focus. It uses `fixed` positioning so the scrolling menu doesn't clip it.
 *
 * Spread `triggerProps` on the item and render `tooltip(label)` inside it.
 *
 * @param {boolean} enabled  Only show tooltips while this is true (the sidebar is collapsed)
 */
export function useSideTooltip(enabled) {
  const [position, setPosition] = useState(null)

  if (!enabled) {
    // Forget any open tooltip so it can't reappear in a stale spot when re-enabled.
    if (position) setPosition(null)
    return NO_TOOLTIP
  }

  function show(event) {
    const rect = event.currentTarget.getBoundingClientRect()
    setPosition({ top: rect.top + rect.height / 2, left: rect.right + 12 })
  }

  function hide() {
    setPosition(null)
  }

  return {
    triggerProps: { onMouseEnter: show, onMouseLeave: hide, onFocus: show, onBlur: hide },
    tooltip: (label) =>
      position && (
        <span
          aria-hidden="true"
          style={position}
          className="pointer-events-none fixed z-50 -translate-y-1/2 rounded-lg bg-night px-2.5 py-1.5 text-xs font-semibold whitespace-nowrap text-night-ink shadow-card"
        >
          {label}
        </span>
      ),
  }
}
