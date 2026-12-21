import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AppConfig } from '../config/configuration';

/** Queue names. One per kind of background work, so each can scale and fail alone. */
export const QUEUES = {
  maintenance: 'newsroom-maintenance',
  /** Scheduled article publishing (delayed jobs plus a one-minute sweep). */
  publishing: 'newsroom-publishing',
  /** News-source polling (a one-minute sweep plus fetch-now and retries). */
  ingest: 'newsroom-ingest',
  /** AI assistant requests. */
  ai: 'newsroom-ai',
  /** Breaking-news and followed-stock pushes (a 30-second sweep). */
  push: 'newsroom-push',
  /**
   * Stories posted to the newsroom's social media accounts (a 30-second
   * sweep) and their sign-ins kept fresh. Worker only; see social/.
   */
  social: 'newsroom-social',
  /**
   * Whether Google has indexed the published stories (Search Console URL
   * Inspection), a 10-minute sweep. Worker only; see search-console/.
   */
  searchConsole: 'newsroom-search-console',
  /**
   * Emails with a one-time code (sign-up, sign-in, password reset, staff and
   * admin codes, privacy request codes). Worked by the API and the worker, so
   * codes still go out while the worker is down. See mail/mail-queue.ts.
   */
  mailPriority: 'mail-priority',
  /** Every other email, rate-limited, worked by the worker only. */
  mailBulk: 'mail-bulk',
  /** The daily trade summary run (16:00 IST on trading days). */
  tradeSummary: 'trade-summary',
  /**
   * "Finish signing up" reminders from the admin console's Users page: one
   * job per send, which the worker turns into one email per person on the
   * bulk mail lane. See admin/signup-reminders.ts.
   */
  signupReminders: 'signup-reminders',
  /**
   * The server's own fills: the intraday square-off and the expiry
   * settlement runs, one at a time. Worked by the API only (they need the
   * order engine and live prices); see orders/fills.processor.ts.
   */
  fills: 'order-fills',
  /**
   * The daily challenge's pushes: the 8:45 reminder and the day's results
   * (queued by the API once a day is settled). Worker only; see challenge/.
   */
  challenge: 'daily-challenge',
  /** The weekly report card, at the weekend. Worker only; see report-card/. */
  reportCard: 'report-card',
} as const;

/**
 * BullMQ on the existing Redis. Import this module, then
 * `BullModule.registerQueue({ name: QUEUES.x })` where a queue is used.
 * Queue keys live under QUEUE_PREFIX so they never collide with the API's
 * own Redis keys.
 */
@Module({
  imports: [
    BullModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<AppConfig, true>) => {
        const redis = config.get('redis', { infer: true });
        return {
          prefix: config.get('queue', { infer: true }).prefix,
          connection: {
            host: redis.host,
            port: redis.port,
            password: redis.password || undefined,
          },
        };
      },
    }),
  ],
  exports: [BullModule],
})
export class QueueModule {}
