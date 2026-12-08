/**
 * B3, the website's share of the broker account (local spec, never staged).
 *
 *   cd backend && npx jest src/smartapi/smartapi.rate-limiter.spec.ts
 *
 * Proves the share's caps (quote 2 a second and 120 a minute, candles 1 a
 * second and 40 a minute), the 2 s refusal, that app calls never wait behind
 * website calls (in the limiter and in SmartApiService's shared requests),
 * and that a refused, failed or empty answer is cached for at most 60 s.
 * Also that the broker is only called inside MarketCache.get's loader, which
 * the local harness's call counter relies on to key each call.
 * Every number below is local test data on a faked clock.
 */
import 'reflect-metadata';
import { AsyncLocalStorage } from 'node:async_hooks';
import { Logger } from '@nestjs/common';
import { MarketCache } from '../market-display/market-cache';
import { MarketDataService } from '../market-display/market-data.service';
import {
  type BrokerLane,
  inBrokerLane,
  type RateBucket,
  SmartApiRateLimiter,
  WEBSITE_MAX_WAIT_MS,
  WebsiteShareFull,
} from './smartapi.rate-limiter';
import { SmartApiService } from './smartapi.service';

/** Wednesday 4 Nov 2026, 10:30 IST. */
const T0 = Date.parse('2026-11-04T05:00:00Z');
const DAY = 86_400_000;

let warn: jest.SpyInstance;

beforeEach(() => {
  jest.useFakeTimers({ now: T0 });
  warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  jest.useRealTimers();
  warn.mockRestore();
});

/** Runs the microtasks due now, without moving the clock. */
const settle = () => jest.advanceTimersByTimeAsync(0);

interface Call {
  takenAt: number;
  /** When the call got its slot, or when it was refused. */
  endedAt: number | null;
  refused: boolean;
  error: unknown;
}

/** One acquisition in `lane`; its outcome fills in as the clock moves. */
function take(
  limiter: SmartApiRateLimiter,
  lane: BrokerLane,
  bucket: RateBucket,
): Call {
  const call: Call = {
    takenAt: Date.now(),
    endedAt: null,
    refused: false,
    error: null,
  };
  inBrokerLane(lane, () => limiter.acquire(bucket)).then(
    () => {
      call.endedAt = Date.now();
    },
    (err: unknown) => {
      call.endedAt = Date.now();
      if (err instanceof WebsiteShareFull) call.refused = true;
      else call.error = err;
    },
  );
  return call;
}

const granted = (calls: Call[]) =>
  calls.filter((c) => !c.refused && c.endedAt !== null);

/** The most calls in any window (t − ms, t] that ends at a call. */
function maxInWindow(times: number[], ms: number): number {
  const sorted = [...times].sort((a, b) => a - b);
  let most = 0;
  for (let i = 0, j = 0; i < sorted.length; i++) {
    while (sorted[j] <= sorted[i] - ms) j++;
    most = Math.max(most, i - j + 1);
  }
  return most;
}

describe('SmartApiRateLimiter: the website share (B3)', () => {
  it('refuses at once a website call that would wait more than 2 s', async () => {
    expect(WEBSITE_MAX_WAIT_MS).toBe(2_000);
    const limiter = new SmartApiRateLimiter();
    const calls = Array.from({ length: 10 }, () =>
      take(limiter, 'website', 'quote'),
    );
    await settle();
    // Two a second: slots now, at +1 s and at +2 s; the other four would
    // wait 3 s or more, so they are refused without moving the clock.
    expect(calls.map((c) => c.refused)).toEqual([
      ...Array<boolean>(6).fill(false),
      ...Array<boolean>(4).fill(true),
    ]);
    for (const c of calls.slice(6)) expect(c.endedAt).toBe(T0);
    await jest.advanceTimersByTimeAsync(WEBSITE_MAX_WAIT_MS);
    expect(calls.slice(0, 6).map((c) => (c.endedAt ?? NaN) - T0)).toEqual([
      0, 0, 1000, 1000, 2000, 2000,
    ]);
    expect(calls.every((c) => c.error === null)).toBe(true);
    // The refusals are reported, at most once a minute.
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('quote: at most 2 a second and 120 a minute under steady demand', async () => {
    const limiter = new SmartApiRateLimiter();
    const calls: Call[] = [];
    // Four a second for 70 s: twice what the share allows.
    for (let t = 0; t < 70_000; t += 250) {
      calls.push(take(limiter, 'website', 'quote'));
      await jest.advanceTimersByTimeAsync(250);
    }
    await jest.advanceTimersByTimeAsync(WEBSITE_MAX_WAIT_MS);
    const starts = granted(calls).map((c) => c.endedAt as number);
    expect(maxInWindow(starts, 1000)).toBe(2);
    expect(maxInWindow(starts, 60_000)).toBe(120);
    // The share is used in full, and nobody waits longer than 2 s for it.
    expect(starts.length).toBeGreaterThanOrEqual(140);
    for (const c of granted(calls)) {
      expect((c.endedAt as number) - c.takenAt).toBeLessThanOrEqual(2000);
    }
    const refused = calls.filter((c) => c.refused);
    expect(refused.length).toBeGreaterThan(100);
    for (const c of refused) expect(c.endedAt).toBe(c.takenAt);
    expect(calls.every((c) => c.error === null)).toBe(true);
  });

  it('candles: at most 1 a second and 40 a minute', async () => {
    const limiter = new SmartApiRateLimiter();
    const burst = Array.from({ length: 4 }, () =>
      take(limiter, 'website', 'candles'),
    );
    await settle();
    expect(burst.map((c) => c.refused)).toEqual([false, false, false, true]);
    await jest.advanceTimersByTimeAsync(2000);
    expect(burst.slice(0, 3).map((c) => (c.endedAt ?? NaN) - T0)).toEqual([
      0, 1000, 2000,
    ]);

    // One a second from +3 s: 37 more fill the minute's 40.
    const steady: Call[] = [];
    for (let s = 3; s < 40; s++) {
      await jest.advanceTimersByTimeAsync(T0 + s * 1000 - Date.now());
      steady.push(take(limiter, 'website', 'candles'));
      await settle();
    }
    expect(granted(steady)).toHaveLength(37);
    // At +40 s the 41st would wait until +60 s: refused at once.
    await jest.advanceTimersByTimeAsync(1000);
    const late = take(limiter, 'website', 'candles');
    await settle();
    expect(late.refused).toBe(true);
    // At +58 s the wait is exactly 2 s: granted, starting at +60 s.
    await jest.advanceTimersByTimeAsync(T0 + 58_000 - Date.now());
    const edge = take(limiter, 'website', 'candles');
    await jest.advanceTimersByTimeAsync(2000);
    expect(edge.refused).toBe(false);
    expect(edge.endedAt).toBe(T0 + 60_000);

    const starts = granted([...burst, ...steady, late, edge]).map(
      (c) => c.endedAt as number,
    );
    expect(starts).toHaveLength(41);
    expect(maxInWindow(starts, 1000)).toBe(1);
    expect(maxInWindow(starts, 60_000)).toBe(40);
  });

  it('app calls never wait behind website calls, and are never refused', async () => {
    const limiter = new SmartApiRateLimiter();
    // Six website calls get slots (two now, four waiting up to 2 s), four are refused.
    const web = Array.from({ length: 10 }, () =>
      take(limiter, 'website', 'quote'),
    );
    const app = Array.from({ length: 6 }, () => take(limiter, 'app', 'quote'));
    await settle();
    // Through at once: two website calls and six app calls fill the lane's 8 a second.
    expect(app.map((c) => c.endedAt)).toEqual(Array<number>(6).fill(T0));
    expect(web.filter((c) => c.refused)).toHaveLength(4);
    // With the share full, app calls are paced by the lane alone, never refused.
    const more = Array.from({ length: 20 }, () =>
      take(limiter, 'app', 'quote'),
    );
    await jest.advanceTimersByTimeAsync(5000);
    expect(more.every((c) => !c.refused && c.endedAt !== null)).toBe(true);
    expect([...web, ...app, ...more].every((c) => c.error === null)).toBe(true);
    // Outside any lane a call is an app call.
    await expect(limiter.acquire('quote')).resolves.toBeUndefined();
  });

  it('applies the share to the website lane only, and to quote and candles only', async () => {
    const limiter = new SmartApiRateLimiter();
    const ltp = Array.from({ length: 8 }, () =>
      take(limiter, 'website', 'ltp'),
    );
    await settle();
    expect(ltp.every((c) => c.endedAt === T0 && !c.refused)).toBe(true);
  });
});

/** SmartApiService on a fake broker: every quote call returns one row. */
function smartApi(limiter: SmartApiRateLimiter) {
  const row = { exchange: 'NSE', symbolToken: '1', ltp: 101.5 };
  const post = jest.fn(() =>
    Promise.resolve({ data: { status: true, data: { fetched: [row] } } }),
  );
  const session = { jwtToken: 'jwt', refreshToken: 'r', feedToken: 'f' };
  const redis = {
    client: { get: jest.fn(() => Promise.resolve(JSON.stringify(session))) },
  };
  const config = { get: () => ({ pin: '', clientCode: 'T', totpSecret: '' }) };
  const service = new SmartApiService(
    config as never,
    redis as never,
    { http: { post } } as never,
    limiter,
  );
  return { service, post, row };
}

describe('SmartApiService: shared requests (B3)', () => {
  const tokens = { NSE: ['1'] };

  it('an app call never joins a website request that waits for the share', async () => {
    const limiter = new SmartApiRateLimiter();
    const { service, post, row } = smartApi(limiter);
    // Book the share's next 2 s, so the next website quote call waits 2 s.
    for (let i = 0; i < 4; i++) take(limiter, 'website', 'quote');
    await settle();
    const web = inBrokerLane('website', () => service.getMultiQuote(tokens));
    let appAt: number | null = null;
    const app = inBrokerLane('app', () =>
      service.getMultiQuote(tokens).then((r) => {
        appAt = Date.now();
        return r;
      }),
    );
    await settle();
    expect(appAt).toBe(T0);
    expect(post).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(2000);
    await expect(app).resolves.toEqual({ value: [row], refused: false });
    await expect(web).resolves.toEqual({ value: [row], refused: false });
    expect(post).toHaveBeenCalledTimes(2);
  });

  it('a refusal reaches every website call sharing the request, never an app call', async () => {
    const limiter = new SmartApiRateLimiter();
    const { service, post, row } = smartApi(limiter);
    // The share is booked for the next 2 s: the next website call is refused.
    for (let i = 0; i < 6; i++) take(limiter, 'website', 'quote');
    await settle();
    // Like MarketService, a failed call is left out of the answer.
    const ask = () => service.getMultiQuote(tokens).catch(() => []);
    const web1 = inBrokerLane('website', ask);
    const web2 = inBrokerLane('website', ask); // shares web1's request
    const app = inBrokerLane('app', ask);
    await settle();
    await expect(web1).resolves.toEqual({ value: [], refused: true });
    await expect(web2).resolves.toEqual({ value: [], refused: true });
    await expect(app).resolves.toEqual({ value: [row], refused: false });
    expect(post).toHaveBeenCalledTimes(1); // the app's own request
  });

  it('a website call may share an app request (no share slot spent)', async () => {
    const limiter = new SmartApiRateLimiter();
    const { service, post, row } = smartApi(limiter);
    for (let i = 0; i < 6; i++) take(limiter, 'website', 'quote');
    await settle();
    const app = inBrokerLane('app', () => service.getMultiQuote(tokens));
    const web = inBrokerLane('website', () => service.getMultiQuote(tokens));
    await settle();
    await expect(app).resolves.toEqual({ value: [row], refused: false });
    await expect(web).resolves.toEqual({ value: [row], refused: false });
    expect(post).toHaveBeenCalledTimes(1);
  });
});

/** An in-memory Redis for MarketCache: GET, and SET with EX, on the faked clock. */
function memoryRedis() {
  const store = new Map<string, { value: string; until: number }>();
  return {
    client: {
      get: jest.fn((key: string) => {
        const hit = store.get(key);
        return Promise.resolve(
          hit && hit.until > Date.now() ? hit.value : null,
        );
      }),
      set: jest.fn((key: string, value: string, _ex: string, ttl: number) => {
        store.set(key, { value, until: Date.now() + ttl * 1000 });
        return Promise.resolve('OK');
      }),
    },
  };
}

const CANDLES = [
  { t: T0 - 2 * DAY, o: 10, h: 12, l: 9, c: 11, v: 100 },
  { t: T0 - DAY, o: 11, h: 13, l: 10, c: 12, v: 120 },
];

/**
 * MarketDataService over a fake market service whose broker calls are paced
 * by `limiter` in the caller's lane, as MarketService's are through
 * SmartApiService. Like MarketService, a failed quote batch is left out.
 */
function marketData(limiter: SmartApiRateLimiter) {
  const redis = memoryRedis();
  const cache = new MarketCache(
    redis as never,
    { schedule: jest.fn() } as never,
  );
  const candles = jest.fn();
  const quotes = jest.fn();
  const board = jest.fn();
  const market = {
    getCandles: async () => {
      await limiter.acquire('candles');
      return candles() as unknown;
    },
    getQuotes: async (symbols: string[], exchange: string) => {
      try {
        await limiter.acquire('quote');
      } catch {
        return { exchange, quotes: [], fetchedAt: new Date().toISOString() };
      }
      return quotes(symbols) as unknown;
    },
  };
  const source = {
    webRight: 'LIVE',
    appRight: 'LIVE',
    delayMinutes: 15,
    attribution: 'Test data',
  };
  const data = new MarketDataService(
    {} as never, // prisma
    { all: () => [], delayed: () => null } as never, // nothing curated
    { source: () => Promise.resolve(source) } as never, // config
    cache,
    { allowed: (refs: string[]) => Promise.resolve(new Set(refs)) } as never,
    market as never,
    { getCachedHolidayDates: () => new Set<string>() } as never,
    { nameFor: () => null } as never,
    { getBoard: board } as never,
    { now: () => Date.now() },
  );
  return { data, redis, cache, candles, quotes, board };
}

const CHART_KEY = 'md:pub:v0:chart:NSE:DIXON:1M';

describe('MarketDataService: refused, failed and empty answers (B3)', () => {
  it('keeps a failed chart answer 60 s, not its 30-minute TTL', async () => {
    const { data, redis, candles } = marketData(new SmartApiRateLimiter());
    candles.mockRejectedValue(new Error('SmartAPI HTTP 500'));
    await expect(
      data.chart('public', 'NSE:DIXON', '1M'),
    ).resolves.toMatchObject({ available: false, reason: 'upstream' });
    expect(redis.client.set).toHaveBeenLastCalledWith(
      CHART_KEY,
      'null',
      'EX',
      60,
    );
    await jest.advanceTimersByTimeAsync(59_000);
    await data.chart('web', 'NSE:DIXON', '1M');
    expect(candles).toHaveBeenCalledTimes(1); // still the cached failure
    await jest.advanceTimersByTimeAsync(1_000);
    candles.mockResolvedValue({ interval: 'ONE_DAY', candles: CANDLES });
    await expect(
      data.chart('public', 'NSE:DIXON', '1M'),
    ).resolves.toMatchObject({ available: true });
    expect(candles).toHaveBeenCalledTimes(2);
    expect(redis.client.set).toHaveBeenLastCalledWith(
      CHART_KEY,
      expect.any(String),
      'EX',
      1800,
    );
  });

  it('keeps an empty chart answer 60 s', async () => {
    const { data, redis, candles } = marketData(new SmartApiRateLimiter());
    candles.mockResolvedValue({ interval: 'ONE_DAY', candles: [] });
    await expect(data.chart('app', 'NSE:DIXON', '1M')).resolves.toMatchObject({
      available: false,
      reason: 'upstream',
    });
    expect(redis.client.set).toHaveBeenLastCalledWith(
      CHART_KEY,
      JSON.stringify({ interval: 'ONE_DAY', candles: [] }),
      'EX',
      60,
    );
    await jest.advanceTimersByTimeAsync(60_000);
    await data.chart('app', 'NSE:DIXON', '1M');
    expect(candles).toHaveBeenCalledTimes(2);
  });

  it('keeps a good chart answer for its full TTL', async () => {
    const { data, candles } = marketData(new SmartApiRateLimiter());
    candles.mockResolvedValue({ interval: 'ONE_DAY', candles: CANDLES });
    await data.chart('public', 'NSE:DIXON', '1M');
    await jest.advanceTimersByTimeAsync(61_000);
    await data.chart('public', 'NSE:DIXON', '1M');
    expect(candles).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(1_800_000 - 61_000);
    await data.chart('public', 'NSE:DIXON', '1M');
    expect(candles).toHaveBeenCalledTimes(2);
  });

  it('never caches a refused chart: the website asks again once its share has room', async () => {
    const limiter = new SmartApiRateLimiter();
    const { data, redis, candles } = marketData(limiter);
    candles.mockResolvedValue({ interval: 'ONE_DAY', candles: CANDLES });
    // Book the candle share for the next 2 s (one a second).
    for (let i = 0; i < 3; i++) take(limiter, 'website', 'candles');
    await settle();
    await expect(
      data.chart('public', 'NSE:DIXON', '1M'),
    ).resolves.toMatchObject({ available: false, reason: 'upstream' });
    expect(candles).not.toHaveBeenCalled();
    expect(redis.client.set).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(3_000);
    await expect(
      data.chart('public', 'NSE:DIXON', '1M'),
    ).resolves.toMatchObject({ available: true });
    expect(candles).toHaveBeenCalledTimes(1);
  });

  it("never hands the website's refusal to the app", async () => {
    const limiter = new SmartApiRateLimiter();
    const { data, candles } = marketData(limiter);
    candles.mockResolvedValue({ interval: 'ONE_DAY', candles: CANDLES });
    for (let i = 0; i < 3; i++) take(limiter, 'website', 'candles');
    await settle();
    const web = await data.chart('web', 'NSE:DIXON', '1M');
    const app = await data.chart('app', 'NSE:DIXON', '1M');
    expect(web).toMatchObject({ available: false, reason: 'upstream' });
    expect(app).toMatchObject({ available: true });
    expect(candles).toHaveBeenCalledTimes(1);
  });

  it('leaves a refused stock quote in missing, uncached, and answers the app', async () => {
    const limiter = new SmartApiRateLimiter();
    const { data, redis, quotes } = marketData(limiter);
    quotes.mockResolvedValue({
      exchange: 'NSE',
      quotes: [
        {
          symbol: 'DIXON',
          ltp: 101.5,
          open: 100,
          high: 102,
          low: 99,
          close: 100,
        },
      ],
      fetchedAt: new Date(T0).toISOString(),
    });
    for (let i = 0; i < 6; i++) take(limiter, 'website', 'quote');
    await settle();
    const web = await data.quotes('public', ['NSE:DIXON']);
    expect(web.quotes).toEqual([]);
    expect(web.missing).toEqual(['NSE:DIXON']);
    expect(quotes).not.toHaveBeenCalled();
    expect(redis.client.set).not.toHaveBeenCalled();
    const app = await data.quotes('app', ['NSE:DIXON']);
    expect(app.missing).toEqual([]);
    expect(app.quotes.map((q) => q.ref)).toEqual(['NSE:DIXON']);
    expect(redis.client.set).toHaveBeenLastCalledWith(
      'md:pub:v0:stock:NSE:DIXON',
      expect.any(String),
      'EX',
      15,
    );
  });

  it('keeps an IPO board without all its listing prices 60 s, a full one 600 s', async () => {
    const { data, redis, board } = marketData(new SmartApiRateLimiter());
    const listed = {
      symbol: 'TESTIPO',
      tradeable: true,
      ltp: null as number | null,
    };
    const full = {
      available: true,
      fetchedAt: new Date(T0).toISOString(),
      open: [],
      upcoming: [],
      listingSoon: [],
      recentlyListed: [listed],
    };
    board.mockResolvedValueOnce(full);
    await data.ipos('public');
    expect(redis.client.set).toHaveBeenLastCalledWith(
      'md:pub:v0:ipos',
      expect.any(String),
      'EX',
      60,
    );
    await jest.advanceTimersByTimeAsync(60_000);
    board.mockResolvedValueOnce({
      ...full,
      recentlyListed: [{ ...listed, ltp: 120 }],
    });
    await data.ipos('public');
    expect(board).toHaveBeenCalledTimes(2);
    expect(redis.client.set).toHaveBeenLastCalledWith(
      'md:pub:v0:ipos',
      expect.any(String),
      'EX',
      600,
    );
  });

  it('calls the broker only inside MarketCache.get, so each call fills its key', async () => {
    const { data, cache, candles, quotes } = marketData(
      new SmartApiRateLimiter(),
    );
    // As the local harness's call counter does: each loader runs in a scope
    // named after the key it fills.
    const scope = new AsyncLocalStorage<string>();
    const get = cache.get.bind(cache);
    cache.get = ((key: string, ttl: number, load: () => Promise<unknown>) =>
      get(key, ttl, () => scope.run(key, load))) as MarketCache['get'];
    const seen: (string | undefined)[] = [];
    candles.mockImplementation(() => {
      seen.push(scope.getStore());
      return { interval: 'ONE_DAY', candles: CANDLES };
    });
    quotes.mockImplementation(() => {
      seen.push(scope.getStore());
      return {
        exchange: 'NSE',
        quotes: [],
        fetchedAt: new Date(T0).toISOString(),
      };
    });
    await data.chart('public', 'NSE:DIXON', '1M');
    await data.quotes('app', ['NSE:DIXON']);
    expect(seen).toEqual(['chart:NSE:DIXON:1M', 'stock:NSE:DIXON']);
  });
});
