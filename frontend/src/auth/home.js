import { P } from '../constants/permissions'

/** Lead work: the Leads tab or the IVR desk. */
const LEAD_WORK = [P.LEAD_VIEW, P.IVR_DESK_WORK, P.IVR_DESK_MANAGE]

/** Account management work: customers, tickets, claims and their approvals. */
const SERVICE_WORK = [
  P.CUSTOMER_VIEW,
  P.CUSTOMER_MANAGE,
  P.SERVICE_WORK,
  P.SERVICE_MANAGE,
  P.CLAIM_APPROVE,
  P.CLAIM_APPROVE_GOODWILL,
]

/**
 * Whether the lead dashboard is for this person: they work leads, or they only view reports
 * (Management). Someone who views reports for customer service (Service Manager) is not a lead
 * worker, so they don't land on the lead dashboard.
 */
export function isLeadWorker(canAny) {
  if (canAny(LEAD_WORK)) return true
  return canAny([P.REPORT_VIEW]) && !canAny(SERVICE_WORK)
}

/** Start pages for people who don't work leads, in order: the first one they can open wins. */
const OTHER_HOMES = [
  { path: '/field', anyOf: [P.VISIT_FIELD] },
  { path: '/visits', anyOf: [P.VISIT_VIEW, P.VISIT_MANAGE] },
  { path: '/tickets', anyOf: [P.SERVICE_WORK, P.SERVICE_MANAGE] },
  { path: '/customers', anyOf: [P.CUSTOMER_VIEW, P.CUSTOMER_MANAGE] },
  // People who only run WhatsApp marketing (an approver, an agency).
  { path: '/whatsapp/campaigns', anyOf: [P.CAMPAIGN_VIEW] },
  { path: '/whatsapp/audience', anyOf: [P.AUDIENCE_VIEW] },
  { path: '/whatsapp/templates', anyOf: [P.WHATSAPP_TEMPLATES, P.WHATSAPP_MANAGE] },
  // Developers
  { path: '/whatsapp/ai', anyOf: [P.AI_MANAGE] },
]

/** Where someone starts after signing in (and when they open "/"). */
export function homePathFor(canAny) {
  if (isLeadWorker(canAny)) return '/dashboard'
  return OTHER_HOMES.find((home) => canAny(home.anyOf))?.path ?? '/dashboard'
}
