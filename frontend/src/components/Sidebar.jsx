import { useEffect, useRef, useState } from 'react'
import { NavLink, useLocation } from 'react-router'
import { isLeadWorker } from '../auth/home'
import { useAuth } from '../auth/useAuth'
import { NAV_SECTIONS } from '../constants/navigation'
import { SCOPE_RANK } from '../constants/permissions'
import { cn } from '../lib/cn'
import { focusRing } from '../lib/styles'
import { useNavCounts } from '../api/leads'
import { BrandMark } from './BrandMark'
import { TeamsTree, useShowLeadTeams } from '../pages/leads/TeamsNav'
import { ChevronDownIcon, ChevronLeftIcon, ChevronRightIcon, CloseIcon } from './icons'
import { Eyebrow } from './ui/Card'
import { Pill } from './ui/Pill'
import { UserMenu } from './UserMenu'
import { useSideTooltip } from './useSideTooltip'

const STATUS_TONES = { Live: 'mint', Paused: 'sun', 'Dry run': 'sky', Off: 'neutral' }

function NavCount({ count, value }) {
  if (!value) return null
  if (count.style === 'status') {
    return (
      <Pill tone={STATUS_TONES[value] ?? 'neutral'} size="sm" className="ml-auto px-2.25 py-0.75">
        {value}
      </Pill>
    )
  }
  if (count.style === 'pill') {
    return (
      <Pill
        tone={count.tone ?? 'peach'}
        size="sm"
        // `solid`: a dark chip that stands out (unread notifications)
        className={cn('ml-auto px-2.25 py-0.75', count.solid && 'bg-peach-solid text-white')}
      >
        {value} {count.suffix ?? 'new'}
      </Pill>
    )
  }
  return <span className="ml-auto text-xs font-semibold text-muted">{value}</span>
}

function NavItem({ item, collapsed, onNavigate, onClick, counts, noTooltip = false, className }) {
  const Icon = item.icon
  const { triggerProps, tooltip } = useSideTooltip(collapsed && !noTooltip)
  const countValue = item.count ? (counts[item.count.key] ?? 0) : 0
  const isPillCount = item.count?.style === 'pill'
  const { pathname } = useLocation()
  const excluded = item.exclude?.some((path) => pathname.startsWith(path))
  const tooltipLabel = countValue
    ? `${item.label} · ${countValue}${isPillCount ? ` ${item.count.suffix ?? 'new'}` : ''}`
    : item.label

  return (
    <NavLink
      to={item.path}
      end={item.end}
      onClick={onClick ?? onNavigate}
      {...triggerProps}
      className={({ isActive }) =>
        cn(
          'flex min-h-11 flex-none items-center gap-3 rounded-xl text-ink-3 transition-colors hover:bg-page hover:text-ink',
          collapsed ? 'justify-center' : 'px-3',
          focusRing,
          'focus-visible:outline-offset-0',
          isActive && !excluded && 'bg-accent-tint font-semibold text-accent-ink hover:bg-accent-tint hover:text-accent-ink',
          className,
        )
      }
    >
      <span className="relative flex flex-none">
        <Icon />
        {/* When only icons show, a dot stands in for the "24 new" badge */}
        {collapsed && countValue > 0 && isPillCount && (
          <span
            aria-hidden="true"
            className="absolute -top-0.5 -right-1 size-2 rounded-full bg-peach-ink ring-2 ring-surface"
          />
        )}
      </span>
      <span className={collapsed ? 'sr-only' : 'min-w-0 truncate'}>{item.label}</span>
      {!collapsed && item.count && <NavCount count={item.count} value={countValue} />}
      {tooltip(tooltipLabel)}
    </NavLink>
  )
}

const FLYOUT_CLOSE_MS = 220

/** Leads with the manager's teams under it: a tree when the sidebar is open, a pop-out when collapsed. */
function LeadsGroup({ item, collapsed, onNavigate, counts }) {
  const { pathname } = useLocation()
  const onLeads = pathname === '/leads'
  const [open, setOpen] = useState(onLeads)
  const [flyout, setFlyout] = useState(null) // { top, left } beside the icon
  const busy = useRef(false)
  const timer = useRef(null)
  const anchor = useRef(null)

  useEffect(() => {
    if (onLeads) setOpen(true)
  }, [onLeads])
  useEffect(() => () => clearTimeout(timer.current), [])
  useEffect(() => {
    if (!collapsed) setFlyout(null)
  }, [collapsed])

  function showFlyout() {
    clearTimeout(timer.current)
    const box = anchor.current.getBoundingClientRect()
    setFlyout({ top: Math.max(12, Math.min(box.top - 8, window.innerHeight - 420)), left: box.right + 12 })
  }
  function hideFlyout() {
    clearTimeout(timer.current)
    timer.current = setTimeout(function close() {
      if (busy.current) timer.current = setTimeout(close, FLYOUT_CLOSE_MS)
      else setFlyout(null)
    }, FLYOUT_CLOSE_MS)
  }

  if (collapsed) {
    return (
      <div ref={anchor} onMouseEnter={showFlyout} onMouseLeave={hideFlyout} onFocus={showFlyout}>
        <NavItem item={item} collapsed onNavigate={onNavigate} counts={counts} noTooltip />
        {flyout && (
          <div
            role="dialog"
            aria-label="Leads by team"
            style={{ top: flyout.top, left: flyout.left }}
            onMouseEnter={() => clearTimeout(timer.current)}
            onMouseLeave={hideFlyout}
            onKeyDown={(event) => event.key === 'Escape' && setFlyout(null)}
            className="fixed z-40 flex max-h-[min(36rem,calc(100vh-1.5rem))] w-72 flex-col rounded-2xl border border-line bg-surface p-2 shadow-card motion-safe:animate-rise"
          >
            <NavLink
              to="/leads"
              onClick={onNavigate}
              className={cn(
                'flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm font-bold text-ink hover:bg-page',
                focusRing,
              )}
            >
              Leads
              <NavCount count={item.count} value={counts[item.count?.key] ?? 0} />
            </NavLink>
            <div className="my-1.5 h-px bg-line" aria-hidden="true" />
            <div className="min-h-0 overflow-y-auto px-0.5 scrollbar-thin">
              <TeamsTree
                onNavigate={onNavigate}
                onBusyChange={(value) => {
                  busy.current = value
                }}
              />
            </div>
          </div>
        )}
      </div>
    )
  }

  return (
    <div className="flex flex-col">
      <div className="relative flex items-center">
        <NavItem
          item={item}
          collapsed={false}
          onNavigate={onNavigate}
          counts={counts}
          className="flex-1 pr-10"
          // Already on Leads: clicking it again opens or closes the teams, and keeps the filters.
          onClick={(event) => {
            if (onLeads) {
              event.preventDefault()
              setOpen(!open)
            } else {
              setOpen(true)
              onNavigate?.()
            }
          }}
        />
        <button
          type="button"
          onClick={() => setOpen(!open)}
          aria-expanded={open}
          aria-label={open ? 'Hide teams' : 'Show teams'}
          className={cn(
            'absolute right-1.5 flex size-7 cursor-pointer items-center justify-center rounded-lg text-muted transition-colors hover:bg-surface hover:text-ink',
            focusRing,
          )}
        >
          <ChevronDownIcon size={15} className={cn('transition-transform', !open && '-rotate-90')} />
        </button>
      </div>
      {open && <TeamsTree onNavigate={onNavigate} className="mt-1 mb-2 ml-3 border-l border-line pl-2" />}
    </div>
  )
}

/**
 * App sidebar. The logo stays at the top and the signed-in user at the bottom; the menu
 * between them scrolls on its own, so any number of tabs fits on any screen height.
 * Menu items the user's role can't use are hidden.
 *
 * @param {boolean} collapsed            Show only icons (labels appear as tooltips)
 * @param {() => void} onToggleCollapse  When given, shows the collapse / expand button (desktop)
 * @param {() => void} onNavigate        Called after a menu link is clicked (closes the mobile menu)
 * @param {() => void} onClose           When given, shows a close button (mobile menu)
 */
export function Sidebar({ collapsed = false, onToggleCollapse, onNavigate, onClose, className }) {
  const { canAny, user } = useAuth()
  const counts = useNavCounts()
  const scopeRank = SCOPE_RANK[user?.role?.scope ?? 'own']
  const showTeams = useShowLeadTeams()

  const sections = NAV_SECTIONS.map((section) => ({
    ...section,
    items: section.items.filter(
      (item) =>
        !item.hidden &&
        (!item.permissions || canAny(item.permissions)) &&
        (!item.minScope || scopeRank >= SCOPE_RANK[item.minScope]) &&
        !(item.fieldOnly && user?.role?.isSystem) &&
        !(item.leadsOnly && !isLeadWorker(canAny)) &&
        !(item.feature && !counts.features?.[item.feature]) &&
        !(item.notFor && canAny(item.notFor)),
    ),
  })).filter((section) => section.items.length > 0)

  return (
    <aside
      className={cn(
        'relative flex h-full w-full flex-col border-r border-line bg-surface py-5.5',
        className,
      )}
    >
      <div
        className={cn(
          'mb-6.5 flex flex-none items-center gap-3',
          collapsed ? 'justify-center' : 'justify-between pr-3.5 pl-6',
        )}
      >
        <BrandMark compact={collapsed} className="min-w-0 overflow-hidden" />
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            aria-label="Close menu"
            className={cn(
              'flex size-11 cursor-pointer items-center justify-center rounded-control text-ink-2 transition-colors hover:bg-page',
              focusRing,
            )}
          >
            <CloseIcon />
          </button>
        )}
      </div>

      {onToggleCollapse && (
        <button
          type="button"
          onClick={onToggleCollapse}
          aria-label={collapsed ? 'Expand menu' : 'Collapse menu'}
          aria-expanded={!collapsed}
          title={collapsed ? 'Expand menu' : 'Collapse menu'}
          className={cn(
            'absolute top-7 -right-3.5 z-10 flex size-7 cursor-pointer items-center justify-center rounded-full border border-line bg-surface text-muted shadow-card transition-colors hover:text-ink',
            focusRing,
          )}
        >
          {collapsed ? <ChevronRightIcon size={16} /> : <ChevronLeftIcon size={16} />}
        </button>
      )}

      <div className="flex min-h-0 flex-1 flex-col overflow-x-hidden overflow-y-auto px-3.5 scrollbar-thin">
        <nav aria-label="Main" className="flex flex-col gap-0.5 text-sm font-medium">
          {sections.map((section, index) => (
            <div key={section.id} className="flex flex-col gap-0.5">
              {collapsed
                ? index > 0 && <div aria-hidden="true" className="mx-2 my-2.5 h-px bg-line" />
                : section.title && (
                    <Eyebrow className={cn('px-3 pb-2', index > 0 && 'pt-5')}>{section.title}</Eyebrow>
                  )}
              {collapsed && section.title && <span className="sr-only">{section.title}</span>}
              {section.items.map((item) =>
                item.subnav === 'teams' && showTeams ? (
                  <LeadsGroup key={item.path} item={item} collapsed={collapsed} onNavigate={onNavigate} counts={counts} />
                ) : (
                  <NavItem key={item.path} item={item} collapsed={collapsed} onNavigate={onNavigate} counts={counts} />
                ),
              )}
            </div>
          ))}
        </nav>
      </div>

      <div className="mt-3.5 flex-none px-3.5">
        <UserMenu collapsed={collapsed} onNavigate={onNavigate} />
      </div>
    </aside>
  )
}
