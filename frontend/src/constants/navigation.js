import {
  BellIcon,
  ChartIcon,
  ClockIcon,
  GridIcon,
  MegaphoneIcon,
  PhoneIcon,
  PipelineIcon,
  ShieldIcon,
  ShuffleIcon,
  SlidersIcon,
  StoreIcon,
  UsersIcon,
} from '../components/icons'

/**
 * Sidebar menu. A section's `title` is optional; without one its items sit under no heading.
 *
 * `permissions`: the item is shown if the user has ANY of these (none = everyone).
 *   This only hides links; each page and the API check permissions again.
 * `count` names a number from useNavCounts() (api/leads.js); numbers that don't exist yet aren't shown:
 *   'pill'  -> shown as a highlighted "24 new" badge (`suffix` and `tone` change the word and colour)
 *   'plain' -> shown as a quiet number
 *   'status' -> a short word (e.g. "Off", "Live") in a matching colour
 */
export const NAV_SECTIONS = [
  {
    id: 'main',
    items: [
      { label: 'Dashboard', path: '/dashboard', icon: GridIcon },
      {
        label: 'Leads',
        path: '/leads',
        icon: UsersIcon,
        permissions: ['lead.view'],
        count: { key: 'newLeads', style: 'pill' },
        // Managers get their teams and people under Leads (pages/leads/TeamsNav.jsx).
        subnav: 'teams',
      },
      {
        label: 'IVR desk',
        path: '/ivr',
        icon: PhoneIcon,
        permissions: ['ivr.desk.manage', 'ivr.desk.work'],
        count: { key: 'ivrCallBacks', style: 'pill', suffix: 'missed', tone: 'rose' },
      },
      {
        label: 'Distribution',
        path: '/distribution',
        icon: ShuffleIcon,
        permissions: ['lead.distribution.manage'],
        count: { key: 'distribution', style: 'status' },
      },
      {
        label: 'Notifications',
        path: '/notifications',
        icon: BellIcon,
        count: { key: 'notifications', style: 'pill', solid: true },
      },
      { label: 'Pipeline', path: '/pipeline', icon: PipelineIcon, permissions: ['lead.view'] },
      {
        label: 'Follow-ups',
        path: '/follow-ups',
        icon: ClockIcon,
        permissions: ['lead.view'],
        count: { key: 'followUpsDue', style: 'plain' },
      },
      { label: 'Stores', path: '/stores', icon: StoreIcon, permissions: ['lead.view'] },
      { label: 'Campaigns', path: '/campaigns', icon: MegaphoneIcon, permissions: ['report.view'] },
      { label: 'Reports', path: '/reports', icon: ChartIcon, permissions: ['report.view'] },
    ],
  },
  {
    id: 'admin',
    title: 'Admin',
    items: [
      {
        label: 'Users and roles',
        path: '/admin',
        icon: ShieldIcon,
        permissions: ['user.view', 'role.manage', 'org.manage', 'integration.manage'],
      },
      { label: 'Settings', path: '/settings', icon: SlidersIcon, permissions: ['settings.manage'] },
    ],
  },
]

export const NAV_ITEMS = NAV_SECTIONS.flatMap((section) => section.items)
