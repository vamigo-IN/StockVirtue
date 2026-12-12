import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { Job, Queue } from 'bullmq';
import { QUEUES } from '../queue/queue.module';
import { SearchConsoleService } from './search-console.service';

export const SEARCH_CONSOLE_SWEEP_JOB = 'search-console-sweep';
const SWEEP_EVERY_MS = 10 * 60_000;

/** Worker side of Search Console: asks Google about due stories. */
@Processor(QUEUES.searchConsole)
export class SearchConsoleProcessor extends WorkerHost {
  private readonly logger = new Logger(SearchConsoleProcessor.name);

  constructor(private readonly searchConsole: SearchConsoleService) {
    super();
  }

  async process(job: Job) {
    if (job.name !== SEARCH_CONSOLE_SWEEP_JOB) {
      this.logger.warn(`Unknown Search Console job "${job.name}" ignored`);
      return;
    }
    const r = await this.searchConsole.sweep();
    if (r.checked || r.failed) {
      this.logger.log(
        `Search Console: ${r.checked} checked (${r.indexed} on Google)${r.failed ? `, ${r.failed} failed` : ''}`,
      );
    }
    return r;
  }
}

/** The sweep every 10 minutes; it does nothing until switched on in the portal. */
@Injectable()
export class SearchConsoleScheduler implements OnApplicationBootstrap {
  private readonly logger = new Logger(SearchConsoleScheduler.name);

  constructor(
    @InjectQueue(QUEUES.searchConsole) private readonly queue: Queue,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.queue.upsertJobScheduler(
      'search-console-every-10-minutes',
      { every: SWEEP_EVERY_MS },
      {
        name: SEARCH_CONSOLE_SWEEP_JOB,
        opts: { removeOnComplete: 20, removeOnFail: 50 },
      },
    );
    this.logger.log('Scheduled the Search Console sweep every 10 minutes');
  }
}
