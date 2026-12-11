import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { Job, Queue } from 'bullmq';
import { QUEUES } from '../queue/queue.module';
import { SocialAccountsService } from './social-accounts.service';
import { SocialPostsService } from './social-posts.service';

export const SOCIAL_SWEEP_JOB = 'social-sweep';
export const SOCIAL_TOKENS_JOB = 'social-tokens';
const SWEEP_EVERY_MS = 30_000;
const TOKENS_EVERY_MS = 6 * 3_600_000;

/** Worker side of social media posting (one job at a time). */
@Processor(QUEUES.social)
export class SocialProcessor extends WorkerHost {
  private readonly logger = new Logger(SocialProcessor.name);

  constructor(
    private readonly posts: SocialPostsService,
    private readonly accounts: SocialAccountsService,
  ) {
    super();
  }

  async process(job: Job) {
    if (job.name === SOCIAL_SWEEP_JOB) {
      const r = await this.posts.sweep();
      if (r.planned || r.posted || r.interrupted) {
        this.logger.log(
          `Social sweep: ${r.planned} planned, ${r.posted} posted${r.interrupted ? `, ${r.interrupted} interrupted` : ''}`,
        );
      }
      return r;
    }
    if (job.name === SOCIAL_TOKENS_JOB) {
      const r = await this.accounts.keepAlive();
      if (r.renewed || r.expired) {
        this.logger.log(
          `Social sign-ins: ${r.renewed} renewed, ${r.expired} need connecting again`,
        );
      }
      return r;
    }
    this.logger.warn(`Unknown social job "${job.name}" ignored`);
  }
}

/**
 * The posting sweep every 30 seconds (new stories, "Share now", retries),
 * and the sign-in renewal every six hours.
 */
@Injectable()
export class SocialScheduler implements OnApplicationBootstrap {
  private readonly logger = new Logger(SocialScheduler.name);

  constructor(@InjectQueue(QUEUES.social) private readonly queue: Queue) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.queue.upsertJobScheduler(
      'social-sweep-every-30-seconds',
      { every: SWEEP_EVERY_MS },
      {
        name: SOCIAL_SWEEP_JOB,
        opts: { removeOnComplete: 20, removeOnFail: 50 },
      },
    );
    await this.queue.upsertJobScheduler(
      'social-tokens-every-6-hours',
      { every: TOKENS_EVERY_MS },
      {
        name: SOCIAL_TOKENS_JOB,
        opts: { removeOnComplete: 20, removeOnFail: 50 },
      },
    );
    this.logger.log(
      'Scheduled social media posting every 30 seconds and sign-in renewal every 6 hours',
    );
  }
}
