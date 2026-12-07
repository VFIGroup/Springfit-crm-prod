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

  app.use(express.json({ limit: JSON_BODY_LIMIT }));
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
