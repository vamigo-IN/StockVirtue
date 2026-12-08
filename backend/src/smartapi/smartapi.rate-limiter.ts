import { Injectable, Logger } from '@nestjs/common';
import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * SmartAPI is called from many places (the live-quote feed, portfolio,
 * orders, leaderboard, charts…) but all share ONE Angel One account, so the
 * rate limits are per-account and global to this process. This limiter paces
 * every outbound SmartAPI request so we stay under the documented ceilings.
 *
 * Angel One caps each endpoint per second, per minute AND per hour, counted
 * per client code (https://smartapi.angelone.in/docs/RateLimit; 5,000 an
 * hour). Paced only per second and minute, a busy market spent an hour's
 * calls in about ten minutes, and the broker then refused everything
 * ("Access denied because of exceeding access rate") for minutes at a time.
 * The defaults below sit under the published caps; SMARTAPI_LIMITS overrides
 * them without a code change, e.g.
 *
 *   SMARTAPI_LIMITS="quote=8/450/4500,candles=2/75/4500"
 *
 * (per second / per minute / per hour; 0 turns a window off).
 *
 * Each lane books a call's start time when it asks, so a caller learns at
 * once how long it must wait. A call that would wait longer than
 * SMARTAPI_MAX_WAIT_MS (10 s) is refused with BrokerBusy, without calling the
 * broker, instead of queueing for minutes behind a full window. (The server's
 * own must-run jobs wait up to 2 minutes: see inBackgroundJob.)
 *
 * The hour is a budget rather than a count: a burst may spend a tenth of it
 * at the lane's full speed, after which calls are paced at a steady rate that
 * spreads the other nine tenths over the hour. No rolling hour ever holds
 * more than the hourly cap, and a busy morning slows the lane down instead of
 * spending the whole hour at once and leaving the lane shut until it passes.
 *
 * The website's share (B3). Calls made for the website (the public market
 * API's `web` and `public` channels; see `inBrokerLane`) first take a slot in
 * a website window: at most 2 a second and 120 a minute on `quote`, 1 a second
 * and 40 a minute on `candles`, about a quarter of each lane. A website call
 * that would wait more than 2 s for that window is refused with
 * `WebsiteShareFull` before it reaches the broker. App calls (and the server's
 * own jobs) never wait for the website window. Like the lanes, the window is
 * in this process's memory, so it assumes a single API process (one pm2 fork);
 * a cluster would need it in Redis.
 */
export type RateBucket =
  'login' | 'ltp' | 'candles' | 'quote' | 'marketData' | 'margin';

export const RATE_BUCKETS: readonly RateBucket[] = [
  'login',
  'ltp',
  'candles',
  'quote',
  'marketData',
  'margin',
];

/** Who a broker call is made for: the app (and the server's own jobs), or the website. */
export type BrokerLane = 'app' | 'website';

export interface Limit {
  perSecond: number;
  perMinute?: number;
  perHour?: number;
}

/** The lanes' default caps (see the class comment and SMARTAPI_LIMITS). */
export const DEFAULT_LIMITS: Readonly<Record<RateBucket, Limit>> = {
  login: { perSecond: 1 },
  ltp: { perSecond: 8, perMinute: 450, perHour: 4500 },
  // Published: 2 a second, 80 a minute, 5,000 an hour.
  candles: { perSecond: 2, perMinute: 75, perHour: 4500 },
  quote: { perSecond: 8, perMinute: 450, perHour: 4500 },
  margin: { perSecond: 8, perMinute: 450, perHour: 4500 },
  // gainersLosers / OIBuildup / putCallRatio / optionGreek aren't published:
  // capped conservatively, since they're low-frequency analytics calls.
  marketData: { perSecond: 2, perMinute: 60, perHour: 3000 },
};

/** A call that would wait longer than this for its lane is refused. */
export const DEFAULT_MAX_WAIT_MS = 10_000;

/**
 * The server's own jobs that must get through (auto square-off, expiry
 * settlement) wait up to this long for a slot instead (see inBackgroundJob).
 */
export const BACKGROUND_MAX_WAIT_MS = 120_000;

/** A website call that would wait longer than this for its window is refused. */
export const WEBSITE_MAX_WAIT_MS = 2_000;

/**
 * Thrown, without calling the broker, when a website call would wait more
 * than WEBSITE_MAX_WAIT_MS for the website's share of a lane. The message
 * must never look like the broker's own rate-limit error.
 */
export class WebsiteShareFull extends Error {
  constructor(readonly bucket: RateBucket) {
    super(
      `The website's share of the broker's ${bucket} calls is full; ` +
        'refused without calling the broker.',
    );
    this.name = 'WebsiteShareFull';
  }
}

/**
 * Thrown, without calling the broker, when a call would wait longer than the
 * maximum wait for its lane. The message must never look like the broker's
 * own rate-limit error, or a caller would take it for one.
 */
export class BrokerBusy extends Error {
  constructor(readonly bucket: RateBucket) {
    super(
      `The broker's ${bucket} lane is full for the next few seconds; ` +
        'refused without calling the broker.',
    );
    this.name = 'BrokerBusy';
  }
}

/** One `inBrokerLane` run: its lane, and whether the website's share refused it. */
interface LaneRun {
  lane: BrokerLane;
  refused: boolean;
  /** How long its calls may wait for a slot (the limiter's default if unset). */
  maxWaitMs?: number;
}

const lanes = new AsyncLocalStorage<LaneRun>();

/** What `inBrokerLane` resolves to. */
export interface LaneResult<T> {
  value: T;
  /**
   * True when the website's share refused a broker call that `load` made or
   * shared. `value` is then not the broker's answer (the market services
   * swallow failed calls), so it must not be shown or cached as one.
   */
  refused: boolean;
}

/**
 * Runs `load` with every SmartAPI call it makes, however deep, paced for
 * `lane`: website calls first take a slot in the website's share (B3), app
 * calls go straight to the lane. Wrap request work only: a timer started
 * inside `load` would inherit the lane.
 */
export async function inBrokerLane<T>(
  lane: BrokerLane,
  load: () => Promise<T>,
  opts: { maxWaitMs?: number } = {},
): Promise<LaneResult<T>> {
  const run: LaneRun = { lane, refused: false, maxWaitMs: opts.maxWaitMs };
  const value = await lanes.run(run, load);
  return { value, refused: run.refused };
}

/**
 * Runs one of the server's own jobs that must get through, such as the
 * intraday square-off: its broker calls wait their turn, up to
 * BACKGROUND_MAX_WAIT_MS each, where a user's request would be refused after
 * 10 s. A paused lane (BrokerPaused) still refuses them at once; the job
 * retries later.
 */
export async function inBackgroundJob<T>(load: () => Promise<T>): Promise<T> {
  const { value } = await inBrokerLane('app', load, {
    maxWaitMs: BACKGROUND_MAX_WAIT_MS,
  });
  return value;
}

/** The lane of the code running now: 'app' outside any `inBrokerLane`. */
export function currentBrokerLane(): BrokerLane {
  return lanes.getStore()?.lane ?? 'app';
}

/**
 * For a website call that shares another website call's request in flight:
 * when that request is refused, this call's answer is refused too. Call it
 * from the sharing call's own code path, so the refusal lands on its run.
 */
export function shareRefusal<T>(pending: Promise<T>): Promise<T> {
  return pending.catch((err: unknown) => {
    if (err instanceof WebsiteShareFull) {
      const run = lanes.getStore();
      if (run) run.refused = true;
    }
    throw err;
  });
}

/**
 * Reads SMARTAPI_LIMITS ("bucket=perSecond/perMinute/perHour", comma or
 * semicolon separated) over the defaults. A part left empty or out keeps its
 * default; 0 turns that window off (per second can't be turned off).
 * Unreadable entries are reported in `problems` and ignored.
 */
export function limitsFromEnv(raw: string | undefined): {
  limits: Record<RateBucket, Limit>;
  problems: string[];
} {
  const limits = Object.fromEntries(
    RATE_BUCKETS.map((b) => [b, { ...DEFAULT_LIMITS[b] }]),
  ) as Record<RateBucket, Limit>;
  const problems: string[] = [];
  for (const entry of (raw ?? '').split(/[;,]/)) {
    const text = entry.trim();
    if (!text) continue;
    const [name, spec, ...rest] = text.split('=').map((s) => s.trim());
    const parts = (spec ?? '').split('/').map((s) => s.trim());
    const nums = parts.map((p) => (p === '' ? null : Number(p)));
    if (
      !RATE_BUCKETS.includes(name as RateBucket) ||
      !spec ||
      rest.length > 0 ||
      parts.length > 3 ||
      nums.some((n) => n !== null && (!Number.isInteger(n) || n < 0)) ||
      nums[0] === 0
    ) {
      problems.push(text);
      continue;
    }
    const limit = limits[name as RateBucket];
    const [perSecond, perMinute, perHour] = nums;
    if (perSecond != null) limit.perSecond = perSecond;
    if (perMinute != null) limit.perMinute = perMinute || undefined;
    if (perHour != null) limit.perHour = perHour || undefined;
  }
  return { limits, problems };
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * One lane's pacing, carried across a restart: its starts that still count
 * (the last minute's), and its hourly budget's state (null without one).
 */
export interface LanePacing {
  starts: number[];
  tat: number | null;
}
export type Pacing = Record<RateBucket, LanePacing>;

/** Restored starts may be this far ahead: calls waiting for their slot. */
const MAX_RESTORED_AHEAD_MS = BACKGROUND_MAX_WAIT_MS;

/**
 * A rolling-window limiter (per second, and per minute when set) that books
 * each call's start time as it asks. Booking is synchronous, so concurrent
 * callers can't slip through the check together, and no caller ever waits
 * behind another's sleep. Each booked start is at or after the one before,
 * so the list stays in order.
 *
 * The rolling windows are stricter than SmartAPI's fixed-window counters, so
 * a green light here is always safe there.
 */
class BookingWindow {
  /** Booked start times (ms), oldest first; the newest may be in the future. */
  private readonly starts: number[] = [];

  constructor(
    private readonly perSecond: number,
    private readonly perMinute?: number,
  ) {}

  /** The earliest start, at or after `now`, that keeps every cap. */
  earliest(now: number): number {
    this.prune(now);
    const n = this.starts.length;
    let start = now;
    if (n >= this.perSecond) {
      start = Math.max(start, this.starts[n - this.perSecond] + 1000);
    }
    if (this.perMinute && n >= this.perMinute) {
      start = Math.max(start, this.starts[n - this.perMinute] + 60_000);
    }
    return start;
  }

  book(start: number): void {
    this.starts.push(start);
  }

  /** The starts that still count for a call booked at `now` or later. */
  recent(now: number): number[] {
    this.prune(now);
    return [...this.starts];
  }

  /**
   * Adds the recent starts a previous process booked (see `recent`): those
   * still inside the window, and none more than MAX_RESTORED_AHEAD_MS ahead.
   */
  restore(starts: number[], now: number): void {
    const cutoff = now - (this.perMinute ? 60_000 : 1000);
    const kept = starts.filter(
      (t) =>
        Number.isFinite(t) && t > cutoff && t <= now + MAX_RESTORED_AHEAD_MS,
    );
    if (kept.length === 0) return;
    this.starts.push(...kept);
    this.starts.sort((a, b) => a - b);
  }

  /** Calls started in the minute up to `now`. */
  lastMinute(now: number): number {
    let c = 0;
    for (let i = this.starts.length - 1; i >= 0; i--) {
      if (this.starts[i] <= now - 60_000) break;
      if (this.starts[i] <= now) c++;
    }
    return c;
  }

  /** Drops starts too old to matter to any call booked from `now` on. */
  private prune(now: number): void {
    const cutoff = now - (this.perMinute ? 60_000 : 1000);
    let drop = 0;
    while (drop < this.starts.length && this.starts[drop] <= cutoff) drop++;
    if (drop > 0) this.starts.splice(0, drop);
  }
}

/**
 * An hourly budget, paced so no rolling hour holds more than `perHour` calls:
 * a burst of up to a tenth of it, then a steady rate that spends the other
 * nine tenths evenly over the hour. (A generic cell-rate check: `tat` is when
 * the steady rate would next allow a call, and a burst may run ahead of it.)
 */
class HourBudget {
  private readonly intervalMs: number;
  private readonly toleranceMs: number;
  private tat = 0;

  constructor(perHour: number) {
    const burst = Math.max(1, Math.floor(perHour / 10));
    this.intervalMs = 3_600_000 / Math.max(1, perHour - burst);
    this.toleranceMs = (burst - 1) * this.intervalMs;
  }

  /** The earliest start, at or after `now`, that the budget allows. */
  earliest(now: number): number {
    return Math.max(now, this.tat - this.toleranceMs);
  }

  book(start: number): void {
    this.tat = Math.max(this.tat, start) + this.intervalMs;
  }

  /** When the steady rate would next allow a call (ms): the budget's state. */
  get state(): number {
    return this.tat;
  }

  /**
   * Takes up a previous process's budget (its `state`), unless this one's is
   * already further spent. Never ahead of a whole budget spent at `now`.
   */
  restore(tat: number, now: number): void {
    if (!Number.isFinite(tat)) return;
    const whole = now + this.toleranceMs + this.intervalMs;
    this.tat = Math.max(this.tat, Math.min(tat, whole));
  }

  /** Calls the budget would let start at once at `now`. */
  available(now: number): number {
    const ahead = Math.max(0, this.tat - now);
    return Math.max(
      0,
      Math.floor((this.toleranceMs - ahead) / this.intervalMs) + 1,
    );
  }
}

/** One lane's pacing: its rolling windows and its hourly budget. */
class Lane {
  private readonly window: BookingWindow;
  private readonly hour?: HourBudget;

  constructor(readonly limit: Limit) {
    this.window = new BookingWindow(limit.perSecond, limit.perMinute);
    if (limit.perHour) this.hour = new HourBudget(limit.perHour);
  }

  /** The earliest start, at or after `now`, that keeps every cap (books nothing). */
  earliest(now: number): number {
    return Math.max(this.window.earliest(now), this.hour?.earliest(now) ?? now);
  }

  /**
   * Books the earliest start that keeps every cap and returns how long the
   * caller must wait for it (ms), or null, booking nothing, when that wait
   * would be longer than `maxWaitMs`.
   */
  book(now: number, maxWaitMs: number): number | null {
    const start = this.earliest(now);
    if (start - now > maxWaitMs) return null;
    this.window.book(start);
    this.hour?.book(start);
    return start - now;
  }

  status(now: number) {
    return {
      limit: this.limit,
      lastMinute: this.window.lastMinute(now),
      hourBudgetLeft: this.hour?.available(now) ?? null,
    };
  }

  snapshot(now: number): LanePacing {
    return { starts: this.window.recent(now), tat: this.hour?.state ?? null };
  }

  restore(saved: LanePacing, now: number): void {
    this.window.restore(saved.starts, now);
    if (this.hour && saved.tat !== null) this.hour.restore(saved.tat, now);
  }
}

@Injectable()
export class SmartApiRateLimiter {
  private readonly logger = new Logger(SmartApiRateLimiter.name);
  private readonly maxWaitMs: number;
  private readonly lanes: Record<RateBucket, Lane>;
  /** B3: the website's share of the two lanes the website uses. */
  private readonly website: Partial<Record<RateBucket, BookingWindow>> = {
    quote: new BookingWindow(2, 120),
    candles: new BookingWindow(1, 40),
  };
  /** Refusals since the last log line, which is written at most once a minute. */
  private refusals: Partial<Record<RateBucket, number>> = {};
  private loggedAt = 0;
  private busy: Partial<Record<RateBucket, number>> = {};
  private busyLoggedAt = 0;

  constructor() {
    const { limits, problems } = limitsFromEnv(process.env.SMARTAPI_LIMITS);
    if (problems.length > 0) {
      this.logger.warn(
        `SMARTAPI_LIMITS: ignored ${problems.map((p) => `"${p}"`).join(', ')} ` +
          '(expected bucket=perSecond/perMinute/perHour)',
      );
    }
    const wait = Number(process.env.SMARTAPI_MAX_WAIT_MS);
    this.maxWaitMs =
      process.env.SMARTAPI_MAX_WAIT_MS && Number.isFinite(wait) && wait >= 0
        ? wait
        : DEFAULT_MAX_WAIT_MS;
    this.lanes = Object.fromEntries(
      RATE_BUCKETS.map((b) => [b, new Lane(limits[b])]),
    ) as Record<RateBucket, Lane>;
  }

  /**
   * Resolves once the caller may call the broker under [bucket]'s limits.
   * Throws, without calling the broker, WebsiteShareFull when a website
   * call's share is full (see `inBrokerLane`), and BrokerBusy when the lane
   * is full for longer than the maximum wait.
   */
  async acquire(bucket: RateBucket): Promise<void> {
    const run = lanes.getStore();
    const share = run?.lane === 'website' ? this.website[bucket] : undefined;
    if (run && share) {
      // Once refused, a run gives up at once: its answer is discarded
      // anyway, so a fallback call or a later batch mustn't spend the share.
      const now = Date.now();
      const start = share.earliest(now);
      if (run.refused || start - now > WEBSITE_MAX_WAIT_MS) {
        run.refused = true;
        this.noteRefusal(bucket);
        throw new WebsiteShareFull(bucket);
      }
      share.book(start);
      if (start > now) await sleep(start - now);
    }
    const wait = this.lanes[bucket].book(
      Date.now(),
      run?.maxWaitMs ?? this.maxWaitMs,
    );
    if (wait === null) {
      this.noteBusy(bucket);
      throw new BrokerBusy(bucket);
    }
    if (wait > 0) await sleep(wait);
  }

  /**
   * How long a call on [bucket] would wait for its slot now (ms), booking
   * nothing: null when it would be refused (its lane full for longer than
   * the caller may wait, or a website call's share full). With several
   * SmartAPI accounts, this is how they're compared before one is asked.
   */
  peek(bucket: RateBucket, now = Date.now()): number | null {
    const run = lanes.getStore();
    let wait = 0;
    const share = run?.lane === 'website' ? this.website[bucket] : undefined;
    if (run && share) {
      if (run.refused) return null;
      const start = share.earliest(now);
      if (start - now > WEBSITE_MAX_WAIT_MS) return null;
      wait = start - now;
    }
    const laneWait = this.lanes[bucket].earliest(now) - now;
    if (laneWait > (run?.maxWaitMs ?? this.maxWaitMs)) return null;
    return Math.max(wait, laneWait);
  }

  /** Calls [bucket]'s hourly budget would let start at once (null: no hourly cap). */
  hourLeft(bucket: RateBucket, now = Date.now()): number | null {
    return this.lanes[bucket].status(now).hourBudgetLeft;
  }

  /**
   * Each lane's pacing (its starts in the last minute and its hourly
   * budget), to carry across a restart: see `restore`.
   */
  pacing(now = Date.now()): Pacing {
    return Object.fromEntries(
      RATE_BUCKETS.map((b) => [b, this.lanes[b].snapshot(now)]),
    ) as Pacing;
  }

  /**
   * Takes up the pacing a previous process saved (`pacing`), so a restart
   * carries on where it left off. Without it each restart began a fresh
   * hour, and a few restarts within one could take the account over the
   * broker's hourly limit. Anything malformed is skipped.
   */
  restore(saved: unknown, now = Date.now()): void {
    if (!saved || typeof saved !== 'object') return;
    for (const b of RATE_BUCKETS) {
      const lane = (saved as Record<string, unknown>)[b];
      if (!lane || typeof lane !== 'object') continue;
      const { starts, tat } = lane as { starts?: unknown; tat?: unknown };
      this.lanes[b].restore(
        {
          starts: Array.isArray(starts)
            ? starts.filter((t): t is number => typeof t === 'number')
            : [],
          tat: typeof tat === 'number' ? tat : null,
        },
        now,
      );
    }
  }

  /** Each lane's limits and use, for diagnostics. */
  status(now = Date.now()) {
    return Object.fromEntries(
      RATE_BUCKETS.map((b) => [b, this.lanes[b].status(now)]),
    ) as Record<RateBucket, ReturnType<Lane['status']>>;
  }

  private noteRefusal(bucket: RateBucket): void {
    this.refusals[bucket] = (this.refusals[bucket] ?? 0) + 1;
    const now = Date.now();
    if (now - this.loggedAt < 60_000) return;
    const counts = Object.entries(this.refusals)
      .map(([b, n]) => `${n} ${b}`)
      .join(', ');
    this.logger.warn(
      `Website share of the broker account full: refused ${counts} ` +
        'call(s) since the last report.',
    );
    this.refusals = {};
    this.loggedAt = now;
  }

  private noteBusy(bucket: RateBucket): void {
    this.busy[bucket] = (this.busy[bucket] ?? 0) + 1;
    const now = Date.now();
    if (now - this.busyLoggedAt < 60_000) return;
    const counts = Object.entries(this.busy)
      .map(([b, n]) => `${n} ${b}`)
      .join(', ');
    this.logger.warn(
      `Broker lanes full: refused ${counts} call(s) that would have waited ` +
        `longer than allowed (${this.maxWaitMs / 1000} s for a request), ` +
        'since the last report.',
    );
    this.busy = {};
    this.busyLoggedAt = now;
  }
}
