import { ApiError } from '#utils/api-error.js';

const PROTOTYPE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_DEPTH = 20;

function removeDangerousKeys(value, depth = 0) {
  if (depth > MAX_DEPTH) throw ApiError.badRequest('Request body is nested too deeply');

  if (Array.isArray(value)) {
    for (const item of value) removeDangerousKeys(item, depth + 1);
  } else if (value !== null && typeof value === 'object') {
    for (const key of Object.keys(value)) {
      if (key.startsWith('$') || key.includes('.') || PROTOTYPE_KEYS.has(key)) {
        delete value[key];
      } else {
        removeDangerousKeys(value[key], depth + 1);
      }
    }
  }
}

/**
 * Defence in depth against NoSQL injection (`{ "email": { "$ne": null } }`) and prototype
 * pollution. Zod validation is the main protection; this covers any route that forgets it.
 * Express 5's default query parser doesn't build nested objects, so only the body needs this.
 */
export function sanitizeBody(req, _res, next) {
  if (req.body) removeDangerousKeys(req.body);
  next();
}
