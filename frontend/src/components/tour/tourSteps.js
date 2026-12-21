import {
  ChatIcon,
  HelpIcon,
  MessagesIcon,
  PhoneIcon,
  SparkleIcon,
  SunriseIcon,
  TicketIcon,
  UsersIcon,
  CalendarIcon,
} from '../icons'

/**
 * The first-login tour: up to three tips for what this person can use, then where to get help.
 * Button names exactly as on screen. Update when a screen changes (docs/help.md).
 */
const TIPS = [
  {
    key: 'leads',
    permissions: ['lead.view'],
    icon: UsersIcon,
    title: 'Your leads',
    body: 'Leads lists the customers you work on, newest first. Open one to log a call, change its status or set a call-back. The number next to Leads in the sidebar shows new leads waiting.',
    path: '/leads',
    linkLabel: 'Open Leads',
  },
  {
    key: 'whatsapp',
    permissions: ['lead.view'],
    icon: ChatIcon,
    title: 'WhatsApp chats',
    body: 'Customers who write on WhatsApp become leads. Reply from the chat. If the AI is chatting with them, press Take over to carry on yourself; you get a one-line summary of the chat.',
    path: '/whatsapp',
    linkLabel: 'Open WhatsApp',
  },
  {
    key: 'ivr',
    permissions: ['ivr.desk.work', 'ivr.desk.manage'],
    icon: PhoneIcon,
    title: 'IVR desk',
    body: 'Phone-call leads land on the IVR desk. Missed calls show as call-backs; pick one up to make it your lead.',
    path: '/ivr',
    linkLabel: 'Open the IVR desk',
  },
  {
    key: 'field',
    permissions: ['visit.field'],
    icon: SunriseIcon,
    title: 'My day',
    body: 'My day shows your visits for today. Check in when you reach a shop and add notes and photos before you leave.',
    path: '/field',
    linkLabel: 'Open My day',
  },
  {
    key: 'visits',
    permissions: ['visit.view', 'visit.manage'],
    icon: CalendarIcon,
    title: 'Visits',
    body: 'Visits, Team map and Beat plans show where your field team is and what they have planned.',
    path: '/visits',
    linkLabel: 'Open Visits',
  },
  {
    key: 'tickets',
    permissions: ['service.work', 'service.manage'],
    icon: TicketIcon,
    title: 'Service tickets',
    body: 'Tickets holds customer complaints and service requests. Open one to see its history, reply and move it on.',
    path: '/tickets',
    linkLabel: 'Open Tickets',
  },
  {
    key: 'orbi',
    orbi: true,
    icon: SparkleIcon,
    title: 'Orbi, your helper',
    body: 'The sparkle button at the bottom right of every page. Ask about your leads, find a colleague, or ask how to do something. Ctrl + J (⌘ + J on a Mac) opens it too.',
  },
  {
    key: 'messages',
    icon: MessagesIcon,
    title: 'Messages',
    body: 'Chat with colleagues from the chat icon at the top of the page: one to one or in groups, with files.',
    path: '/messages',
    linkLabel: 'Open Messages',
  },
]

const HELP_TIP = {
  key: 'help',
  icon: HelpIcon,
  title: 'Help is always here',
  body: 'Help in the sidebar has answers to common questions, a help bot, What’s new, and a button to message the developer. You can send ideas and problems there too, and take this tour again.',
  path: '/help',
  linkLabel: 'Open Help',
}

/** Two tips for their work, then Orbi (when it's on for them), then more of their work or Messages; then Help. */
export function tourStepsFor({ can, orbiAvailable }) {
  const work = TIPS.filter((tip) => tip.permissions?.some((permission) => can(permission)))
  const orbi = orbiAvailable ? TIPS.filter((tip) => tip.orbi) : []
  const messages = TIPS.filter((tip) => tip.key === 'messages')
  return [...[...work.slice(0, 2), ...orbi, ...work.slice(2), ...messages].slice(0, 3), HELP_TIP]
}
