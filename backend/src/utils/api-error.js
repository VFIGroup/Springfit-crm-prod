/**
 * An error that is safe to show to the API client.
 * Throw it anywhere (service, middleware, controller) and the global error
 * handler turns it into a JSON response with the right status code.
 *
 *   throw ApiError.notFound('User not found');
 *   throw ApiError.unauthorized('Access token expired', { code: 'TOKEN_EXPIRED' });
 */
export class ApiError extends Error {
  /**
   * @param {number} statusCode HTTP status code
   * @param {string} message    Human-readable message sent to the client
   * @param {{ code?: string, details?: unknown }} [options]
   *        code: stable machine-readable string the frontend can branch on
   *        details: extra info, e.g. per-field validation errors
   */
  constructor(statusCode, message, { code, details } = {}) {
    super(message);
    this.name = 'ApiError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }

  static badRequest(message = 'Bad request', options) {
    return new ApiError(400, message, options);
  }

  static unauthorized(message = 'Authentication required', options) {
    return new ApiError(401, message, options);
  }

  static forbidden(message = 'You do not have permission to perform this action', options) {
    return new ApiError(403, message, options);
  }

  static notFound(message = 'Resource not found', options) {
    return new ApiError(404, message, options);
  }

  static conflict(message = 'Resource already exists', options) {
    return new ApiError(409, message, options);
  }

  static tooManyRequests(message = 'Too many requests, please try again later', options) {
    return new ApiError(429, message, options);
  }
}
