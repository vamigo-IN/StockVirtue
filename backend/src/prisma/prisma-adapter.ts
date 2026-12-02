import { availableParallelism } from 'node:os';
import { PrismaPg } from '@prisma/adapter-pg';

/**
 * Prisma 7 reaches PostgreSQL through the `pg` driver (a driver adapter)
 * instead of its own engine. The API, the worker (PrismaService) and the CLI
 * scripts all build their adapter here.
 *
 * pg's pool defaults differ from Prisma 6's engine, so these keep Prisma 6's
 * behaviour:
 * - pool size: Prisma 6 used CPUs × 2 + 1 connections (pg: 10);
 * - waiting for a connection: Prisma 6 gave up after 10 s (pg: waits forever);
 * - idle connections: Prisma 6 kept them 5 minutes (pg: 10 s).
 */
export function createPrismaAdapter(
  url: string | undefined = process.env.DATABASE_URL,
): PrismaPg {
  if (!url) {
    throw new Error('DATABASE_URL is not set');
  }
  return new PrismaPg({
    connectionString: url,
    max: availableParallelism() * 2 + 1,
    connectionTimeoutMillis: 10_000,
    idleTimeoutMillis: 300_000,
  });
}
