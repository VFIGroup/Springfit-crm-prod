import { flushSync } from 'react-dom'
import { DEFAULT_THEME, THEMES, THEME_STORAGE_KEY, isThemeId } from './themes'

const darkQuery = () => window.matchMedia?.('(prefers-color-scheme: dark)')

/** The theme actually shown for a choice ("system" becomes Light or Dark). */
export function resolveTheme(choice) {
  if (choice === 'system') return darkQuery()?.matches ? 'dark' : 'light'
  return isThemeId(choice) ? choice : DEFAULT_THEME
}

export function readStoredTheme() {
  try {
    const stored = localStorage.getItem(THEME_STORAGE_KEY)
    return isThemeId(stored) ? stored : null
  } catch {
    return null
  }
}

export function storeTheme(choice) {
  try {
    localStorage.setItem(THEME_STORAGE_KEY, choice)
  } catch {
    // Private mode or storage full: the theme still applies for this visit.
  }
}

/** Puts the theme on <html>: data-theme picks the colours, data-mode light/dark. */
function paint(choice) {
  const id = resolveTheme(choice)
  const root = document.documentElement
  root.dataset.theme = id
  root.dataset.mode = THEMES.find((theme) => theme.id === id)?.mode ?? 'light'
}

const prefersReducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches

/**
 * Switches theme. With `origin` ({ x, y } in the viewport) the new theme spreads out from there
 * in a growing circle; without it (or where the browser can't, or with reduced motion) it
 * switches at once. `update` runs inside the switch so React state changes in the same frame.
 */
export function switchTheme(choice, { origin, update } = {}) {
  // Inside a view transition React must render the new theme before the "after" snapshot.
  const apply = (sync) => {
    paint(choice)
    if (!update) return
    if (sync) flushSync(update)
    else update()
  }
  const sameLook = resolveTheme(choice) === document.documentElement.dataset.theme
  if (!origin || sameLook || !document.startViewTransition || prefersReducedMotion()) {
    // No per-element colour fades while everything changes at once.
    const root = document.documentElement
    root.classList.add('theme-switching')
    apply(false)
    requestAnimationFrame(() => requestAnimationFrame(() => root.classList.remove('theme-switching')))
    return
  }

  const { x, y } = origin
  const radius = Math.hypot(Math.max(x, window.innerWidth - x), Math.max(y, window.innerHeight - y))
  const transition = document.startViewTransition(() => apply(true))
  transition.ready
    .then(() => {
      document.documentElement.animate(
        { clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${radius}px at ${x}px ${y}px)`] },
        { duration: 650, easing: 'cubic-bezier(0.4, 0, 0.2, 1)', pseudoElement: '::view-transition-new(root)' },
      )
    })
    .catch(() => {})
}

/** Calls `onChange` when the device switches between light and dark (for "Match system"). */
export function watchSystemTheme(onChange) {
  const query = darkQuery()
  if (!query) return () => {}
  query.addEventListener('change', onChange)
  return () => query.removeEventListener('change', onChange)
}
