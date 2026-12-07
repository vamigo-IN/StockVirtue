import { Logger } from '@nestjs/common';

/** One message is reported at most this often; repeats are counted. */
const REPORT_EVERY_MS = 60_000;

/**
 * Keeps one missed `.catch()` from ending the whole process.
 *
 * Node's default for a promise rejection nobody handles is to exit. For the
 * API that meant every user's live connection dropped at once — and came back
 * at once — at the busiest minute of the day, which is how a database timeout
 * at peak hours became a pm2 restart loop. Here the rejection is logged with
 * its stack (each distinct message at most once a minute, with a count, so a
 * storm can't flood the log) and the process carries on.
 *
 * Synchronous uncaught exceptions keep Node's default: the process exits and
 * pm2 restarts it, since its state can no longer be trusted.
 */
export function logUnhandledRejections(processName: string): void {
  const logger = new Logger(processName);
  const seen = new Map<string, { count: number; at: number }>();
  process.on('unhandledRejection', (reason: unknown) => {
    const err = reason instanceof Error ? reason : new Error(String(reason));
    const key = err.message.slice(0, 200);
    const now = Date.now();
    const entry = seen.get(key) ?? { count: 0, at: 0 };
    entry.count += 1;
    if (now - entry.at < REPORT_EVERY_MS) {
      seen.set(key, entry);
      return;
    }
    logger.error(
      `Unhandled promise rejection (${entry.count} time(s) since the last ` +
        `report): ${err.message}`,
      err.stack,
    );
    if (seen.size > 500) seen.clear();
    seen.set(key, { count: 0, at: now });
  });
}
