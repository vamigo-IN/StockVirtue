import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { Job, Queue } from 'bullmq';
import { QUEUES } from '../queue/queue.module';
import { ReportCardSendService } from './report-card-send.service';

const JOB = 'report-card-weekly';
/** The scheduler's id in Redis. */
const SCHEDULER = 'report-card-weekend-0930-ist';

/** Worker side of the weekly report card: one send at a time. */
@Processor(QUEUES.reportCard)
export class ReportCardProcessor extends WorkerHost {
  private readonly logger = new Logger(ReportCardProcessor.name);

  constructor(private readonly sender: ReportCardSendService) {
    super();
  }

  async process(job: Job) {
    // A send cut off by a restart goes on after the last person it reached.
    const saved = job.progress as { after?: unknown } | null;
    const report = await this.sender.run({
      after: typeof saved?.after === 'string' ? saved.after : '',
      save: (after) => job.updateProgress({ after }),
    });
    this.logger.log(
      report.skipped
        ? `Weekly report card: ${report.skipped}`
        : `Weekly report card ${report.week}: ${report.people} people traded, ${report.cards} in the app, ${report.emails} emails, ${report.failed} failed`,
    );
    return report;
  }
}

/**
 * 9:30 IST on both weekend days: the send itself knows which of them is the
 * week's, and that it was done the day before.
 */
@Injectable()
export class ReportCardScheduler implements OnApplicationBootstrap {
  private readonly logger = new Logger(ReportCardScheduler.name);

  constructor(@InjectQueue(QUEUES.reportCard) private readonly queue: Queue) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.queue.upsertJobScheduler(
      SCHEDULER,
      { pattern: '30 9 * * 6,0', tz: 'Asia/Kolkata' },
      {
        name: JOB,
        opts: {
          attempts: 5,
          backoff: { type: 'exponential', delay: 60_000 },
          removeOnComplete: 10,
          removeOnFail: 20,
        },
      },
    );
    this.logger.log('Scheduled the weekly report card at 9:30 IST, weekends');
  }
}
