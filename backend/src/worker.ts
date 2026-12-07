import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { logUnhandledRejections } from './common/process-guards';
import { logLevels } from './common/log-levels';
import { WorkerModule } from './worker/worker.module';

// Same timezone rule as the API (see main.ts): logs read in IST.
process.env.TZ = process.env.TZ || 'Asia/Kolkata';
// A background job's missed .catch() is logged, never a crash (see main.ts).
logUnhandledRejections('Worker');
// The worker's own database pool: background jobs need few connections, and
// every connection it holds is one the API can't use. WORKER_DATABASE_POOL_MAX
// overrides the default; DATABASE_POOL_MAX (shared .env) sizes the API's pool.
process.env.DATABASE_POOL_MAX = process.env.WORKER_DATABASE_POOL_MAX || '6';

/**
 * Newsroom background worker: `node dist/worker.js`, run as its own pm2 app
 * next to the API. No HTTP server — it only consumes BullMQ queues.
 */
async function bootstrap() {
  const app = await NestFactory.createApplicationContext(WorkerModule, {
    logger: logLevels(),
  });
  app.enableShutdownHooks();
  new Logger('Worker').log('StockVirtue newsroom worker started');
}
void bootstrap();
