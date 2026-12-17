import { getConfig } from '../config/env.js';
import { errorMessage } from '../utils/errors.js';
import { logger } from '../utils/logger.js';
import { enqueueJob } from './queue.js';

interface Schedule {
  type: string;
  everyMs: number;
  enabled: () => boolean;
  priority?: number;
}

/**
 * Recurring work without cron: each tick enqueues one job per time bucket. The bucketed unique
 * key ("checkout.reconcile:<bucket>") guarantees a single run per interval even with several
 * web/worker processes ticking at once.
 */
export function schedules(): Schedule[] {
  const config = getConfig();
  return [
    { type: 'checkout.reconcile', everyMs: 15 * 60_000, enabled: () => true, priority: 60 },
    { type: 'fulfillment.reconcile', everyMs: 10 * 60_000, enabled: () => true, priority: 40 },
    {
      type: 'catalog.sync',
      everyMs: config.jobs.catalogSyncIntervalMinutes * 60_000,
      // Scheduled sync only runs against a real Printify account; mock data is static.
      enabled: () => config.jobs.catalogSyncEnabled && Boolean(config.printify.apiToken),
      priority: 80,
    },
    { type: 'maintenance.cleanup', everyMs: 24 * 60 * 60_000, enabled: () => true, priority: 200 },
  ];
}

export async function runScheduler(now = Date.now()): Promise<void> {
  for (const s of schedules()) {
    if (!s.enabled()) continue;
    const bucket = Math.floor(now / s.everyMs);
    try {
      await enqueueJob(s.type, { scheduled: true }, { uniqueKey: `${s.type}:sched:${bucket}`, priority: s.priority ?? 100, maxAttempts: 3 });
    } catch (err) {
      logger.error('Scheduler failed to enqueue job', { type: s.type, error: errorMessage(err) });
    }
  }
}
