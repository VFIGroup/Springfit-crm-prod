import { NavLink } from 'react-router'
import { useAuth } from '../auth/useAuth'
import { NAV_SECTIONS } from '../constants/navigation'
import { cn } from '../lib/cn'
import { focusRing } from '../lib/styles'
import { useNavCounts } from '../api/leads'
import { BrandMark } from './BrandMark'
import { ChevronLeftIcon, ChevronRightIcon, CloseIcon } from './icons'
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
      <Pill tone={count.tone ?? 'peach'} size="sm" className="ml-auto px-2.25 py-0.75">
        {value} {count.suffix ?? 'new'}
      </Pill>
    )
  }
  return <span className="ml-auto text-xs font-semibold text-muted">{value}</span>
}

function NavItem({ item, collapsed, onNavigate, counts }) {
  const Icon = item.icon
  const { triggerProps, tooltip } = useSideTooltip(collapsed)
  const countValue = item.count ? (counts[item.count.key] ?? 0) : 0
  const isPillCount = item.count?.style === 'pill'
  const tooltipLabel = countValue
    ? `${item.label} · ${countValue}${isPillCount ? ` ${item.count.suffix ?? 'new'}` : ''}`
    : item.label

  return (
    <NavLink
      to={item.path}
      onClick={onNavigate}
      {...triggerProps}
      className={({ isActive }) =>
        cn(
          'flex min-h-11 flex-none items-center gap-3 rounded-xl text-ink-3 transition-colors hover:bg-page hover:text-ink',
          collapsed ? 'justify-center' : 'px-3',
          focusRing,
          'focus-visible:outline-offset-0',
          isActive && 'bg-accent-tint font-semibold text-accent hover:bg-accent-tint hover:text-accent',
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
  const { canAny } = useAuth()
  const counts = useNavCounts()

  const sections = NAV_SECTIONS.map((section) => ({
    ...section,
    items: section.items.filter((item) => !item.permissions || canAny(item.permissions)),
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
              {section.items.map((item) => (
                <NavItem key={item.path} item={item} collapsed={collapsed} onNavigate={onNavigate} counts={counts} />
              ))}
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
