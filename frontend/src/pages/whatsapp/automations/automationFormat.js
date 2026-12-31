/** Labels, tones and helpers for WhatsApp → Automations. Number and date formats come from Campaigns. */
export { formatCount, formatDateTime, formatInr, formatShortDate, knownSum } from '../campaigns/campaignFormat'

export const STATUS_INFO = {
  draft: { label: 'Draft', tone: 'neutral' },
  pending_approval: { label: 'Waiting for approval', tone: 'peach' },
  approved: { label: 'Approved, off', tone: 'sky' },
  active: { label: 'On', tone: 'mint' },
  paused: { label: 'Paused', tone: 'sun' },
  archived: { label: 'Archived', tone: 'neutral' },
}
export const STATUS_KEYS = Object.keys(STATUS_INFO)

export const RUN_STATUS_INFO = {
  waiting: { label: 'Waiting', tone: 'sky' },
  running: { label: 'Running', tone: 'sky' },
  completed: { label: 'Finished', tone: 'mint' },
  cancelled: { label: 'Stopped', tone: 'neutral' },
  failed: { label: 'Failed', tone: 'rose' },
}

export const SEND_STATUS_INFO = {
  sending: { label: 'Sending', tone: 'sky' },
  retry_wait: { label: 'Will try again', tone: 'sun' },
  sent: { label: 'Sent', tone: 'sky' },
  delivered: { label: 'Delivered', tone: 'mint' },
  read: { label: 'Read', tone: 'lavender' },
  failed: { label: 'Failed', tone: 'rose' },
  unconfirmed: { label: 'Unconfirmed', tone: 'sun' },
  skipped: { label: 'Not sent', tone: 'neutral' },
  dry_run: { label: 'Dry run', tone: 'lavender' },
}

export const AVAILABILITY_INFO = {
  available: { label: 'Available', tone: 'mint' },
  needs_integration: { label: 'Needs an integration', tone: 'peach' },
  no_data: { label: 'No data in the CRM', tone: 'neutral' },
}

export const HISTORY_LABELS = {
  created: 'Created',
  edited: 'Edited',
  submitted: 'Sent for approval',
  approved: 'Approved',
  rejected: 'Changes asked',
  activated_live: 'Switched on (live)',
  activated_dry_run: 'Switched on (dry run)',
  paused: 'Paused',
  resumed: 'Resumed',
  archived: 'Archived',
}

export const OP_LABELS = {
  gt: 'is more than',
  gte: 'is at least',
  lt: 'is less than',
  lte: 'is at most',
  eq: 'equals',
  in: 'is one of',
  not_in: 'is none of',
  is: 'is',
  contains: 'contains',
  equals: 'is exactly',
  not_contains: 'doesn’t contain',
}

export const STEP_LABELS = {
  send: 'Send a template',
  wait: 'Wait',
  condition: 'If / else',
  end: 'End the journey',
}

export const titleCase = (value) =>
  String(value ?? '')
    .replace(/_/g, ' ')
    .replace(/^\w/, (letter) => letter.toUpperCase())

const randomId = () => Math.random().toString(36).slice(2, 10)
export const newStepId = (type) => `${type.slice(0, 4)}-${randomId()}`

/** A fresh step of a type. */
export function newStep(type) {
  const id = newStepId(type)
  if (type === 'send') return { id, type, send: { templateId: null, mapping: {} } }
  if (type === 'wait') return { id, type, wait: { amount: 1, unit: 'days' } }
  if (type === 'condition') return { id, type, condition: { field: null, op: null, value: null }, yes: [], no: [] }
  return { id, type: 'end' }
}

/** Every step id in the tree, in order. */
export function flatSteps(steps, out = []) {
  for (const step of steps ?? []) {
    out.push(step)
    if (step.type === 'condition') {
      flatSteps(step.yes, out)
      flatSteps(step.no, out)
    }
  }
  return out
}

export const findStep = (steps, id) => flatSteps(steps).find((step) => step.id === id) ?? null

/** A copy of the tree with `fn(list)` applied to the list (top level or a branch) at `path`. */
export function updateList(steps, path, fn) {
  if (path.length === 0) return fn(steps)
  const [stepId, branch, ...rest] = path
  return steps.map((step) =>
    step.id === stepId ? { ...step, [branch]: updateList(step[branch] ?? [], rest, fn) } : step,
  )
}

/** A copy of the tree with step `id` replaced by `fn(step)` (or removed when fn returns null). */
export function updateStep(steps, id, fn) {
  const out = []
  for (const step of steps ?? []) {
    if (step.id === id) {
      const next = fn(step)
      if (next) out.push(next)
      continue
    }
    if (step.type === 'condition') out.push({ ...step, yes: updateStep(step.yes, id, fn), no: updateStep(step.no, id, fn) })
    else out.push(step)
  }
  return out
}

/** A short line that says what a step does. */
export function describeStep(step, { templates = [], fields = [] } = {}) {
  if (step.type === 'send') {
    const template = templates.find((item) => item.id === step.send?.templateId)
    return template ? `${template.name} (${template.category.toLowerCase()})` : step.send?.name ?? 'No template chosen'
  }
  if (step.type === 'wait') {
    const { amount, unit } = step.wait ?? {}
    return `${amount} ${amount === 1 ? unit.replace(/s$/, '') : unit}`
  }
  if (step.type === 'condition') {
    const field = fields.find((item) => item.key === step.condition?.field)
    if (!field) return 'Choose what to check'
    const value = step.condition.value
    const shown =
      field.type === 'boolean'
        ? value
          ? 'yes'
          : 'no'
        : Array.isArray(value)
          ? value.map(titleCase).join(', ')
          : field.type === 'number' && ['order.total', 'shop.total'].includes(field.key)
            ? `₹${Number(value ?? 0).toLocaleString('en-IN')}`
            : (value ?? '…')
    return `${field.label} ${OP_LABELS[step.condition.op] ?? '…'} ${shown}`
  }
  return 'No more steps'
}

const SHOPPING_WAIT = {
  abandoned_checkout: 'after someone stops at the checkout',
  cart_reminder: 'after the last change to the cart',
  browse_reminder: 'after looking at a product',
}
/** 90 → "90 minutes", 120 → "2 hours". */
const minutesText = (minutes) => {
  const hours = minutes / 60
  if (minutes >= 60 && Number.isInteger(hours)) return `${hours} hour${hours === 1 ? '' : 's'}`
  return `${minutes} minute${minutes === 1 ? '' : 's'}`
}

/** The trigger's settings in one line ("7 days after it ships"). */
export function describeTrigger(trigger, info) {
  const config = trigger?.config ?? {}
  if (!info) return trigger?.type ?? ''
  if (info.key === 'repeat_purchase' && config.delayDays === 0) return 'At once after a paid order'
  if (config.delayDays) {
    return info.key === 'post_purchase_feedback'
      ? `${config.delayDays} days after the order ships`
      : `${config.delayDays} days after a paid order`
  }
  if (SHOPPING_WAIT[info.key]) {
    return `${minutesText(config.delayMinutes ?? info.config?.delayMinutes?.default ?? 60)} ${SHOPPING_WAIT[info.key]}`
  }
  if (info.key === 'lead_follow_up') return `${config.minutesBefore ?? 60} minutes before a follow-up is due`
  if (info.key === 'win_back') return `${config.inactiveDays ?? 60} days since their last order`
  if (info.key === 'lead_inactive') return `No activity for ${config.inactiveDays ?? 14} days`
  if (info.key === 'lead_status_changed') {
    return config.toStatuses?.length ? `Becomes ${config.toStatuses.map(titleCase).join(' or ')}` : 'Any status change'
  }
  if (info.key === 'whatsapp_keyword') {
    return config.keywords?.length
      ? `${config.match === 'contains' ? 'Contains' : 'Is exactly'}: ${config.keywords.join(', ')}`
      : 'No keywords yet'
  }
  return info.description
}
