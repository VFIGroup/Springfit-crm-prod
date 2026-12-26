/** Labels, number formats and table classes shared by the Audience pages. */

export const CONSENT_TONE = { opted_in: 'mint', opted_out: 'rose', unknown: 'neutral' }
export const CONSENT_LABEL = { opted_in: 'Opted in', opted_out: 'Opted out', unknown: 'Unknown' }
export const EXCLUSION_LABEL = {
  suppressed: 'Do not contact',
  opted_out: 'Opted out',
  not_whatsapp: 'Not a mobile',
  no_consent: 'No opt-in',
  removed: 'No longer in the CRM',
}
export const ORIGIN_LABEL = {
  lead: 'Lead',
  customer: 'Customer',
  whatsapp: 'WhatsApp chat',
  import: 'Imported',
  suppression: 'Do-not-contact entry',
}

export const number = (value) => Number(value ?? 0).toLocaleString('en-IN')
export const rupees = (value) =>
  value === null || value === undefined ? '—' : `₹${Number(value).toLocaleString('en-IN', { maximumFractionDigits: 0 })}`

/** Label lookups from GET /whatsapp/audience/config (brands, and the field choices). */
export function labelsFrom(config) {
  const brands = Object.fromEntries((config?.brands ?? []).map((item) => [item.key, item.label]))
  const optionsOf = (key) => config?.fields?.find((field) => field.key === key)?.options ?? []
  const sources = Object.fromEntries(optionsOf('leadSource').map((item) => [item.value, item.label]))
  const statuses = Object.fromEntries(optionsOf('leadStatus').map((item) => [item.value, item]))
  return {
    brand: (key) => brands[key] ?? key ?? '—',
    source: (key) => (key ? (sources[key] ?? key) : '—'),
    status: (key) => (key ? (statuses[key]?.label ?? key) : '—'),
    statusTone: (key) => statuses[key]?.tone ?? 'neutral',
  }
}

export const cellClass = 'border-b border-line-soft px-3 py-3 align-middle'
export const headClass =
  'sticky top-0 z-10 border-b border-line bg-surface px-3 py-2.5 text-[0.71875rem] font-bold tracking-[0.08em] whitespace-nowrap text-muted uppercase'

export const TYPE_INFO = {
  dynamic: { label: 'Dynamic', tone: 'sky', hint: 'Matches its conditions, always up to date' },
  static: { label: 'Static', tone: 'peach', hint: 'A fixed list of picked contacts' },
}
