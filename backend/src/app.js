/**
 * Builds the Express app (no network listening here, so tests can use it directly).
 * Order matters: logging → security → parsing → routes → 404 → error handler.
 */
import compression from 'compression';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import { isDatabaseConnected } from '#config/database.js';
import { config } from '#config/env.js';
import { API_PREFIX } from '#constants/api.js';
import { errorHandler, notFoundHandler } from '#middlewares/error-handler.js';
import { apiLimiter } from '#middlewares/rate-limiter.js';
import { requestLogger } from '#middlewares/request-logger.js';
import { sanitizeBody } from '#middlewares/sanitize.js';
import webhookRoutes from '#modules/integration/webhook.routes.js';
import apiRoutes from './routes.js';

// Auth payloads are tiny; a small limit stops oversized-body attacks early.
const JSON_BODY_LIMIT = '10kb';
// The few routes that legitimately send more: spreadsheets (dealers, travel plans), a week's beat
// plan, GPS points.
const LARGER_JSON_BODIES = [
  { prefix: `${API_PREFIX}/dealers/import`, limit: '3mb' },
  { prefix: `${API_PREFIX}/visits/travel-plans`, limit: '3mb' },
  { prefix: `${API_PREFIX}/beat-plans`, limit: '100kb' },
  // A chat message can be 3,000 characters, up to 4 bytes each.
  { prefix: `${API_PREFIX}/chat`, limit: '32kb' },
  { prefix: `${API_PREFIX}/visits/my-day/pings`, limit: '64kb' },
  // Audience imports: 500 rows a request, each with up to 10 kept columns.
  { prefix: `${API_PREFIX}/whatsapp/audience/imports`, limit: '3mb' },
  // Customer and product spreadsheets arrive in chunks (IMPORT_CHUNK_ROWS rows of customers).
  { prefix: `${API_PREFIX}/customers/import`, limit: '1mb' },
  { prefix: `${API_PREFIX}/products/import`, limit: '1mb' },
].map((route) => ({ ...route, parse: express.json({ limit: route.limit }) }));
const parseJson = express.json({ limit: JSON_BODY_LIMIT });

function jsonBody(req, res, next) {
  const route = LARGER_JSON_BODIES.find((candidate) => req.path.startsWith(candidate.prefix));
  return (route?.parse ?? parseJson)(req, res, next);
}

export function createApp() {
  const app = express();

  // Needed behind a load balancer / reverse proxy so req.ip is the real client IP.
  app.set('trust proxy', config.trustProxy);

  app.use(requestLogger);
  app.use(helmet());
  app.use(cors({ origin: config.corsOrigins, credentials: true, maxAge: 600 }));
  app.use(compression());

  // Lead source webhooks (Meta…): before the JSON parser, because their signatures are checked
  // against the raw body, and outside the per-IP rate limit. See webhook.routes.js.
  app.use(`${API_PREFIX}/webhooks`, webhookRoutes);

  app.use(jsonBody);
  app.use(cookieParser());
  app.use(sanitizeBody);

  // For load balancers and uptime monitors. Not rate-limited.
  app.get('/health', (_req, res) => {
    const databaseUp = isDatabaseConnected();
    res.status(databaseUp ? 200 : 503).json({
      status: databaseUp ? 'ok' : 'degraded',
      database: databaseUp ? 'up' : 'down',
      uptimeSeconds: Math.round(process.uptime()),
    });
  });

  app.use(API_PREFIX, apiLimiter, apiRoutes);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
