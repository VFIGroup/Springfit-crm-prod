import { CLOCK, formatMoment } from '../../lib/format'

/** Shared helpers for showing notifications (page, toasts). */

export const TRANSFER_TYPES = new Set([
  'transfer_requested',
  'transfer_accepted',
  'transfer_declined',
  'transfer_cancelled',
  'transfer_expired',
])

/** Types that change who owns a lead, so lead lists and counts must refresh. */
const LEAD_CHANGING_TYPES = new Set(['lead_assigned', 'transfer_accepted', 'lead_returned', 'lead_re_enquired', 'lead_possible_duplicate'])

export const changesLeads = (notification) => LEAD_CHANGING_TYPES.has(notification.type)

/** Field-visit and beat-plan notifications (they refresh the visit screens). */
export const isVisitNotification = (notification) => /^(visit_|beat_plan_)/.test(notification.type ?? '')

/** Ticket notifications (they refresh the Account management screens). */
export const isServiceNotification = (notification) => /^ticket_/.test(notification.type ?? '')

/** Where clicking a notification takes you, or null when there's nothing to open. */
export function notificationLink(notification) {
  if (notification.type === 'transfer_requested') {
    // The lead isn't yours yet, so it can't be opened: answer the request instead.
    return notification.transfer?.status === 'pending' ? '/notifications?tab=transfers' : null
  }
  // Field visits and beat plans carry their own in-app path.
  if (typeof notification.data?.link === 'string' && notification.data.link.startsWith('/')) return notification.data.link
  // IVR desk calls open on the desk (also "called again" for a call still on it).
  if (notification.lead?.id && notification.data?.desk === 'ivr') return `/ivr?lead=${notification.lead.id}`
  if (notification.lead?.id) return `/leads?lead=${notification.lead.id}`
  if (notification.type === 'lead_assigned' && notification.data?.desk === 'ivr') return '/ivr?view=mine'
  if (notification.type === 'lead_assigned') return '/leads?view=mine'
  return null
}

/** Label of the action button on a live toast. */
export function toastActionLabel(notification) {
  if (notification.type === 'transfer_requested') return 'Review request'
  if (notification.type === 'lead_assigned' && !notification.lead?.id) return 'View my leads'
  if (isVisitNotification(notification)) return notification.type.startsWith('beat_plan') ? 'Open plan' : 'Open my day'
  if (isServiceNotification(notification)) return 'Open ticket'
  if (/^whatsapp_/.test(notification.type ?? '')) return 'Open chat'
  return 'Open lead'
}

const DAY_MS = 24 * 60 * 60 * 1000

function startOfDay(date) {
  const copy = new Date(date)
  copy.setHours(0, 0, 0, 0)
  return copy.getTime()
}

/** 'Today' | 'Yesterday' | 'Earlier' */
export function dayGroup(iso, now = new Date()) {
  const day = startOfDay(iso)
  const today = startOfDay(now)
  if (day >= today) return 'Today'
  if (day >= today - DAY_MS) return 'Yesterday'
  return 'Earlier'
}

/** "just now", "5 min ago", "3 h ago", then a date. */
export function timeAgo(iso, now = Date.now()) {
  const seconds = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000))
  if (seconds < 45) return 'just now'
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `${minutes} min ago`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${hours} h ago`
  return formatMoment(iso, { day: 'numeric', month: 'short', ...CLOCK })
}

/** "expires in 31 h" for a pending request. */
export function expiresIn(iso, now = Date.now()) {
  const ms = new Date(iso).getTime() - now
  if (ms <= 0) return 'expiring now'
  const hours = Math.floor(ms / 3_600_000)
  if (hours >= 1) return `expires in ${hours} h`
  return `expires in ${Math.max(1, Math.round(ms / 60_000))} min`
}
