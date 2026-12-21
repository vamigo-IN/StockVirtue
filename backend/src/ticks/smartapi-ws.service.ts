import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { WebSocket } from 'ws';
import { AppConfig, SmartApiConfig } from '../config/configuration';
import { Exchange } from '../common/exchange';
import { PriceBasis } from '../corporate-actions/price-basis';
import { LivePricesService } from '../smartapi/live-prices.service';
import { FeedTarget, SmartApiService } from '../smartapi/smartapi.service';
import { parseTick } from './tick-parser';
import { TickBusService } from './tick-bus.service';
import {
  EXCHANGE_TO_WS_TYPE,
  PublishedTick,
  WS_TYPE_TO_EXCHANGE,
} from './tick.types';

const WS_URL = 'wss://smartapisocket.angelone.in/smart-stream';
const HEARTBEAT_INTERVAL_MS = 25_000;
const RECONNECT_BASE_MS = 1_000;
const RECONNECT_MAX_MS = 30_000;
const CORRELATION_ID = 'stockvirtue';
/** Most instruments in one subscribe / unsubscribe frame. */
const FRAME_TOKENS = 500;
/**
 * With several SmartAPI accounts: a connection that drops within a minute
 * of connecting (or never connects) is a strike against its account, and
 * three in a row move the feed to the next account for ten minutes.
 */
const QUICK_DROP_MS = 60_000;
const STRIKES_TO_MOVE = 3;
const AVOID_MS = 10 * 60_000;

/**
 * 3 = SnapQuote (quote + 5-level depth + 52-week range + circuit limits), for
 * anything listening on the tick bus: app screens, the order watcher, price
 * alerts, the website. 2 = Quote (price and the day's OHLC, a third of the
 * size, no depth), for the price feed, which only fills LivePricesService.
 */
type FeedMode = 2 | 3;

interface SubscriptionState {
  exchangeType: number;
  token: string;
  /** Listeners on the tick bus. */
  busRefs: number;
  /** In the price feed (setPriceFeed). */
  priced: boolean;
}

@Injectable()
export class SmartApiWsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(SmartApiWsService.name);
  private readonly cfg: SmartApiConfig;
  private ws: WebSocket | null = null;
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private reconnectDelay = RECONNECT_BASE_MS;
  /** What's wanted, by "{exchangeType}:{token}". */
  private readonly subscriptions = new Map<string, SubscriptionState>();
  /** What's subscribed on the current connection, and in which mode. */
  private readonly upstream = new Map<string, FeedMode>();
  private destroyed = false;
  /** Between asking for a session and having a socket. */
  private connecting = false;
  /** The account the socket was opened with, and when it opened (0: not yet). */
  private feedOn: (FeedTarget & { openedAt: number }) | null = null;
  /** Set while the feed closes on purpose to move to another account. */
  private moving = false;
  /** Quick drops in a row, by account. */
  private readonly strikes = new Map<string, number>();
  /** Accounts the feed stays off until then, by account. */
  private readonly avoidUntil = new Map<string, number>();
  private unsubscribe: (() => void) | null = null;

  constructor(
    config: ConfigService<AppConfig, true>,
    private readonly smartapi: SmartApiService,
    private readonly bus: TickBusService,
    private readonly livePrices: LivePricesService,
    @Optional() private readonly basis?: PriceBasis,
  ) {
    this.cfg = config.get('smartapi', { infer: true });
  }

  async onModuleInit() {
    // The SmartAPI accounts can change in the admin console: the feed may
    // have to move, or start once there's an account to sign in with.
    this.unsubscribe = this.smartapi.onAccountsChanged(() =>
      this.accountsChanged(),
    );
    if (!this.isEnabled()) {
      this.logger.warn(
        this.cfg.pin
          ? 'No active SmartAPI account can sign in — skipping tick WS connect'
          : 'SMARTAPI_PIN not set — skipping tick WS connect',
      );
      return;
    }
    void this.connect();
  }

  async onModuleDestroy() {
    this.destroyed = true;
    this.unsubscribe?.();
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.ws?.close();
  }

  /** Whether the feed runs at all (it needs an account that can sign in). */
  isEnabled(): boolean {
    return this.smartapi.canStream();
  }

  async addRef(exchange: Exchange, token: string): Promise<void> {
    const key = this.keyFor(exchange, token);
    this.stateFor(key, exchange, token).busRefs += 1;
    this.sync([key]);
  }

  async removeRef(exchange: Exchange, token: string): Promise<void> {
    const key = this.keyFor(exchange, token);
    const existing = this.subscriptions.get(key);
    if (!existing || existing.busRefs === 0) return;
    existing.busRefs -= 1;
    this.sync([key]);
  }

  /**
   * The instruments the price feed streams, replacing the last set. They go
   * to LivePricesService only; an instrument a screen also listens to keeps
   * streaming in full for that screen.
   */
  setPriceFeed(instruments: { exchange: Exchange; token: string }[]): void {
    const wanted = new Map<string, { exchange: Exchange; token: string }>();
    for (const i of instruments)
      wanted.set(this.keyFor(i.exchange, i.token), i);
    const changed: string[] = [];
    for (const [key, s] of this.subscriptions) {
      if (s.priced && !wanted.has(key)) {
        s.priced = false;
        changed.push(key);
      }
    }
    for (const [key, i] of wanted) {
      const s = this.stateFor(key, i.exchange, i.token);
      if (!s.priced) {
        s.priced = true;
        changed.push(key);
      }
    }
    this.sync(changed);
  }

  /** Instruments a tick-bus listener wants (they come before the price feed). */
  screenCount(): number {
    let n = 0;
    for (const s of this.subscriptions.values()) if (s.busRefs > 0) n += 1;
    return n;
  }

  isConnected(): boolean {
    return this.ws?.readyState === WebSocket.OPEN;
  }

  stats() {
    const screens = this.screenCount();
    return {
      connected: this.isConnected(),
      activeSubscriptions: this.subscriptions.size,
      screens,
      priceFeedOnly: this.subscriptions.size - screens,
      livePrices: this.livePrices.stats(),
    };
  }

  private keyFor(exchange: Exchange, token: string): string {
    return `${EXCHANGE_TO_WS_TYPE[exchange]}:${token}`;
  }

  private stateFor(
    key: string,
    exchange: Exchange,
    token: string,
  ): SubscriptionState {
    let s = this.subscriptions.get(key);
    if (!s) {
      s = {
        exchangeType: EXCHANGE_TO_WS_TYPE[exchange],
        token,
        busRefs: 0,
        priced: false,
      };
      this.subscriptions.set(key, s);
    }
    return s;
  }

  private wantedMode(s: SubscriptionState): FeedMode | null {
    if (s.busRefs > 0) return 3;
    return s.priced ? 2 : null;
  }

  /**
   * Brings the connection in line with what [keys] want. A mode change
   * drops the old mode before subscribing the new one: whether the broker
   * keeps one subscription per instrument or one per instrument and mode,
   * that ends with exactly the new mode streaming. (The other order could
   * end with nothing, if a mode-2 unsubscribe took the instrument off.)
   * While disconnected only the wanted state changes; onOpen subscribes it.
   */
  private sync(keys: string[]): void {
    const open = this.isConnected();
    const frames = new Frames();
    for (const key of keys) {
      const s = this.subscriptions.get(key);
      if (!s) continue;
      const want = this.wantedMode(s);
      const have = this.upstream.get(key) ?? null;
      if (open && want !== have) {
        if (want !== null) {
          frames.add(1, want, s);
          this.upstream.set(key, want);
        } else {
          this.upstream.delete(key);
        }
        if (have !== null) frames.add(0, have, s);
      }
      if (want === null) {
        this.subscriptions.delete(key);
        const exchange = WS_TYPE_TO_EXCHANGE[s.exchangeType];
        if (exchange) this.livePrices.forget(exchange, s.token);
      }
    }
    frames.send((payload) => this.send(payload));
  }

  private async connect(): Promise<void> {
    if (this.destroyed || this.connecting) return;
    this.connecting = true;
    try {
      // The account to stream with (the .env's alone, unless more were
      // added): signed in, skipping any the feed kept dropping on lately.
      const session = await this.smartapi.feedSession(this.avoided());
      if (this.destroyed) return;
      this.feedOn = {
        accountId: session.accountId,
        apiKey: session.apiKey,
        clientCode: session.clientCode,
        openedAt: 0,
      };
      this.ws = new WebSocket(WS_URL, {
        headers: {
          Authorization: `Bearer ${session.feedToken}`,
          'x-api-key': session.apiKey,
          'x-client-code': session.clientCode,
          'x-feed-token': session.feedToken,
        },
      });
      this.ws.on('open', () => this.onOpen());
      this.ws.on('message', (data, isBinary) => this.onMessage(data, isBinary));
      this.ws.on('close', (code, reason) =>
        this.onClose(code, reason.toString()),
      );
      this.ws.on('error', (err) =>
        this.logger.warn(`WS error: ${err.message}`),
      );
    } catch (err) {
      this.logger.error(`WS connect failed: ${(err as Error).message}`);
      this.scheduleReconnect();
    } finally {
      this.connecting = false;
    }
  }

  /** The accounts the feed is staying off for now (see AVOID_MS). */
  private avoided(): Set<string> {
    const now = Date.now();
    const out = new Set<string>();
    for (const [id, until] of this.avoidUntil) {
      if (until > now) out.add(id);
      else this.avoidUntil.delete(id);
    }
    return out;
  }

  /**
   * The SmartAPI accounts changed (or were read again): moves the feed when
   * another account should now carry it (its account paused, taken off the
   * feed, its keys changed, or another put first), and starts it when there
   * was no account to sign in with before.
   */
  private accountsChanged(): void {
    if (this.destroyed) return;
    const want = this.smartapi.preferredFeed(this.avoided());
    if (!this.ws) {
      if (!this.connecting && !this.reconnectTimer && this.isEnabled()) {
        void this.connect();
      }
      return;
    }
    const on = this.feedOn;
    if (
      !want ||
      !on ||
      (want.accountId === on.accountId &&
        want.apiKey === on.apiKey &&
        want.clientCode === on.clientCode)
    ) {
      return;
    }
    this.logger.log('SmartAPI accounts changed: moving the live feed');
    this.moving = true;
    this.reconnectDelay = RECONNECT_BASE_MS;
    this.ws.close();
  }

  private onOpen(): void {
    this.logger.log('SmartAPI WS connected');
    this.reconnectDelay = RECONNECT_BASE_MS;
    if (this.feedOn) {
      this.feedOn.openedAt = Date.now();
      this.smartapi.noteFeedAccount(this.feedOn.accountId);
    }
    this.livePrices.feedOpened();
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = setInterval(() => {
      if (this.ws?.readyState === WebSocket.OPEN) {
        this.ws.send('ping');
      }
    }, HEARTBEAT_INTERVAL_MS);

    // Subscribe everything wanted, each in its mode.
    this.upstream.clear();
    const frames = new Frames();
    for (const [key, s] of this.subscriptions) {
      const want = this.wantedMode(s);
      if (want === null) continue;
      frames.add(1, want, s);
      this.upstream.set(key, want);
    }
    if (this.upstream.size > 0) {
      frames.send((payload) => this.send(payload));
      this.logger.log(`Replayed ${this.upstream.size} subscription(s)`);
    }
  }

  private onMessage(data: unknown, isBinary: boolean): void {
    if (!isBinary) {
      const txt = data?.toString() ?? '';
      if (txt === 'pong') return;
      this.logger.debug(`WS text: ${txt}`);
      return;
    }
    const buf = data as Buffer;
    const raw = parseTick(buf);
    if (!raw) return;
    const exchange = WS_TYPE_TO_EXCHANGE[raw.exchangeType];
    const s = this.subscriptions.get(`${raw.exchangeType}:${raw.token}`);
    // A packet still in flight for something just unsubscribed.
    if (!exchange || !s) return;
    // A stock that split today, at its price from before: in today's shares.
    const tick = this.basis?.quote(exchange, raw.token, raw) ?? raw;
    this.livePrices.update(exchange, tick.token, tick);
    // The price feed's instruments stop here: nothing on the bus wants them.
    if (s.busRefs === 0) return;
    const published: PublishedTick = {
      exchange,
      exchangeType: tick.exchangeType,
      token: tick.token,
      ltp: tick.ltp,
      ts: tick.ts,
      lastTradedQty: tick.lastTradedQty,
      avgTradedPrice: tick.avgTradedPrice,
      volume: tick.volume,
      open: tick.open,
      high: tick.high,
      low: tick.low,
      close: tick.close,
      bids: tick.bids,
      asks: tick.asks,
      openInterest: tick.openInterest,
      upperCircuit: tick.upperCircuit,
      lowerCircuit: tick.lowerCircuit,
      yearHigh: tick.yearHigh,
      yearLow: tick.yearLow,
    };
    void this.bus.publish(published);
  }

  private onClose(code: number, reason: string): void {
    this.logger.warn(`SmartAPI WS closed (code=${code} reason="${reason}")`);
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    this.ws = null;
    this.upstream.clear();
    this.livePrices.feedClosed();
    this.noteDrop();
    if (!this.destroyed) this.scheduleReconnect();
  }

  /**
   * Counts a quick drop against the feed's account (see QUICK_DROP_MS); the
   * third in a row keeps the feed off it for a while, when another account
   * can carry it. A connection that held clears its account's count.
   */
  private noteDrop(): void {
    const on = this.feedOn;
    this.feedOn = null;
    const moving = this.moving;
    this.moving = false;
    if (!on) return;
    // Only an open socket was reported as carrying the feed (onOpen).
    if (on.openedAt > 0) this.smartapi.noteFeedAccount(null);
    if (moving) return;
    const held = on.openedAt > 0 && Date.now() - on.openedAt >= QUICK_DROP_MS;
    if (held) {
      this.strikes.delete(on.accountId);
      return;
    }
    const strikes = (this.strikes.get(on.accountId) ?? 0) + 1;
    if (strikes < STRIKES_TO_MOVE) {
      this.strikes.set(on.accountId, strikes);
      return;
    }
    this.strikes.delete(on.accountId);
    this.avoidUntil.set(on.accountId, Date.now() + AVOID_MS);
    const next = this.smartapi.preferredFeed(this.avoided());
    if (next && next.accountId !== on.accountId) {
      this.logger.warn(
        `The live feed dropped ${STRIKES_TO_MOVE} times in a row on one SmartAPI account; ` +
          `moving it to the next account for ${AVOID_MS / 60_000} minutes.`,
      );
      this.reconnectDelay = RECONNECT_BASE_MS;
    }
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer) return;
    const delay = this.reconnectDelay;
    this.reconnectDelay = Math.min(this.reconnectDelay * 2, RECONNECT_MAX_MS);
    this.logger.log(`Reconnecting in ${delay}ms`);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.connect();
    }, delay);
  }

  private send(payload: object): void {
    if (this.ws?.readyState !== WebSocket.OPEN) return;
    this.ws.send(JSON.stringify(payload));
  }
}

/** Subscribe / unsubscribe frames, grouped by action and mode. */
class Frames {
  /** "{action}:{mode}" → exchangeType → tokens. */
  private readonly groups = new Map<string, Map<number, string[]>>();

  add(action: 1 | 0, mode: FeedMode, s: SubscriptionState): void {
    const id = `${action}:${mode}`;
    let byType = this.groups.get(id);
    if (!byType) this.groups.set(id, (byType = new Map<number, string[]>()));
    let tokens = byType.get(s.exchangeType);
    if (!tokens) byType.set(s.exchangeType, (tokens = []));
    tokens.push(s.token);
  }

  /** Unsubscribes go first (see SmartApiWsService.sync). */
  send(sendFrame: (payload: object) => void): void {
    const ids = [...this.groups.keys()].sort(); // "0:…" before "1:…"
    for (const id of ids) {
      const [action, mode] = id.split(':').map(Number);
      const flat: { exchangeType: number; token: string }[] = [];
      for (const [exchangeType, tokens] of this.groups.get(id)!) {
        for (const token of tokens) flat.push({ exchangeType, token });
      }
      for (let i = 0; i < flat.length; i += FRAME_TOKENS) {
        const byType = new Map<number, string[]>();
        for (const { exchangeType, token } of flat.slice(i, i + FRAME_TOKENS)) {
          let list = byType.get(exchangeType);
          if (!list) byType.set(exchangeType, (list = []));
          list.push(token);
        }
        sendFrame({
          correlationID: CORRELATION_ID,
          action,
          params: {
            mode,
            tokenList: [...byType].map(([exchangeType, tokens]) => ({
              exchangeType,
              tokens,
            })),
          },
        });
      }
    }
  }
}
