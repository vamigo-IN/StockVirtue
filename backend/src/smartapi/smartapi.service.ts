import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AxiosError } from 'axios';
import { AppConfig, SmartApiConfig } from '../config/configuration';
import { PriceBasis } from '../corporate-actions/price-basis';
import { RedisService } from '../redis/redis.service';
import { AccountLogger, BrokerAccount, BrokerHttp } from './broker-account';
import {
  BrokerAccountInfo,
  BrokerCredentials,
  BrokerStrategy,
  PRIMARY_BROKER_ID,
  brokerPickOrder,
  envBrokerLabel,
  serviceOfBucket,
} from './broker-accounts';
import {
  BrokerAccountRefused,
  BrokerAccountsService,
} from './broker-accounts.service';
import {
  BrokerBreaker,
  BrokerCall,
  BrokerRefused,
  isBrokerUnavailable,
} from './smartapi.breaker';
import { SmartApiClient, smartApiHttp } from './smartapi.client';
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

/** How often the saved accounts are read again (a change made here applies at once). */
const ACCOUNTS_SYNC_MS = 60_000;
/** The console's "Check" on one account, at most this often. */
const CHECK_GAP_MS = 10_000;
/** What "Check" asks for: the Nifty 50 index. */
const CHECK_LTP: LtpRequest = {
  exchange: 'NSE',
  tradingsymbol: 'Nifty 50',
  symboltoken: '99926000',
};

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

/** An account the live price feed may connect with. */
export interface FeedTarget {
  accountId: string;
  apiKey: string;
  clientCode: string;
}

/** The account carrying the live price feed, signed in (see `feedSession`). */
export interface FeedSession extends FeedTarget {
  label: string;
  feedToken: string;
}

/** One account's state, for the admin console. */
export interface BrokerAccountStatus {
  id: string;
  signedIn: boolean;
  sessionTtlSeconds: number | null;
  carriesFeed: boolean;
  lanes: ReturnType<SmartApiRateLimiter['status']> | null;
  pauses: ReturnType<BrokerBreaker['status']>;
  lastOkAt: number | null;
  lastError: { at: number; text: string } | null;
}

/**
 * The broker answered, but has nothing for it now: its marketData endpoints
 * (PCR, F&O gainers / losers, OI buildup) say "No data available" before the
 * market opens. Not a failure: `cached` serves the last good answer if there
 * is a recent one, otherwise `empty`, kept as briefly as any answer.
 */
class BrokerNoData extends Error {
  constructor(
    message: string,
    readonly empty: unknown,
  ) {
    super(message);
    this.name = 'BrokerNoData';
  }
}

/** A marketData answer that only says there's no data (yet). */
function isNoData(data: { message?: unknown; errorcode?: unknown }): boolean {
  const message = typeof data.message === 'string' ? data.message.trim() : '';
  return /^no data available/i.test(message) || data.errorcode === 'AB9019';
}

/** An account that can't sign in was asked for a session. */
class CantSignIn extends Error {
  constructor(label: string) {
    super(
      `The SmartAPI account “${label}” can’t sign in (its PIN or TOTP secret is missing).`,
    );
    this.name = 'CantSignIn';
  }
}

/**
 * Every SmartAPI call: sessions, pacing, pauses after a refusal, a short
 * response cache, and the account each call goes to.
 *
 * There may be several accounts (see broker-accounts.ts). Angel One counts
 * its limits per account, so each one has its own session, pacing and
 * pauses; a call goes to the account the chosen way of picking gives (in
 * order, taking turns, or the one with the most room left), among those set
 * to serve that kind of call, and when that account is full for the moment,
 * paused after a refusal, or can't sign in, to the next. With one account
 * (the .env's, as before) everything works exactly as it always has.
 */
@Injectable()
export class SmartApiService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(SmartApiService.name);
  private readonly cfg: SmartApiConfig;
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
  /** Pauses the .env account's lanes after the broker refuses one (see BrokerBreaker). */
  private readonly breaker: BrokerBreaker;
  private pacingTimer: NodeJS.Timeout | null = null;
  private syncTimer: NodeJS.Timeout | null = null;
  private unsubscribe: (() => void) | null = null;

  /** The .env's account (SMARTAPI_KEY…), always there. */
  private readonly primary: BrokerAccount;
  /** The other accounts that can sign in, by id. */
  private readonly others = new Map<string, BrokerAccount>();
  /** The accounts in the saved order. */
  private accounts: BrokerAccount[];
  private strategy: BrokerStrategy = 'failover';
  /** Round-robin turns, per kind of call. */
  private readonly turns = new Map<RateBucket, number>();
  /** The account the live price feed is on (set by SmartApiWsService). */
  private feedAccountId: string | null = null;
  private readonly accountListeners = new Set<() => void>();
  private readonly lastCheck = new Map<string, number>();

  constructor(
    config: ConfigService<AppConfig, true>,
    private readonly redis: RedisService,
    private readonly client: SmartApiClient,
    private readonly limiter: SmartApiRateLimiter,
    /** The saved accounts; without it (unit tests) only the .env account is used. */
    @Optional() private readonly registry?: BrokerAccountsService,
    /** Stocks that split lately, whose price may still be the old one. */
    @Optional() private readonly basis?: PriceBasis,
  ) {
    this.cfg = config.get('smartapi', { infer: true });
    let primary: BrokerAccount | null = null;
    this.breaker = new BrokerBreaker(
      new AccountLogger(
        SmartApiService.name,
        () => primary?.label ?? envBrokerLabel(0),
        () => this.several(),
      ),
    );
    primary = new BrokerAccount(
      PRIMARY_BROKER_ID,
      envBrokerLabel(0),
      {
        apiKey: this.cfg.apiKey ?? '',
        clientCode: this.cfg.clientCode ?? '',
        pin: this.cfg.pin ?? '',
        totpSecret: this.cfg.totpSecret ?? '',
      },
      this.client.http,
      this.limiter,
      this.breaker,
      SESSION_KEY,
      PACING_KEY,
    );
    this.primary = primary;
    this.accounts = [primary];
  }

  async onModuleInit() {
    if (this.registry) {
      try {
        await this.syncAccounts();
      } catch (err) {
        this.logger.warn(
          `Couldn't read the SmartAPI accounts: ${(err as Error).message}`,
        );
      }
      this.unsubscribe = this.registry.onChange(() => void this.resync());
      this.syncTimer = setInterval(() => void this.resync(), ACCOUNTS_SYNC_MS);
      this.syncTimer.unref?.();
    }
    // Before any broker call, the login included. (The other accounts' were
    // taken up as they were set up, in syncAccounts: a second time would
    // count their last minute twice.)
    await this.restorePacingOf(this.primary);
    this.pacingTimer = setInterval(
      () => void this.savePacing(),
      PACING_SAVE_MS,
    );
    this.pacingTimer.unref?.();
    const signIn = this.accounts.filter((a) => a.enabled && this.canTry(a));
    if (signIn.length === 0) {
      this.logger.warn(
        this.accounts.length > 1
          ? 'No active SmartAPI account can sign in — skipping auto-login'
          : 'SMARTAPI_PIN not set — skipping auto-login',
      );
      return;
    }
    const [first, ...rest] = signIn;
    try {
      await this.sessionOf(first);
      this.logger.log(
        this.several()
          ? `SmartAPI session ready (${first.label})`
          : 'SmartAPI session ready',
      );
    } catch (err) {
      this.logger.error(
        `SmartAPI auto-login failed${this.several() ? ` (${first.label})` : ''}: ${(err as Error).message}`,
      );
    }
    // The others sign in in the background (each logs its own failure).
    for (const account of rest) {
      void this.sessionOf(account).then(
        () => this.logger.log(`SmartAPI session ready (${account.label})`),
        (err: unknown) =>
          this.logger.error(
            `SmartAPI auto-login failed (${account.label}): ${(err as Error).message}`,
          ),
      );
    }
  }

  async onModuleDestroy() {
    if (this.pacingTimer) clearInterval(this.pacingTimer);
    this.pacingTimer = null;
    if (this.syncTimer) clearInterval(this.syncTimer);
    this.syncTimer = null;
    this.unsubscribe?.();
    await this.savePacing();
  }

  // ─── Accounts ───────────────────────────────────────────────────

  /** True with more than one account that may be used. */
  private several(): boolean {
    let n = 0;
    for (const a of this.accounts) if (a.enabled && a.canSignIn) n++;
    return n > 1;
  }

  /**
   * Whether signing in to `account` is worth trying. The .env account is
   * tried whenever SMARTAPI_PIN is set, as it always was; the others need
   * all four keys.
   */
  private canTry(account: BrokerAccount): boolean {
    return account === this.primary ? !!account.creds.pin : account.canSignIn;
  }

  private all(): BrokerAccount[] {
    return [this.primary, ...this.others.values()];
  }

  private async resync(): Promise<void> {
    try {
      await this.syncAccounts();
    } catch (err) {
      this.logger.warn(
        `Couldn't apply the SmartAPI accounts: ${(err as Error).message}`,
      );
    }
  }

  /**
   * Brings the accounts in line with the saved list: names, order, services,
   * paused or not. An account whose keys changed starts afresh (a new client
   * and session; its pacing is kept when it's still the same Angel One
   * account). Accounts that can't sign in are left out.
   */
  private async syncAccounts(): Promise<void> {
    if (!this.registry) return;
    const snap = await this.registry.current();
    const next: BrokerAccount[] = [];
    const keep = new Set<string>();
    for (const info of snap.accounts) {
      if (info.id === PRIMARY_BROKER_ID) {
        this.applyInfo(this.primary, info);
        next.push(this.primary);
        continue;
      }
      if (!info.creds) continue;
      keep.add(info.id);
      let account = this.others.get(info.id);
      if (account && !account.sameCreds(info.creds)) {
        account = this.replaced(account, info.creds);
        this.others.set(info.id, account);
      }
      if (!account) {
        account = this.newAccount(info.id, info.label, info.creds);
        this.others.set(info.id, account);
        await this.restorePacingOf(account);
      }
      this.applyInfo(account, info);
      next.push(account);
    }
    for (const id of [...this.others.keys()]) {
      if (!keep.has(id)) this.others.delete(id);
    }
    // The .env account is always there, used or not.
    if (!next.includes(this.primary)) this.primary.enabled = false;
    this.accounts = next.length > 0 ? next : [this.primary];
    this.strategy = snap.strategy;
    for (const listener of this.accountListeners) {
      try {
        listener();
      } catch (err) {
        this.logger.warn(
          `A SmartAPI accounts listener failed: ${(err as Error).message}`,
        );
      }
    }
  }

  private applyInfo(account: BrokerAccount, info: BrokerAccountInfo): void {
    account.label = info.label;
    account.enabled = info.enabled;
    account.services = new Set(info.services);
  }

  private newAccount(
    id: string,
    label: string,
    creds: BrokerCredentials,
    carry?: { limiter: SmartApiRateLimiter; breaker: BrokerBreaker },
  ): BrokerAccount {
    // Named by its id, so the name stays right once its keys change (the
    // breaker then carries over to a new BrokerAccount).
    const breaker =
      carry?.breaker ??
      new BrokerBreaker(
        new AccountLogger(
          SmartApiService.name,
          () => this.others.get(id)?.label ?? label,
          () => true,
        ),
      );
    return new BrokerAccount(
      id,
      label,
      creds,
      smartApiHttp(creds.apiKey),
      carry?.limiter ?? new SmartApiRateLimiter(),
      breaker,
      `${SESSION_KEY}:${id}`,
      `${PACING_KEY}:${id}`,
    );
  }

  /** The account with new keys: a fresh client and session. */
  private replaced(
    old: BrokerAccount,
    creds: BrokerCredentials,
  ): BrokerAccount {
    const sameAccount = old.creds.clientCode === creds.clientCode;
    void this.redis.client.del(old.sessionKey).catch(() => undefined);
    this.logger.log(
      `SmartAPI account “${old.label}”: keys changed, signing in afresh`,
    );
    return this.newAccount(
      old.id,
      old.label,
      creds,
      sameAccount ? { limiter: old.limiter, breaker: old.breaker } : undefined,
    );
  }

  /** Calls `listener` after the accounts change (the live feed may have to move). */
  onAccountsChanged(listener: () => void): () => void {
    this.accountListeners.add(listener);
    return () => this.accountListeners.delete(listener);
  }

  /** Accounts that may be used now: active, and able to sign in (or the .env's, as before). */
  private usable(): BrokerAccount[] {
    return this.accounts.filter(
      (a) => a.enabled && (a.canSignIn || a === this.primary),
    );
  }

  /**
   * The accounts to try for one call on `bucket`, best first. Only those
   * set to serve its kind of call (and, for the website, set to serve it);
   * if none is, any account. With one, that's it; with several, the chosen
   * way of picking orders those that can take the call now.
   */
  private order(bucket: RateBucket): BrokerAccount[] {
    const usable = this.usable();
    const service = serviceOfBucket(bucket);
    const website = currentBrokerLane() === 'website';
    const fit = usable.filter(
      (a) => a.serves(service) && (!website || a.serves('website')),
    );
    const pool = fit.length > 0 ? fit : usable;
    if (pool.length <= 1) return pool.length === 1 ? pool : [this.primary];
    const now = Date.now();
    let turn = 0;
    if (this.strategy === 'round-robin') {
      turn = this.turns.get(bucket) ?? 0;
      this.turns.set(bucket, (turn + 1) % 1_000_000);
    }
    return brokerPickOrder(
      pool.map((account, index) => ({
        account,
        index,
        waitMs: this.waitOn(account, bucket, now),
        hourLeft: account.limiter.hourLeft(bucket, now),
      })),
      this.strategy,
      turn,
    );
  }

  /** How long a call on `bucket` would wait on `account` (null: it can't take it now). */
  private waitOn(
    account: BrokerAccount,
    bucket: RateBucket,
    now: number,
  ): number | null {
    if (account.breaker.blocked(bucket, now)) return null;
    if (!account.sessionCache && account.breaker.blocked('login', now)) {
      return null;
    }
    return account.limiter.peek(bucket, now);
  }

  /** Whether a call that failed on one account may go to the next. */
  private passOn(err: unknown): boolean {
    return (
      isBrokerUnavailable(err) ||
      err instanceof CantSignIn ||
      err instanceof ServiceUnavailableException
    );
  }

  // ─── Pacing across restarts ─────────────────────────────────────

  /**
   * Takes up the broker pacing the previous process saved for `account`:
   * each lane's last minute and hourly budget, and any pause after a
   * refusal. In memory only, every restart (a deploy, a crash) began a fresh
   * hour, so a few restarts within one could take the account over Angel
   * One's hourly limit, and a restart during a block called the broker
   * straight away. Once per account and process: the last minute's calls
   * are added to what's there.
   */
  private async restorePacingOf(account: BrokerAccount): Promise<void> {
    try {
      const raw = await this.redis.client.get(account.pacingKey);
      if (!raw) return;
      const saved = JSON.parse(raw) as { lanes?: unknown; pauses?: unknown };
      account.limiter.restore(saved.lanes);
      account.breaker.restore(saved.pauses);
      this.logger.log(
        account === this.primary
          ? 'Broker pacing taken up from before the restart'
          : `Broker pacing taken up from before the restart (${account.label})`,
      );
    } catch (err) {
      this.logger.warn(
        `Couldn't take up the broker pacing from before the restart: ${(err as Error).message}`,
      );
    }
  }

  /** Saves the pacing for the next process (every few seconds, and at shutdown). */
  private async savePacing(): Promise<void> {
    for (const account of this.all()) {
      try {
        await this.redis.client.set(
          account.pacingKey,
          JSON.stringify({
            lanes: account.limiter.pacing(),
            pauses: account.breaker.snapshot(),
          }),
          'EX',
          PACING_TTL_SECONDS,
        );
      } catch {
        // Redis unreachable: the next save tries again. Pacing in memory is
        // unaffected; only a restart meanwhile would lose it.
      }
    }
  }

  // ─── Sessions ───────────────────────────────────────────────────

  generateTotp(): string {
    return totp(this.cfg.totpSecret);
  }

  /** Whether some account can sign in (the live feed needs one). */
  canStream(): boolean {
    return this.accounts.some((a) => a.enabled && this.canTry(a));
  }

  async getStatus(): Promise<SessionStatus> {
    const order = this.usable();
    const feed = order.find((a) => a.id === this.feedAccountId);
    for (const account of feed ? [feed, ...order] : order) {
      const cached = await this.redis.client.get(account.sessionKey);
      if (!cached) continue;
      const session = JSON.parse(cached) as LoginData;
      const ttl = await this.redis.client.ttl(account.sessionKey);
      return {
        authenticated: true,
        ttlSeconds: ttl,
        feedTokenAvailable: Boolean(session.feedToken),
      };
    }
    return { authenticated: false };
  }

  /** The .env account's session (signing in if needed). */
  async getValidSession(): Promise<LoginData> {
    return this.sessionOf(this.primary);
  }

  /**
   * The account the live price feed should use, signed in: the first
   * active one set to carry it (any active one if none is), skipping those
   * in `avoid` (the feed failed on them lately) unless nothing else signs
   * in. Throws the first account's failure when none can.
   */
  async feedSession(avoid?: ReadonlySet<string>): Promise<FeedSession> {
    const pool = this.feedPool();
    const ordered = [
      ...pool.filter((a) => !avoid?.has(a.id)),
      ...pool.filter((a) => avoid?.has(a.id)),
    ];
    let first: Error | undefined;
    for (const account of ordered) {
      try {
        const session = await this.sessionOf(account);
        return {
          accountId: account.id,
          label: account.label,
          apiKey: account.creds.apiKey,
          clientCode: account.creds.clientCode,
          feedToken: session.feedToken,
        };
      } catch (err) {
        first ??= err instanceof Error ? err : new Error(String(err));
      }
    }
    throw first ?? new CantSignIn(this.primary.label);
  }

  /**
   * The account the live feed would pick first now, with the keys it would
   * connect with (so a change of keys moves the feed too).
   */
  preferredFeed(avoid?: ReadonlySet<string>): FeedTarget | null {
    const pool = this.feedPool();
    const account = pool.find((a) => !avoid?.has(a.id)) ?? pool[0];
    return account
      ? {
          accountId: account.id,
          apiKey: account.creds.apiKey,
          clientCode: account.creds.clientCode,
        }
      : null;
  }

  /** The live feed says which account it's on (shown in the console). */
  noteFeedAccount(id: string | null): void {
    this.feedAccountId = id;
  }

  private feedPool(): BrokerAccount[] {
    const usable = this.usable();
    const fit = usable.filter((a) => a.serves('feed'));
    const pool = fit.length > 0 ? fit : usable;
    return pool.length > 0 ? pool : [this.primary];
  }

  private async sessionOf(account: BrokerAccount): Promise<LoginData> {
    const c = account.sessionCache;
    if (c && Date.now() - c.at < SESSION_CACHE_MS) return c.data;
    const cached = await this.redis.client.get(account.sessionKey);
    if (cached) {
      const data = JSON.parse(cached) as LoginData;
      account.sessionCache = { data, at: Date.now() };
      return data;
    }
    return this.login(account);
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
            if (!(err instanceof BrokerNoData)) this.noteStale(err);
            return good.value as T;
          }
          if (err instanceof BrokerNoData) {
            this.remember(key, { at: Date.now(), ttlMs, value: err.empty });
            return err.empty as T;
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

  private login(account: BrokerAccount): Promise<LoginData> {
    if (account.loginInFlight) return account.loginInFlight;
    if (!account.creds.pin) {
      if (account === this.primary) {
        throw new ServiceUnavailableException('SMARTAPI_PIN not configured');
      }
      throw new CantSignIn(account.label);
    }
    account.loginInFlight = this.doLogin(account).finally(() => {
      account.loginInFlight = null;
    });
    return account.loginInFlight;
  }

  private async doLogin(account: BrokerAccount): Promise<LoginData> {
    const code = totp(account.creds.totpSecret);
    const call = await this.brokerSlot(account, 'login');
    let data: SmartApiResponse<LoginData>;
    try {
      ({ data } = await account.http.post<SmartApiResponse<LoginData>>(
        '/rest/auth/angelbroking/user/v1/loginByPassword',
        {
          clientcode: account.creds.clientCode,
          password: account.creds.pin,
          totp: code,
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
      account.lastError = {
        at: Date.now(),
        text: failure.message.slice(0, 300),
      };
      // Never tried again at once: every API call would retry it, and a run
      // of failed logins can get the account locked. The login lane pauses
      // (30 s, then longer) and one trial login then checks again.
      const retryInMs = account.breaker.refused(
        call,
        `the login failed (${failure.message})`,
      );
      throw new BrokerRefused('login', failure.message, retryInMs, {
        cause: err,
      });
    }
    account.breaker.succeeded(call);
    await this.redis.client.set(
      account.sessionKey,
      JSON.stringify(data.data),
      'EX',
      SESSION_TTL_SECONDS,
    );
    account.sessionCache = { data: data.data, at: Date.now() };
    this.logger.log(
      this.several()
        ? `SmartAPI login succeeded (${account.label})`
        : 'SmartAPI login succeeded',
    );
    return data.data;
  }

  // ─── The calls ──────────────────────────────────────────────────

  async getLtp(req: LtpRequest): Promise<LtpData> {
    const data = await this.callAuthed('ltp', (jwt, http) =>
      this.ltpCall(jwt, http, req),
    );
    return this.basis?.quote(req.exchange, req.symboltoken, data) ?? data;
  }

  private async ltpCall(
    jwt: string,
    http: BrokerHttp,
    req: LtpRequest,
  ): Promise<LtpData> {
    const { data } = await http.post<SmartApiResponse<LtpData>>(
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
  }

  /** Candles, with those from before a split in the new shares (PriceBasis). */
  async getCandles(req: CandleRequest): Promise<CandleRow[]> {
    const rows = await this.candles(req);
    return this.basis?.candles(req.exchange, req.symboltoken, rows) ?? rows;
  }

  private candles(req: CandleRequest): Promise<CandleRow[]> {
    const sig =
      `c:${req.exchange}:${req.symboltoken}:${req.interval}` +
      `:${req.fromdate}:${req.todate}`;
    return this.cached<CandleRow[]>(
      sig,
      CANDLE_CACHE_MS,
      () =>
        this.callAuthed('candles', async (jwt, http) => {
          const { data } = await http.post<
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
  // A stock that split today and hasn't traded since comes back at the new
  // price (PriceBasis), read after the cache so a split shows at once.
  async getMultiQuote(
    exchangeTokens: Record<string, string[]>,
    mode: QuoteMode = 'OHLC',
    cache = true,
  ): Promise<MultiQuoteFetched[]> {
    const rows = await this.multiQuote(exchangeTokens, mode, cache);
    const basis = this.basis;
    return basis && basis.size > 0
      ? rows.map((q) => basis.quote(q.exchange, q.symbolToken, q))
      : rows;
  }

  private async multiQuote(
    exchangeTokens: Record<string, string[]>,
    mode: QuoteMode,
    cache: boolean,
  ): Promise<MultiQuoteFetched[]> {
    const nonEmpty = Object.fromEntries(
      Object.entries(exchangeTokens).filter(([, v]) => v.length > 0),
    );
    if (Object.keys(nonEmpty).length === 0) return [];
    const run = () =>
      this.callAuthed('quote', async (jwt, http) => {
        const { data } = await http.post<SmartApiResponse<MultiQuoteData>>(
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
        this.callAuthed('candles', async (jwt, http) => {
          const { data } = await http.post<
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
        this.callAuthed('marketData', async (jwt, http) => {
          const { data } = await http.post<
            SmartApiResponse<GainersLosersRow[]>
          >(
            '/rest/secure/angelbroking/marketData/v1/gainersLosers',
            { datatype, expirytype },
            { headers: { Authorization: `Bearer ${jwt}` } },
          );
          if (!data.status) {
            if (isNoData(data)) {
              throw new BrokerNoData(
                `SmartAPI gainers-losers: ${data.message}`,
                [],
              );
            }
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
        this.callAuthed('marketData', async (jwt, http) => {
          const { data } = await http.post<SmartApiResponse<OIBuildupRow[]>>(
            '/rest/secure/angelbroking/marketData/v1/OIBuildup',
            { datatype, expirytype },
            { headers: { Authorization: `Bearer ${jwt}` } },
          );
          if (!data.status) {
            if (isNoData(data)) {
              throw new BrokerNoData(
                `SmartAPI OI-buildup: ${data.message}`,
                [],
              );
            }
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
        this.callAuthed('marketData', async (jwt, http) => {
          const { data } = await http.get<SmartApiResponse<PutCallRatioRow[]>>(
            '/rest/secure/angelbroking/marketData/v1/putCallRatio',
            { headers: { Authorization: `Bearer ${jwt}` } },
          );
          if (!data.status) {
            if (isNoData(data)) {
              throw new BrokerNoData(`SmartAPI PCR: ${data.message}`, []);
            }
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
        this.callAuthed('marketData', async (jwt, http) => {
          const { data } = await http.post<SmartApiResponse<OptionGreekRow[]>>(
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
    return this.callAuthed('margin', async (jwt, http) => {
      const { data } = await http.post<SmartApiResponse<MarginPreview>>(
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

  /**
   * Runs one call on the best account for it (see `order`). When that
   * account can't take it (its lane full or paused, Angel One refusing it,
   * or it can't sign in), the next one tries; the first such refusal is
   * thrown when none can. Any other failure is the call's own and ends it.
   */
  private async callAuthed<T>(
    bucket: RateBucket,
    fn: (jwt: string, http: BrokerHttp) => Promise<T>,
  ): Promise<T> {
    const order = this.order(bucket);
    if (order.length <= 1) return this.callOn(order[0], bucket, fn);
    let refused: Error | undefined;
    for (const account of order) {
      try {
        return await this.callOn(account, bucket, fn);
      } catch (err) {
        if (!this.passOn(err)) throw err;
        // passOn accepts only Error kinds.
        refused ??= err as Error;
      }
    }
    throw refused ?? new Error('No SmartAPI account could take the call.');
  }

  private async callOn<T>(
    account: BrokerAccount,
    bucket: RateBucket,
    fn: (jwt: string, http: BrokerHttp) => Promise<T>,
  ): Promise<T> {
    // One retry, after a fresh login, when the session has expired (401).
    // None when the broker refuses us for the rate: retrying (three times a
    // call, as we used to) only kept its block going. The lane pauses
    // instead, and its calls fail at once until a trial call gets through
    // (BrokerBreaker).
    for (let relogged = false; ; relogged = true) {
      const session = await this.sessionOf(account);
      const call = await this.brokerSlot(account, bucket);
      try {
        const value = await fn(session.jwtToken, account.http);
        account.breaker.succeeded(call);
        account.lastOkAt = Date.now();
        return value;
      } catch (err) {
        if (this.isRateLimitError(err)) {
          // Logged once by the breaker, not once per call.
          const retryInMs = account.breaker.refused(
            call,
            'Angel One refused them for exceeding its rate limit',
          );
          const message =
            err instanceof AxiosError
              ? `SmartAPI ${httpFailure(err)}`
              : (err as Error).message;
          account.lastError = { at: Date.now(), text: message.slice(0, 300) };
          throw new BrokerRefused(bucket, message, retryInMs, { cause: err });
        }
        // Any other answer shows the lane isn't blocked; no answer at all
        // (a timeout, a dropped connection) says nothing either way.
        if (err instanceof AxiosError && !err.response) {
          account.breaker.ended(call);
        } else {
          account.breaker.succeeded(call);
        }
        // Expired session — drop the cache, re-login, retry once.
        if (
          !relogged &&
          err instanceof AxiosError &&
          err.response?.status === 401
        ) {
          this.logger.warn(
            this.several()
              ? `SmartAPI 401 — clearing cached session and retrying (${account.label})`
              : 'SmartAPI 401 — clearing cached session and retrying',
          );
          account.sessionCache = null;
          await this.redis.client.del(account.sessionKey);
          await this.login(account);
          continue;
        }
        if (err instanceof AxiosError) {
          const message = `SmartAPI ${httpFailure(err)}`;
          account.lastError = { at: Date.now(), text: message.slice(0, 300) };
          this.logger.error(message);
          throw new Error(message, { cause: err });
        }
        throw err;
      }
    }
  }

  /**
   * A slot for one broker call on `bucket` of `account`: cleared by its
   * breaker (throws BrokerPaused while the lane is paused), then paced by
   * its limiter (throws BrokerBusy, or WebsiteShareFull for the website,
   * when full).
   */
  private async brokerSlot(
    account: BrokerAccount,
    bucket: RateBucket,
  ): Promise<BrokerCall> {
    const call = account.breaker.enter(bucket);
    try {
      await account.limiter.acquire(bucket);
      // The lane may have been paused while this call waited for its slot.
      account.breaker.recheck(call);
    } catch (err) {
      account.breaker.ended(call);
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

  // ─── The admin console ──────────────────────────────────────────

  /** Each account's session, pacing and pauses now. */
  async accountsStatus(): Promise<BrokerAccountStatus[]> {
    const now = Date.now();
    return Promise.all(
      this.all().map(async (account) => {
        let signedIn: boolean;
        let ttl: number | null = null;
        try {
          const [raw, left] = await Promise.all([
            this.redis.client.get(account.sessionKey),
            this.redis.client.ttl(account.sessionKey),
          ]);
          signedIn = !!raw;
          ttl = left > 0 ? left : null;
        } catch {
          signedIn = !!account.sessionCache;
        }
        return {
          id: account.id,
          signedIn,
          sessionTtlSeconds: ttl,
          carriesFeed: account.id === this.feedAccountId,
          lanes:
            typeof account.limiter.status === 'function'
              ? account.limiter.status(now)
              : null,
          pauses: account.breaker.status(now),
          lastOkAt: account.lastOkAt,
          lastError: account.lastError,
        };
      }),
    );
  }

  /**
   * The console's "Check": signs the account in when it has no session, then
   * asks Angel One for the Nifty 50 price through it. Says what happened;
   * throws BrokerAccountRefused (with Angel One's words) when it fails.
   */
  async checkAccount(id: string): Promise<string> {
    let account = this.all().find((a) => a.id === id);
    if (!account) {
      // Saved a moment ago, perhaps: read the list again.
      await this.resync();
      account = this.all().find((a) => a.id === id);
    }
    if (!account) {
      throw new BrokerAccountRefused(
        'That account isn’t in use: it may be missing a key. Edit it and save its keys again.',
      );
    }
    if (!account.canSignIn) {
      throw new BrokerAccountRefused(
        'It can’t sign in: its PIN or TOTP secret is missing.',
      );
    }
    const now = Date.now();
    if (now - (this.lastCheck.get(id) ?? 0) < CHECK_GAP_MS) {
      throw new BrokerAccountRefused(
        'This account was checked a moment ago. Wait a few seconds.',
      );
    }
    this.lastCheck.set(id, now);
    const hadSession = !!(await this.redis.client
      .get(account.sessionKey)
      .catch(() => null));
    try {
      const ltp = await this.callOn(account, 'ltp', (jwt, http) =>
        this.ltpCall(jwt, http, CHECK_LTP),
      );
      const price = Number(ltp?.ltp);
      const answer = Number.isFinite(price)
        ? `Angel One answered: Nifty 50 at ${price.toLocaleString('en-IN')}.`
        : 'Angel One answered.';
      return hadSession ? answer : `Signed in. ${answer}`;
    } catch (err) {
      throw new BrokerAccountRefused(
        `Angel One didn’t answer through this account: ${(err as Error).message}`,
      );
    }
  }
}
