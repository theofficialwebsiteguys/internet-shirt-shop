import { createApp } from './app.js';
import { bootstrap, createWorker, onShutdown } from './runtime.js';
import { errorMessage } from './utils/errors.js';
import { logger } from './utils/logger.js';

/**
 * Web process. By default it also runs the background job worker in-process, which keeps a
 * small deployment to a single Heroku dyno. Set JOB_PROCESSING_ENABLED=false here and run
 * `node dist/worker.js` on a worker dyno to separate them (docs/DEPLOYMENT.md).
 */
async function main() {
  const config = await bootstrap();
  const worker = config.jobs.processingEnabled ? createWorker(config) : null;
  const app = createApp({ worker });
  const server = app.listen(config.port, () => {
    logger.info(`API listening on port ${config.port}`, {
      env: config.env,
      payments: config.payments.mode,
      fulfillment: config.fulfillment.mode,
      jobs: Boolean(worker),
    });
  });
  server.keepAliveTimeout = 65_000;
  worker?.start();

  onShutdown(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await worker?.stop();
  });
}

main().catch((err) => {
  logger.error('API failed to start', { error: errorMessage(err) });
  process.exit(1);
});
