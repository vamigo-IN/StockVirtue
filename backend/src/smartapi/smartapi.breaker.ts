import { Logger } from '@nestjs/common';
import {
  BrokerBusy,
  RATE_BUCKETS,
  RateBucket,
  WebsiteShareFull,
} from './smartapi.rate-limiter';

/** A lane's first pause after the broker refuses it; doubles with each refusal in a row. */
export const FIRST_PAUSE_MS = 30_000;
/** The longest pause. */
export const MAX_PAUSE_MS = 300_000;
/** A trial call that hasn't reported back within this long lets another call try. */
export const TRIAL_TIMEOUT_MS = 30_000;

/**
 * Thrown, without calling the broker, while a lane is paused after the broker
 * refused it (or while one trial call checks whether the refusal has lifted).
 * The message must never look like the broker's own rate-limit error.
 */
export class BrokerPaused extends Error {
  constructor(
    readonly bucket: RateBucket,
    readonly retryInMs: number,
  ) {
    super(
      `Broker ${bucket} calls are paused for ` +
        `${Math.max(1, Math.ceil(retryInMs / 1000))} s after the broker ` +
        'refused them; not called.',
    );
    this.name = 'BrokerPaused';
  }
}

/**
 * The broker refused a call for going over its rate limit ("Access denied
 * because of exceeding access rate"), or refused the login. Its lane is now
 * paused for `retryInMs` (see BrokerBreaker). Keeps the broker's own words.
 */
export class BrokerRefused extends Error {
  constructor(
    readonly bucket: RateBucket,
    message: string,
    readonly retryInMs: number,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = 'BrokerRefused';
  }
}

/**
 * True when a broker call was refused here, before reaching the broker: its
 * lane paused, full, or the website's share full. Each of those is already
 * logged once in a while, so callers needn't log every one.
 */
export function isBrokerHold(err: unknown): boolean {
  return (
    err instanceof BrokerPaused ||
    err instanceof BrokerBusy ||
    err instanceof WebsiteShareFull
  );
}

/**
 * True when the broker can't be called right now: a hold here (isBrokerHold)
 * or the broker's own refusal, which paused the lane. The breaker logs each
 * pause, so callers needn't log these.
 */
export function isBrokerUnavailable(err: unknown): boolean {
  return isBrokerHold(err) || err instanceof BrokerRefused;
}

/** A full lane frees up within this long or so (its callers wait up to 10 s). */
const BUSY_RETRY_MS = 10_000;
/** The website's share frees up within this long or so. */
const SHARE_RETRY_MS = 2_000;

/**
 * About how long until a call refused with `err` is worth trying again (ms),
 * or null when `err` isn't the broker being unavailable.
 */
export function brokerRetryInMs(err: unknown): number | null {
  if (err instanceof BrokerPaused || err instanceof BrokerRefused) {
    return err.retryInMs;
  }
  if (err instanceof BrokerBusy) return BUSY_RETRY_MS;
  if (err instanceof WebsiteShareFull) return SHARE_RETRY_MS;
  return null;
}

/** A call cleared by `BrokerBreaker.enter`; report how it ended with the same object. */
export interface BrokerCall {
  readonly bucket: RateBucket;
  /** True for the one call let through after a pause, to see whether it has lifted. */
  trial: boolean;
}

interface Pause {
  /** Refusals in a row. */
  count: number;
  /** No calls on the lane until then. */
  until: number;
  /** When the running trial call began (0 = none running). */
  trialAt: number;
}

/**
 * Stops calling the broker on a lane once the broker refuses that lane.
 *
 * Angel One answers a lane that went over its limits with "Access denied
 * because of exceeding access rate" and may go on refusing it for minutes.
 * Every call made meanwhile is wasted, and retrying (as we used to, three
 * times a call) only kept the block going. So a refusal pauses the lane:
 * for 30 s, calls on it fail at once with BrokerPaused, without reaching the
 * broker. Then one trial call goes through. If the broker answers it, the
 * lane resumes; if it refuses again, the pause doubles (60 s, 120 s, … up to
 * 5 minutes).
 *
 * Only the trial speaks for a paused lane: answers from calls made before the
 * pause began are ignored, so a call that happened to succeed just before
 * the block can't reopen the lane, and the refusals of a burst count once.
 *
 * In this process's memory, like the rate limiter (one API process).
 */
export class BrokerBreaker {
  private readonly pauses = new Map<RateBucket, Pause>();

  constructor(private readonly logger: Logger) {}

  /**
   * Clears a call on `bucket` to go ahead, or throws BrokerPaused while the
   * lane is paused.
   */
  enter(bucket: RateBucket, now = Date.now()): BrokerCall {
    return { bucket, trial: this.check(bucket, now) };
  }

  /**
   * Checks a call again after it waited for its slot, since its lane may
   * have been paused meanwhile (throws BrokerPaused if so).
   */
  recheck(call: BrokerCall, now = Date.now()): void {
    if (!call.trial) call.trial = this.check(call.bucket, now);
  }

  /** The broker answered the call. */
  succeeded(call: BrokerCall): void {
    if (!call.trial || !this.pauses.has(call.bucket)) return;
    this.pauses.delete(call.bucket);
    this.logger.log(`Broker ${call.bucket} calls resumed after a pause.`);
  }

  /**
   * The broker refused the call (`why` says how, for the log). Returns how
   * long the lane is paused for from now (ms).
   */
  refused(call: BrokerCall, why: string, now = Date.now()): number {
    const p = this.pauses.get(call.bucket);
    // Made before the pause began: the pause already speaks for the lane.
    if (p && !call.trial) return Math.max(p.until - now, 1_000);
    const count = (p?.count ?? 0) + 1;
    const pauseMs = Math.min(FIRST_PAUSE_MS * 2 ** (count - 1), MAX_PAUSE_MS);
    this.pauses.set(call.bucket, { count, until: now + pauseMs, trialAt: 0 });
    this.logger.warn(
      `Pausing broker ${call.bucket} calls for ${pauseMs / 1000} s: ${why} ` +
        `(${count === 1 ? 'first refusal' : `refusal ${count} in a row`}).`,
    );
    return pauseMs;
  }

  /**
   * The call ended without the broker's verdict (another error, or it never
   * got a slot): a trial makes way for the next call to try. A pause stays.
   */
  ended(call: BrokerCall): void {
    if (!call.trial) return;
    const p = this.pauses.get(call.bucket);
    if (p) p.trialAt = 0;
  }

  /** The lanes' pauses, to carry across a restart (see `restore`). */
  snapshot(): Partial<Record<RateBucket, { count: number; until: number }>> {
    return Object.fromEntries(
      [...this.pauses].map(([b, p]) => [b, { count: p.count, until: p.until }]),
    );
  }

  /**
   * Takes up the pauses a previous process saved (`snapshot`), so a restart
   * in the middle of a block neither calls the broker at once nor starts the
   * doubling over. A pause that has run out still makes the next call a
   * trial. Anything malformed is skipped.
   */
  restore(saved: unknown, now = Date.now()): void {
    if (!saved || typeof saved !== 'object') return;
    for (const bucket of RATE_BUCKETS) {
      const p = (saved as Record<string, unknown>)[bucket] as
        { count?: unknown; until?: unknown } | undefined;
      if (this.pauses.has(bucket) || !p) continue;
      const { count, until } = p;
      if (typeof count !== 'number' || typeof until !== 'number') continue;
      if (!(count >= 1) || !Number.isFinite(until)) continue;
      this.pauses.set(bucket, {
        count: Math.min(Math.floor(count), 32),
        until: Math.min(until, now + MAX_PAUSE_MS),
        trialAt: 0,
      });
    }
  }

  /**
   * Whether a call on `bucket` would be refused now (the lane paused, or its
   * trial call still out), without counting as a call.
   */
  blocked(bucket: RateBucket, now = Date.now()): boolean {
    const p = this.pauses.get(bucket);
    if (!p) return false;
    if (now < p.until) return true;
    return p.trialAt !== 0 && now - p.trialAt < TRIAL_TIMEOUT_MS;
  }

  /** The paused lanes, for diagnostics. */
  status(now = Date.now()) {
    return [...this.pauses].map(([bucket, p]) => ({
      bucket,
      refusalsInARow: p.count,
      pausedForMs: Math.max(0, p.until - now),
      trialRunning: p.trialAt !== 0,
    }));
  }

  /**
   * Throws BrokerPaused while the lane is paused. Once the pause has run
   * out, one call at a time may try the broker: returns true for that trial
   * call, and refuses the rest until it reports (or times out).
   */
  private check(bucket: RateBucket, now: number): boolean {
    const p = this.pauses.get(bucket);
    if (!p) return false;
    if (now < p.until) throw new BrokerPaused(bucket, p.until - now);
    if (p.trialAt !== 0 && now - p.trialAt < TRIAL_TIMEOUT_MS) {
      throw new BrokerPaused(bucket, TRIAL_TIMEOUT_MS - (now - p.trialAt));
    }
    p.trialAt = now;
    return true;
  }
}
