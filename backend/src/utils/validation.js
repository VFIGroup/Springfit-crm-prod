import { z } from 'zod';

/** A string field with friendly "X is required" / "X must be text" messages. */
export function requiredString(label) {
  return z.string({
    error: (issue) => (issue.input === undefined ? `${label} is required` : `${label} must be text`),
  });
}

/** A MongoDB ObjectId sent as a 24-character hex string. */
export function objectId(label) {
  return requiredString(label).regex(/^[a-f\d]{24}$/i, `${label} is not a valid id`);
}

/** `:id` route parameter. */
export function idParams(label) {
  return z.object({ id: objectId(label) });
}

/** For PATCH bodies where every field is optional but at least one must be sent. */
export function atLeastOneField(schema) {
  return schema.refine((body) => Object.keys(body).length > 0, 'Provide at least one field to update');
}

/** `?page=&limit=` for list endpoints. */
export const paginationQuery = {
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
};
