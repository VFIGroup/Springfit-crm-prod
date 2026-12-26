/**
 * Segment conditions: checking them and turning them into one MongoDB filter on AudienceContact.
 *
 * A condition tree is groups of rules, combined with AND or OR, nested up to AUDIENCE_LIMITS.maxDepth:
 *
 *   { type: 'group', op: 'and', children: [
 *       { type: 'rule', field: 'city', operator: 'in', value: ['delhi', 'noida'] },
 *       { type: 'group', op: 'or', children: [
 *           { type: 'rule', field: 'leadStatus', operator: 'equals', value: 'contacted' },
 *           { type: 'rule', field: 'daysSinceInteraction', operator: 'lt', value: 30 } ] } ] }
 *
 * Only fields in SEGMENT_FIELDS, with their own operators, are accepted, and values are checked and
 * normalised (lower-cased text, ids, calendar days). Text matching uses escaped regular expressions
 * only, so a value can never become a pattern. Dates are IST calendar days.
 */
import mongoose from 'mongoose';
import { ApiError } from '#utils/api-error.js';
import { endOfIstDay, isDay, startOfIstDay } from '#utils/days.js';
import { escapeRegex } from '#utils/string.js';
import { AUDIENCE_LIMITS as LIMITS, OPERATORS, SEGMENT_FIELD_MAP } from './audience.constants.js';
import { textKey } from './audience.sync.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const ID_PATTERN = /^[a-f\d]{24}$/i;

export const emptyConditions = () => ({ type: 'group', op: 'and', children: [] });

function invalid(details) {
  return ApiError.badRequest(details[0]?.message ?? 'These conditions are not valid', {
    code: 'SEGMENT_CONDITIONS_INVALID',
    details,
  });
}

function checkValue(field, operator, value, problem) {
  const kind = OPERATORS[operator].value;
  if (kind === 'none') return null;

  const single = (raw) => {
    switch (field.type) {
      case 'text':
      case 'arrayText': {
        if (typeof raw !== 'string' && typeof raw !== 'number') return problem('Type a value');
        const text = textKey(raw);
        if (!text) return problem('Type a value');
        if (text.length > LIMITS.maxTextValue)
          return problem(`Keep it under ${LIMITS.maxTextValue} characters`);
        return text;
      }
      case 'choice': {
        const text = String(raw ?? '').trim();
        if (field.ref) {
          if (!ID_PATTERN.test(text))
            return problem(`Pick a ${field.ref === 'tag' ? 'tag' : field.label.toLowerCase()}`);
          return text;
        }
        if (!field.options.some((option) => option.value === text)) return problem('Pick one of the choices');
        return text;
      }
      case 'boolean':
        if (typeof raw !== 'boolean') return problem('Choose yes or no');
        return raw;
      case 'number':
      case 'days': {
        const number = typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : raw;
        if (typeof number !== 'number' || !Number.isFinite(number)) return problem('Type a number');
        if (number < 0) return problem('Use 0 or more');
        if (field.type === 'days' && (!Number.isInteger(number) || number > LIMITS.maxDays)) {
          return problem(`Use whole days up to ${LIMITS.maxDays}`);
        }
        if (number > 1e10) return problem('That number is too large');
        return number;
      }
      case 'date': {
        if (operator === 'in_last_days' || operator === 'not_in_last_days') {
          const number = typeof raw === 'string' ? Number(raw) : raw;
          if (!Number.isInteger(number) || number < 1 || number > LIMITS.maxDays) {
            return problem(`Use whole days from 1 to ${LIMITS.maxDays}`);
          }
          return number;
        }
        if (!isDay(raw)) return problem('Pick a date');
        return raw;
      }
      default:
        return problem('Unknown field type');
    }
  };

  if (kind === 'list') {
    if (!Array.isArray(value) || value.length === 0) return problem('Pick at least one value');
    if (value.length > LIMITS.maxListValues) return problem(`Use at most ${LIMITS.maxListValues} values`);
    const values = [];
    for (const item of value) {
      const checked = single(item);
      if (checked === undefined) return undefined;
      values.push(checked);
    }
    return [...new Set(values)];
  }
  if (kind === 'range') {
    if (!Array.isArray(value) || value.length !== 2) return problem('Give both ends of the range');
    const from = single(value[0]);
    if (from === undefined) return undefined;
    const to = single(value[1]);
    if (to === undefined) return undefined;
    if (from > to) return problem('The first value must not be after the second');
    return [from, to];
  }
  return single(value);
}

/**
 * Checks a condition tree and returns a clean copy (only known keys, normalised values).
 * Throws 400 SEGMENT_CONDITIONS_INVALID with { path, message } details.
 */
export function normalizeConditions(tree) {
  const details = [];
  let rules = 0;

  const visit = (node, path, depth) => {
    if (!node || typeof node !== 'object' || Array.isArray(node)) {
      details.push({ path, message: 'Each condition must be a rule or a group' });
      return null;
    }
    if (node.type === 'group') {
      if (depth > LIMITS.maxDepth) {
        details.push({ path, message: `Groups can be nested ${LIMITS.maxDepth} levels deep at most` });
        return null;
      }
      if (node.op !== 'and' && node.op !== 'or') {
        details.push({ path, message: 'A group joins its conditions with AND or OR' });
        return null;
      }
      const children = Array.isArray(node.children) ? node.children : [];
      return {
        type: 'group',
        op: node.op,
        children: children
          .map((child, index) => visit(child, `${path}.children.${index}`, depth + 1))
          .filter(Boolean),
      };
    }
    if (node.type !== 'rule') {
      details.push({ path, message: 'Each condition must be a rule or a group' });
      return null;
    }
    rules += 1;
    const field = SEGMENT_FIELD_MAP[node.field];
    if (!field) {
      details.push({ path, message: 'Pick a field' });
      return null;
    }
    if (!field.ops.includes(node.operator)) {
      details.push({
        path,
        message: `“${field.label}” can’t use “${OPERATORS[node.operator]?.label ?? node.operator}”`,
      });
      return null;
    }
    const problem = (message) => {
      details.push({ path, message: `${field.label}: ${message}` });
      return undefined;
    };
    const value = checkValue(field, node.operator, node.value, problem);
    if (value === undefined) return null;
    return { type: 'rule', field: field.key, operator: node.operator, value };
  };

  const root = visit(tree ?? emptyConditions(), 'conditions', 1);
  if (rules > LIMITS.maxRules) {
    details.push({ path: 'conditions', message: `Use at most ${LIMITS.maxRules} conditions` });
  }
  if (details.length) throw invalid(details);
  return root;
}

const oid = (value) => new mongoose.Types.ObjectId(value);
const daysAgo = (now, days) => new Date(now.getTime() - days * DAY_MS);
const contains = (text) => new RegExp(escapeRegex(text));

function textRule(path, operator, value) {
  switch (operator) {
    case 'equals':
      return { [path]: value };
    case 'not_equals':
      return { [path]: { $ne: value } };
    case 'contains':
      return { [path]: { $regex: contains(value) } };
    case 'not_contains':
      return { [path]: { $not: contains(value) } };
    case 'in':
      return { [path]: { $in: value } };
    case 'not_in':
      return { [path]: { $nin: value } };
    case 'is_empty':
      return { [path]: { $in: ['', null] } };
    case 'is_not_empty':
      return { [path]: { $nin: ['', null] } };
    default:
      return null;
  }
}

function ruleFilter(rule, now) {
  const field = SEGMENT_FIELD_MAP[rule.field];
  const { path } = field;
  const { operator, value } = rule;

  switch (field.type) {
    case 'text':
      return textRule(path, operator, value);
    case 'arrayText':
      if (operator === 'contains') return { [path]: { $regex: contains(value) } };
      if (operator === 'not_contains') return { [path]: { $not: contains(value) } };
      if (operator === 'is_empty') return { [`${path}.0`]: { $exists: false } };
      return { [`${path}.0`]: { $exists: true } };
    case 'choice': {
      const cast = (item) => (field.ref ? oid(item) : item);
      if (field.array) {
        if (operator === 'in') return { [path]: { $in: value.map(cast) } };
        if (operator === 'not_in') return { [path]: { $nin: value.map(cast) } };
        if (operator === 'is_empty') return { [`${path}.0`]: { $exists: false } };
        return { [`${path}.0`]: { $exists: true } };
      }
      if (operator === 'equals') return { [path]: cast(value) };
      if (operator === 'not_equals') return { [path]: { $ne: cast(value) } };
      if (operator === 'in') return { [path]: { $in: value.map(cast) } };
      if (operator === 'not_in') return { [path]: { $nin: value.map(cast) } };
      if (operator === 'is_empty') return { [path]: null };
      return { [path]: { $ne: null } };
    }
    case 'boolean':
      return value ? { [path]: { $gt: 0 } } : { [path]: { $in: [0, null] } };
    case 'number':
      if (operator === 'equals') return { [path]: value };
      if (operator === 'not_equals') return { [path]: { $ne: value } };
      if (operator === 'gt') return { [path]: { $gt: value } };
      if (operator === 'lt') return { [path]: { $lt: value } };
      return { [path]: { $gte: value[0], $lte: value[1] } };
    case 'days':
      // "More than 30 days since": the last interaction was before 30 days ago (or never).
      if (operator === 'gt') return { $or: [{ [path]: { $lt: daysAgo(now, value) } }, { [path]: null }] };
      if (operator === 'lt') return { [path]: { $gt: daysAgo(now, value) } };
      return { [path]: { $gte: daysAgo(now, value[1]), $lte: daysAgo(now, value[0]) } };
    case 'date':
      if (operator === 'before') return { [path]: { $lt: startOfIstDay(value) } };
      if (operator === 'after') return { [path]: { $gt: endOfIstDay(value) } };
      if (operator === 'between')
        return { [path]: { $gte: startOfIstDay(value[0]), $lte: endOfIstDay(value[1]) } };
      if (operator === 'in_last_days') return { [path]: { $gte: daysAgo(now, value) } };
      if (operator === 'not_in_last_days') return { [path]: { $lt: daysAgo(now, value) } };
      if (operator === 'is_empty') return { [path]: null };
      return { [path]: { $ne: null } };
    default:
      return null;
  }
}

/**
 * The MongoDB filter for a (normalised) condition tree. An empty group matches everyone.
 * `now` is fixed per call, so a count and its preview agree.
 */
export function compileConditions(tree, { now = new Date() } = {}) {
  const compile = (node) => {
    if (node.type === 'rule') return ruleFilter(node, now);
    const parts = node.children.map(compile).filter((part) => part && Object.keys(part).length);
    if (parts.length === 0) return {};
    if (parts.length === 1) return parts[0];
    return node.op === 'or' ? { $or: parts } : { $and: parts };
  };
  return compile(tree ?? emptyConditions());
}

/** Ids a tree refers to, by kind: { tag: [...], user: [...], team: [...] }. */
export function conditionRefs(tree) {
  const refs = { tag: new Set(), user: new Set(), team: new Set() };
  const visit = (node) => {
    if (!node) return;
    if (node.type === 'group') return node.children.forEach(visit);
    const field = SEGMENT_FIELD_MAP[node.field];
    if (!field?.ref) return;
    const values = Array.isArray(node.value) ? node.value : node.value ? [node.value] : [];
    for (const value of values) refs[field.ref].add(String(value));
  };
  visit(tree);
  return { tag: [...refs.tag], user: [...refs.user], team: [...refs.team] };
}

export function countRules(tree) {
  if (!tree) return 0;
  if (tree.type === 'rule') return 1;
  return tree.children.reduce((sum, child) => sum + countRules(child), 0);
}
