import { ConfigError, getConfig, type AppConfig } from './config/env.js';
import { createMigrator } from './database/migrator.js';
import { closeSequelize, getSequelize } from './database/sequelize.js';
import { buildJobHandlers } from './jobs/handlers.js';
import { runScheduler } from './jobs/scheduler.js';
import { JobWorker } from './jobs/worker.js';
import { errorMessage } from './utils/errors.js';
import { logger } from './utils/logger.js';

/** Shared startup for the web and worker processes. */
export async function bootstrap(): Promise<AppConfig> {
  let config: AppConfig;
  try {
    config = getConfig();
  } catch (err) {
    if (err instanceof ConfigError) {
      // Problems list names variables only, never values.
      console.error(err.message);
      process.exit(1);
    }
    throw err;
  }
  for (const w of config.warnings) logger.warn(w);

  await getSequelize().authenticate();
  const pending = await createMigrator(getSequelize()).pending();
  if (pending.length) {
    const names = pending.map((m) => m.name).join(', ');
    if (config.isProduction) {
      // Production migrations run in the Heroku release phase; refuse to serve an outdated schema.
      throw new Error(`Database has pending migrations (${names}). Run "npm run db:migrate:prod" (Heroku release phase).`);
    }
    logger.warn(`Pending database migrations: ${names}. Run "npm run db:migrate".`);
  }
  return config;
}

export function createWorker(config: AppConfig): JobWorker {
  return new JobWorker(buildJobHandlers(), config.jobs.pollIntervalMs, () => runScheduler());
}

export function onShutdown(fn: () => Promise<void>): void {
  let stopping = false;
  const handler = (signal: string) => {
    if (stopping) return;
    stopping = true;
    logger.info(`Received ${signal}; shutting down gracefully`);
    const force = setTimeout(() => process.exit(1), 28_000); // Heroku sends SIGKILL after 30s
    force.unref();
    fn()
      .then(() => closeSequelize())
      .then(() => process.exit(0))
      .catch((err) => {
        logger.error('Error during shutdown', { error: errorMessage(err) });
        process.exit(1);
      });
  };
  process.on('SIGTERM', () => handler('SIGTERM'));
  process.on('SIGINT', () => handler('SIGINT'));
}
