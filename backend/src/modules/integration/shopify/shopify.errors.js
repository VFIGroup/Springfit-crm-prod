import mongoose from 'mongoose';
import { ApiError } from '#utils/api-error.js';

/**
 * Is this error about one order's own data (a field the CRM refuses), and not about Shopify, the
 * network or the database? Such an order fails the same way every time, so the catch-up sets it
 * aside and carries on; any other error stops the catch-up, which starts again from the same point.
 *
 * Returns null, or { code, message, fields }. The message names fields only, never their values:
 * validation errors can quote a buyer's details, and this is saved, logged and shown.
 */
export function orderDataProblem(error) {
  let code;
  let fields = [];
  if (error instanceof ApiError && error.statusCode < 500 && error.statusCode !== 429) {
    code = error.code ?? 'REFUSED';
    if (Array.isArray(error.details)) fields = error.details.map((detail) => detail?.field);
  } else if (error instanceof mongoose.Error.ValidationError) {
    code = 'VALIDATION_ERROR';
    fields = Object.keys(error.errors);
  } else if (error instanceof mongoose.Error.CastError) {
    code = 'VALIDATION_ERROR';
    fields = [error.path];
  } else return null;

  fields = [...new Set(fields.filter((field) => typeof field === 'string'))].slice(0, 5);
  const reason = code === 'VALIDATION_ERROR' ? 'Validation failed' : `Refused (${code})`;
  return { code, fields, message: fields.length ? `${reason}: ${fields.join(', ')}` : reason };
}
