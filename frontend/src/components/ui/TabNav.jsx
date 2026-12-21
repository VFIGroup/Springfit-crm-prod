import { NavLink } from 'react-router'
import { cn } from '../../lib/cn'
import { focusRing } from '../../lib/styles'

/**
 * Page-level tabs that are real links (so each tab has its own URL). tabs: [{ to, label, end? }]
 * `end`: only active on exactly that address (for a tab whose address starts the others').
 */
export function TabNav({ tabs, label }) {
  return (
    <nav
      aria-label={label}
      className="flex w-fit max-w-full gap-1 overflow-x-auto rounded-control border border-line bg-surface p-1 shadow-xs scrollbar-thin"
    >
      {tabs.map((tab) => (
        <NavLink
          key={tab.to}
          to={tab.to}
          end={tab.end}
          className={({ isActive }) =>
            cn(
              'flex h-10 flex-none items-center rounded-[10px] px-4 text-[0.84375rem] font-semibold whitespace-nowrap transition-colors',
              focusRing,
              isActive ? 'bg-accent text-white' : 'text-ink-3 hover:text-ink',
            )
          }
        >
          {tab.label}
        </NavLink>
      ))}
    </nav>
  )
}
