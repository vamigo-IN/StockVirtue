import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AxiosError } from 'axios';
import { AppConfig, SmartApiConfig } from '../config/configuration';
import { RedisService } from '../redis/redis.service';
import { BrokerBreaker, BrokerCall, BrokerRefused } from './smartapi.breaker';
import { SmartApiClient } from './smartapi.client';
import { totp } from './totp';
import {
  currentBrokerLane,
  RateBucket,
  shareRefusal,
  SmartApiRateLimiter,
  WebsiteShareFull,
} from './smartapi.rate-limiter';
import {
  CandleOIRow,
  CandleRequest,
  CandleRow,
  ExpiryBucket,
  GainersLosersRow,
  GainersLosersType,
  LoginData,
  LtpData,
  LtpRequest,
  MarginPosition,
  MarginPreview,
  MultiQuoteData,
  MultiQuoteFetched,
  OIBuildupRow,
  OIBuildupType,
  OptionGreekRow,
  PutCallRatioRow,
  QuoteMode,
  SessionStatus,
  SmartApiResponse,
} from './smartapi.types';

const SESSION_KEY = 'smartapi:session';
// Refresh well before the ~28h jwt lifetime.
const SESSION_TTL_SECONDS = 4 * 60 * 60;

// In-process TTLs (ms) for the read-only caches. Kept short so data stays
// fresh — the live tick feed (WebSocket) is the real-time path; these caches
// only front the REST calls used for initial paint / analytics, whose job is
// to keep us well under the shared account's rate limit.
const QUOTE_CACHE_MS = 2_000;
const CANDLE_CACHE_MS = 15_000;
// A candle answer with no rows is kept only this long, so a gap upstream
// doesn't stick, while a burst of identical requests still shares one call.
const EMPTY_CANDLE_CACHE_MS = 3_000;
// One warn line per instrument and interval with no rows, at most this often.
const EMPTY_CANDLE_LOG_MS = 10 * 60_000;
const MARKETDATA_CACHE_MS = 5_000;
const PCR_CACHE_MS = 10_000;
const SESSION_CACHE_MS = 60_000;
// The response cache holds at most this many answers (the oldest go first),
// and drops expired ones every 30 s. It used to sweep only past 5,000, and
// candle keys change every minute, so it grew to hundreds of MB.
const CACHE_MAX_ENTRIES = 3_000;
const CACHE_SWEEP_MS = 30_000;
// When the broker can't answer (a lane paused after a refusal, a full lane,
// an error), charts and the F&O analytics fall back to their last good answer
// up to this old, instead of coming back empty. Never quotes: prices must be
// fresh.
const CANDLE_STALE_MS = 15 * 60_000;
const MARKETDATA_STALE_MS = 5 * 60_000;
const LAST_GOOD_MAX_ENTRIES = 500;

/** How long a candle answer is kept: briefly when it has no rows. */
const candleKeepMs = (rows: unknown[]) =>
  rows.length > 0 ? CANDLE_CACHE_MS : EMPTY_CANDLE_CACHE_MS;

/** A cached call's fallback: its last good answer, under `key`, up to `maxAgeMs` old. */
interface StaleFallback {
  key: string;
  maxAgeMs: number;
}

/**
 * The last-good key of a candle request: instrument, interval and span, on
 * the day it ends. Callers ask for "the last N hours" (the hours come from a
 * fixed ladder), so the same chart asked for a few minutes later, with its
 * window moved on, finds the earlier answer.
 */
function candleFallback(prefix: string, req: CandleRequest): StaleFallback {
  const at = (s: string) => Date.parse(`${s.replace(' ', 'T')}Z`);
  const span = (at(req.todate) - at(req.fromdate)) / 60_000;
  const which = Number.isFinite(span)
    ? `${span}:${req.todate.slice(0, 10)}`
    : `${req.fromdate}:${req.todate}`;
  return {
    key: `${prefix}:${req.exchange}:${req.symboltoken}:${req.interval}:${which}`,
    maxAgeMs: CANDLE_STALE_MS,
  };
}

/** An answer worth falling back to: not an empty list. */
const hasRows = (value: unknown) => !Array.isArray(value) || value.length > 0;

/** "HTTP 403: <body>" for a failed broker request (the error itself when there's no body). */
function httpFailure(err: AxiosError): string {
  const body = err.response?.data
    ? JSON.stringify(err.response.data)
    : err.message;
  return `HTTP ${err.response?.status ?? '?'}: ${body}`;
}

/** Drops a map's oldest (first inserted) entries until it holds at most `max`. */
function dropOldest<V>(map: Map<string, V>, max: number): void {
  while (map.size > max) {
    const first = map.keys().next();
    if (first.done) return;
    map.delete(first.value);
  }
}

/** Where the broker pacing is kept across restarts (see `restorePacing`). */
const PACING_KEY = 'smartapi:pacing';
const PACING_SAVE_MS = 5_000;
/** A little over an hour: older pacing no longer limits anything. */
const PACING_TTL_SECONDS = 3_700;

@Injectable()
export class SmartApiService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(SmartApiService.name);
  private readonly cfg: SmartApiConfig;
  private loginInFlight: Promise<LoginData> | null = null;
  // In-memory mirror of the Redis session so the hot path doesn't do a Redis
  // round-trip on every SmartAPI call.
  private sessionCache: { data: LoginData; at: number } | null = null;
  // Response micro-cache + in-flight coalescing map (see `cached`). The cache
  // is kept in the order answers came in, so the cap drops the oldest.
  private readonly cache = new Map<
    string,
    { at: number; ttlMs: number; value: unknown }
  >();
  private sweptAt = 0;
  private readonly inflight = new Map<string, Promise<unknown>>();
  /** Last good answers of the calls that may fall back to one (see `cached`). */
  private readonly lastGood = new Map<string, { at: number; value: unknown }>();
  /** Fallback answers served since the last log line (written at most once a minute). */
  private staleServed = 0;
  private staleLoggedAt = 0;
  /** When each "EX:token INTERVAL" last logged a candle answer with no rows. */
  private readonly emptyCandleLog = new Map<string, number>();
  /** Pauses a lane after the broker refuses it (see BrokerBreaker). */
  private readonly breaker = new BrokerBreaker(this.logger);
  private pacingTimer: NodeJS.Timeout | null = null;

  constructor(
    config: ConfigService<AppConfig, true>,
    private readonly redis: RedisService,
    private readonly client: SmartApiClient,
    private readonly limiter: SmartApiRateLimiter,
  ) {
    this.cfg = config.get('smartapi', { infer: true });
  }

  async onModuleInit() {
    // Before any broker call, the login included.
    await this.restorePacing();
    this.pacingTimer = setInterval(
      () => void this.savePacing(),
      PACING_SAVE_MS,
    );
    this.pacingTimer.unref?.();
    if (!this.cfg.pin) {
      this.logger.warn('SMARTAPI_PIN not set — skipping auto-login');
      return;
    }
    try {
      await this.getValidSession();
      this.logger.log('SmartAPI session ready');
    } catch (err) {
      this.logger.error(
        `SmartAPI auto-login failed: ${(err as Error).message}`,
      );
    }
  }

  async onModuleDestroy() {
    if (this.pacingTimer) clearInterval(this.pacingTimer);
    this.pacingTimer = null;
    await this.savePacing();
  }

  /**
   * Takes up the broker pacing the previous process saved: each lane's last
   * minute and hourly budget, and any pause after a refusal. In memory only,
   * every restart (a deploy, a crash) began a fresh hour, so a few restarts
   * within one could take the account over Angel One's hourly limit, and a
   * restart during a block called the broker straight away.
   */
  private async restorePacing(): Promise<void> {
    try {
      const raw = await this.redis.client.get(PACING_KEY);
      if (!raw) return;
      const saved = JSON.parse(raw) as { lanes?: unknown; pauses?: unknown };
      this.limiter.restore(saved.lanes);
      this.breaker.restore(saved.pauses);
      this.logger.log('Broker pacing taken up from before the restart');
    } catch (err) {
      this.logger.warn(
        `Couldn't take up the broker pacing from before the restart: ${(err as Error).message}`,
      );
    }
  }

  /** Saves the pacing for the next process (every few seconds, and at shutdown). */
  private async savePacing(): Promise<void> {
    try {
      await this.redis.client.set(
        PACING_KEY,
        JSON.stringify({
          lanes: this.limiter.pacing(),
          pauses: this.breaker.snapshot(),
        }),
        'EX',
        PACING_TTL_SECONDS,
      );
    } catch {
      // Redis unreachable: the next save tries again. Pacing in memory is
      // unaffected; only a restart meanwhile would lose it.
    }
  }

  generateTotp(): string {
    return totp(this.cfg.totpSecret);
  }

  async getStatus(): Promise<SessionStatus> {
    const cached = await this.redis.client.get(SESSION_KEY);
    if (!cached) return { authenticated: false };
    const session = JSON.parse(cached) as LoginData;
    const ttl = await this.redis.client.ttl(SESSION_KEY);
    return {
      authenticated: true,
      ttlSeconds: ttl,
      feedTokenAvailable: Boolean(session.feedToken),
    };
  }

  async getValidSession(): Promise<LoginData> {
    const c = this.sessionCache;
    if (c && Date.now() - c.at < SESSION_CACHE_MS) return c.data;
    const cached = await this.redis.client.get(SESSION_KEY);
    if (cached) {
      const data = JSON.parse(cached) as LoginData;
      this.sessionCache = { data, at: Date.now() };
      return data;
    }
    return this.login();
  }

  /** TTL micro-cache + in-flight coalescing: repeated OR concurrent calls for
   *  the same key share a single upstream request. This is the main lever for
   *  keeping the shared SmartAPI account under its rate limit — shared reads
   *  (indices, movers, greeks, a chart everyone opens) collapse to one call
   *  instead of one-per-user, so the limiter almost never has to queue.
   *  `keepMs` may shorten the TTL for a given answer (empty candles).
   *  With `stale`, a failed call falls back to the last good answer kept
   *  under `stale.key` (up to `stale.maxAgeMs` old), except when the
   *  website's share refused it: that answer must stay a refusal (B3). The
   *  fallback is returned, never cached as fresh, so the broker is asked
   *  again next time (a paused lane says no without calling it). */
  private async cached<T>(
    key: string,
    ttlMs: number,
    fn: () => Promise<T>,
    opts: { keepMs?: (value: T) => number; stale?: StaleFallback } = {},
  ): Promise<T> {
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.at < hit.ttlMs) return hit.value as T;
    // B3: a website call may share an app call's request, never the reverse,
    // so an app call never waits in, or is refused by, the website's share.
    const website = currentBrokerLane() === 'website';
    const pending =
      this.inflight.get(key) ??
      (website ? this.inflight.get(`web:${key}`) : undefined);
    if (pending) {
      return (website ? shareRefusal(pending) : pending) as Promise<T>;
    }
    const slot = website ? `web:${key}` : key;
    const { keepMs, stale } = opts;
    const p = fn()
      .then(
        (value) => {
          this.remember(key, {
            at: Date.now(),
            ttlMs: keepMs ? keepMs(value) : ttlMs,
            value,
          });
          if (stale && hasRows(value)) this.rememberGood(stale.key, value);
          return value;
        },
        (err: unknown) => {
          const good =
            stale && !(err instanceof WebsiteShareFull)
              ? this.lastGood.get(stale.key)
              : undefined;
          if (stale && good && Date.now() - good.at <= stale.maxAgeMs) {
            this.noteStale(err);
            return good.value as T;
          }
          throw err;
        },
      )
      .finally(() => this.inflight.delete(slot));
    this.inflight.set(slot, p);
    return p;
  }

  /** Caches an answer: expired answers are swept every 30 s, and the oldest dropped past the cap. */
  private remember(
    key: string,
    entry: { at: number; ttlMs: number; value: unknown },
  ): void {
    // Re-inserted, so the map stays in the order answers came in.
    this.cache.delete(key);
    this.cache.set(key, entry);
    const now = entry.at;
    if (now - this.sweptAt >= CACHE_SWEEP_MS) {
      this.sweptAt = now;
      for (const [k, v] of this.cache) {
        if (now - v.at >= v.ttlMs) this.cache.delete(k);
      }
      const oldest = now - Math.max(CANDLE_STALE_MS, MARKETDATA_STALE_MS);
      for (const [k, v] of this.lastGood) {
        if (v.at < oldest) this.lastGood.delete(k);
      }
    }
    dropOldest(this.cache, CACHE_MAX_ENTRIES);
  }

  private rememberGood(key: string, value: unknown): void {
    this.lastGood.delete(key);
    this.lastGood.set(key, { at: Date.now(), value });
    dropOldest(this.lastGood, LAST_GOOD_MAX_ENTRIES);
  }

  /** Counts a fallback answer; logs the count at most once a minute. */
  private noteStale(err: unknown): void {
    this.staleServed += 1;
    const now = Date.now();
    if (now - this.staleLoggedAt < 60_000) return;
    this.logger.warn(
      `Served ${this.staleServed} last good chart/F&O answer(s) since the ` +
        `last report, as the broker couldn't answer (${(err as Error)?.message ?? String(err)}).`,
    );
    this.staleServed = 0;
    this.staleLoggedAt = now;
  }

  private login(): Promise<LoginData> {
    if (this.loginInFlight) return this.loginInFlight;
    if (!this.cfg.pin) {
      throw new ServiceUnavailableException('SMARTAPI_PIN not configured');
    }
    this.loginInFlight = this.doLogin().finally(() => {
      this.loginInFlight = null;
    });
    return this.loginInFlight;
  }

  private async doLogin(): Promise<LoginData> {
    const totp = this.generateTotp();
    const call = await this.brokerSlot('login');
    let data: SmartApiResponse<LoginData>;
    try {
      ({ data } = await this.client.http.post<SmartApiResponse<LoginData>>(
        '/rest/auth/angelbroking/user/v1/loginByPassword',
        {
          clientcode: this.cfg.clientCode,
          password: this.cfg.pin,
          totp,
        },
      ));
      if (!data.status) {
        throw new Error(
          `SmartAPI login rejected: ${data.message} (${data.errorcode})`,
        );
      }
    } catch (err) {
      const failure =
        err instanceof AxiosError
          ? new Error(`SmartAPI login ${httpFailure(err)}`, { cause: err })
          : (err as Error);
      // Never tried again at once: every API call would retry it, and a run
      // of failed logins can get the account locked. The login lane pauses
      // (30 s, then longer) and one trial login then checks again.
      const retryInMs = this.breaker.refused(
        call,
        `the login failed (${failure.message})`,
      );
      throw new BrokerRefused('login', failure.message, retryInMs, {
        cause: err,
      });
    }
    this.breaker.succeeded(call);
    await this.redis.client.set(
      SESSION_KEY,
      JSON.stringify(data.data),
      'EX',
      SESSION_TTL_SECONDS,
    );
    this.sessionCache = { data: data.data, at: Date.now() };
    this.logger.log('SmartAPI login succeeded');
    return data.data;
  }

  async getLtp(req: LtpRequest): Promise<LtpData> {
    return this.callAuthed('ltp', async (jwt) => {
      const { data } = await this.client.http.post<SmartApiResponse<LtpData>>(
        '/rest/secure/angelbroking/order/v1/getLtpData',
        req,
        { headers: { Authorization: `Bearer ${jwt}` } },
      );
      if (!data.status) {
        throw new Error(
          `SmartAPI LTP error: ${data.message} (${data.errorcode})`,
        );
      }
      return data.data;
    });
  }

  async getCandles(req: CandleRequest): Promise<CandleRow[]> {
    const sig =
      `c:${req.exchange}:${req.symboltoken}:${req.interval}` +
      `:${req.fromdate}:${req.todate}`;
    return this.cached<CandleRow[]>(
      sig,
      CANDLE_CACHE_MS,
      () =>
        this.callAuthed('candles', async (jwt) => {
          const { data } = await this.client.http.post<
            SmartApiResponse<CandleRow[] | null>
          >('/rest/secure/angelbroking/historical/v1/getCandleData', req, {
            headers: { Authorization: `Bearer ${jwt}` },
          });
          if (!data.status) {
            throw new Error(
              `SmartAPI candles error: ${data.message} (${data.errorcode})`,
            );
          }
          return this.candleRows(req, data.data);
        }),
      { keepMs: candleKeepMs, stale: candleFallback('c', req) },
    );
  }

  /**
   * The rows of a candle answer the broker called a success. One with no
   * rows (data null or []) is logged, once per instrument and interval every
   * 10 minutes, since nothing else would show it: the chart just comes back
   * empty.
   */
  private candleRows<T>(req: CandleRequest, rows: T[] | null | undefined): T[] {
    if (Array.isArray(rows) && rows.length > 0) return rows;
    const key = `${req.exchange}:${req.symboltoken} ${req.interval}`;
    const now = Date.now();
    const last = this.emptyCandleLog.get(key);
    if (last === undefined || now - last >= EMPTY_CANDLE_LOG_MS) {
      if (this.emptyCandleLog.size >= 500) this.emptyCandleLog.clear();
      this.emptyCandleLog.set(key, now);
      const data = Array.isArray(rows) ? '[]' : 'null';
      this.logger.warn(
        `SmartAPI candles: no rows for ${key} ` +
          `${req.fromdate} to ${req.todate} (data ${data})`,
      );
    }
    return [];
  }

  // Bulk quote — up to ~50 tokens per call, grouped by exchange. `cache`
  // defaults on; pass false where a fresh price matters (e.g. an order fill).
  async getMultiQuote(
    exchangeTokens: Record<string, string[]>,
    mode: QuoteMode = 'OHLC',
    cache = true,
  ): Promise<MultiQuoteFetched[]> {
    const nonEmpty = Object.fromEntries(
      Object.entries(exchangeTokens).filter(([, v]) => v.length > 0),
    );
    if (Object.keys(nonEmpty).length === 0) return [];
    const run = () =>
      this.callAuthed('quote', async (jwt) => {
        const { data } = await this.client.http.post<
          SmartApiResponse<MultiQuoteData>
        >(
          '/rest/secure/angelbroking/market/v1/quote/',
          { mode, exchangeTokens: nonEmpty },
          { headers: { Authorization: `Bearer ${jwt}` } },
        );
        if (!data.status) {
          throw new Error(
            `SmartAPI multi-quote error: ${data.message} (${data.errorcode})`,
          );
        }
        return data.data.fetched;
      });
    if (!cache) return run();
    // Cache/coalesce by (mode + exact token set): identical requests — which
    // is exactly what many users loading the same indices/movers/chain do —
    // share one upstream call within the TTL window.
    const sig =
      `mq:${mode}|` +
      Object.keys(nonEmpty)
        .sort()
        .map((e) => `${e}:${[...nonEmpty[e]].sort().join(',')}`)
        .join('|');
    return this.cached(sig, QUOTE_CACHE_MS, run);
  }

  /** Candles with open-interest column appended — F&O only. */
  async getCandlesWithOI(req: CandleRequest): Promise<CandleOIRow[]> {
    const sig =
      `coi:${req.exchange}:${req.symboltoken}:${req.interval}` +
      `:${req.fromdate}:${req.todate}`;
    return this.cached<CandleOIRow[]>(
      sig,
      CANDLE_CACHE_MS,
      () =>
        this.callAuthed('candles', async (jwt) => {
          const { data } = await this.client.http.post<
            SmartApiResponse<CandleOIRow[] | null>
          >(
            '/rest/secure/angelbroking/historical/v1/getCandleData',
            { ...req, oi: true },
            { headers: { Authorization: `Bearer ${jwt}` } },
          );
          if (!data.status) {
            throw new Error(
              `SmartAPI candles-OI error: ${data.message} (${data.errorcode})`,
            );
          }
          return this.candleRows(req, data.data);
        }),
      { keepMs: candleKeepMs, stale: candleFallback('coi', req) },
    );
  }

  /** Top % price / OI gainers or losers, segmented by expiry bucket. */
  async getGainersLosers(
    datatype: GainersLosersType,
    expirytype: ExpiryBucket = 'NEAR',
  ): Promise<GainersLosersRow[]> {
    const key = `gl:${datatype}:${expirytype}`;
    return this.cached(
      key,
      MARKETDATA_CACHE_MS,
      () =>
        this.callAuthed('marketData', async (jwt) => {
          const { data } = await this.client.http.post<
            SmartApiResponse<GainersLosersRow[]>
          >(
            '/rest/secure/angelbroking/marketData/v1/gainersLosers',
            { datatype, expirytype },
            { headers: { Authorization: `Bearer ${jwt}` } },
          );
          if (!data.status) {
            throw new Error(
              `SmartAPI gainers-losers error: ${data.message} (${data.errorcode})`,
            );
          }
          return data.data ?? [];
        }),
      { stale: { key, maxAgeMs: MARKETDATA_STALE_MS } },
    );
  }

  /** OI buildup classification (Long Built Up, Short Covering, etc.). */
  async getOIBuildup(
    datatype: OIBuildupType,
    expirytype: ExpiryBucket = 'NEAR',
  ): Promise<OIBuildupRow[]> {
    const key = `oib:${datatype}:${expirytype}`;
    return this.cached(
      key,
      MARKETDATA_CACHE_MS,
      () =>
        this.callAuthed('marketData', async (jwt) => {
          const { data } = await this.client.http.post<
            SmartApiResponse<OIBuildupRow[]>
          >(
            '/rest/secure/angelbroking/marketData/v1/OIBuildup',
            { datatype, expirytype },
            { headers: { Authorization: `Bearer ${jwt}` } },
          );
          if (!data.status) {
            throw new Error(
              `SmartAPI OI-buildup error: ${data.message} (${data.errorcode})`,
            );
          }
          return data.data ?? [];
        }),
      { stale: { key, maxAgeMs: MARKETDATA_STALE_MS } },
    );
  }

  /** Put-Call Ratio across F&O underlyings. */
  async getPutCallRatio(): Promise<PutCallRatioRow[]> {
    return this.cached(
      'pcr',
      PCR_CACHE_MS,
      () =>
        this.callAuthed('marketData', async (jwt) => {
          const { data } = await this.client.http.get<
            SmartApiResponse<PutCallRatioRow[]>
          >('/rest/secure/angelbroking/marketData/v1/putCallRatio', {
            headers: { Authorization: `Bearer ${jwt}` },
          });
          if (!data.status) {
            throw new Error(
              `SmartAPI PCR error: ${data.message} (${data.errorcode})`,
            );
          }
          return data.data ?? [];
        }),
      { stale: { key: 'pcr', maxAgeMs: MARKETDATA_STALE_MS } },
    );
  }

  /** Official option greeks + IV for every live contract of an underlying at
   *  one expiry (expirydate as "DDMMMYYYY", e.g. "25JAN2025"). */
  async getOptionGreeks(
    name: string,
    expirydate: string,
  ): Promise<OptionGreekRow[]> {
    const key = `greek:${name}:${expirydate}`;
    return this.cached(
      key,
      MARKETDATA_CACHE_MS,
      () =>
        this.callAuthed('marketData', async (jwt) => {
          const { data } = await this.client.http.post<
            SmartApiResponse<OptionGreekRow[]>
          >(
            '/rest/secure/angelbroking/marketData/v1/optionGreek',
            { name, expirydate },
            { headers: { Authorization: `Bearer ${jwt}` } },
          );
          if (!data.status) {
            throw new Error(
              `SmartAPI option-greeks error: ${data.message} (${data.errorcode})`,
            );
          }
          return data.data ?? [];
        }),
      { stale: { key, maxAgeMs: MARKETDATA_STALE_MS } },
    );
  }

  /** SPAN + exposure margin preview for a basket of positions. */
  async getMarginBatch(positions: MarginPosition[]): Promise<MarginPreview> {
    return this.callAuthed('margin', async (jwt) => {
      const { data } = await this.client.http.post<
        SmartApiResponse<MarginPreview>
      >(
        '/rest/secure/angelbroking/margin/v1/batch',
        { positions },
        { headers: { Authorization: `Bearer ${jwt}` } },
      );
      if (!data.status) {
        throw new Error(
          `SmartAPI margin error: ${data.message} (${data.errorcode})`,
        );
      }
      return data.data;
    });
  }

  private async callAuthed<T>(
    bucket: RateBucket,
    fn: (jwt: string) => Promise<T>,
  ): Promise<T> {
    // One retry, after a fresh login, when the session has expired (401).
    // None when the broker refuses us for the rate: retrying (three times a
    // call, as we used to) only kept its block going. The lane pauses
    // instead, and its calls fail at once until a trial call gets through
    // (BrokerBreaker).
    for (let relogged = false; ; relogged = true) {
      const session = await this.getValidSession();
      const call = await this.brokerSlot(bucket);
      try {
        const value = await fn(session.jwtToken);
        this.breaker.succeeded(call);
        return value;
      } catch (err) {
        if (this.isRateLimitError(err)) {
          // Logged once by the breaker, not once per call.
          const retryInMs = this.breaker.refused(
            call,
            'Angel One refused them for exceeding its rate limit',
          );
          throw new BrokerRefused(
            bucket,
            err instanceof AxiosError
              ? `SmartAPI ${httpFailure(err)}`
              : (err as Error).message,
            retryInMs,
            { cause: err },
          );
        }
        // Any other answer shows the lane isn't blocked; no answer at all
        // (a timeout, a dropped connection) says nothing either way.
        if (err instanceof AxiosError && !err.response) {
          this.breaker.ended(call);
        } else {
          this.breaker.succeeded(call);
        }
        // Expired session — drop the cache, re-login, retry once.
        if (
          !relogged &&
          err instanceof AxiosError &&
          err.response?.status === 401
        ) {
          this.logger.warn(
            'SmartAPI 401 — clearing cached session and retrying',
          );
          this.sessionCache = null;
          await this.redis.client.del(SESSION_KEY);
          await this.login();
          continue;
        }
        if (err instanceof AxiosError) {
          const message = `SmartAPI ${httpFailure(err)}`;
          this.logger.error(message);
          throw new Error(message, { cause: err });
        }
        throw err;
      }
    }
  }

  /**
   * A slot for one broker call on `bucket`: cleared by the breaker (throws
   * BrokerPaused while the lane is paused), then paced by the limiter
   * (throws BrokerBusy, or WebsiteShareFull for the website, when full).
   */
  private async brokerSlot(bucket: RateBucket): Promise<BrokerCall> {
    const call = this.breaker.enter(bucket);
    try {
      await this.limiter.acquire(bucket);
      // The lane may have been paused while this call waited for its slot.
      this.breaker.recheck(call);
    } catch (err) {
      this.breaker.ended(call);
      throw err;
    }
    return call;
  }

  /** SmartAPI signals "access rate exceeded" via HTTP 429, or 403 / a
   *  status:false body carrying errorcode AB1004. Detect either shape. */
  private isRateLimitError(err: unknown): boolean {
    if (err instanceof AxiosError) {
      const status = err.response?.status;
      if (status === 429) return true;
      if (status === 403) {
        const body = JSON.stringify(err.response?.data ?? '');
        return /rate|AB1004|access denied/i.test(body);
      }
    }
    if (err instanceof Error) {
      return /exceeding access rate|AB1004|rate limit/i.test(err.message);
    }
    return false;
  }
}
