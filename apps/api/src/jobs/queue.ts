import { QueryTypes, type Transaction } from 'sequelize';
import { getSequelize } from '../database/sequelize.js';
import { BackgroundJob } from '../database/models/index.js';

/**
 * Durable PostgreSQL-backed job queue.
 *
 * - Jobs survive restarts and deploys (they are rows, not memory).
 * - Claiming uses `FOR UPDATE SKIP LOCKED`, so several workers/dynos can run safely.
 * - Each claimed job holds a lease. If a worker dies mid-job the lease expires and the job
 *   is retried; handlers are therefore written to be idempotent / reconcile-first.
 * - `uniqueKey` de-duplicates enqueues (e.g. one fulfillment job per order, ever).
 */

export interface EnqueueOptions {
  runAt?: Date;
  delayMs?: number;
  priority?: number;
  uniqueKey?: string;
  maxAttempts?: number;
  transaction?: Transaction;
}

export const DEFAULT_LEASE_MS = 5 * 60 * 1000;

export async function enqueueJob(
  type: string,
  payload: Record<string, unknown>,
  opts: EnqueueOptions = {},
): Promise<{ id: string; created: boolean }> {
  const sequelize = getSequelize();
  const runAt = opts.runAt ?? new Date(Date.now() + (opts.delayMs ?? 0));
  const rows = await sequelize.query<{ id: string }>(
    `INSERT INTO background_jobs (id, type, payload, priority, run_at, max_attempts, unique_key, status, created_at, updated_at)
     VALUES (gen_random_uuid(), :type, CAST(:payload AS jsonb), :priority, :runAt, :maxAttempts, :uniqueKey, 'pending', now(), now())
     ON CONFLICT (unique_key) DO NOTHING
     RETURNING id`,
    {
      type: QueryTypes.SELECT,
      replacements: {
        type,
        payload: JSON.stringify(payload),
        priority: opts.priority ?? 100,
        runAt,
        maxAttempts: opts.maxAttempts ?? 8,
        uniqueKey: opts.uniqueKey ?? null,
      },
      transaction: opts.transaction,
    },
  );
  if (rows[0]) return { id: rows[0].id, created: true };
  const existing = await BackgroundJob.findOne({ where: { uniqueKey: opts.uniqueKey! }, transaction: opts.transaction });
  return { id: existing!.id, created: false };
}

export interface ClaimedJob {
  id: string;
  type: string;
  payload: Record<string, unknown>;
  attempts: number;
  max_attempts: number;
}

export async function claimNextJob(workerId: string, leaseMs = DEFAULT_LEASE_MS, types?: string[]): Promise<ClaimedJob | null> {
  const sequelize = getSequelize();
  const typeFilter = types?.length ? 'AND type IN (:types)' : '';
  const rows = await sequelize.query<ClaimedJob>(
    `UPDATE background_jobs
        SET status = 'running', locked_by = :workerId, locked_at = now(),
            lock_expires_at = now() + (:leaseMs * interval '1 millisecond'),
            attempts = attempts + 1, updated_at = now()
      WHERE id = (
        SELECT id FROM background_jobs
         WHERE status = 'pending' AND run_at <= now() ${typeFilter}
         ORDER BY priority ASC, run_at ASC
         FOR UPDATE SKIP LOCKED
         LIMIT 1
      )
      RETURNING id, type, payload, attempts, max_attempts`,
    { type: QueryTypes.SELECT, replacements: { workerId, leaseMs, types: types ?? [] } },
  );
  return rows[0] ?? null;
}

export async function extendLease(jobId: string, workerId: string, leaseMs = DEFAULT_LEASE_MS): Promise<void> {
  await getSequelize().query(
    `UPDATE background_jobs SET lock_expires_at = now() + (:leaseMs * interval '1 millisecond'), updated_at = now()
      WHERE id = :jobId AND locked_by = :workerId AND status = 'running'`,
    { replacements: { jobId, workerId, leaseMs } },
  );
}

export async function completeJob(jobId: string, workerId: string): Promise<void> {
  await getSequelize().query(
    `UPDATE background_jobs SET status = 'completed', completed_at = now(), locked_by = NULL,
            lock_expires_at = NULL, last_error = NULL, updated_at = now()
      WHERE id = :jobId AND locked_by = :workerId`,
    { replacements: { jobId, workerId } },
  );
}

/** Exponential backoff with jitter: 15s, 30s, 1m, 2m, 4m ... capped at 1h. */
export function backoffMs(attempt: number): number {
  const base = Math.min(60 * 60 * 1000, 15_000 * 2 ** Math.max(0, attempt - 1));
  return Math.round(base * (0.8 + Math.random() * 0.4));
}

export async function failJob(
  jobId: string,
  workerId: string,
  error: string,
  opts: { retryable: boolean; attempts: number; maxAttempts: number; retryInMs?: number },
): Promise<'retry' | 'dead'> {
  const dead = !opts.retryable || opts.attempts >= opts.maxAttempts;
  const runAt = new Date(Date.now() + (opts.retryInMs ?? backoffMs(opts.attempts)));
  await getSequelize().query(
    `UPDATE background_jobs
        SET status = :status, run_at = :runAt, last_error = :error, locked_by = NULL,
            lock_expires_at = NULL, updated_at = now()
      WHERE id = :jobId AND locked_by = :workerId`,
    { replacements: { jobId, workerId, status: dead ? 'dead' : 'pending', runAt, error: error.slice(0, 4000) } },
  );
  return dead ? 'dead' : 'retry';
}

/** Re-queue jobs whose worker vanished (crash, deploy, dyno restart). */
export async function recoverExpiredLeases(): Promise<number> {
  const [, meta] = await getSequelize().query(
    `UPDATE background_jobs
        SET status = CASE WHEN attempts >= max_attempts THEN 'dead' ELSE 'pending' END,
            last_error = 'Lease expired before completion (worker stopped). Recovered for retry.',
            locked_by = NULL, lock_expires_at = NULL, run_at = now(), updated_at = now()
      WHERE status = 'running' AND lock_expires_at < now()`,
  );
  return (meta as { rowCount?: number } | undefined)?.rowCount ?? 0;
}

/** Admin action: put a dead/failed job back in the queue. Safe because handlers reconcile first. */
export async function retryJob(jobId: string): Promise<boolean> {
  const [, meta] = await getSequelize().query(
    `UPDATE background_jobs SET status = 'pending', run_at = now(), max_attempts = GREATEST(max_attempts, attempts + 3), updated_at = now()
      WHERE id = :jobId AND status IN ('dead', 'cancelled')`,
    { replacements: { jobId } },
  );
  return ((meta as { rowCount?: number } | undefined)?.rowCount ?? 0) > 0;
}
