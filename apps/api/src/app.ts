import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import helmet from 'helmet';
import { getConfig } from './config/env.js';
import { getSequelize } from './database/sequelize.js';
import type { JobWorker } from './jobs/worker.js';
import { cors, errorHandler, notFoundHandler, requestId } from './middleware/common.js';
import { adminRouter } from './routes/admin.routes.js';
import { devRouter } from './routes/dev.routes.js';
import { publicRouter } from './routes/public.routes.js';
import { seoRouter } from './routes/seo.routes.js';
import { webhooksRouter } from './routes/webhooks.routes.js';
import { logger } from './utils/logger.js';

export interface AppDeps {
  /** In-process job worker, if this process runs one (used by the dev "drain jobs" tool). */
  worker: JobWorker | null;
}

/** Access log without secrets: tracking tokens and query strings are never logged. */
function accessLog(req: Request, res: Response, next: NextFunction) {
  const started = process.hrtime.bigint();
  res.on('finish', () => {
    const path = req.originalUrl.split('?')[0]!.replace(/\/tracking\/[^/]+/, '/tracking/:token').replace(/\/mock-checkout\/[^/]+/, '/mock-checkout/:session');
    const ms = Number(process.hrtime.bigint() - started) / 1e6;
    const level = res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info';
    logger[level]('request', { requestId: req.requestId, method: req.method, path, status: res.statusCode, ms: Math.round(ms) });
  });
  next();
}

export function createApp(deps: AppDeps = { worker: null }): Express {
  const config = getConfig();
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxy);
  app.set('query parser', 'simple');

  app.use(requestId);
  if (!config.isTest) app.use(accessLog);
  // JSON API only: the strictest CSP applies. The storefront serves its own headers.
  app.use(
    helmet({
      contentSecurityPolicy: { useDefaults: false, directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"], baseUri: ["'none'"], formAction: ["'none'"] } },
      crossOriginResourcePolicy: { policy: 'same-site' },
      strictTransportSecurity: config.isProduction ? { maxAge: 31_536_000, includeSubDomains: true } : false,
    }),
  );
  app.use(cors);

  // Health checks (no database detail leaks).
  app.get('/api/health', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ status: 'ok' });
  });
  app.get('/api/health/ready', async (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      await getSequelize().query('SELECT 1');
      res.json({ status: 'ready' });
    } catch {
      res.status(503).json({ status: 'unavailable' });
    }
  });

  // Webhooks need the raw body for signature verification: mount BEFORE the JSON parser.
  app.use('/api/webhooks', webhooksRouter());

  app.use(express.json({ limit: '200kb' }));

  app.use('/api/admin', adminRouter());
  if (config.devToolsEnabled && !config.isProduction) {
    app.use('/api/dev', devRouter({ worker: deps.worker }));
    logger.warn('Development simulation routes are enabled at /api/dev (mock payments/fulfillment only).');
  }
  app.use('/api', publicRouter());
  app.use(seoRouter());
  app.use('/api', seoRouter());

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
