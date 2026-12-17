import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { UniqueConstraintError, ValidationError as SequelizeValidationError } from 'sequelize';
import { z, ZodError } from 'zod';
import { getConfig } from '../config/env.js';
import { AppError, badRequest, tooManyRequests } from '../utils/errors.js';
import { logger } from '../utils/logger.js';

declare module 'express-serve-static-core' {
  interface Request {
    requestId?: string;
    rawBody?: Buffer;
    admin?: { id: string; email: string; name: string; role: string; sessionId: string; csrfToken: string };
  }
}

export function requestId(req: Request, res: Response, next: NextFunction) {
  req.requestId = randomUUID();
  res.setHeader('X-Request-Id', req.requestId);
  next();
}

/** Restricted CORS: only the configured storefront origins, with credentials. */
export function cors(req: Request, res: Response, next: NextFunction) {
  const origin = req.headers.origin;
  const allowed = getConfig().corsOrigins;
  if (origin && allowed.includes(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Vary', 'Origin');
    if (req.method === 'OPTIONS') {
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type,X-CSRF-Token');
      res.setHeader('Access-Control-Max-Age', '600');
      res.status(204).end();
      return;
    }
  } else if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }
  next();
}

export function noStore(_req: Request, res: Response, next: NextFunction) {
  res.setHeader('Cache-Control', 'no-store');
  next();
}

// ---------------------------------------------------------------------------
// Rate limiting (in-memory fixed window). Adequate for a single web dyno; see docs/DEPLOYMENT.md
// for moving to a shared store when scaling horizontally.
// ---------------------------------------------------------------------------

interface Bucket { count: number; resetAt: number }
const buckets = new Map<string, Bucket>();
let lastSweep = Date.now();

export function clientIp(req: Request): string {
  return req.ip ?? req.socket.remoteAddress ?? 'unknown';
}

export function rateLimit(opts: { name: string; windowMs: number; max: number; key?: (req: Request) => string }) {
  return (req: Request, res: Response, next: NextFunction) => {
    const now = Date.now();
    if (now - lastSweep > 60_000) {
      for (const [k, b] of buckets) if (b.resetAt <= now) buckets.delete(k);
      lastSweep = now;
    }
    const key = `${opts.name}:${opts.key ? opts.key(req) : clientIp(req)}`;
    let bucket = buckets.get(key);
    if (!bucket || bucket.resetAt <= now) {
      bucket = { count: 0, resetAt: now + opts.windowMs };
      buckets.set(key, bucket);
    }
    bucket.count++;
    res.setHeader('RateLimit-Limit', String(opts.max));
    res.setHeader('RateLimit-Remaining', String(Math.max(0, opts.max - bucket.count)));
    if (bucket.count > opts.max) {
      res.setHeader('Retry-After', String(Math.ceil((bucket.resetAt - now) / 1000)));
      next(tooManyRequests());
      return;
    }
    next();
  };
}

export function resetRateLimits(): void {
  buckets.clear();
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

export function parse<T extends z.ZodType>(schema: T, data: unknown): z.infer<T> {
  const result = schema.safeParse(data);
  if (!result.success) {
    throw badRequest('Please check the highlighted fields.', result.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })), 'validation_error');
  }
  return result.data;
}

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

export function notFoundHandler(req: Request, res: Response) {
  res.status(404).json({ error: { code: 'not_found', message: 'Not found.', requestId: req.requestId } });
}

export function errorHandler(err: unknown, req: Request, res: Response, _next: NextFunction) {
  let status = 500;
  let code = 'internal_error';
  let message = 'Something went wrong. Please try again.';
  let details: unknown;

  if (err instanceof AppError) {
    status = err.status;
    code = err.code;
    message = err.message;
    details = err.details;
  } else if (err instanceof ZodError) {
    status = 400;
    code = 'validation_error';
    message = 'Invalid request.';
  } else if (err instanceof UniqueConstraintError) {
    status = 409;
    code = 'conflict';
    message = 'That value is already in use.';
    details = err.errors.map((e) => e.path);
  } else if (err instanceof SequelizeValidationError) {
    status = 400;
    code = 'validation_error';
    message = 'Invalid data.';
  } else if (err && typeof err === 'object' && 'type' in err && (err as { type?: string }).type === 'entity.parse.failed') {
    status = 400;
    code = 'invalid_json';
    message = 'Malformed JSON body.';
  } else if (err && typeof err === 'object' && 'type' in err && (err as { type?: string }).type === 'entity.too.large') {
    status = 413;
    code = 'payload_too_large';
    message = 'Request body too large.';
  }

  if (status >= 500) {
    logger.error('Unhandled request error', { requestId: req.requestId, method: req.method, path: req.path, error: err instanceof Error ? { message: err.message, stack: err.stack } : String(err) });
  }
  if (res.headersSent) return;
  res.status(status).json({ error: { code, message, ...(details !== undefined ? { details } : {}), requestId: req.requestId } });
}
