import { AVATAR_TONES } from '../../constants/tones'
import { CLOCK, formatMoment } from '../../lib/format'

/** How long a person can edit their own message (the server enforces it too). */
export const EDIT_WINDOW_MS = 24 * 60 * 60 * 1000
export const QUICK_REACTIONS = ['👍', '❤️', '😂', '😮', '🙏', '✅']
export const MAX_FILES = 5
export const MIN_GROUP_OTHERS = 2
export const MAX_MESSAGE_CHARS = 3000

/** The same person always gets the same avatar colour. */
export function toneOf(id = '') {
  let hash = 0
  for (const char of String(id)) hash = (hash * 31 + char.charCodeAt(0)) >>> 0
  return AVATAR_TONES[hash % AVATAR_TONES.length]
}

export const conversationTitle = (conversation) =>
  conversation.type === 'group' ? conversation.name : (conversation.other?.name ?? 'Former colleague')

const startOfDay = (date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
export const dayDiff = (iso, now = new Date()) =>
  Math.round((startOfDay(now) - startOfDay(new Date(iso))) / 86_400_000)

/** Chat list: a time today, "Yesterday", a weekday this week, else a date. */
export function listTime(iso) {
  const days = dayDiff(iso)
  if (days <= 0) return formatMoment(iso, CLOCK)
  if (days === 1) return 'Yesterday'
  if (days < 7) return formatMoment(iso, { weekday: 'long' })
  return formatMoment(iso, { day: '2-digit', month: '2-digit', year: '2-digit' })
}

/** The line between days in a chat: "Today", "Yesterday", "Monday", or a date. */
export function dayLabel(iso) {
  const days = dayDiff(iso)
  if (days <= 0) return 'Today'
  if (days === 1) return 'Yesterday'
  if (days < 7) return formatMoment(iso, { weekday: 'long' })
  return formatMoment(iso, { day: 'numeric', month: 'long', year: 'numeric' })
}

export const clockTime = (iso) => formatMoment(iso, CLOCK)

/** One line for the chat list and notifications. */
export function previewFor(message) {
  if (message.deleted) return 'Message deleted'
  const text = (message.text ?? '').replace(/\s+/g, ' ').trim()
  if (text) return text.length > 120 ? `${text.slice(0, 119)}…` : text
  if (message.attachments?.length) return message.attachments.every((file) => file.mime.startsWith('image/')) ? '📷 Photo' : '📎 File'
  return ''
}

export function fileSize(bytes) {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  return `${Math.max(1, Math.round(bytes / 1024))} KB`
}

/** Splits text into plain pieces and links, so links can be clickable without touching HTML. */
export function linkify(text) {
  const parts = []
  const pattern = /(https?:\/\/[^\s<]+[^\s<.,;:!?)"'\]])/g
  let last = 0
  for (const match of text.matchAll(pattern)) {
    if (match.index > last) parts.push({ text: text.slice(last, match.index) })
    parts.push({ text: match[0], href: match[0] })
    last = match.index + match[0].length
  }
  if (last < text.length) parts.push({ text: text.slice(last) })
  return parts
}

const CRM_LINK = /^\/(tickets|customers)\/([a-f0-9]{24})\/?$/

/**
 * `{ type, id }` when the link points at a ticket or customer page of this CRM (same address as
 * the one in the browser), else null. Whether a card shows is decided by the server.
 */
export function crmLinkOf(href) {
  try {
    const url = new URL(href)
    if (url.origin !== window.location.origin) return null
    const match = CRM_LINK.exec(url.pathname)
    return match ? { type: match[1] === 'tickets' ? 'ticket' : 'customer', id: match[2] } : null
  } catch {
    return null
  }
}

/** Up to three different CRM links in a message, for preview cards. */
export function crmLinksIn(text) {
  const seen = new Map()
  for (const part of linkify(text)) {
    const link = part.href && crmLinkOf(part.href)
    if (link) seen.set(`${link.type}:${link.id}`, link)
  }
  return [...seen.values()].slice(0, 3)
}

/**
 * Lays messages out for the list: day lines, an "unread" line, and for each message whether it
 * starts or ends a run from the same person (so bubbles can group neatly).
 */
export function buildRows(messages, { unreadSince, me }) {
  const rows = []
  let previous = null
  let dividerDone = !unreadSince
  messages.forEach((message, index) => {
    const created = new Date(message.createdAt)
    if (!previous || dayDiff(message.createdAt, new Date(previous.createdAt)) !== 0) {
      rows.push({ type: 'day', key: `day-${message.createdAt.slice(0, 10)}-${message.id}`, label: dayLabel(message.createdAt) })
      previous = null
    }
    if (!dividerDone && message.sender?.id !== me && message.kind === 'text' && created > new Date(unreadSince)) {
      rows.push({ type: 'unread', key: 'unread' })
      dividerDone = true
      previous = null
    }
    const next = messages[index + 1]
    const sameRun = (a, b) =>
      a && b && a.kind === 'text' && b.kind === 'text' && a.sender?.id === b.sender?.id &&
      Math.abs(new Date(b.createdAt) - new Date(a.createdAt)) < 5 * 60_000 &&
      dayDiff(b.createdAt, new Date(a.createdAt)) === 0
    rows.push({
      type: 'message',
      key: message.clientId ?? message.id,
      message,
      startsRun: !sameRun(previous, message),
      endsRun: !sameRun(message, next),
    })
    previous = message
  })
  return rows
}
