import mongoose from 'mongoose';
import { config } from '#config/env.js';
import { logger } from '#config/logger.js';
import { ApiError } from '#utils/api-error.js';

/** Turns known error types into an ApiError. Returns null for unexpected errors (bugs). */
function toApiError(error) {
  if (error instanceof ApiError) return error;

  if (error instanceof mongoose.Error.CastError) {
    return ApiError.badRequest(`Invalid value for "${error.path}"`, { code: 'INVALID_ID' });
  }

  if (error instanceof mongoose.Error.ValidationError) {
    const details = Object.values(error.errors).map((e) => ({ field: e.path, message: e.message }));
    return ApiError.badRequest('Validation failed', { code: 'VALIDATION_ERROR', details });
  }

  // Unique index violation, e.g. two users created with the same email at the same moment.
  if (error?.code === 11000) {
    const field = Object.keys(error.keyValue ?? {})[0] ?? 'value';
    return ApiError.conflict(`A record with this ${field} already exists`, { code: 'DUPLICATE_KEY' });
  }

  // Errors from Express's body parser: malformed JSON, body too large, etc.
  if (error?.type === 'entity.parse.failed') {
    return ApiError.badRequest('Request body is not valid JSON', { code: 'INVALID_JSON' });
  }
  if (Number.isInteger(error?.status) && error.status < 500 && error.expose) {
    return new ApiError(error.status, error.message);
  }

  return null;
}

export function notFoundHandler(req, _res, next) {
  next(ApiError.notFound(`Route not found: ${req.method} ${req.path}`, { code: 'ROUTE_NOT_FOUND' }));
}

// Express recognises error handlers by their 4 arguments, so `next` must stay in the signature.
export function errorHandler(error, req, res, next) {
  if (res.headersSent) return next(error);

  const apiError = toApiError(error);

  if (!apiError) {
    (req.log ?? logger).error({ err: error }, 'Unhandled error');
  }

  const body = {
    success: false,
    message: apiError?.message ?? 'Something went wrong. Please try again later.',
  };
  if (apiError?.code) body.code = apiError.code;
  if (apiError?.details) body.details = apiError.details;
  // Stack traces only in development; never leak internals in production.
  if (!apiError && config.isDevelopment) body.stack = error.stack;

  res.status(apiError?.statusCode ?? 500).json(body);
}
