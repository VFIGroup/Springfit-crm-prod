import { ApiError } from '#utils/api-error.js';

const REQUEST_PARTS = ['params', 'query', 'body'];

/**
 * Validate request input against Zod schemas before it reaches the controller.
 *   router.post('/', validate({ body: createUserBodySchema }), controller.createUser);
 *
 * On success the raw input is replaced by the parsed result: trimmed, type-coerced,
 * and stripped of any field the schema doesn't declare (so clients can't sneak in
 * things like `role: "admin"`).
 */
export function validate(schemas) {
  return function validateRequest(req, _res, next) {
    const details = [];

    for (const part of REQUEST_PARTS) {
      const schema = schemas[part];
      if (!schema) continue;

      const result = schema.safeParse(req[part] ?? {});
      if (!result.success) {
        for (const issue of result.error.issues) {
          details.push({ field: issue.path.join('.') || part, message: issue.message });
        }
        continue;
      }

      // req.query is a getter in Express 5, so it must be redefined rather than assigned.
      Object.defineProperty(req, part, {
        value: result.data,
        writable: true,
        enumerable: true,
        configurable: true,
      });
    }

    if (details.length > 0) {
      throw ApiError.badRequest('Validation failed', { code: 'VALIDATION_ERROR', details });
    }
    next();
  };
}
