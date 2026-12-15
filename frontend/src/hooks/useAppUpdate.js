import { useEffect, useRef } from 'react'
import { useLocation } from 'react-router'

/**
 * Keeps an open tab on the latest version. Phones keep the CRM open for days, so after a deploy
 * they would go on running the old code until someone reloads it. This looks at index.html for a
 * new build when the tab comes back into view (and every 10 minutes), then reloads:
 *  - straight away when the person comes back to a list page with nothing open or being typed;
 *  - otherwise on their next move to another page, so nothing they're in the middle of is lost.
 */
const CHECK_EVERY_MS = 10 * 60 * 1000
const MIN_GAP_MS = 60 * 1000
const BUILD_PATTERN = /\/assets\/index-[\w-]+\.js/
// Pages that hold nothing unsaved (forms live in dialogs, which are checked separately).
const SAFE_PATHS = new Set([
  '/',
  '/dashboard',
  '/field',
  '/field/tickets',
  '/visits',
  '/dealers',
  '/beat-plans',
  '/notifications',
  '/customers',
  '/tickets',
  '/warranties',
  '/products',
])
const TRIED_KEY = 'vfi.updateTried'

/** "/assets/index-abc.js" of the code running now; null on the dev server. */
function runningBuild() {
  const src = document.querySelector('script[type="module"][src]')?.getAttribute('src') ?? ''
  return src.match(BUILD_PATTERN)?.[0] ?? null
}

async function deployedBuild() {
  try {
    const res = await fetch('/', { cache: 'no-store' })
    if (!res.ok) return null
    return (await res.text()).match(BUILD_PATTERN)?.[0] ?? null
  } catch {
    return null // offline: try again later
  }
}

function reloadInto(build) {
  try {
    // Once per build: if a reload didn't bring it (a cache on the way), don't keep reloading.
    if (sessionStorage.getItem(TRIED_KEY) === build) return
    sessionStorage.setItem(TRIED_KEY, build)
  } catch {
    // storage blocked: reload anyway
  }
  window.location.reload()
}

// A closed panel (the phone menu) stays in the page inside an `inert` wrapper: it doesn't count.
const nothingOpen = () =>
  ![...document.querySelectorAll('[role="dialog"], dialog[open]')].some((el) => !el.closest('[inert]')) &&
  !document.activeElement?.matches?.('input, textarea, select, [contenteditable="true"]')

export function useAppUpdate() {
  const { pathname } = useLocation()
  const newer = useRef(null)
  const lastCheck = useRef(0)
  const currentPath = useRef(pathname)

  // A new build found while on this page: load it on the way to the next one.
  useEffect(() => {
    currentPath.current = pathname
    if (newer.current) reloadInto(newer.current)
  }, [pathname])

  useEffect(() => {
    const running = runningBuild()
    if (!running) return undefined
    let stopped = false
    const check = async (cameBack) => {
      if (document.visibilityState !== 'visible' || Date.now() - lastCheck.current < MIN_GAP_MS) return
      lastCheck.current = Date.now()
      const deployed = await deployedBuild()
      if (stopped || !deployed || deployed === running) return
      newer.current = deployed
      if (cameBack && SAFE_PATHS.has(currentPath.current) && nothingOpen()) reloadInto(deployed)
    }
    const onVisible = () => check(true)
    const onTimer = () => check(false)
    document.addEventListener('visibilitychange', onVisible)
    const timer = setInterval(onTimer, CHECK_EVERY_MS)
    return () => {
      stopped = true
      document.removeEventListener('visibilitychange', onVisible)
      clearInterval(timer)
    }
  }, [])
}
