import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { WebSocket } from 'ws';
import { AppConfig, SmartApiConfig } from '../config/configuration';
import { Exchange } from '../common/exchange';
import { LivePricesService } from '../smartapi/live-prices.service';
import { SmartApiService } from '../smartapi/smartapi.service';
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

  constructor(
    config: ConfigService<AppConfig, true>,
    private readonly smartapi: SmartApiService,
    private readonly bus: TickBusService,
    private readonly livePrices: LivePricesService,
  ) {
    this.cfg = config.get('smartapi', { infer: true });
  }

  async onModuleInit() {
    if (!this.cfg.pin) {
      this.logger.warn('SMARTAPI_PIN not set — skipping tick WS connect');
      return;
    }
    void this.connect();
  }

  async onModuleDestroy() {
    this.destroyed = true;
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.ws?.close();
  }

  /** Whether the feed runs at all (it needs SMARTAPI_PIN). */
  isEnabled(): boolean {
    return !!this.cfg.pin;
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
    if (this.destroyed) return;
    try {
      const session = await this.smartapi.getValidSession();
      this.ws = new WebSocket(WS_URL, {
        headers: {
          Authorization: `Bearer ${session.feedToken}`,
          'x-api-key': this.cfg.apiKey,
          'x-client-code': this.cfg.clientCode,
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
    }
  }

  private onOpen(): void {
    this.logger.log('SmartAPI WS connected');
    this.reconnectDelay = RECONNECT_BASE_MS;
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
    const tick = parseTick(buf);
    if (!tick) return;
    const exchange = WS_TYPE_TO_EXCHANGE[tick.exchangeType];
    const s = this.subscriptions.get(`${tick.exchangeType}:${tick.token}`);
    // A packet still in flight for something just unsubscribed.
    if (!exchange || !s) return;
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
    if (!this.destroyed) this.scheduleReconnect();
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
