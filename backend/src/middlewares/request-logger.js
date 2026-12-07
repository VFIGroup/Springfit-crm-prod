import { randomUUID } from 'node:crypto';
import { pinoHttp } from 'pino-http';
import { logger } from '#config/logger.js';

const VALID_REQUEST_ID = /^[\w-]{1,100}$/;

// Search boxes can hold phone numbers, and Meta's webhook check carries our verify token
// (Meta sends it twice: hub.verify_token and hub_verify_token): never write their values to the logs.
const SENSITIVE_QUERY_PARAMS = /([?&](?:search|q|phone|hub[._]verify_token)=)[^&]*/gi;
const redactUrl = (url = '') => url.replace(SENSITIVE_QUERY_PARAMS, '$1[redacted]');

/**
 * Logs one line per request and attaches `req.log` (a logger tagged with the request id).
 * The id is returned in the `X-Request-Id` header, so a user-reported problem can be
 * traced to exact log lines. An incoming X-Request-Id (from a load balancer) is reused.
 */
export const requestLogger = pinoHttp({
  logger,
  genReqId(req, res) {
    const incoming = req.headers['x-request-id'];
    const id = typeof incoming === 'string' && VALID_REQUEST_ID.test(incoming) ? incoming : randomUUID();
    res.setHeader('X-Request-Id', id);
    return id;
  },
  customLogLevel(_req, res, error) {
    if (error || res.statusCode >= 500) return 'error';
    if (res.statusCode >= 400) return 'warn';
    return 'info';
  },
  autoLogging: { ignore: (req) => req.url === '/health' },
  serializers: {
    req: (req) => ({ id: req.id, method: req.method, url: redactUrl(req.url) }),
    res: (res) => ({ statusCode: res.statusCode }),
  },
});
