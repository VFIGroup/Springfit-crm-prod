/** Labels, tones and formats for WhatsApp → Campaigns. */

export const STATUS_INFO = {
  draft: { label: 'Draft', tone: 'neutral' },
  scheduled: { label: 'Scheduled', tone: 'sky' },
  running: { label: 'Running', tone: 'mint' },
  paused: { label: 'Paused', tone: 'sun' },
  completed: { label: 'Completed', tone: 'lavender' },
  cancelled: { label: 'Cancelled', tone: 'neutral' },
  failed: { label: 'Failed', tone: 'rose' },
}
export const STATUS_KEYS = Object.keys(STATUS_INFO)

export const APPROVAL_INFO = {
  none: { label: 'Not sent for approval', tone: 'neutral' },
  pending: { label: 'Waiting for approval', tone: 'peach' },
  approved: { label: 'Approved', tone: 'mint' },
  rejected: { label: 'Changes asked', tone: 'rose' },
}

export const PURPOSE_LABELS = { marketing: 'Marketing', utility: 'Utility' }

export const RECIPIENT_STATUS_INFO = {
  pending: { label: 'Waiting', tone: 'neutral' },
  sending: { label: 'Sending', tone: 'sky' },
  sent: { label: 'Sent', tone: 'sky' },
  delivered: { label: 'Delivered', tone: 'mint' },
  read: { label: 'Read', tone: 'lavender' },
  failed: { label: 'Failed', tone: 'rose' },
  unknown: { label: 'Unconfirmed', tone: 'sun' },
  skipped: { label: 'Not sent', tone: 'neutral' },
  cancelled: { label: 'Cancelled', tone: 'neutral' },
}

/** Why the engine stopped a campaign (paused.reason / failure.reason). */
export const STOP_REASONS = {
  manual: 'Paused by a person',
  budget_reached: 'Budget used up',
  cost_unknown: 'No rate for the next message',
  sending_blocked: 'WhatsApp won’t send from this number right now',
  sending_off: 'Sending is off on this server',
  profile_changed: 'The brand’s sending settings changed',
  not_independent: 'The brand isn’t on its own Messaging account',
  config_invalid: 'The brand’s WhatsApp settings are incomplete',
  template_problem: 'WhatsApp refused the template',
  template_paused: 'WhatsApp paused the template',
  template_unavailable: 'The template is no longer approved',
  template_account: 'The template belongs to another account',
  template_changed: 'The template was edited at WhatsApp',
  media_problem: 'The header file couldn’t be used',
  too_many_failures: 'Too many failures in a row',
}

export const HEADER_LABELS = { TEXT: 'Text header', IMAGE: 'Photo', VIDEO: 'Video', DOCUMENT: 'Document', LOCATION: 'Location' }

const inr = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 2 })
const count = new Intl.NumberFormat('en-IN')
// A rate per message has up to four decimals (₹0.115, ₹0.8631): two would hide the real price.
const rateInr = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', minimumFractionDigits: 2, maximumFractionDigits: 4 })
export const formatRate = (value) => (value === null || value === undefined ? null : rateInr.format(value))
export const RATE_SOURCE_LABELS = { meta_rate_card: 'Meta’s rate card', manual: 'Your own rate', server: 'Set on the server' }
export const formatInr = (value) => (value === null || value === undefined ? null : inr.format(value))
/** A sum in which nothing could be priced is unknown, not ₹0. */
export const knownSum = (sum, unknown) => (sum === 0 && unknown > 0 ? null : sum)
export const formatCount = (value) => (value === null || value === undefined ? '–' : count.format(value))
export const formatPercent = (value) => (value === null || value === undefined ? '–' : `${value}%`)

const dateTime = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
})
const shortDate = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short' })
export const formatDateTime = (value) => (value ? `${dateTime.format(new Date(value))} IST` : '–')
export const formatShortDate = (value) => (value ? shortDate.format(new Date(value)) : '–')

/** "2026-12-30T10:00" for an <input type="datetime-local"> showing Kolkata time. */
export function kolkataLocal(date = new Date()) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Kolkata',
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    })
      .formatToParts(date)
      .map((part) => [part.type, part.value]),
  )
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`
}

export const variableId = (variable) => `${variable.part}.${variable.key}`

/** "Body {{1}}", "Button 1 link". */
export function variableLabel(variable) {
  if (variable.part === 'header') return `Header {{${variable.key}}}`
  if (variable.part === 'body') return `Body {{${variable.key}}}`
  return `Button ${Number(variable.part.split('-')[1]) + 1} ${variable.key === 'coupon' ? 'coupon code' : 'link'}`
}

/** Fills a template text with values ({ 'body.1': 'Asha' }), leaving unknown blanks visible. */
export function fillText(text, part, values = {}) {
  return String(text ?? '').replace(/\{\{\s*([\w]+)\s*\}\}/g, (match, key) => values[`${part}.${key}`] || match)
}
