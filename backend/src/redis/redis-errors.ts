import type { Logger } from '@nestjs/common';
import type Redis from 'ioredis';

/**
 * Reports a Redis connection's trouble as one warning per outage, and its
 * recovery as one line. Without an 'error' listener ioredis prints
 * "[ioredis] Unhandled error event" with a stack trace on every failed
 * reconnect attempt while Redis is away (it keeps reconnecting by itself).
 */
export function reportRedisErrors(
  client: Redis,
  logger: Logger,
  name: string,
): void {
  let down = false;
  client.on('error', (err: Error) => {
    if (down) return;
    down = true;
    logger.warn(`Redis ${name}: ${err.message} (reconnecting)`);
  });
  client.on('ready', () => {
    if (!down) return;
    down = false;
    logger.log(`Redis ${name}: reconnected`);
  });
}
