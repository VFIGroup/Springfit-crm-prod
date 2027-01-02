import {
  BagIcon,
  BoltIcon,
  ChatIcon,
  RefreshIcon,
  HelpIcon,
  LightbulbIcon,
  MailIcon,
  SparkleIcon,
  BoxIcon,
  ContactIcon,
  ShieldCheckIcon,
  TicketIcon,
  ChartIcon,
  ClockIcon,
  CalendarIcon,
  GridIcon,
  MapIcon,
  MegaphoneIcon,
  PhoneIcon,
  PipelineIcon,
  RouteIcon,
  ShieldIcon,
  ShuffleIcon,
  SlidersIcon,
  StoreIcon,
  SunriseIcon,
  UsersIcon,
  ListIcon,
  NoteIcon,
} from '../components/icons'

/**
 * Sidebar menu. A section's `title` is optional; without one its items sit under no heading.
 *
 * `permissions`: the item is shown if the user has ANY of these (none = everyone).
 *   This only hides links; each page and the API check permissions again.
 * `end`: highlight only on this exact path (not on pages below it, e.g. /visits vs /visits/map).
 * `exclude`: paths below this one that have their own item (not highlighted here).
 * `minScope`: hide for roles with a narrower data scope (a team map is pointless for "own").
 * `fieldOnly`: hide for Super Admin (it has every permission but doesn't visit shops).
 * `leadsOnly`: only for people who work leads (auth/home.js isLeadWorker), e.g. the lead dashboard.
 * `hidden`: not in the menu for now (the page still opens from links, e.g. the dashboard).
 * `feature`: only once that feature is set up on the server (e.g. 'whatsapp': a number is connected).
 * `notFor`: hidden for people with ANY of these permissions (they get the item somewhere else).
 * `needs`: also needs this one permission, whichever of `permissions` they have.
 * `count` names a number from useNavCounts() (api/leads.js); numbers that don't exist yet aren't shown:
 *   'pill'  -> shown as a highlighted "24 new" badge (`suffix` and `tone` change the word and colour)
 *   'plain' -> shown as a quiet number
 *   'status' -> a short word (e.g. "Off", "Live") in a matching colour
 */
// Anyone with a page in the WhatsApp section gets their chats there too, so there is one WhatsApp entry.
const WHATSAPP_SECTION = ['whatsapp.manage', 'whatsapp.templates', 'campaign.view', 'automation.view', 'audience.view', 'ai.manage']

// Messages and Notifications are in the top bar (components/AppHeader.jsx), not in this menu.
export const NAV_SECTIONS = [
  {
    id: 'main',
    title: 'Sales',
    items: [
      // Leads people only: field staff start on My day, service staff on their pages (auth/home.js).
      { label: 'Dashboard', path: '/dashboard', icon: GridIcon, leadsOnly: true },
      {
        label: 'Leads',
        path: '/leads',
        icon: UsersIcon,
        permissions: ['lead.view'],
        count: { key: 'newLeads', style: 'pill' },
        // Managers get their teams and people under Leads (pages/leads/TeamsNav.jsx).
        subnav: 'teams',
      },
      // Sold leads (customers) in the person's scope, with what was bought and totals.
      { label: 'My customers', path: '/my-customers', icon: BagIcon, permissions: ['lead.view'], leadsOnly: true },
      {
        label: 'IVR desk',
        path: '/ivr',
        icon: PhoneIcon,
        permissions: ['ivr.desk.manage', 'ivr.desk.work'],
        count: { key: 'ivrCallBacks', style: 'pill', suffix: 'missed', tone: 'rose' },
      },
      // Calls the Bolna AI answers and places, per brand (Super Admin and Developer). docs/ai-calls.md
      { label: 'AI calls', path: '/ai-calls', icon: SparkleIcon, permissions: ['ai_call.manage'] },
      // Sales people: one item for their chats. People with campaigns, templates or audiences get the WhatsApp section below.
      {
        label: 'WhatsApp',
        path: '/whatsapp',
        icon: ChatIcon,
        permissions: ['lead.view'],
        notFor: WHATSAPP_SECTION,
        feature: 'whatsapp',
        count: { key: 'whatsappUnread', style: 'pill', suffix: 'unread', tone: 'mint' },
      },
      {
        label: 'Distribution',
        path: '/distribution',
        icon: ShuffleIcon,
        permissions: ['lead.distribution.manage'],
        count: { key: 'distribution', style: 'status' },
      },
      { label: 'Pipeline', path: '/pipeline', icon: PipelineIcon, permissions: ['lead.view'], hidden: true },
      {
        label: 'Follow-ups',
        path: '/follow-ups',
        icon: ClockIcon,
        permissions: ['lead.view'],
        count: { key: 'followUpsDue', style: 'plain' },
        hidden: true,
      },
      { label: 'Stores', path: '/stores', icon: StoreIcon, permissions: ['lead.view'], hidden: true },
      { label: 'Reports', path: '/reports', icon: ChartIcon, permissions: ['report.view'], hidden: true },
    ],
  },
  {
    // Everything about running WhatsApp (docs/whatsapp.md): each page has its own permission.
    id: 'whatsapp',
    title: 'WhatsApp',
    items: [
      {
        label: 'Chats',
        path: '/whatsapp',
        icon: ChatIcon,
        permissions: WHATSAPP_SECTION,
        needs: 'lead.view',
        feature: 'whatsapp',
        end: true,
        count: { key: 'whatsappUnread', style: 'pill', suffix: 'unread', tone: 'mint' },
      },
      {
        label: 'Templates',
        path: '/whatsapp/templates',
        icon: NoteIcon,
        permissions: ['whatsapp.manage', 'whatsapp.templates'],
        feature: 'whatsapp',
      },
      {
        label: 'Campaigns',
        path: '/whatsapp/campaigns',
        icon: MegaphoneIcon,
        permissions: ['campaign.view'],
        feature: 'whatsapp',
      },
      {
        label: 'Automations',
        path: '/whatsapp/automations',
        icon: BoltIcon,
        permissions: ['automation.view'],
        feature: 'whatsapp',
      },
      // Contacts, segments, tags and consent for campaigns. Shown without a connected number too.
      { label: 'Audience & Segments', path: '/whatsapp/audience', icon: UsersIcon, permissions: ['audience.view'] },
      // The AI per brand, its costs, and how each brand sends (Developers).
      { label: 'AI assistant', path: '/whatsapp/ai', icon: SparkleIcon, permissions: ['ai.manage'] },
      // Import chat history (Super Admin and Developer).
      { label: 'Settings', path: '/whatsapp/settings', icon: SlidersIcon, permissions: ['whatsapp.history.import'] },
    ],
  },
  {
    id: 'visits',
    title: 'Field visits',
    items: [
      { label: 'My day', path: '/field', icon: SunriseIcon, permissions: ['visit.field'], fieldOnly: true, end: true },
      { label: 'Ticket visits', path: '/field/tickets', icon: TicketIcon, permissions: ['visit.field'], fieldOnly: true },
      { label: 'Visits', path: '/visits', icon: CalendarIcon, permissions: ['visit.view', 'visit.manage'], end: true },
      {
        label: 'Team map',
        path: '/visits/map',
        icon: MapIcon,
        permissions: ['visit.view', 'visit.manage'],
        minScope: 'team',
      },
      { label: 'Dealers', path: '/dealers', icon: StoreIcon, permissions: ['visit.field', 'visit.view', 'visit.manage'] },
      {
        label: 'Beat plans',
        path: '/beat-plans',
        icon: RouteIcon,
        permissions: ['visit.field', 'visit.view', 'visit.manage'],
      },
    ],
  },
  {
    id: 'service',
    title: 'Account management',
    items: [
      {
        label: 'Tickets',
        path: '/tickets',
        icon: TicketIcon,
        permissions: ['service.work', 'service.manage'],
        count: { key: 'ticketQueue', style: 'pill', suffix: 'new', tone: 'sky' },
      },
      {
        label: 'Customers',
        path: '/customers',
        icon: ContactIcon,
        permissions: ['customer.view', 'customer.manage', 'service.work', 'service.manage', 'claim.approve', 'claim.approve.goodwill'],
      },
      {
        label: 'Warranties',
        path: '/warranties',
        icon: ShieldCheckIcon,
        permissions: ['customer.view', 'customer.manage', 'service.work', 'service.manage', 'claim.approve', 'claim.approve.goodwill'],
      },
      {
        label: 'Products',
        path: '/products',
        icon: BoxIcon,
        permissions: ['customer.manage', 'service.manage'],
        count: { key: 'shopifySkus', style: 'plain' },
      },
    ],
  },
  {
    // Developer tools (the Developer role, and Super Admin). Developer-only pages go here.
    id: 'developer',
    title: 'Developer',
    items: [
      { label: 'Fresh start', path: '/developer/fresh-start', icon: RefreshIcon, permissions: ['lead.fresh_start'] },
      { label: 'Emails', path: '/developer/emails', icon: MailIcon, permissions: ['welcome.send'] },
      {
        label: 'Feedback',
        path: '/developer/feedback',
        icon: LightbulbIcon,
        permissions: ['feedback.manage'],
        count: { key: 'feedbackNew', style: 'pill', suffix: 'new', tone: 'sky' },
      },
      { label: 'Integrations', path: '/developer/integrations', icon: BoltIcon, permissions: ['integration.manage'] },
      { label: 'Backups', path: '/developer/backups', icon: ShieldCheckIcon, permissions: ['integration.manage'] },
      {
        label: 'Help content',
        path: '/developer/help-content',
        icon: HelpIcon,
        permissions: ['feedback.manage'],
        count: { key: 'helpQuestionsNew', style: 'pill', suffix: 'new', tone: 'sky' },
      },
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
        permissions: ['user.view', 'role.manage', 'org.manage'],
        // Activity logs has its own item below, so don't light this one up there.
        exclude: ['/admin/activity'],
      },
      { label: 'Activity logs', path: '/admin/activity', icon: ListIcon, permissions: ['audit.view'] },
      { label: 'Settings', path: '/settings', icon: SlidersIcon, permissions: ['settings.manage'] },
    ],
  },
  {
    // For everyone: FAQs, the help bot, feedback and a line to the developer.
    id: 'help',
    title: 'Support',
    items: [
      {
        label: 'Help',
        path: '/help',
        icon: HelpIcon,
        // New What's new notes since they last opened Help.
        count: { key: 'whatsNew', style: 'pill', suffix: 'new', tone: 'mint' },
      },
    ],
  },
]

export const NAV_ITEMS = NAV_SECTIONS.flatMap((section) => section.items)
