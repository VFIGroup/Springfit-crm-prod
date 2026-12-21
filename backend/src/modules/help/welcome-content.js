/**
 * What the welcome email tells each person: only the parts of the CRM their role can use, each with
 * a few how-to lines and a link. A section shows if the person has ANY of its permissions (none =
 * everyone). Button names are written exactly as on screen.
 */
export const WELCOME_SECTIONS = Object.freeze([
  {
    key: 'leads',
    title: 'Your leads',
    permissions: ['lead.view'],
    path: '/leads',
    linkLabel: 'Open Leads',
    lines: [
      '**Leads** lists the leads you can see. The tabs (Mine, Fresh, Follow-ups…) and filters narrow it down; press Ctrl+K / ⌘K to search by name or phone.',
      'Open a lead to **Log call**, **Change status** and set a call-back. The **Follow-ups** tab shows what is due today and overdue.',
      'Choosing **Sale** asks what they bought and the price. **My customers** lists everyone you sold to, with totals.',
      'A customer who comes back (even after Sale or Junk) is given back to you, and you get an email.',
    ],
  },
  {
    key: 'whatsapp',
    title: 'WhatsApp',
    permissions: ['lead.view'],
    path: '/whatsapp',
    linkLabel: 'Open WhatsApp',
    lines: [
      "Customers' WhatsApp messages show on their lead and under **WhatsApp**. You can reply within 24 hours of their last message; after that, send a template.",
      'When the AI is chatting with a customer, press **Take over** to reply yourself.',
    ],
  },
  {
    key: 'ivr',
    title: 'IVR desk (phone calls)',
    permissions: ['ivr.desk.manage', 'ivr.desk.work'],
    path: '/ivr',
    linkLabel: 'Open the IVR desk',
    lines: [
      'Calls to the brand numbers become leads on the **IVR desk**. Work them there and hand them over to sales; missed calls are listed to call back.',
    ],
  },
  {
    key: 'team',
    title: 'Your team',
    permissions: ['lead.assign', 'lead.distribution.manage'],
    path: '/dashboard',
    linkLabel: 'Open the Dashboard',
    lines: [
      'The **Dashboard** shows your team’s numbers. Give leads out with **Assign** on a lead, or tick several in the list.',
      'New leads are shared out automatically by Distribution (round robin within each brand team).',
    ],
  },
  {
    key: 'field',
    title: 'Field visits',
    permissions: ['visit.field'],
    path: '/field',
    linkLabel: 'Open My day',
    lines: [
      'Start each day on **My day**: check in at a shop with a live photo, write your feedback, then check out.',
      'Visiting a shop that isn’t listed? Press **Add a shop** where you stand.',
    ],
  },
  {
    key: 'visits',
    title: 'Visits and dealers',
    permissions: ['visit.view', 'visit.manage'],
    path: '/visits',
    linkLabel: 'Open Visits',
    lines: [
      '**Visits**, **Team map**, **Dealers** and **Beat plans** show your field team’s work: plan visits and approve beat plans.',
    ],
  },
  {
    key: 'tickets',
    title: 'Service tickets',
    permissions: ['service.work', 'service.manage'],
    path: '/tickets',
    linkLabel: 'Open Tickets',
    lines: [
      '**Tickets** is for complaints and service. Log one with **New ticket** and move it through its stages until it is closed.',
    ],
  },
  {
    key: 'customers',
    title: 'Customers and warranties',
    permissions: ['customer.view', 'customer.manage', 'claim.approve', 'claim.approve.goodwill'],
    path: '/customers',
    linkLabel: 'Open Customers',
    lines: [
      '**Customers**, **Warranties** and **Products** hold the people who bought from us, including online orders from the brand websites.',
    ],
  },
  {
    key: 'admin',
    title: 'Users and roles',
    permissions: ['user.manage', 'role.manage'],
    path: '/admin',
    linkLabel: 'Open Users and roles',
    lines: [
      '**Users and roles** is where accounts are added and switched off, and where roles decide what each person can do and see.',
    ],
  },
  {
    key: 'messages',
    title: 'Messages',
    permissions: [],
    path: '/messages',
    linkLabel: 'Open Messages',
    lines: ['**Messages** in the top bar is the staff chat: direct chats and groups, with photos and PDFs.'],
  },
  {
    key: 'orbi',
    title: 'Orbi, your helper',
    permissions: [],
    orbi: true,
    path: '/dashboard',
    linkLabel: 'Open the CRM',
    lines: [
      'The round ✨ button at the bottom right of every page. Ask it "how many leads did I get today?", "what’s on my day?" or "how do I transfer a lead?", by typing or by voice.',
      'It only sees what you can see and never sends anything by itself.',
    ],
  },
]);
