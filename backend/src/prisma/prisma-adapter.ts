import { availableParallelism } from 'node:os';
import { PrismaPg } from '@prisma/adapter-pg';

/**
 * Prisma 7 reaches PostgreSQL through the `pg` driver (a driver adapter)
 * instead of its own engine. The API, the worker (PrismaService) and the CLI
 * scripts all build their adapter here.
 *
 * Pool size: DATABASE_POOL_MAX, else at least 10 (and never below Prisma 6's
 * CPUs × 2 + 1). Prisma 6's rule alone gave a 2-core server 5 connections,
 * which a burst of order fills used up at peak hours, leaving every other
 * query to time out. The worker sizes its own, smaller pool (worker.ts).
 * Mind Postgres' max_connections (100 by default) across all processes.
 *
 * Waiting for a connection gives up after 10 s (pg would wait forever), and
 * idle connections are kept 5 minutes (pg: 10 s), as Prisma 6 did.
 *
 * Every connection also carries the server-side limits below, so one stuck
 * query or transaction can't hold a connection, or a lock, indefinitely.
 */
export function createPrismaAdapter(
  url: string | undefined = process.env.DATABASE_URL,
): PrismaPg {
  if (!url) {
    throw new Error('DATABASE_URL is not set');
  }
  return new PrismaPg({
    connectionString: url,
    max: poolMax(),
    connectionTimeoutMillis: 10_000,
    idleTimeoutMillis: 300_000,
    // A single statement running longer than this is cancelled (0 = never).
    statement_timeout: envMs('DATABASE_STATEMENT_TIMEOUT_MS', 120_000),
    // Waiting this long for a row lock fails fast instead of piling up.
    lock_timeout: envMs('DATABASE_LOCK_TIMEOUT_MS', 10_000),
    // A transaction left open and idle this long is ended by the server,
    // releasing its locks and its connection.
    idle_in_transaction_session_timeout: envMs(
      'DATABASE_IDLE_TRANSACTION_TIMEOUT_MS',
      60_000,
    ),
  });
}

/** The connection-pool size for this process (see createPrismaAdapter). */
export function poolMax(env: NodeJS.ProcessEnv = process.env): number {
  const set = parseInt(env.DATABASE_POOL_MAX ?? '', 10);
  if (Number.isFinite(set) && set > 0) return set;
  return Math.max(10, availableParallelism() * 2 + 1);
}

/** A millisecond setting from the environment; 0 turns the limit off. */
function envMs(name: string, fallback: number): number {
  const set = parseInt(process.env[name] ?? '', 10);
  return Number.isFinite(set) && set >= 0 ? set : fallback;
}
