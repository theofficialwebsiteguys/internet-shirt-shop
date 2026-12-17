import { hostname } from 'node:os';
import { randomUUID } from 'node:crypto';
import { logger } from '../utils/logger.js';
import { errorMessage } from '../utils/errors.js';
import { claimNextJob, completeJob, DEFAULT_LEASE_MS, extendLease, failJob, recoverExpiredLeases, type ClaimedJob } from './queue.js';

export interface JobContext {
  jobId: string;
  attempt: number;
  maxAttempts: number;
  /** Extend the lease for long-running work (e.g. paginated catalog sync). */
  heartbeat: () => Promise<void>;
}

export type JobHandler = (payload: Record<string, unknown>, ctx: JobContext) => Promise<void>;

/** Throw from a handler to control retry behaviour explicitly. */
export class JobError extends Error {
  constructor(message: string, public readonly retryable = true, public readonly retryInMs?: number) {
    super(message);
    this.name = 'JobError';
  }
}

export class JobWorker {
  readonly workerId = `${hostname()}:${process.pid}:${randomUUID().slice(0, 8)}`;
  private running = false;
  private timer: NodeJS.Timeout | null = null;
  private inFlight: Promise<void> | null = null;
  private lastRecovery = 0;

  constructor(
    private readonly handlers: Map<string, JobHandler>,
    private readonly pollIntervalMs: number,
    private readonly onTick?: () => Promise<void>,
  ) {}

  start(): void {
    if (this.running) return;
    this.running = true;
    logger.info('Job worker started', { workerId: this.workerId });
    this.schedule(0);
  }

  async stop(timeoutMs = 25_000): Promise<void> {
    this.running = false;
    if (this.timer) clearTimeout(this.timer);
    if (this.inFlight) {
      await Promise.race([this.inFlight, new Promise((r) => setTimeout(r, timeoutMs))]);
    }
    logger.info('Job worker stopped', { workerId: this.workerId });
  }

  private schedule(delay: number) {
    if (!this.running) return;
    this.timer = setTimeout(() => {
      this.inFlight = this.tick().finally(() => {
        this.inFlight = null;
      });
    }, delay);
  }

  private async tick(): Promise<void> {
    let processed = false;
    try {
      if (Date.now() - this.lastRecovery > 60_000) {
        this.lastRecovery = Date.now();
        const recovered = await recoverExpiredLeases();
        if (recovered) logger.warn('Recovered jobs with expired leases', { recovered });
        if (this.onTick) await this.onTick();
      }
      // Drain up to 10 jobs per tick, then yield.
      for (let i = 0; i < 10 && this.running; i++) {
        const job = await claimNextJob(this.workerId);
        if (!job) break;
        processed = true;
        await this.runJob(job);
      }
    } catch (err) {
      logger.error('Job worker tick failed', { error: errorMessage(err) });
    } finally {
      this.schedule(processed ? 0 : this.pollIntervalMs);
    }
  }

  /** Runs exactly one claimed job. Exposed for tests and for synchronous draining. */
  async runJob(job: ClaimedJob): Promise<'completed' | 'retry' | 'dead'> {
    const handler = this.handlers.get(job.type);
    if (!handler) {
      await failJob(job.id, this.workerId, `No handler registered for job type "${job.type}"`, {
        retryable: false, attempts: job.attempts, maxAttempts: job.max_attempts,
      });
      return 'dead';
    }
    const ctx: JobContext = {
      jobId: job.id,
      attempt: job.attempts,
      maxAttempts: job.max_attempts,
      heartbeat: () => extendLease(job.id, this.workerId, DEFAULT_LEASE_MS),
    };
    try {
      await handler(job.payload, ctx);
      await completeJob(job.id, this.workerId);
      return 'completed';
    } catch (err) {
      const retryable = err instanceof JobError ? err.retryable : true;
      const retryInMs = err instanceof JobError ? err.retryInMs : undefined;
      const outcome = await failJob(job.id, this.workerId, errorMessage(err), {
        retryable, attempts: job.attempts, maxAttempts: job.max_attempts, retryInMs,
      });
      (outcome === 'dead' ? logger.error : logger.warn)('Job failed', {
        jobId: job.id, type: job.type, attempt: job.attempts, outcome, error: errorMessage(err),
      });
      return outcome;
    }
  }

  /** Process every due job now (used by tests and the mock simulation tools). */
  async drain(maxJobs = 100): Promise<number> {
    let count = 0;
    for (; count < maxJobs; count++) {
      const job = await claimNextJob(this.workerId);
      if (!job) break;
      await this.runJob(job);
    }
    return count;
  }
}
