import { bootstrap, createWorker, onShutdown } from './runtime.js';
import { errorMessage } from './utils/errors.js';
import { logger } from './utils/logger.js';

/** Standalone background worker process (optional; see docs/DEPLOYMENT.md). */
async function main() {
  const config = await bootstrap();
  const worker = createWorker(config);
  worker.start();
  onShutdown(() => worker.stop());
}

main().catch((err) => {
  logger.error('Worker failed to start', { error: errorMessage(err) });
  process.exit(1);
});
