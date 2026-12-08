import {
  InjectQueue,
  OnWorkerEvent,
  Processor,
  WorkerHost,
} from '@nestjs/bullmq';
import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';
import { Job, Queue, UnrecoverableError } from 'bullmq';
import { istDate, MarketCalendar } from '../common/market-calendar';
import { HolidaysService } from '../market/holidays.service';
import { QUEUES } from '../queue/queue.module';
import { AutoSquareService } from './auto-square.service';
import { ExpirySettlementService } from './expiry-settlement.service';
import {
  catchUpDue,
  FILL_RUN_KINDS,
  FillRun,
  FillRunKind,
  fillRunJobId,
  fillRunLabel,
  fillRunOptions,
  isFillRun,
  isPlanned,
  istWhen,
  previousRunAt,
  RUN_SEGMENTS,
  runDayEnd,
  RunSegment,
  upcomingRunTimes,
} from './fills-plan';
import { errorLine } from './limit-watcher.service';

/** The scheduler re-reads the calendar and tops the queue up this often. */
export const PLAN_EVERY_MS = 15 * 60_000;
/** A planning round that failed (Redis unreachable, say) is tried again this soon. */
export const PLAN_RETRY_MS = 60_000;
/** Runs are queued this far ahead. */
export const PLAN_AHEAD_MS = 26 * 60 * 60_000;

/**
 * Works the fills queue (the timed square-off and expiry settlement runs)
 * in the API process, one run at a time.
 *
 * The worker starts once the application has booted (autorun off), so a run
 * that fell due while the API was down never starts before the scrip master
 * and the market calendar are loaded. A run cut short by a restart is taken
 * up again by the next process once its lock lapses (BullMQ's stalled-job
 * check, within about two minutes), up to maxStalledCount times. Both runs
 * are safe to repeat: each finds only what is still open.
 */
@Processor(QUEUES.fills, {
  autorun: false,
  concurrency: 1,
  lockDuration: 60_000,
  maxStalledCount: 5,
})
export class FillsProcessor
  extends WorkerHost
  implements OnApplicationBootstrap
{
  private readonly logger = new Logger(FillsProcessor.name);
  private lastErrorLog = 0;

  constructor(
    private readonly autoSquare: AutoSquareService,
    private readonly expiry: ExpirySettlementService,
    private readonly holidays: HolidaysService,
  ) {
    super();
  }

  onApplicationBootstrap(): void {
    this.worker
      .run()
      .catch((err: unknown) =>
        this.logger.error(`The fills queue stopped: ${errorLine(err)}`),
      );
  }

  /**
   * One run. Throws when it left something open, so BullMQ runs it again
   * after the backoff (fills-plan.ts: square-off every 2 min up to 6 runs,
   * settlement every 5 min up to 3).
   */
  async process(job: Job<FillRun>): Promise<unknown> {
    const run = job.data;
    if (!isFillRun(run)) {
      throw new UnrecoverableError(
        `Not a fills run: ${JSON.stringify(run) ?? 'no data'}`,
      );
    }
    if (!isPlanned(this.holidays.calendar(), run)) {
      this.logger.log(
        `${fillRunLabel(run)} for ${istWhen(run.at)} is no longer on the market calendar; skipped`,
      );
      return { skipped: 'not on the calendar' };
    }
    // A run acts as of its own time, however late it starts (a retry, or a
    // run made up after a restart): the square-off cancels only intraday
    // orders placed during its trading day, and the settlement closes only
    // contracts that had expired by its day.
    if (run.kind === 'auto-square') {
      const result = await this.autoSquare.run(
        run.segment,
        runDayEnd(this.holidays.calendar(), run),
      );
      if (result.failed > 0) {
        throw new Error(`${result.failed} position(s) still open`);
      }
      return result;
    }
    const result = await this.expiry.run(run.segment, istDate(run.at));
    if (result.skipped === 'not-ready') {
      throw new Error('the scrip master is not loaded yet');
    }
    if (result.skipped === 'busy') {
      throw new Error('another settlement run was in progress');
    }
    if (result.failed > 0) {
      throw new Error(`${result.failed} contract(s) not settled`);
    }
    return result;
  }

  /** Every failed run, retried or not; the last one is an error line. */
  @OnWorkerEvent('failed')
  onFailed(job: Job<FillRun> | undefined, err: Error): void {
    if (!job) return;
    const what = isFillRun(job.data)
      ? `${fillRunLabel(job.data)} for ${istWhen(job.data.at)}`
      : `Fills job ${job.id ?? '?'}`;
    const runs = job.opts.attempts ?? 1;
    const final =
      err instanceof UnrecoverableError ||
      err?.name === 'UnrecoverableError' ||
      typeof job.finishedOn === 'number' ||
      job.attemptsMade >= runs;
    if (final) {
      this.logger.error(
        `${what} gave up after ${job.attemptsMade} run(s): ${errorLine(err)}`,
      );
      return;
    }
    const waitMs = job.delay || retryDelayOf(job);
    const wait =
      waitMs < 60_000
        ? `${Math.round(waitMs / 1000)} s`
        : `${Math.round(waitMs / 60_000)} min`;
    this.logger.warn(
      `${what}: ${errorLine(err)}; trying again in ${wait} ` +
        `(run ${job.attemptsMade + 1} of ${runs})`,
    );
  }

  /** At most one line a minute: a down Redis errors on every reconnect. */
  @OnWorkerEvent('error')
  onError(err: Error): void {
    const now = Date.now();
    if (now - this.lastErrorLog < 60_000) return;
    this.lastErrorLog = now;
    this.logger.warn(`fills queue: ${errorLine(err)}`);
  }
}

function retryDelayOf(job: Job): number {
  const backoff = job.opts.backoff;
  if (typeof backoff === 'number') return backoff;
  return backoff?.delay ?? 0;
}

/**
 * Puts the timed runs on the fills queue: at startup and every
 * PLAN_EVERY_MS, every run due within PLAN_AHEAD_MS (a run already queued
 * keeps its job: same id), so a special session the owner enters on the day
 * still gets its square-off. Also makes up the latest run of each kind when
 * it has no record at all and the market hasn't opened since (catchUpDue):
 * the API was down when it fell due.
 */
@Injectable()
export class FillsScheduler implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(FillsScheduler.name);
  private timer: NodeJS.Timeout | null = null;
  private retry: NodeJS.Timeout | null = null;
  private planning = false;
  /** The next run last logged, per kind and book, so each is logged once. */
  private readonly announced = new Map<string, number>();

  constructor(
    @InjectQueue(QUEUES.fills) private readonly queue: Queue<FillRun>,
    private readonly holidays: HolidaysService,
  ) {}

  onApplicationBootstrap(): void {
    void this.plan();
    this.timer = setInterval(() => void this.plan(), PLAN_EVERY_MS);
    this.timer.unref?.();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
    if (this.retry) clearTimeout(this.retry);
    this.timer = null;
    this.retry = null;
  }

  /** One planning round. Never rejects; a failed round is tried again soon. */
  async plan(now = Date.now()): Promise<void> {
    if (this.planning) return;
    this.planning = true;
    try {
      const cal = this.holidays.calendar();
      for (const kind of FILL_RUN_KINDS) {
        for (const segment of RUN_SEGMENTS) {
          await this.catchUp(cal, kind, segment, now);
          const upcoming = upcomingRunTimes(
            cal,
            kind,
            segment,
            now,
            PLAN_AHEAD_MS,
          );
          for (const at of upcoming) {
            const run: FillRun = { kind, segment, at };
            await this.queue.add(kind, run, fillRunOptions(run, now));
          }
          this.announce(kind, segment, upcoming[0], now);
        }
      }
    } catch (err) {
      this.logger.warn(
        `Couldn't plan the fills queue: ${errorLine(err)}; trying again in ${PLAN_RETRY_MS / 1000} s`,
      );
      if (!this.retry) {
        this.retry = setTimeout(() => {
          this.retry = null;
          void this.plan();
        }, PLAN_RETRY_MS);
        this.retry.unref?.();
      }
    } finally {
      this.planning = false;
    }
  }

  /** Queues the latest run of a kind now if it is due a catch-up. */
  private async catchUp(
    cal: MarketCalendar,
    kind: FillRunKind,
    segment: RunSegment,
    now: number,
  ): Promise<void> {
    const at = previousRunAt(cal, kind, segment, now);
    if (at === null || !catchUpDue(cal, segment, at, now)) return;
    const run: FillRun = { kind, segment, at };
    if ((await this.queue.getJobState(fillRunJobId(run))) !== 'unknown') {
      return;
    }
    this.logger.warn(
      `${fillRunLabel(run)} for ${istWhen(at)} has no record on the fills queue ` +
        '(the API was down then, or this is its first start with the queue); ' +
        'running it now. A run that already happened finds nothing left to do.',
    );
    await this.queue.add(kind, run, fillRunOptions(run, now));
  }

  private announce(
    kind: FillRunKind,
    segment: RunSegment,
    next: number | undefined,
    now: number,
  ): void {
    const key = `${kind}.${segment}`;
    if (next === undefined || this.announced.get(key) === next) return;
    this.announced.set(key, next);
    this.logger.log(
      `${fillRunLabel({ kind, segment })} queued for ${istWhen(next)} ` +
        `(in ${Math.round((next - now) / 60_000)} min)`,
    );
  }
}
