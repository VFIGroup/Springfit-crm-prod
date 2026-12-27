/**
 * An automation's steps: a small tree (send, wait, condition with Yes/No lists, end), checked
 * here before it is stored and compiled into "what comes next" for the runner.
 *
 * A tree can't loop, so every journey ends. Limits keep it readable: 40 steps, 4 levels of
 * conditions, waits up to 90 days.
 */
import { LEAD_SOURCES, LEAD_STATUSES, LEAD_TYPE_KEYS } from '#constants/leads.js';
import { triggerInfo } from './automation.triggers.js';

export const STEP_TYPES = Object.freeze(['send', 'wait', 'condition', 'end']);
export const WAIT_UNITS = Object.freeze({ minutes: 60_000, hours: 3_600_000, days: 86_400_000 });
export const MAX_STEPS = 40;
export const MAX_DEPTH = 4;
const MAX_WAIT_MS = 90 * WAIT_UNITS.days;

/**
 * What a condition can look at. `subjects`: the journeys it makes sense for. Values come from the
 * records at the moment the condition is reached (automation.context.js), never from the trigger.
 */
export const CONDITION_FIELDS = Object.freeze([
  { key: 'order.total', label: 'Order total (₹)', type: 'number', subjects: ['order'] },
  {
    key: 'order.financial_status',
    label: 'Payment status',
    type: 'enum',
    values: ['pending', 'authorized', 'partially_paid', 'paid', 'partially_refunded', 'refunded', 'voided'],
    subjects: ['order'],
  },
  {
    key: 'order.fulfillment_status',
    label: 'Fulfilment status',
    type: 'enum',
    values: ['unfulfilled', 'partial', 'fulfilled', 'restocked'],
    subjects: ['order'],
  },
  { key: 'order.cancelled', label: 'Order is cancelled', type: 'boolean', subjects: ['order'] },
  { key: 'order.items', label: 'Order items', type: 'text', subjects: ['order'] },
  {
    key: 'customer.order_count',
    label: 'Orders from this customer (brand)',
    type: 'number',
    subjects: ['order'],
  },
  { key: 'customer.city', label: 'Customer city', type: 'text', subjects: ['order'] },
  {
    key: 'customer.ordered_again',
    label: 'Ordered again since this journey started',
    type: 'boolean',
    subjects: ['order'],
  },
  { key: 'shop.total', label: 'Cart or product value (₹)', type: 'number', subjects: ['shopping'] },
  { key: 'shop.items', label: 'Products left behind', type: 'text', subjects: ['shopping'] },
  {
    key: 'customer.has_ordered',
    label: 'Has ordered from this brand before',
    type: 'boolean',
    subjects: ['shopping'],
  },
  {
    key: 'lead.status',
    label: 'Lead status',
    type: 'enum',
    values: Object.values(LEAD_STATUSES),
    subjects: ['lead'],
  },
  {
    key: 'lead.source',
    label: 'Lead source',
    type: 'enum',
    values: Object.values(LEAD_SOURCES),
    subjects: ['lead'],
  },
  { key: 'lead.city', label: 'Lead city', type: 'text', subjects: ['lead'] },
  {
    key: 'lead.lead_type',
    label: 'Lead type',
    type: 'enum',
    values: [...LEAD_TYPE_KEYS],
    subjects: ['lead'],
  },
  { key: 'lead.assigned', label: 'Lead has an owner', type: 'boolean', subjects: ['lead'] },
  {
    key: 'contact.marketing_consent',
    label: 'Has valid marketing consent',
    type: 'boolean',
    subjects: ['lead', 'order', 'shopping'],
  },
  {
    key: 'contact.replied',
    label: 'Replied on WhatsApp since this journey started',
    type: 'boolean',
    subjects: ['lead', 'order', 'shopping'],
  },
]);

export const CONDITION_OPS = Object.freeze({
  number: ['gt', 'gte', 'lt', 'lte', 'eq'],
  enum: ['in', 'not_in'],
  boolean: ['is'],
  text: ['contains', 'equals', 'not_contains'],
});

export const fieldInfo = (key) => CONDITION_FIELDS.find((field) => field.key === key) ?? null;
const subjectOf = (trigger) => {
  const subject = triggerInfo(trigger)?.subject;
  return subject === 'message' ? 'lead' : subject;
};

/**
 * Checks a step tree for a trigger. Returns { steps (cleaned), problems: [{ stepId, message }] }.
 * `forActivation` also requires at least one send and every send to have a template.
 */
export function checkSteps(raw, { trigger, forActivation = false } = {}) {
  const problems = [];
  const ids = new Set();
  let count = 0;
  let sends = 0;
  const subject = subjectOf(trigger);

  const clean = (list, depth) => {
    if (!Array.isArray(list)) return [];
    const out = [];
    for (const step of list) {
      count += 1;
      if (count > MAX_STEPS) {
        if (count === MAX_STEPS + 1) problems.push({ stepId: null, message: `At most ${MAX_STEPS} steps.` });
        break;
      }
      const id = String(step?.id ?? '').trim();
      if (!/^[A-Za-z0-9_-]{1,24}$/.test(id) || ids.has(id)) {
        problems.push({ stepId: id || null, message: 'Each step needs its own id.' });
        continue;
      }
      ids.add(id);
      const type = step?.type;
      if (!STEP_TYPES.includes(type)) {
        problems.push({ stepId: id, message: 'Unknown step type.' });
        continue;
      }
      if (type === 'send') {
        sends += 1;
        const send = step.send ?? {};
        const mapping = {};
        for (const [slot, value] of Object.entries(send.mapping ?? {})) {
          if (!/^[a-z]+:[\w:-]{1,40}$/i.test(slot)) continue;
          mapping[slot] = {
            ...(value?.source && { source: String(value.source).slice(0, 40) }),
            ...(value?.text && { text: String(value.text).slice(0, 300) }),
            ...(value?.fallback && { fallback: String(value.fallback).slice(0, 300) }),
          };
        }
        const templateId = /^[a-f\d]{24}$/i.test(String(send.templateId ?? ''))
          ? String(send.templateId)
          : null;
        if (!templateId && forActivation) problems.push({ stepId: id, message: 'Choose a template.' });
        out.push({
          id,
          type,
          send: {
            templateId,
            name: send.name ? String(send.name).slice(0, 512) : null,
            language: send.language ? String(send.language).slice(0, 15) : null,
            category: send.category ? String(send.category).slice(0, 30) : null,
            mediaId: /^[a-f\d]{24}$/i.test(String(send.mediaId ?? '')) ? String(send.mediaId) : null,
            mapping,
          },
        });
      } else if (type === 'wait') {
        const amount = Math.round(Number(step.wait?.amount));
        const unit = step.wait?.unit;
        const ms = WAIT_UNITS[unit] ? amount * WAIT_UNITS[unit] : NaN;
        if (!Number.isFinite(ms) || amount < 1 || ms > MAX_WAIT_MS) {
          problems.push({ stepId: id, message: 'A wait is 1 minute to 90 days.' });
        }
        out.push({
          id,
          type,
          wait: { amount: Number.isFinite(amount) ? amount : 1, unit: WAIT_UNITS[unit] ? unit : 'hours' },
        });
      } else if (type === 'condition') {
        const field = fieldInfo(step.condition?.field);
        const op = step.condition?.op;
        let value = step.condition?.value;
        if (!field) problems.push({ stepId: id, message: 'Choose what the condition checks.' });
        else if (!field.subjects.includes(subject)) {
          problems.push({ stepId: id, message: `“${field.label}” doesn’t apply to this trigger.` });
        } else if (!CONDITION_OPS[field.type].includes(op)) {
          problems.push({ stepId: id, message: 'Choose how to compare.' });
        } else if (field.type === 'number') {
          value = Number(value);
          if (!Number.isFinite(value)) problems.push({ stepId: id, message: 'Enter a number.' });
        } else if (field.type === 'enum') {
          value = (Array.isArray(value) ? value : [value]).filter((item) => field.values.includes(item));
          if (value.length === 0) problems.push({ stepId: id, message: 'Choose at least one value.' });
        } else if (field.type === 'boolean') {
          value = value === true || value === 'true';
        } else {
          value = String(value ?? '')
            .trim()
            .slice(0, 120);
          if (!value) problems.push({ stepId: id, message: 'Enter the text to look for.' });
        }
        if (depth >= MAX_DEPTH)
          problems.push({ stepId: id, message: `Conditions go at most ${MAX_DEPTH} levels deep.` });
        out.push({
          id,
          type,
          condition: { field: field?.key ?? null, op: op ?? null, value: value ?? null },
          yes: clean(step.yes, depth + 1),
          no: clean(step.no, depth + 1),
        });
      } else {
        out.push({ id, type: 'end' });
      }
    }
    return out;
  };

  const steps = clean(raw, 0);
  if (forActivation && sends === 0)
    problems.push({ stepId: null, message: 'Add at least one “Send a template” step.' });
  return { steps, problems };
}

/** Every send step (anywhere in the tree). */
export function sendSteps(steps) {
  const out = [];
  const walk = (list) => {
    for (const step of list ?? []) {
      if (step.type === 'send') out.push(step);
      if (step.type === 'condition') {
        walk(step.yes);
        walk(step.no);
      }
    }
  };
  walk(steps);
  return out;
}

/**
 * id -> { step, next, yes, no }: `next` is the step after this one, climbing out of a branch when
 * it ends (a branch carries on after its condition). The first step is `first`.
 */
export function compile(steps) {
  const map = new Map();
  const walk = (list, after) => {
    list.forEach((step, index) => {
      const next = list[index + 1]?.id ?? after;
      const entry = { step, next: step.type === 'end' ? null : next, yes: null, no: null };
      map.set(step.id, entry);
      if (step.type === 'condition') {
        entry.yes = step.yes?.[0]?.id ?? next;
        entry.no = step.no?.[0]?.id ?? next;
        walk(step.yes ?? [], next);
        walk(step.no ?? [], next);
      }
    });
  };
  walk(steps ?? [], null);
  return { first: steps?.[0]?.id ?? null, map };
}

export const waitMs = (wait) =>
  (WAIT_UNITS[wait?.unit] ?? WAIT_UNITS.hours) * Math.max(1, Number(wait?.amount) || 1);

/** True / false for a condition on the values automation.context.js gathered. */
export function evaluate(condition, values) {
  const field = fieldInfo(condition?.field);
  if (!field) return false;
  const actual = values[field.key];
  const { op, value } = condition;
  switch (field.type) {
    case 'number': {
      const number = Number(actual);
      if (!Number.isFinite(number)) return false;
      if (op === 'gt') return number > value;
      if (op === 'gte') return number >= value;
      if (op === 'lt') return number < value;
      if (op === 'lte') return number <= value;
      return number === value;
    }
    case 'enum': {
      const list = Array.isArray(value) ? value : [value];
      return op === 'not_in' ? !list.includes(actual) : list.includes(actual);
    }
    case 'boolean':
      return Boolean(actual) === Boolean(value);
    default: {
      const haystack = String(actual ?? '').toLowerCase();
      const needle = String(value ?? '').toLowerCase();
      if (op === 'equals') return haystack.trim() === needle.trim();
      if (op === 'not_contains') return !haystack.includes(needle);
      return haystack.includes(needle);
    }
  }
}
