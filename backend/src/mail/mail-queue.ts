import {
  Inject,
  Injectable,
  Logger,
  OnApplicationShutdown,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  Job,
  JobsOptions,
  Queue,
  QueueOptions,
  Worker,
  WorkerOptions,
} from 'bullmq';
import { AppConfig } from '../config/configuration';
import {
  EnqueueOptions,
  LANE_QUEUE,
  MailJobData,
  MailLane,
  redactJobData,
} from './mail.types';

/**
 * The BullMQ side of the mail lanes (the producer here; the workers in
 * mail.processor.ts).
 *
 * Priority lane (one-time codes): BullMQ priority 1, a few fast retries,
 * removed from Redis the moment it is sent; a failure is kept an hour, with
 * its body (the code) removed first.
 * Bulk lane: exponential retries over about two hours, rate-limited in the
 * worker, failures kept a week for inspection.
 *
 * Redis down must never break a sign-in. The producer's connection has no
 * offline queue, so an add fails at once instead of waiting for Redis; a
 * timeout covers a Redis that hangs, and after a failure the queue is
 * skipped for a few seconds (MailService then sends directly, as before the
 * queue).
 */

/** Sent mail leaves Redis at once; codes never wait there after delivery. */
const KEEP_FAILED_CODES = { age: 60 * 60, count: 1000 };
/** Failed bulk mail stays a week for inspection (bounded: bodies are big). */
const KEEP_FAILED_BULK = { age: 7 * 24 * 60 * 60, count: 500 };
/** After Redis fails, emails skip the queue this long. */
const BREAKER_MS = 15_000;
/** Failed code jobs older than this are deleted by the sweep. */
export const FAILED_CODE_TTL_MS = KEEP_FAILED_CODES.age * 1000;

/** The BullMQ calls the mail lanes make, behind one seam for tests. */
export interface MailQueueHandle {
  add(
    name: string,
    data: MailJobData,
    opts: JobsOptions,
  ): Promise<{ id?: string; remove(): Promise<void> }>;
  getJobState(jobId: string): Promise<string>;
  getFailed(
    start?: number,
    end?: number,
  ): Promise<
    (
      | {
          id?: string;
          data: MailJobData;
          updateData(data: MailJobData): Promise<void>;
        }
      | null
      | undefined
    )[]
  >;
  clean(grace: number, limit: number, type: 'failed'): Promise<string[]>;
  /** One job (the admin's Retry, the delivery check); BullMQ's Queue has it. */
  getJob?(jobId: string): Promise<MailJobHandle | undefined>;
  on(event: 'error', listener: (err: Error) => void): unknown;
  close(): Promise<void>;
}

/** The parts of a BullMQ job the delivery log uses. */
export interface MailJobHandle {
  data: MailJobData;
  failedReason?: string;
  attemptsMade: number;
  getState(): Promise<string>;
  retry(
    state?: 'failed',
    opts?: { resetAttemptsMade?: boolean; resetAttemptsStarted?: boolean },
  ): Promise<void>;
}

/** What an admin's Retry found (MailQueue.retryFailed). */
export type RetryResult = 'retried' | 'missing' | 'redacted' | 'not-failed';

export interface MailWorkerHandle {
  on(
    event: 'failed',
    listener: (job: Job<MailJobData> | undefined, err: Error) => void,
  ): unknown;
  on(event: 'error', listener: (err: Error) => void): unknown;
  close(): Promise<void>;
}

export interface MailBull {
  queue(name: string, opts: QueueOptions): MailQueueHandle;
  worker(
    name: string,
    processor: (job: Job<MailJobData>) => Promise<unknown>,
    opts: WorkerOptions,
  ): MailWorkerHandle;
}

/** Injection token for a fake BullMQ in tests. */
export const MAIL_BULL = Symbol('MAIL_BULL');

export const realMailBull: MailBull = {
  queue: (name, opts) => new Queue<MailJobData>(name, opts),
  worker: (name, processor, opts) =>
    new Worker<MailJobData>(name, processor, opts),
};

/** Thrown while the queue is being skipped after a Redis failure. */
export class MailQueueUnavailable extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MailQueueUnavailable';
  }
}

const CONNECTION_ERROR =
  /ECONNREFUSED|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|ECONNRESET|EPIPE|Connection is closed|enableOfflineQueue|isn't writeable|max retries|NOAUTH|WRONGPASS|LOADING|READONLY/i;

/** True when Redis, not the job, is the problem (down, slow, refusing). */
export function isConnectionError(err: unknown): boolean {
  return (
    err instanceof MailQueueUnavailable ||
    CONNECTION_ERROR.test((err as Error)?.message ?? '')
  );
}

/** The redis connection for the mail lanes (the API's Redis). */
export function laneConnection(config: ConfigService<AppConfig, true>) {
  const redis = config.get('redis', { infer: true });
  return {
    host: redis.host,
    port: redis.port,
    password: redis.password || undefined,
  };
}

@Injectable()
export class MailQueue implements OnApplicationShutdown {
  private readonly logger = new Logger(MailQueue.name);
  private readonly queues = new Map<MailLane, MailQueueHandle>();
  private readonly cfg: AppConfig['mail'];
  private readonly prefix: string;
  private skipUntil = 0;
  private lastErrorLog = 0;

  constructor(
    private readonly config: ConfigService<AppConfig, true>,
    @Optional()
    @Inject(MAIL_BULL)
    private readonly bull: MailBull = realMailBull,
  ) {
    this.cfg = config.get('mail', { infer: true });
    this.prefix = config.get('queue', { infer: true }).prefix;
  }

  /** BullMQ options for an email on a lane. */
  jobOptions(lane: MailLane, opts: EnqueueOptions): JobsOptions {
    const base: JobsOptions = {
      removeOnComplete: true,
      ...(opts.jobId ? { jobId: opts.jobId } : {}),
      ...(opts.dedupe
        ? { deduplication: { id: opts.dedupe.id, ttl: opts.dedupe.ttlMs } }
        : {}),
    };
    if (lane === 'priority') {
      return {
        ...base,
        priority: 1,
        attempts: this.cfg.priorityAttempts,
        backoff: { type: 'exponential', delay: 1_000 },
        removeOnFail: KEEP_FAILED_CODES,
      };
    }
    return {
      ...base,
      ...(opts.priority ? { priority: opts.priority } : {}),
      attempts: this.cfg.bulkAttempts,
      backoff: {
        type: 'exponential',
        delay: this.cfg.bulkBackoffMs,
        jitter: 0.2,
      },
      removeOnFail: KEEP_FAILED_BULK,
    };
  }

  /**
   * Queues an email; resolves to its job id. Rejects within
   * `enqueueTimeoutMs` when Redis can't take it. With `takeBackLate`, an add
   * that lands after the timeout is removed again: the caller sent the email
   * directly, and it must not go twice.
   */
  async add(
    lane: MailLane,
    data: MailJobData,
    opts: JobsOptions,
    takeBackLate: boolean,
  ): Promise<string> {
    if (Date.now() < this.skipUntil) {
      throw new MailQueueUnavailable('Redis failed a moment ago');
    }
    const adding = this.queue(lane).add(data.kind, data, opts);
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () =>
          reject(
            new MailQueueUnavailable(
              `Redis didn't answer within ${this.cfg.enqueueTimeoutMs} ms`,
            ),
          ),
        this.cfg.enqueueTimeoutMs,
      );
      timer.unref?.();
    });
    try {
      const job = await Promise.race([adding, timeout]);
      return String(job.id);
    } catch (err) {
      // Only a Redis problem skips the queue for a while; a bad job doesn't.
      if (isConnectionError(err)) this.skipUntil = Date.now() + BREAKER_MS;
      if (takeBackLate) {
        adding.then((job) => job.remove()).catch(() => undefined);
      } else {
        adding.catch(() => undefined);
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  /** A job's state ("unknown" once a sent job was removed). */
  state(lane: MailLane, jobId: string): Promise<string> {
    return this.queue(lane).getJobState(jobId);
  }

  /** Why a failed job failed, as BullMQ kept it (null if it is gone). */
  async failedReason(lane: MailLane, jobId: string): Promise<string | null> {
    const job = await this.queue(lane).getJob?.(jobId);
    return job?.failedReason ?? null;
  }

  /**
   * Puts a failed email back in the queue for a fresh round of tries (an
   * admin's Retry). Only a job that failed and still holds its body can go:
   * a code email or private link lost its body when it failed, and a job
   * past its keep time (a week on the bulk lane) is gone.
   */
  async retryFailed(lane: MailLane, jobId: string): Promise<RetryResult> {
    const job = await this.queue(lane).getJob?.(jobId);
    if (!job) return 'missing';
    const data = job.data;
    if (
      !data ||
      data.redacted ||
      (data.html === undefined && data.htmlZ === undefined)
    ) {
      return 'redacted';
    }
    if ((await job.getState()) !== 'failed') return 'not-failed';
    await job.retry('failed', {
      resetAttemptsMade: true,
      resetAttemptsStarted: true,
    });
    return 'retried';
  }

  /**
   * Housekeeping for failed mail: strips the body from any failed code email
   * (or private link) that still has one, since a job that failed by stalling
   * never reached the processor's own redaction; then deletes failures past
   * their keep time (an hour for codes, a week for bulk), which BullMQ only
   * does by itself when another job fails.
   */
  async sweepFailed(
    lane: MailLane,
  ): Promise<{ redacted: number; removed: number }> {
    const queue = this.queue(lane);
    let redacted = 0;
    for (const job of await queue.getFailed(0, 199)) {
      if (!job?.data || job.data.redacted || !job.data.sensitive) continue;
      try {
        await job.updateData(redactJobData(job.data));
        redacted++;
      } catch {
        // Removed meanwhile.
      }
    }
    const keepMs =
      lane === 'priority' ? FAILED_CODE_TTL_MS : KEEP_FAILED_BULK.age * 1000;
    const removed = await queue.clean(keepMs, 1000, 'failed');
    return { redacted, removed: removed.length };
  }

  /** The producer queue for a lane, created on first use. */
  private queue(lane: MailLane): MailQueueHandle {
    let q = this.queues.get(lane);
    if (!q) {
      q = this.bull.queue(LANE_QUEUE[lane], {
        prefix: this.prefix,
        // No offline queue: while Redis is unreachable an add fails at once
        // (and the email goes directly) instead of waiting for a reconnect.
        connection: {
          ...laneConnection(this.config),
          enableOfflineQueue: false,
        },
      });
      q.on('error', (err) => this.logError(lane, err));
      this.queues.set(lane, q);
    }
    return q;
  }

  /** At most one line a minute: a down Redis errors on every reconnect. */
  private logError(lane: MailLane, err: Error): void {
    const now = Date.now();
    if (now - this.lastErrorLog < 60_000) return;
    this.lastErrorLog = now;
    this.logger.warn(`mail-${lane} queue: ${err.message}`);
  }

  async onApplicationShutdown(): Promise<void> {
    await Promise.all(
      [...this.queues.values()].map((q) => q.close().catch(() => undefined)),
    );
  }
}
