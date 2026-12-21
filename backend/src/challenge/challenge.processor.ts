import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { Job, Queue } from 'bullmq';
import { QUEUES } from '../queue/queue.module';
import {
  CHALLENGE_REMINDER_JOB,
  CHALLENGE_RESULTS_JOB,
  CHALLENGE_SCHEDULER,
} from './challenge-jobs';
import { ChallengePushService, type Progress } from './challenge-push.service';

/** Worker side of the daily challenge: its two pushes, one send at a time. */
@Processor(QUEUES.challenge)
export class ChallengeProcessor extends WorkerHost {
  private readonly logger = new Logger(ChallengeProcessor.name);

  constructor(private readonly push: ChallengePushService) {
    super();
  }

  async process(job: Job<{ day?: string }>) {
    // A send cut off by a restart goes on after the last person it reached.
    const saved = job.progress as { after?: unknown } | null;
    const progress: Progress = {
      after: typeof saved?.after === 'string' ? saved.after : '',
      save: (after) => job.updateProgress({ after }),
    };
    const report =
      job.name === CHALLENGE_REMINDER_JOB
        ? await this.push.remind(progress)
        : job.name === CHALLENGE_RESULTS_JOB && job.data.day
          ? await this.push.results(job.data.day, progress)
          : null;
    if (!report) {
      this.logger.warn(`Unknown challenge job "${job.name}" ignored`);
      return;
    }
    this.logger.log(
      `${job.name}: ${report.skipped ?? `${report.people} people, ${report.delivered} push(es) delivered`}`,
    );
    return report;
  }
}

/** The reminder at 8:45 IST; the job itself skips days without a question. */
@Injectable()
export class ChallengeScheduler implements OnApplicationBootstrap {
  private readonly logger = new Logger(ChallengeScheduler.name);

  constructor(@InjectQueue(QUEUES.challenge) private readonly queue: Queue) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.queue.upsertJobScheduler(
      CHALLENGE_SCHEDULER,
      { pattern: '45 8 * * *', tz: 'Asia/Kolkata' },
      {
        name: CHALLENGE_REMINDER_JOB,
        opts: {
          attempts: 3,
          backoff: { type: 'fixed', delay: 60_000 },
          removeOnComplete: 10,
          removeOnFail: 30,
        },
      },
    );
    this.logger.log('Scheduled the daily challenge reminder at 8:45 IST');
  }
}
