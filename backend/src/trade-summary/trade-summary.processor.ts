import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Job, Queue } from 'bullmq';
import { AppConfig } from '../config/configuration';
import { QUEUES } from '../queue/queue.module';
import {
  TRADE_SUMMARY_DAILY_JOB,
  TRADE_SUMMARY_RUN_JOB,
  TradeSummaryService,
} from './trade-summary.service';

/** The scheduler's id in Redis (one per queue). */
export const TRADE_SUMMARY_SCHEDULER = 'trade-summary-1600-ist';

/** Worker side of the daily trade summary. One run at a time. */
@Processor(QUEUES.tradeSummary)
export class TradeSummaryProcessor extends WorkerHost {
  private readonly logger = new Logger(TradeSummaryProcessor.name);

  constructor(private readonly summaries: TradeSummaryService) {
    super();
  }

  async process(job: Job<{ date?: string }>) {
    if (job.name === TRADE_SUMMARY_DAILY_JOB) {
      return this.summaries.runDue(new Date());
    }
    if (job.name === TRADE_SUMMARY_RUN_JOB && job.data.date) {
      return this.summaries.runDeferred(job.data.date, new Date());
    }
    this.logger.warn(`Unknown trade summary job "${job.name}" ignored`);
  }
}

/**
 * 16:00 IST every day: equity closes at 15:30 and F&O at 15:45, so the day's
 * trades are in. The run itself skips days without a session.
 */
@Injectable()
export class TradeSummaryScheduler implements OnApplicationBootstrap {
  private readonly logger = new Logger(TradeSummaryScheduler.name);

  constructor(
    @InjectQueue(QUEUES.tradeSummary) private readonly queue: Queue,
    private readonly config: ConfigService<AppConfig, true>,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    if (!this.config.get('mail', { infer: true }).tradeSummaryEnabled) {
      await this.queue
        .removeJobScheduler(TRADE_SUMMARY_SCHEDULER)
        .catch(() => false);
      this.logger.log(
        'Daily trade summary is off (TRADE_SUMMARY_ENABLED=false)',
      );
      return;
    }
    await this.queue.upsertJobScheduler(
      TRADE_SUMMARY_SCHEDULER,
      { pattern: '0 16 * * *', tz: 'Asia/Kolkata' },
      {
        name: TRADE_SUMMARY_DAILY_JOB,
        opts: {
          attempts: 3,
          backoff: { type: 'exponential', delay: 60_000 },
          removeOnComplete: 30,
          removeOnFail: 60,
        },
      },
    );
    this.logger.log('Scheduled the daily trade summary at 16:00 IST');
  }
}
