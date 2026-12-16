/**
 * Labels and small helpers for the Account management pages. Labels come from
 * GET /service/config; the fallbacks keep screens readable while it loads.
 */
import { useServiceConfig } from '../../api/service'
import { P } from '../../constants/permissions'

export { addDays, todayIST } from '../visits/visitFormat'

const find = (list, key) => list?.find((item) => item.key === key)

export function useServiceLookups() {
  const config = useServiceConfig()
  const data = config.data
  return {
    config: data,
    brand: (key) => find(data?.brands, key)?.label ?? key,
    category: (key) => find(data?.productCategories, key)?.label ?? key,
    warrantyState: (key) => find(data?.warrantyStates, key) ?? { key, label: key, tone: 'neutral' },
    channel: (key) => find(data?.warrantyChannels, key)?.label ?? key,
    voidReason: (key) => find(data?.voidReasons, key)?.label ?? key,
    source: (key) => find(data?.customerSources, key)?.label ?? key,
    ticketCategory: (key) => find(data?.ticketCategories, key)?.label ?? key,
    ticketChannel: (key) => find(data?.ticketChannels, key)?.label ?? key,
    ticketPriority: (key) => find(data?.ticketPriorities, key) ?? { key, label: key, tone: 'neutral' },
    ticketStatus: (key) => find(data?.ticketStatuses, key) ?? { key, label: key, tone: 'neutral' },
    ticketSource: (key) => find(data?.ticketSources, key)?.label ?? key,
    solution: (key) => find(data?.ticketSolutions, key)?.label ?? key,
    pickupPartner: (key) => find(data?.pickupPartners, key)?.label ?? key,
    paymentMode: (key) => find(data?.paymentModes, key)?.label ?? key,
    resolution: (key) => find(data?.ticketResolutions, key)?.label ?? key,
    callOutcome: (key) => find(data?.ticketCallOutcomes, key)?.label ?? key,
    orderItemState: (key) => find(data?.orderItemStates, key) ?? { key, label: key, tone: 'neutral' },
    orderFlag: (key) => find(data?.orderFlags, key)?.label ?? key,
  }
}

/** People who see customers and warranties (same list as the API). */
export const CUSTOMER_READERS = [
  P.CUSTOMER_VIEW,
  P.CUSTOMER_MANAGE,
  P.SERVICE_WORK,
  P.SERVICE_MANAGE,
  P.CLAIM_APPROVE,
  P.CLAIM_APPROVE_GOODWILL,
]
/** People who work tickets. */
export const TICKET_WORKERS = [P.SERVICE_WORK, P.SERVICE_MANAGE]
/** People who add customers and register warranties. */
export const CUSTOMER_EDITORS = [P.CUSTOMER_MANAGE, P.SERVICE_WORK]

const dayFormat = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })

/** "2026-12-14" -> "14 Dec 2026" */
export const formatDay = (day) => (day ? dayFormat.format(new Date(`${day}T00:00:00Z`)) : '—')

const money = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 })
/** 12500 -> "₹12,500" */
export const formatMoney = (amount) => (amount === null || amount === undefined ? '—' : money.format(amount))

/** "₹18,000–₹42,000" for a product's sizes, or one amount when they're all the same. */
export const moneyRange = (range) =>
  !range ? '—' : range.min === range.max ? formatMoney(range.min) : `${formatMoney(range.min)}–${formatMoney(range.max)}`

/** "60 months" -> "5 years", 18 -> "18 months" */
export function termLabel(months) {
  if (!months) return '—'
  if (months % 12 === 0) return `${months / 12} year${months === 12 ? '' : 's'}`
  return `${months} month${months === 1 ? '' : 's'}`
}

/** Whole days from one "YYYY-MM-DD" to another (negative when `to` is earlier). */
export const daysBetween = (from, to) =>
  Math.round((new Date(`${to}T00:00:00Z`) - new Date(`${from}T00:00:00Z`)) / 86_400_000)

/** "Ends in 12 days", "Ended 3 months ago", for a warranty's end day. */
export function endsLabel(endDay, today) {
  const days = daysBetween(today, endDay)
  if (days === 0) return 'Ends today'
  const abs = Math.abs(days)
  const amount = abs < 45 ? `${abs} day${abs === 1 ? '' : 's'}` : abs < 700 ? `${Math.round(abs / 30)} months` : `${Math.round(abs / 365)} years`
  return days > 0 ? `Ends in ${amount}` : `Ended ${amount} ago`
}

/** Error from the API as { formError, fieldErrors }, with nested fields ("customer.phone") kept. */
export function errorsOf(error) {
  return { problem: error?.message ?? 'Something went wrong.', fields: error?.fieldErrors ?? {} }
}

/** Names for the ticket fields an edit changed ("item.size" → "size"), for the timeline. */
export const TICKET_FIELD_LABELS = {
  priority: 'priority',
  subject: 'summary',
  description: 'details',
  category: 'nature of complaint',
  channel: 'how they contacted us',
  source: 'ticket from',
  product: 'product',
  brand: 'brand',
  warranty: 'linked warranty',
  'item.size': 'size',
  'item.quantity': 'quantity',
  'item.purchaseDay': 'date of purchase',
  'item.manufactureDay': 'date of manufacture',
  'item.invoiceValue': 'invoice value',
  'item.serialNo': 'serial number',
  'item.dealerName': 'dealer',
  'item.factory': 'factory',
  'fulfilment.solution': 'solution',
  'fulfilment.pickupPartner': 'pick-up partner',
  'fulfilment.pickupDetails': 'pick-up details',
  'fulfilment.newProductInfo': 'new product information',
  'fulfilment.newSoNumber': 'new SO number',
  'fulfilment.dispatchDetails': 'dispatch details',
  'payment.paidOn': 'date of payment',
  'payment.mode': 'mode of payment',
  'payment.amount': 'amount collected',
}

export const HOUR = 3_600_000

/** "5 h", "2 days", "35 min" */
export function spanLabel(ms) {
  const abs = Math.abs(ms)
  if (abs < HOUR) return `${Math.max(1, Math.round(abs / 60_000))} min`
  if (abs < 48 * HOUR) return `${Math.round(abs / HOUR)} h`
  return `${Math.round(abs / (24 * HOUR))} days`
}
