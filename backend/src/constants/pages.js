/**
 * The CRM's pages and who can open them, for Orbi: it is told only the pages this person can open,
 * so it never sends someone to a screen they don't have. A page shows if the person has ANY of its
 * permissions (none = everyone). Mirrors the sidebar (frontend/src/constants/navigation.js); a test
 * (orbi-privacy.test.js) keeps the two in step.
 */
export const CRM_PAGES = Object.freeze([
  { label: 'Dashboard', path: '/dashboard', permissions: ['lead.view'] },
  { label: 'Leads', path: '/leads', permissions: ['lead.view'] },
  { label: 'My customers', path: '/my-customers', permissions: ['lead.view'] },
  { label: 'IVR desk', path: '/ivr', permissions: ['ivr.desk.manage', 'ivr.desk.work'] },
  { label: 'WhatsApp', path: '/whatsapp', permissions: ['lead.view'] },
  { label: 'Distribution', path: '/distribution', permissions: ['lead.distribution.manage'] },
  { label: 'My day', path: '/field', permissions: ['visit.field'] },
  { label: 'Ticket visits', path: '/field/tickets', permissions: ['visit.field'] },
  { label: 'Visits', path: '/visits', permissions: ['visit.view', 'visit.manage'] },
  { label: 'Team map', path: '/visits/map', permissions: ['visit.view', 'visit.manage'] },
  { label: 'Dealers', path: '/dealers', permissions: ['visit.field', 'visit.view', 'visit.manage'] },
  { label: 'Beat plans', path: '/beat-plans', permissions: ['visit.field', 'visit.view', 'visit.manage'] },
  { label: 'Tickets', path: '/tickets', permissions: ['service.work', 'service.manage'] },
  {
    label: 'Customers',
    path: '/customers',
    permissions: [
      'customer.view',
      'customer.manage',
      'service.work',
      'service.manage',
      'claim.approve',
      'claim.approve.goodwill',
    ],
  },
  {
    label: 'Warranties',
    path: '/warranties',
    permissions: [
      'customer.view',
      'customer.manage',
      'service.work',
      'service.manage',
      'claim.approve',
      'claim.approve.goodwill',
    ],
  },
  { label: 'Products', path: '/products', permissions: ['customer.manage', 'service.manage'] },
  { label: 'Templates', path: '/whatsapp/templates', permissions: ['whatsapp.manage', 'whatsapp.templates'] },
  { label: 'Audience & Segments', path: '/whatsapp/audience', permissions: ['audience.view'] },
  { label: 'AI assistant', path: '/whatsapp/ai', permissions: ['ai.manage'] },
  { label: 'Campaigns', path: '/whatsapp/campaigns', permissions: ['campaign.view'] },
  { label: 'Fresh start', path: '/developer/fresh-start', permissions: ['lead.fresh_start'] },
  { label: 'Emails', path: '/developer/emails', permissions: ['welcome.send'] },
  { label: 'Feedback', path: '/developer/feedback', permissions: ['feedback.manage'] },
  { label: 'Help content', path: '/developer/help-content', permissions: ['feedback.manage'] },
  { label: 'Integrations', path: '/developer/integrations', permissions: ['integration.manage'] },
  {
    label: 'Users and roles',
    path: '/admin',
    permissions: ['user.view', 'role.manage', 'org.manage'],
  },
  { label: 'Activity logs', path: '/admin/activity', permissions: ['audit.view'] },
  { label: 'Help', path: '/help', permissions: [] },
  { label: 'Messages', path: '/messages', permissions: [] },
  { label: 'Notifications', path: '/notifications', permissions: [] },
]);
