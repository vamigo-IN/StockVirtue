/* eslint-disable @typescript-eslint/require-await, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-return */
import { Logger } from '@nestjs/common';
import { UnrecoverableError } from 'bullmq';
import { CalendarEntry, MarketCalendar } from '../common/market-calendar';
import { curatedHolidays } from '../market/exchange-calendar';
import {
  catchUpDue,
  expirySettleTimes,
  FillRun,
  fillRunJobId,
  fillRunOptions,
  isFillRun,
  isPlanned,
  KEEP_RUNS_SECONDS,
  nextOpenAfter,
  previousRunAt,
  squareOffTimes,
  upcomingRunTimes,
} from './fills-plan';
import {
  FillsProcessor,
  FillsScheduler,
  PLAN_AHEAD_MS,
  PLAN_RETRY_MS,
} from './fills.processor';

jest.mock('../notifications/notifications.service', () => ({
  NotificationsService: class {},
}));
jest.mock('../achievements/achievements.service', () => ({
  AchievementsService: class {},
}));

/// The fills queue: when the timed square-off and settlement runs happen,
/// what they're called, how a missed run is made up, and how the processor
/// turns a run that left something open into a BullMQ retry.

const ist = (s: string) => new Date(`${s.replace(' ', 'T')}:00+05:30`).getTime();
const iso = (ms: number) => new Date(ms).toISOString();

/** An evening special session on Wednesday 9 Dec 2026, 18:00-19:00. */
const EVENING: CalendarEntry[] = (['EQ', 'FO', 'CDS'] as const).map((s) => ({
  id: null,
  date: '2026-12-09',
  kind: 'SPECIAL_SESSION' as const,
  segments: [s],
  name: 'Evening session',
  note: null,
  opensAt: 18 * 60,
  closesAt: 19 * 60,
  origin: 'owner' as const,
  source: null,
  sourceUrl: null,
}));

function calendar(entries: CalendarEntry[] = []): MarketCalendar {
  const set = curatedHolidays();
  return new MarketCalendar({
    holidays: set.holidays,
    entries: [...set.specials, ...entries],
    holidaySource: 'curated',
    fetchedAt: null,
  });
}

describe('fills plan', () => {
  const cal = calendar();

  it('squares off equity at 15:20 and commodities 15 min before the MCX close', () => {
    expect(squareOffTimes(cal, 'equity', '2026-12-08').map(iso)).toEqual([
      iso(ist('2026-12-08 15:20')),
    ]);
    // Outside US summer time MCX closes at 23:30; inside, at 23:55.
    expect(squareOffTimes(cal, 'commodity', '2026-12-08').map(iso)).toEqual([
      iso(ist('2026-12-08 23:15')),
    ]);
    expect(squareOffTimes(cal, 'commodity', '2026-06-10').map(iso)).toEqual([
      iso(ist('2026-06-10 23:40')),
    ]);
  });

  it('squares off before a special session that closes at another time, and not at 15:20 when nothing trades then', () => {
    const special = calendar(EVENING);
    expect(squareOffTimes(special, 'equity', '2026-12-09').map(iso)).toEqual([
      iso(ist('2026-12-09 18:50')),
    ]);
  });

  it('settles equity derivatives 5 min after the F&O close, commodities 2 min after MCX', () => {
    // F&O trades to 15:45 from 7 Dec 2026, to 15:40 from 3 Aug, to 15:30 before.
    expect(iso(expirySettleTimes('equity', '2026-12-08')[0])).toBe(
      iso(ist('2026-12-08 15:50')),
    );
    expect(iso(expirySettleTimes('equity', '2026-12-04')[0])).toBe(
      iso(ist('2026-12-04 15:45')),
    );
    expect(iso(expirySettleTimes('equity', '2026-07-01')[0])).toBe(
      iso(ist('2026-07-01 15:35')),
    );
    expect(iso(expirySettleTimes('commodity', '2026-12-08')[0])).toBe(
      iso(ist('2026-12-08 23:32')),
    );
    expect(iso(expirySettleTimes('commodity', '2026-06-10')[0])).toBe(
      iso(ist('2026-06-10 23:57')),
    );
  });

  it('lists the runs within the horizon, and finds the latest past one', () => {
    const now = ist('2026-12-08 10:00');
    expect(upcomingRunTimes(cal, 'auto-square', 'equity', now, PLAN_AHEAD_MS).map(iso)).toEqual([
      iso(ist('2026-12-08 15:20')),
    ]);
    const later = ist('2026-12-08 15:25');
    expect(upcomingRunTimes(cal, 'auto-square', 'equity', later, PLAN_AHEAD_MS).map(iso)).toEqual([
      iso(ist('2026-12-09 15:20')),
    ]);
    expect(iso(previousRunAt(cal, 'auto-square', 'equity', later)!)).toBe(
      iso(ist('2026-12-08 15:20')),
    );
    expect(iso(previousRunAt(cal, 'auto-square', 'equity', now)!)).toBe(
      iso(ist('2026-12-07 15:20')),
    );
    // Exactly at the instant it counts as past (made up if it has no record).
    expect(previousRunAt(cal, 'auto-square', 'equity', ist('2026-12-08 15:20'))).toBe(
      ist('2026-12-08 15:20'),
    );
  });

  it('knows when trading next opens after a run', () => {
    // Tuesday: CDS and the equity pre-open start at 09:00 next morning.
    expect(iso(nextOpenAfter(cal, 'equity', ist('2026-12-08 15:20'))!)).toBe(
      iso(ist('2026-12-09 09:00')),
    );
    // Friday: Monday morning.
    expect(iso(nextOpenAfter(cal, 'equity', ist('2026-12-11 15:20'))!)).toBe(
      iso(ist('2026-12-14 09:00')),
    );
    expect(iso(nextOpenAfter(cal, 'commodity', ist('2026-12-08 23:15'))!)).toBe(
      iso(ist('2026-12-09 09:00')),
    );
    // An evening special session opens again the same day.
    expect(iso(nextOpenAfter(calendar(EVENING), 'equity', ist('2026-12-09 15:20'))!)).toBe(
      iso(ist('2026-12-09 18:00')),
    );
  });

  it('makes up a missed run only until the market opens again', () => {
    const at = ist('2026-12-08 15:20');
    expect(catchUpDue(cal, 'equity', at, ist('2026-12-08 15:25'))).toBe(true);
    expect(catchUpDue(cal, 'equity', at, ist('2026-12-08 22:00'))).toBe(true);
    expect(catchUpDue(cal, 'equity', at, ist('2026-12-09 08:59'))).toBe(true);
    expect(catchUpDue(cal, 'equity', at, ist('2026-12-09 09:00'))).toBe(false);
    expect(catchUpDue(cal, 'equity', at, ist('2026-12-09 12:00'))).toBe(false);
    // Over a weekend.
    const friday = ist('2026-12-11 15:45');
    expect(catchUpDue(cal, 'equity', friday, ist('2026-12-13 20:00'))).toBe(true);
    expect(catchUpDue(cal, 'equity', friday, ist('2026-12-14 09:00'))).toBe(false);
    // Not before it was due.
    expect(catchUpDue(cal, 'equity', at, ist('2026-12-08 15:19'))).toBe(false);
  });

  it('names each run once, in a form BullMQ accepts', () => {
    const run: FillRun = { kind: 'auto-square', segment: 'equity', at: ist('2026-12-08 15:20') };
    const id = fillRunJobId(run);
    expect(id).toBe('auto-square.equity.2026-12-08.1520');
    expect(id).not.toContain(':');
    expect(`${parseInt(id, 10)}`).not.toBe(id);
    expect(fillRunJobId({ kind: 'expiry-settle', segment: 'commodity', at: ist('2026-12-08 23:32') })).toBe(
      'expiry-settle.commodity.2026-12-08.2332',
    );
  });

  it('retries a square-off 6 times 2 min apart and a settlement 3 times 5 min apart', () => {
    const now = ist('2026-12-08 10:00');
    const square = fillRunOptions({ kind: 'auto-square', segment: 'equity', at: ist('2026-12-08 15:20') }, now);
    expect(square).toMatchObject({
      jobId: 'auto-square.equity.2026-12-08.1520',
      delay: 5 * 60 * 60_000 + 20 * 60_000,
      attempts: 6,
      backoff: { type: 'fixed', delay: 120_000 },
      removeOnComplete: { age: KEEP_RUNS_SECONDS },
      removeOnFail: { age: KEEP_RUNS_SECONDS },
    });
    const settle = fillRunOptions({ kind: 'expiry-settle', segment: 'equity', at: ist('2026-12-08 15:45') }, ist('2026-12-08 16:00'));
    expect(settle).toMatchObject({ delay: 0, attempts: 3, backoff: { type: 'fixed', delay: 300_000 } });
    // Kept longer than the catch-up look-back, so a run is never made up twice.
    expect(KEEP_RUNS_SECONDS).toBeGreaterThan(7 * 86_400);
  });

  it('checks a run is still on the calendar, and its data', () => {
    const special = calendar(EVENING);
    const evening: FillRun = { kind: 'auto-square', segment: 'equity', at: ist('2026-12-09 18:50') };
    expect(isPlanned(special, evening)).toBe(true);
    // The owner removed the session: its square-off is no longer planned.
    expect(isPlanned(cal, evening)).toBe(false);
    expect(isPlanned(cal, { ...evening, at: ist('2026-12-09 15:20') })).toBe(true);
    expect(isPlanned(cal, { ...evening, at: ist('2026-12-09 15:21') })).toBe(false);

    expect(isFillRun({ kind: 'auto-square', segment: 'equity', at: ist('2026-12-09 15:20') })).toBe(true);
    expect(isFillRun({ kind: 'fill', segment: 'equity', at: ist('2026-12-09 15:20') })).toBe(false);
    expect(isFillRun({ kind: 'auto-square', segment: 'fx', at: ist('2026-12-09 15:20') })).toBe(false);
    expect(isFillRun({ kind: 'auto-square', segment: 'equity', at: ist('2026-12-09 15:20') + 1 })).toBe(false);
    expect(isFillRun(null)).toBe(false);
  });
});

function makeProcessor(opts: {
  square?: () => Promise<{ cancelled: number; squared: number; failed: number }>;
  settle?: () => Promise<any>;
  cal?: MarketCalendar;
}) {
  const cal = opts.cal ?? calendar();
  const autoSquare = { run: jest.fn(opts.square ?? (async () => ({ cancelled: 0, squared: 2, failed: 0 }))) };
  const expiry = {
    run: jest.fn(opts.settle ?? (async () => ({ cancelled: 0, closed: 1, failed: 0, scanned: 3 }))),
  };
  const processor = new FillsProcessor(autoSquare as any, expiry as any, { calendar: () => cal } as any);
  return { processor, autoSquare, expiry };
}

const job = (data: unknown, extra: Record<string, unknown> = {}) =>
  ({ id: 'j1', data, opts: { attempts: 6, backoff: { type: 'fixed', delay: 120_000 } }, attemptsMade: 0, ...extra }) as any;

describe('fills processor', () => {
  const square: FillRun = { kind: 'auto-square', segment: 'equity', at: ist('2026-12-08 15:20') };
  const settle: FillRun = { kind: 'expiry-settle', segment: 'commodity', at: ist('2026-12-08 23:32') };

  afterEach(() => jest.restoreAllMocks());

  it('runs a square-off and returns what it did', async () => {
    const { processor, autoSquare } = makeProcessor({});
    await expect(processor.process(job(square))).resolves.toEqual({ cancelled: 0, squared: 2, failed: 0 });
    // With the end of the run's trading day (currency's 17:00 close).
    expect(autoSquare.run).toHaveBeenCalledWith('equity', ist('2026-12-08 17:00'));
  });

  it('fails a square-off that left positions open, so BullMQ runs it again', async () => {
    const { processor } = makeProcessor({ square: async () => ({ cancelled: 0, squared: 1, failed: 2 }) });
    await expect(processor.process(job(square))).rejects.toThrow('2 position(s) still open');
  });

  it('fails a run that throws (the database down, say)', async () => {
    const { processor } = makeProcessor({
      square: async () => {
        throw new Error('db down');
      },
    });
    await expect(processor.process(job(square))).rejects.toThrow('db down');
  });

  it('settles expiries, and retries one that could not start or left contracts open', async () => {
    const ok = makeProcessor({});
    await expect(ok.processor.process(job(settle))).resolves.toMatchObject({ closed: 1 });
    // As of the run's own day.
    expect(ok.expiry.run).toHaveBeenCalledWith('commodity', '2026-12-08');

    const notReady = makeProcessor({ settle: async () => ({ cancelled: 0, closed: 0, failed: 0, scanned: 0, skipped: 'not-ready' }) });
    await expect(notReady.processor.process(job(settle))).rejects.toThrow('scrip master is not loaded');
    const busy = makeProcessor({ settle: async () => ({ cancelled: 0, closed: 0, failed: 0, scanned: 0, skipped: 'busy' }) });
    await expect(busy.processor.process(job(settle))).rejects.toThrow('in progress');
    const left = makeProcessor({ settle: async () => ({ cancelled: 0, closed: 2, failed: 1, scanned: 3 }) });
    await expect(left.processor.process(job(settle))).rejects.toThrow('1 contract(s) not settled');
  });

  it('skips a run the calendar no longer has', async () => {
    const { processor, autoSquare } = makeProcessor({});
    const gone: FillRun = { kind: 'auto-square', segment: 'equity', at: ist('2026-12-09 18:50') };
    await expect(processor.process(job(gone))).resolves.toEqual({ skipped: 'not on the calendar' });
    expect(autoSquare.run).not.toHaveBeenCalled();
  });

  it('fails bad job data for good', async () => {
    const { processor } = makeProcessor({});
    await expect(processor.process(job({ kind: 'nope' }))).rejects.toBeInstanceOf(UnrecoverableError);
  });

  it('logs a retry as a warning and the last failure as an error', () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const { processor } = makeProcessor({});
    processor.onFailed(job(square, { attemptsMade: 1, delay: 120_000 }), new Error('2 position(s) still open'));
    expect(warn).toHaveBeenCalledWith(
      'Auto-square (equity) for 2026-12-08 15:20 IST: 2 position(s) still open; trying again in 2 min (run 2 of 6)',
    );
    processor.onFailed(job(square, { attemptsMade: 6, finishedOn: Date.now() }), new Error('1 position(s) still open'));
    expect(error).toHaveBeenCalledWith(
      'Auto-square (equity) for 2026-12-08 15:20 IST gave up after 6 run(s): 1 position(s) still open',
    );
    // A run cut short too often by restarts fails before its last attempt.
    processor.onFailed(job(square, { attemptsMade: 0, finishedOn: Date.now() }), new Error('job stalled more than allowable limit'));
    expect(error).toHaveBeenLastCalledWith(
      'Auto-square (equity) for 2026-12-08 15:20 IST gave up after 0 run(s): job stalled more than allowable limit',
    );
  });
});

/** The BullMQ calls the scheduler makes: add (a no-op for a known id) and getJobState. */
class FakeQueue {
  jobs = new Map<string, { name: string; data: FillRun; opts: any; state: string }>();
  failAdds = false;
  async add(name: string, data: FillRun, opts: any) {
    if (this.failAdds) throw new Error('connect ECONNREFUSED 127.0.0.1:6379');
    const id = opts.jobId as string;
    if (!this.jobs.has(id)) {
      this.jobs.set(id, { name, data, opts, state: opts.delay > 0 ? 'delayed' : 'waiting' });
    }
    return { id };
  }
  async getJobState(id: string) {
    return this.jobs.get(id)?.state ?? 'unknown';
  }
}

describe('fills scheduler', () => {
  const cal = calendar();
  const make = (queue = new FakeQueue()) => ({
    queue,
    scheduler: new FillsScheduler(queue as any, { calendar: () => cal } as any),
  });

  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  it("queues the day's runs ahead, and planning again adds nothing", async () => {
    const { queue, scheduler } = make();
    const now = ist('2026-12-08 10:00');
    await scheduler.plan(now);
    const ids = [...queue.jobs.keys()].sort();
    expect(ids).toEqual([
      'auto-square.commodity.2026-12-08.2315',
      'auto-square.equity.2026-12-08.1520',
      'expiry-settle.commodity.2026-12-08.2332',
      'expiry-settle.equity.2026-12-08.1550',
    ]);
    const square = queue.jobs.get('auto-square.equity.2026-12-08.1520')!;
    expect(square.name).toBe('auto-square');
    expect(square.data).toEqual({ kind: 'auto-square', segment: 'equity', at: ist('2026-12-08 15:20') });
    expect(square.opts.delay).toBe(ist('2026-12-08 15:20') - now);
    expect(square.state).toBe('delayed');

    await scheduler.plan(now + 15 * 60_000);
    expect(queue.jobs.size).toBe(4);
  });

  it('makes up a run the API was down for, while the market is still shut', async () => {
    const { queue, scheduler } = make();
    const warn = Logger.prototype.warn as jest.Mock;
    // Down from 15:10 to 15:25: nothing for 15:20 on the queue.
    await scheduler.plan(ist('2026-12-08 15:25'));
    const missed = queue.jobs.get('auto-square.equity.2026-12-08.1520');
    expect(missed).toBeDefined();
    expect(missed!.opts.delay).toBe(0);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('Auto-square (equity) for 2026-12-08 15:20 IST has no record'));
    // Tomorrow's is queued too (it falls within 26 hours).
    expect(queue.jobs.has('auto-square.equity.2026-12-09.1520')).toBe(true);
  });

  it("doesn't repeat a run that happened, or make one up after the market reopened", async () => {
    const queue = new FakeQueue();
    queue.jobs.set('auto-square.equity.2026-12-08.1520', {
      name: 'auto-square',
      data: { kind: 'auto-square', segment: 'equity', at: ist('2026-12-08 15:20') },
      opts: {},
      state: 'completed',
    });
    const { scheduler } = make(queue);
    await scheduler.plan(ist('2026-12-08 15:40'));
    expect(queue.jobs.get('auto-square.equity.2026-12-08.1520')!.state).toBe('completed');

    const fresh = make();
    // Back at 09:30 next morning: yesterday's runs are not made up.
    await fresh.scheduler.plan(ist('2026-12-09 09:30'));
    expect([...fresh.queue.jobs.keys()].some((id) => id.includes('2026-12-08'))).toBe(false);
  });

  it('never rejects when Redis is down, and tries again a minute later', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask'] });
    const queue = new FakeQueue();
    queue.failAdds = true;
    const { scheduler } = make(queue);
    const warn = Logger.prototype.warn as jest.Mock;
    await expect(scheduler.plan(ist('2026-12-08 10:00'))).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("Couldn't plan the fills queue"));
    queue.failAdds = false;
    jest.advanceTimersByTime(PLAN_RETRY_MS);
    await Promise.resolve();
    // The retry plans from the (fake) clock's now; any run it queues is fine.
    await new Promise((r) => jest.requireActual<typeof globalThis>('timers').setImmediate(r));
    expect(queue.jobs.size).toBeGreaterThan(0);
    scheduler.onModuleDestroy();
  });
});
