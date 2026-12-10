import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';
import { AppConfig } from '../config/configuration';
import { reportRedisErrors } from '../redis/redis-errors';
import { PublishedTick } from './tick.types';

const CHANNEL_PREFIX = 'tick';
const PATTERN = `${CHANNEL_PREFIX}:*`;
/** Repeated failures (publish, or a handler throwing) log at most this often. */
const ERROR_LOG_EVERY_MS = 60_000;

@Injectable()
export class TickBusService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(TickBusService.name);
  private publisher!: Redis;
  private subscriber!: Redis;
  private readonly handlers = new Set<(tick: PublishedTick) => void>();
  /** Failures since the last log line, by kind. */
  private readonly errors = new Map<string, { count: number; at: number }>();

  constructor(private readonly config: ConfigService<AppConfig, true>) {}

  async onModuleInit() {
    const cfg = this.config.get('redis', { infer: true });
    const opts = {
      host: cfg.host,
      port: cfg.port,
      password: cfg.password || undefined,
    };
    this.publisher = new Redis(opts);
    this.subscriber = new Redis(opts);
    reportRedisErrors(this.publisher, this.logger, 'publisher');
    reportRedisErrors(this.subscriber, this.logger, 'subscriber');
    this.subscriber.on('pmessage', (_pattern, _channel, message) => {
      let tick: PublishedTick;
      try {
        tick = JSON.parse(message) as PublishedTick;
      } catch (err) {
        this.logger.warn(`Bad tick payload: ${(err as Error).message}`);
        return;
      }
      // Each handler on its own: one that throws must not starve the rest
      // (the order watcher, price alerts and the app's live prices all
      // listen here).
      for (const h of this.handlers) {
        try {
          h(tick);
        } catch (err) {
          this.noteError('A tick handler threw', err);
        }
      }
    });
    await this.subscriber.psubscribe(PATTERN);
    this.logger.log(`Subscribed to Redis pattern "${PATTERN}"`);
  }

  async onModuleDestroy() {
    await Promise.allSettled([this.publisher?.quit(), this.subscriber?.quit()]);
  }

  /**
   * Never rejects: it runs fire-and-forget for every tick, and a rejection
   * nobody handles ends the API process. A tick lost while Redis is away is
   * replaced by the next one.
   */
  async publish(tick: PublishedTick): Promise<void> {
    const channel = this.channelFor(tick.exchange, tick.token);
    try {
      await this.publisher.publish(channel, JSON.stringify(tick));
    } catch (err) {
      this.noteError("Couldn't publish ticks to Redis", err);
    }
  }

  private noteError(kind: string, err: unknown): void {
    const now = Date.now();
    const seen = this.errors.get(kind) ?? { count: 0, at: 0 };
    seen.count += 1;
    this.errors.set(kind, seen);
    if (now - seen.at < ERROR_LOG_EVERY_MS) return;
    this.logger.warn(
      `${kind} (${seen.count} time(s) since the last report): ` +
        (err as Error).message,
    );
    this.errors.set(kind, { count: 0, at: now });
  }

  onTick(handler: (tick: PublishedTick) => void): () => void {
    this.handlers.add(handler);
    return () => this.handlers.delete(handler);
  }

  private channelFor(exchange: string, token: string): string {
    return `${CHANNEL_PREFIX}:${exchange}:${token}`;
  }
}
