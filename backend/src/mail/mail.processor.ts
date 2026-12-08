import {
  Inject,
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnApplicationShutdown,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Job, UnrecoverableError } from 'bullmq';
import { AppConfig } from '../config/configuration';
import { MailDeliveries, STALE_QUEUED_MS } from './mail-deliveries';
import {
  laneConnection,
  MAIL_BULL,
  MailBull,
  MailQueue,
  MailWorkerHandle,
  realMailBull,
} from './mail-queue';
import { sendingKind } from './mail-accounts';
import { isPermanentSmtpError, MailTransport } from './mail-transport';
import {
  cleanError,
  LANE_QUEUE,
  MailJobData,
  MailLane,
  maskAddress,
  messageOf,
  redactJobData,
} from './mail.types';

/** Which lanes this process sends from (MailModule.forRoot). */
export interface MailModuleOptions {
  consume: MailLane[];
}
export const MAIL_MODULE_OPTIONS = Symbol('MAIL_MODULE_OPTIONS');

/** How often failed mail is swept (see MailQueue.sweepFailed). */
const SWEEP_EVERY_MS = 10 * 60 * 1000;

export interface MailJobResult {
  sent: true;
}

/** What became of one try at a queued email. */
export type MailTryOutcome = 'sent' | 'retrying' | 'failed' | 'dropped';

/**
 * Errors the processor has already recorded and logged. BullMQ hands the
 * same error object to the worker's 'failed' event, which then skips it;
 * anything else reaching that event failed inside BullMQ itself.
 */
const recorded = new WeakSet<object>();

function markRecorded<E>(err: E): E {
  if (err && typeof err === 'object') recorded.add(err);
  return err;
}

/**
 * Sends one queued email. A code email still waiting after its code expired
 * is dropped, not sent; one that fails for good (last try, or an SMTP answer
 * a retry won't change) has its body removed from Redis before it is marked
 * failed, so the code or private link never lingers there.
 *
 * Every try is written to the delivery log (sent, retrying, failed for good,
 * dropped) with one structured log line: kind, lane, deliveryId, attempts,
 * outcome and the masked address. A failure for good is an error line, and a
 * staff member who asked for the email gets an alert in the portal.
 */
@Injectable()
export class MailJobProcessor {
  private readonly logger = new Logger(MailJobProcessor.name);

  constructor(
    private readonly transport: MailTransport,
    /** The delivery log; without it (unit tests) only the logs are kept. */
    @Optional() private readonly deliveries?: MailDeliveries,
  ) {}

  async process(lane: MailLane, job: Job<MailJobData>): Promise<MailJobResult> {
    const data = job.data;
    const attempt = job.attemptsMade + 1;
    if (data.redacted) {
      // A failed code email retried by hand: there is nothing left to send.
      const err = new UnrecoverableError(
        'The email body was removed; not sent',
      );
      await this.record(lane, job, 'failed', attempt, err);
      throw markRecorded(err);
    }
    if (data.expiresAt && Date.now() >= data.expiresAt) {
      await this.redact(job);
      const late = Math.round((Date.now() - data.expiresAt) / 1000);
      const err = new UnrecoverableError(
        `Dropped: the code expired ${late}s before it could be sent`,
      );
      await this.record(lane, job, 'dropped', attempt, err);
      throw markRecorded(err);
    }
    try {
      await sendingKind(data.kind, () =>
        this.transport.deliver(lane, messageOf(data)),
      );
    } catch (err) {
      const permanent = isPermanentSmtpError(err);
      const lastTry = attempt >= (job.opts.attempts ?? 1);
      if ((permanent || lastTry) && data.sensitive) await this.redact(job);
      await this.record(
        lane,
        job,
        permanent || lastTry ? 'failed' : 'retrying',
        attempt,
        err,
      );
      if (permanent) {
        throw markRecorded(new UnrecoverableError((err as Error).message));
      }
      throw markRecorded(err);
    }
    await this.record(lane, job, 'sent', attempt);
    return { sent: true };
  }

  /**
   * One structured line per try, and the delivery log. Recording never
   * fails the job: a sent email must not be retried (and sent twice) because
   * the database was slow.
   */
  async record(
    lane: MailLane,
    job: Job<MailJobData>,
    outcome: MailTryOutcome,
    attempts: number,
    err?: unknown,
  ): Promise<void> {
    const data = job.data;
    const id = data?.deliveryId;
    const line =
      `mail outcome=${outcome} kind=${data?.kind ?? '?'} lane=${lane} deliveryId=${id ?? '-'} ` +
      `jobId=${job.id ?? '-'} attempts=${attempts}/${job.opts?.attempts ?? 1} to=${maskAddress(data?.to ?? '')}` +
      (err === undefined ? '' : ` error="${cleanError(err)}"`);
    if (outcome === 'failed') this.logger.error(line);
    else if (outcome === 'sent') this.logger.log(line);
    else this.logger.warn(line);
    if (!id || !this.deliveries) return;
    switch (outcome) {
      case 'sent':
        return this.deliveries.sent(id, attempts);
      case 'retrying':
        return this.deliveries.retrying(id, attempts, err);
      case 'dropped':
        return this.deliveries.dropped(id, attempts, cleanError(err));
      case 'failed':
        return this.deliveries.failed(id, attempts, err);
    }
  }

  /** True for an error process() already recorded (see the WeakSet above). */
  static recorded(err: unknown): boolean {
    return !!err && typeof err === 'object' && recorded.has(err);
  }

  private async redact(job: Job<MailJobData>): Promise<void> {
    try {
      await job.updateData(redactJobData(job.data));
    } catch (err) {
      // The sweep in MailWorkers catches it later.
      this.logger.warn(
        `Couldn't remove the body of mail job ${job.id}: ${(err as Error).message}`,
      );
    }
  }
}

/**
 * Runs the BullMQ workers for the lanes this process consumes: the API takes
 * the code lane (BullMQ hands each job to exactly one worker, so the API and
 * the worker can both take it, and codes still go out while the worker is
 * down); the worker process takes both. Workers are built here rather than
 * with @Processor so their concurrency and the bulk rate limit come from the
 * environment.
 */
@Injectable()
export class MailWorkers
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(MailWorkers.name);
  private readonly workers: MailWorkerHandle[] = [];
  private sweep: NodeJS.Timeout | null = null;
  private lastErrorLog = 0;

  constructor(
    @Inject(MAIL_MODULE_OPTIONS) private readonly options: MailModuleOptions,
    private readonly config: ConfigService<AppConfig, true>,
    private readonly transport: MailTransport,
    private readonly processor: MailJobProcessor,
    private readonly queue: MailQueue,
    @Optional()
    @Inject(MAIL_BULL)
    private readonly bull: MailBull = realMailBull,
    @Optional() private readonly deliveries?: MailDeliveries,
  ) {}

  onApplicationBootstrap(): void {
    if (this.options.consume.length === 0) return;
    if (!this.transport.configured) {
      this.logger.warn(
        'SMTP not configured: the mail queues are not worked here (emails are logged to the console in development).',
      );
      return;
    }
    const cfg = this.config.get('mail', { infer: true });
    for (const lane of this.options.consume) {
      this.workers.push(this.start(lane, cfg));
    }
    this.sweep = setInterval(() => void this.sweepFailed(), SWEEP_EVERY_MS);
    this.sweep.unref?.();
    this.logger.log(
      `Sending email from ${this.options.consume.map((l) => LANE_QUEUE[l]).join(' and ')}` +
        (this.options.consume.includes('bulk')
          ? ` (bulk: ${cfg.bulkRateMax} per ${cfg.bulkRateWindowMs === 60_000 ? 'minute' : 'second'})`
          : ''),
    );
  }

  private start(lane: MailLane, cfg: AppConfig['mail']): MailWorkerHandle {
    const worker = this.bull.worker(
      LANE_QUEUE[lane],
      (job) => this.processor.process(lane, job),
      {
        connection: laneConnection(this.config),
        prefix: this.config.get('queue', { infer: true }).prefix,
        concurrency:
          lane === 'priority' ? cfg.priorityConcurrency : cfg.bulkConcurrency,
        ...(lane === 'bulk'
          ? {
              limiter: { max: cfg.bulkRateMax, duration: cfg.bulkRateWindowMs },
            }
          : {}),
      },
    );
    worker.on('failed', (job, err) => {
      // The processor logged and recorded its own failures; what reaches
      // here otherwise failed inside BullMQ (e.g. a job that kept starting
      // without finishing), and is recorded the same way.
      if (!job || MailJobProcessor.recorded(err)) return;
      const final =
        err.name === 'UnrecoverableError' ||
        job.attemptsMade >= (job.opts.attempts ?? 1);
      void this.processor.record(
        lane,
        job,
        final ? 'failed' : 'retrying',
        job.attemptsMade,
        err,
      );
    });
    worker.on('error', (err) => {
      const now = Date.now();
      if (now - this.lastErrorLog < 60_000) return;
      this.lastErrorLog = now;
      this.logger.warn(`${LANE_QUEUE[lane]} worker: ${err.message}`);
    });
    return worker;
  }

  /** See MailQueue.sweepFailed: each process sweeps the lanes it works. */
  async sweepFailed(): Promise<void> {
    for (const lane of this.options.consume) {
      try {
        const { redacted, removed } = await this.queue.sweepFailed(lane);
        if (redacted || removed) {
          this.logger.log(
            `${LANE_QUEUE[lane]} sweep: ${redacted} failed email(s) emptied of a code or link, ${removed} old failure(s) deleted`,
          );
        }
      } catch (err) {
        this.logger.warn(
          `${LANE_QUEUE[lane]} sweep failed: ${(err as Error).message}`,
        );
      }
      try {
        await this.settleStale(lane);
      } catch (err) {
        this.logger.warn(
          `${LANE_QUEUE[lane]} delivery check failed: ${cleanError(err)}`,
        );
      }
    }
  }

  /**
   * Delivery-log rows still QUEUED half an hour on, whose job has failed or
   * left the queue without the outcome being written (the worker stopped
   * mid-send, or the database didn't answer): settled from the job's state
   * so no failure stays hidden behind "queued". Jobs still waiting or
   * retrying are left alone.
   */
  async settleStale(lane: MailLane, now = Date.now()): Promise<number> {
    if (!this.deliveries) return 0;
    const rows = await this.deliveries.staleQueued(
      lane,
      new Date(now - STALE_QUEUED_MS),
    );
    let settled = 0;
    for (const row of rows) {
      const state = row.jobId
        ? await this.queue.state(lane, row.jobId).catch(() => 'error')
        : 'unknown';
      let changed = false;
      if (state === 'completed') {
        changed = await this.deliveries.settle(row.id, { status: 'SENT' });
      } else if (state === 'failed') {
        const reason = row.jobId
          ? await this.queue.failedReason(lane, row.jobId).catch(() => null)
          : null;
        changed = await this.deliveries.settle(row.id, {
          status: 'FAILED',
          error: reason ?? 'Failed in the queue',
        });
      } else if (state === 'unknown') {
        changed = await this.deliveries.settle(row.id, {
          status: 'FAILED',
          error:
            'No outcome was recorded: the email left the queue without one, so it may not have been sent',
        });
      }
      if (changed) {
        settled++;
        this.logger.warn(
          `mail outcome=settled lane=${lane} deliveryId=${row.id} jobId=${row.jobId ?? '-'} job=${state}`,
        );
      }
    }
    return settled;
  }

  async onApplicationShutdown(): Promise<void> {
    if (this.sweep) clearInterval(this.sweep);
    await Promise.all(
      this.workers.map((w) => w.close().catch(() => undefined)),
    );
  }
}
