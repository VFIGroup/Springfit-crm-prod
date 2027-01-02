import { useCallback, useEffect, useRef, useState } from 'react'
import { Outlet, useLocation } from 'react-router'
import { useChatTitleBadge } from '../api/useChatTitleBadge'
import { useNotificationStream } from '../api/useNotificationStream'
import { IntegrationAlerts } from '../components/IntegrationAlerts'
import { AppHeader } from '../components/AppHeader'
import { MobileMenu } from '../components/MobileNav'
import { OrbiLauncher } from '../components/orbi/OrbiLauncher'
import { CallBar } from '../components/calls/CallBar'
import { FirstLoginTour } from '../components/tour/FirstLoginTour'
import { Sidebar } from '../components/Sidebar'
import { useAppUpdate } from '../hooks/useAppUpdate'
import { cn } from '../lib/cn'

// Remembers whether the desktop sidebar was collapsed (a display preference, nothing sensitive).
const COLLAPSED_KEY = 'vfi.sidebarCollapsed'

function readCollapsed() {
  try {
    return localStorage.getItem(COLLAPSED_KEY) === '1'
  } catch {
    return false // storage blocked: start expanded
  }
}

/**
 * Shell for every signed-in screen.
 *
 * A top bar (AppHeader: search, Messages, Notifications, the signed-in user) sits above the content
 * area and never scrolls. Only <main> below it scrolls.
 * Desktop (1024px and up): the sidebar is fixed on the left. It can be collapsed to icons only;
 * the choice is remembered in this browser.
 * Smaller screens: the top bar's menu button opens the sidebar as a slide-out panel.
 *
 * Pages render into <Outlet />. Start each page with <PageHeader> so they all look the same.
 *
 * Orbi (components/orbi) floats at the bottom right of every page.
 *
 * A page whose root element has `data-layout="fill"` gets exactly the screen height on desktop
 * instead of scrolling as a whole; it then scrolls its own content (e.g. the Leads table).
 */
export function AppLayout() {
  useNotificationStream() // live notifications, unread badge and toasts
  useChatTitleBadge() // "(3)" in the browser tab while messages are unread
  useAppUpdate() // an open tab picks up a new deploy (phones keep the CRM open for days)

  const [menuOpen, setMenuOpen] = useState(false)
  const openMenu = useCallback(() => setMenuOpen(true), [])
  const closeMenu = useCallback(() => setMenuOpen(false), [])

  const [collapsed, setCollapsed] = useState(readCollapsed)
  const toggleCollapsed = useCallback(() => setCollapsed((current) => !current), [])

  useEffect(() => {
    try {
      localStorage.setItem(COLLAPSED_KEY, collapsed ? '1' : '0')
    } catch {
      // storage blocked: the choice just won't survive a reload
    }
  }, [collapsed])

  const contentRef = useRef(null)
  const { pathname } = useLocation()

  // Each tab opens at the top instead of keeping the previous tab's scroll position.
  useEffect(() => {
    contentRef.current?.scrollTo({ top: 0 })
  }, [pathname])

  function skipToContent(event) {
    event.preventDefault()
    contentRef.current?.focus()
  }

  return (
    <div className="flex h-dvh overflow-hidden bg-page">
      <a
        href="#main-content"
        onClick={skipToContent}
        className="sr-only focus:not-sr-only focus:fixed focus:top-4 focus:left-4 focus:z-50 focus:rounded-control focus:bg-surface focus:px-4 focus:py-3 focus:font-semibold focus:text-accent-ink focus:shadow-card"
      >
        Skip to content
      </a>

      <div
        className={cn(
          'hidden flex-none transition-[width] duration-200 ease-out motion-reduce:transition-none lg:flex',
          collapsed ? 'w-20' : 'w-64',
        )}
      >
        <Sidebar collapsed={collapsed} onToggleCollapse={toggleCollapsed} />
      </div>
      <MobileMenu open={menuOpen} onClose={closeMenu} />

      {/* The header must stay outside <main> (npm run check:layout): it never scrolls. */}
      <div className="flex min-w-0 flex-1 flex-col">
        <AppHeader menuOpen={menuOpen} onOpenMenu={openMenu} />
        <main
          id="main-content"
          ref={contentRef}
          tabIndex={-1}
          // `relative` is required: it makes this box the containing block for absolutely positioned
          // content (Tailwind's `sr-only` captions and labels, for example). Without it, such an element
          // far down a long page sits outside this scroll area and stretches the whole document, so the
          // sidebar scrolls away with the page. `npm run check:layout` guards this.
          className="relative min-w-0 flex-1 overflow-y-auto outline-none [scrollbar-gutter:stable]"
        >
          <div className="flex flex-col gap-5 px-4 pt-4 pb-8 lg:p-6 lg:has-[>[data-layout=fill]]:h-full">
            <IntegrationAlerts />
            <Outlet />
          </div>
        </main>
      </div>

      {/* Orbi, the helper: a floating button and its window, above every page (fixed, outside <main>). */}
      <OrbiLauncher />
      {/* A call placed from the CRM: how it's going, then "Log call". */}
      <CallBar />
      <FirstLoginTour />
    </div>
  )
}
