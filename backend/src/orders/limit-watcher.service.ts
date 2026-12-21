import {
  Inject,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
  forwardRef,
} from '@nestjs/common';
import { Order, OrderSide, OrderStatus, OrderType } from '@prisma/client';
import { Exchange, isExchange } from '../common/exchange';
import { isMarketOpen } from '../common/market-hours';
import { CorporateActionHolds } from '../corporate-actions/corporate-action-holds';
import { HolidaysService } from '../market/holidays.service';
import { rupeesToPaise } from '../common/money';
// (re-export needed below)
import { PrismaService } from '../prisma/prisma.service';
import { SmartApiService } from '../smartapi/smartapi.service';
import { SmartApiWsService } from '../ticks/smartapi-ws.service';
import { TickBusService } from '../ticks/tick-bus.service';
import { EXCHANGE_TO_WS_TYPE, PublishedTick } from '../ticks/tick.types';
import { OrdersService } from './orders.service';

interface TrackedOrder {
  id: string;
  symbol: string;
  symboltoken: string;
  exchange: Exchange;
  side: OrderSide;
  type: OrderType; // one of TRACKED_TYPES
  thresholdRupees: number; // current limit / trigger price
  limitRupees: number | null; // only set for SL-L (used after trigger conversion)
  trailRupees: number | null; // only set for TRAILING_STOP
  targetRupees: number | null; // only set for OCO (thresholdRupees: its stop)
}

const TRACKED_TYPES = [
  OrderType.LIMIT,
  OrderType.STOP_LOSS,
  OrderType.STOP_LOSS_LIMIT,
  OrderType.TRAILING_STOP,
  OrderType.OCO,
  // Queued after-market MARKET orders — filled at the open price on the first
  // live tick once the market opens (see decide()).
  OrderType.MARKET,
];

/**
 * Waits before an order is tried again after a failed fill or conversion,
 * by consecutive failures: 5 s, 30 s, 2 min, then every 5 min. Before this,
 * a failing order was retried on every tick of its symbol — several times a
 * second, each a database transaction — which is what exhausted the pool at
 * peak hours.
 */
export const RETRY_AFTER_MS = [5_000, 30_000, 120_000, 300_000] as const;
/**
 * The wait after an attempt that changed nothing although the order is still
 * pending (its segment's session gate said no, say): long enough that it
 * isn't repeated on every tick, short enough to fill promptly once it can.
 */
export const RECHECK_AFTER_MS = 5_000;
/** At most this many fill / conversion transactions run at once. */
export const MAX_CONCURRENT_ATTEMPTS = 4;
/**
 * A trailing stop's ratcheted trigger is kept in memory at once and saved at
 * most this often (one write per order per round, not one per tick).
 */
export const TRAIL_SAVE_EVERY_MS = 5_000;

/**
 * Segments whose resting orders are checked against the broker's quote, not
 * the socket's ticks: currency (CDS). Its socket prices come in other units
 * than every other segment's (tick-parser.ts), and an order must never fill
 * at a price in the wrong units, so these orders don't depend on the socket.
 * Few orders rest there, so the quotes cost little.
 */
export const QUOTED_EXCHANGES: ReadonlySet<string> = new Set(['CDS']);
/** How often resting orders on QUOTED_EXCHANGES are checked while open. */
export const QUOTE_POLL_MS = 10_000;
/** Angel One's quote call takes at most 50 tokens per exchange. */
const QUOTE_BATCH = 50;
/**
 * No currency contract trades anywhere near this many rupees: a quote above
 * it is in the wrong units and is ignored.
 */
export const QUOTED_PRICE_MAX = 10_000;
/** A failing quote check is logged at most this often. */
const QUOTE_WARN_EVERY_MS = 60_000;

/**
 * An error's message on one line. Prisma's quote the failing call over a
 * dozen lines, source excerpt included; their last line says what failed.
 */
export function errorLine(err: unknown): string {
  const lines = (err instanceof Error ? err.message : String(err))
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  return lines[lines.length - 1] ?? 'unknown error';
}

interface Failure {
  count: number;
  retryAt: number;
}

@Injectable()
export class LimitWatcherService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(LimitWatcherService.name);
  // `${exchange}:${token}` -> Set<orderId>
  private readonly byToken = new Map<string, Set<string>>();
  private readonly tracked = new Map<string, TrackedOrder>();
  /**
   * The newest tick not yet handled, per symbol, and the symbols being
   * handled now. A symbol's ticks are handled one at a time, newest first:
   * a tick that arrives meanwhile replaces any other still waiting.
   */
  private readonly latest = new Map<string, PublishedTick>();
  private readonly draining = new Set<string>();
  /** Orders with a fill or conversion in progress. */
  private readonly busy = new Set<string>();
  /** Orders not to try again until `retryAt`. */
  private readonly failures = new Map<string, Failure>();
  /** Trailing triggers moved in memory and not yet saved. */
  private readonly trailDirty = new Map<
    string,
    { triggerP: bigint; side: OrderSide }
  >();
  private savingTrails = false;
  private running = 0;
  private readonly waiting: (() => void)[] = [];
  private trailTimer: NodeJS.Timeout | null = null;
  private quoteTimer: NodeJS.Timeout | null = null;
  private quoting = false;
  private quoteWarnedAt = 0;
  private unsubscribe: (() => void) | null = null;

  constructor(
    @Inject(forwardRef(() => OrdersService))
    private readonly orders: OrdersService,
    private readonly prisma: PrismaService,
    private readonly tickBus: TickBusService,
    private readonly smartApiWs: SmartApiWsService,
    private readonly holidays: HolidaysService,
    @Optional() private readonly smartapi?: SmartApiService,
    @Optional() private readonly actionHolds?: CorporateActionHolds,
  ) {}

  async onModuleInit() {
    const pending = await this.prisma.order.findMany({
      where: {
        status: OrderStatus.PENDING,
        type: { in: TRACKED_TYPES },
      },
    });
    for (const o of pending) this.track(o);
    if (pending.length > 0) {
      this.logger.log(`Loaded ${pending.length} pending triggered order(s)`);
    }
    this.unsubscribe = this.tickBus.onTick((tick) => this.enqueue(tick));
    this.trailTimer = setInterval(
      () => void this.saveTrails(),
      TRAIL_SAVE_EVERY_MS,
    );
    this.trailTimer.unref?.();
    this.quoteTimer = setInterval(() => void this.pollQuotes(), QUOTE_POLL_MS);
    this.quoteTimer.unref?.();
  }

  async onModuleDestroy(): Promise<void> {
    this.unsubscribe?.();
    if (this.trailTimer) clearInterval(this.trailTimer);
    if (this.quoteTimer) clearInterval(this.quoteTimer);
    // Keep the newest trailing triggers across a restart.
    await this.saveTrails();
  }

  track(order: Order): void {
    if (order.status !== OrderStatus.PENDING) return;
    if (!isExchange(order.exchange)) return;

    let thresholdP: bigint | null = null;
    let limitRupees: number | null = null;
    let trailRupees: number | null = null;
    let targetRupees: number | null = null;
    if (order.type === OrderType.MARKET) {
      // Pending after-market order — limitPriceP holds the reservation price;
      // it fires on the first tick (see decide), not on a threshold crossing.
      thresholdP = order.limitPriceP;
    } else if (order.type === OrderType.LIMIT) {
      thresholdP = order.limitPriceP;
    } else if (order.type === OrderType.STOP_LOSS) {
      thresholdP = order.triggerPriceP;
    } else if (order.type === OrderType.STOP_LOSS_LIMIT) {
      thresholdP = order.triggerPriceP;
      limitRupees =
        order.limitPriceP !== null ? Number(order.limitPriceP) / 100 : null;
    } else if (order.type === OrderType.TRAILING_STOP) {
      thresholdP = order.triggerPriceP;
      trailRupees =
        order.trailAmountP !== null ? Number(order.trailAmountP) / 100 : null;
    } else if (order.type === OrderType.OCO) {
      // Two ways out of one holding: the stop-loss and the target.
      thresholdP = order.triggerPriceP;
      targetRupees =
        order.limitPriceP !== null ? Number(order.limitPriceP) / 100 : null;
    }
    if (thresholdP === null) return;

    const thresholdRupees = Number(thresholdP) / 100;
    const key = `${order.exchange}:${order.symboltoken}`;
    this.tracked.set(order.id, {
      id: order.id,
      symbol: order.symbol,
      symboltoken: order.symboltoken,
      exchange: order.exchange,
      side: order.side,
      type: order.type,
      thresholdRupees,
      limitRupees,
      trailRupees,
      targetRupees,
    });
    // A re-track (after a modify) starts with a clean slate.
    this.failures.delete(order.id);
    this.trailDirty.delete(order.id);
    const set = this.byToken.get(key) ?? new Set<string>();
    set.add(order.id);
    this.byToken.set(key, set);
    if (!QUOTED_EXCHANGES.has(order.exchange)) {
      void this.smartApiWs.addRef(order.exchange, order.symboltoken);
    }
  }

  untrack(orderId: string): void {
    const cached = this.tracked.get(orderId);
    if (!cached) return;
    const key = `${cached.exchange}:${cached.symboltoken}`;
    const set = this.byToken.get(key);
    if (set) {
      set.delete(orderId);
      if (set.size === 0) this.byToken.delete(key);
    }
    this.tracked.delete(orderId);
    this.failures.delete(orderId);
    this.trailDirty.delete(orderId);
    if (!QUOTED_EXCHANGES.has(cached.exchange)) {
      void this.smartApiWs.removeRef(cached.exchange, cached.symboltoken);
    }
  }

  stats() {
    return {
      pendingCount: this.tracked.size,
      symbolsWatched: this.byToken.size,
      quotedSymbols: [...this.byToken.keys()].filter((k) =>
        QUOTED_EXCHANGES.has(k.slice(0, k.indexOf(':'))),
      ).length,
      attemptsRunning: this.running,
      attemptsWaiting: this.waiting.length,
      ordersFailing: [...this.failures.values()].filter((f) => f.count > 0)
        .length,
    };
  }

  /** The company behind a symbol's tracked orders (they share a listing). */
  private nameOf(ids: ReadonlySet<string>): string | null {
    for (const id of ids) return this.tracked.get(id)?.symbol ?? null;
    return null;
  }

  private decide(
    order: TrackedOrder,
    ltp: number,
  ): { fire: boolean; convert: boolean } {
    if (order.type === OrderType.MARKET) {
      // Queued after-market order: fill at the open price on the first tick.
      // onTick() already gated market hours (holiday-aware), so any tick that
      // reaches here is in a live regular session — fire unconditionally.
      return { fire: true, convert: false };
    }
    if (order.type === OrderType.LIMIT) {
      const fire =
        order.side === OrderSide.BUY
          ? ltp <= order.thresholdRupees
          : ltp >= order.thresholdRupees;
      return { fire, convert: false };
    }
    if (order.type === OrderType.STOP_LOSS) {
      const fire =
        order.side === OrderSide.BUY
          ? ltp >= order.thresholdRupees
          : ltp <= order.thresholdRupees;
      return { fire, convert: false };
    }
    if (order.type === OrderType.STOP_LOSS_LIMIT) {
      const triggered =
        order.side === OrderSide.BUY
          ? ltp >= order.thresholdRupees
          : ltp <= order.thresholdRupees;
      return { fire: false, convert: triggered };
    }
    if (order.type === OrderType.OCO) {
      // A sell: down to the stop-loss or up to the target, whichever is
      // first. The one order fills, so the other side is gone with it.
      const fire =
        ltp <= order.thresholdRupees ||
        (order.targetRupees !== null && ltp >= order.targetRupees);
      return { fire, convert: false };
    }
    return { fire: false, convert: false };
  }

  /**
   * Every tick in the process arrives here. Ticks for symbols with no tracked
   * order are dropped at once; for the rest only the newest waiting tick per
   * symbol is kept, and each symbol's ticks are handled one at a time — so a
   * burst of ticks can't start a burst of overlapping fills. The socket's
   * ticks for QUOTED_EXCHANGES are ignored: their orders go by the quotes
   * pollQuotes() hands in (`quoted`).
   */
  private enqueue(tick: PublishedTick, quoted = false): void {
    if (!quoted && QUOTED_EXCHANGES.has(tick.exchange)) return;
    const key = `${tick.exchange}:${tick.token}`;
    if (!this.byToken.has(key)) return;
    this.latest.set(key, tick);
    if (this.draining.has(key)) return;
    this.draining.add(key);
    void this.drain(key);
  }

  private async drain(key: string): Promise<void> {
    try {
      for (;;) {
        const tick = this.latest.get(key);
        if (!tick) break;
        this.latest.delete(key);
        await this.onTick(tick);
      }
    } catch (err) {
      this.logger.error(`Limit watcher failed on ${key}: ${errorLine(err)}`);
    } finally {
      this.draining.delete(key);
      // A tick that came in while this one failed still gets handled.
      if (this.latest.has(key)) {
        this.draining.add(key);
        void this.drain(key);
      }
    }
  }

  private async onTick(tick: PublishedTick): Promise<void> {
    // Market-hours gate. A simulated order must never fill, convert
    // (SL-L → LIMIT), or ratchet a trailing stop while the market is closed —
    // real exchanges don't match trades off-hours. The SmartAPI feed keeps
    // delivering frames outside 09:15–15:30 IST whose LTP is frozen at the
    // prior close (see market-hours.ts); without this guard a resting
    // LIMIT/SL sitting at that price would fire instantly off-hours. Queued
    // after-market MARKET orders are unaffected: they only fill on the first
    // in-session tick, which this guard lets through once the regular session
    // opens. The check follows the MARKET CALENDAR (HolidaysService): trades
    // are blocked on a segment's trading holiday (a bare isMarketOpen() with
    // no calendar would treat a holiday as open), and fire during a special
    // session such as Muhurat trading, even on a Sunday. Gate by the TICK's
    // exchange so commodity (MCX, 09:00–23:30) orders fill in the evening
    // session, F&O to 15:45 and equity orders stay bound to 09:15–15:30.
    // (An expiring index contract stops at 15:30 on its expiry day: fillLimit
    // refuses it then; contract-hours.ts.)
    if (
      !isMarketOpen(
        new Date(),
        this.holidays.getCachedHolidayDates(),
        tick.exchange,
      )
    ) {
      return;
    }
    const key = `${tick.exchange}:${tick.token}`;
    const ids = this.byToken.get(key);
    if (!ids || ids.size === 0) return;
    // A stock that splits today: its orders don't fill, convert or trail
    // until they are at the new price (corporate-action-holds.ts).
    if (this.actionHolds?.of(tick.exchange, tick.token, this.nameOf(ids))) {
      return;
    }
    const toFire: string[] = [];
    const toConvert: string[] = [];
    for (const id of ids) {
      const o = this.tracked.get(id);
      if (!o) continue;
      if (o.type === OrderType.TRAILING_STOP && o.trailRupees !== null) {
        // SELL: trigger = LTP − trail, ratchets UP, fires on LTP <= trigger.
        // BUY : trigger = LTP + trail, ratchets DOWN, fires on LTP >= trigger.
        const isBuy = o.side === OrderSide.BUY;
        const candidateTrigger = isBuy
          ? tick.ltp + o.trailRupees
          : tick.ltp - o.trailRupees;
        const isFavorable = isBuy
          ? candidateTrigger < o.thresholdRupees
          : candidateTrigger > o.thresholdRupees;
        if (isFavorable) {
          // The in-memory trigger moves now; the database copy follows on
          // the next save round (saveTrails), not once per tick.
          o.thresholdRupees = candidateTrigger;
          this.trailDirty.set(id, {
            triggerP: rupeesToPaise(candidateTrigger),
            side: o.side,
          });
        } else {
          const shouldFire = isBuy
            ? tick.ltp >= o.thresholdRupees
            : tick.ltp <= o.thresholdRupees;
          if (shouldFire) toFire.push(id);
        }
        continue;
      }
      const d = this.decide(o, tick.ltp);
      if (d.fire) toFire.push(id);
      else if (d.convert) toConvert.push(id);
    }
    for (const id of toFire) {
      await this.attempt(id, 'fill', async () => {
        const filled = await this.orders.fillLimit(id, tick.ltp);
        if (filled) this.untrack(id);
        return filled !== null;
      });
    }
    for (const id of toConvert) {
      await this.attempt(id, 'convert SL-L', async () => {
        const updated = await this.orders.convertStopLossLimitToLimit(id);
        if (updated) {
          const tracked = this.tracked.get(id);
          if (tracked && tracked.limitRupees !== null) {
            tracked.type = OrderType.LIMIT;
            tracked.thresholdRupees = tracked.limitRupees;
            tracked.limitRupees = null;
          }
        }
        return updated !== null;
      });
    }
  }

  /**
   * Checks the resting orders on QUOTED_EXCHANGES against the broker's last
   * traded price, one call per 50 contracts, while their segment is open.
   * Each price goes through the same path as a socket tick, so an order
   * fills, converts or trails exactly as anywhere else, at that price.
   */
  async pollQuotes(): Promise<void> {
    if (this.quoting || !this.smartapi) return;
    const tokens = new Map<Exchange, string[]>();
    for (const o of this.tracked.values()) {
      if (!QUOTED_EXCHANGES.has(o.exchange)) continue;
      const list = tokens.get(o.exchange) ?? [];
      if (!list.includes(o.symboltoken)) list.push(o.symboltoken);
      tokens.set(o.exchange, list);
    }
    if (tokens.size === 0) return;
    this.quoting = true;
    try {
      const calendar = this.holidays.getCachedHolidayDates();
      for (const [exchange, list] of tokens) {
        if (!isMarketOpen(new Date(), calendar, exchange)) continue;
        for (let i = 0; i < list.length; i += QUOTE_BATCH) {
          const rows = await this.smartapi.getMultiQuote(
            { [exchange]: list.slice(i, i + QUOTE_BATCH) },
            'LTP',
            false,
          );
          for (const row of rows) {
            if (!(row.ltp > 0 && row.ltp < QUOTED_PRICE_MAX)) continue;
            this.enqueue(
              {
                exchange,
                exchangeType: EXCHANGE_TO_WS_TYPE[exchange],
                token: row.symbolToken,
                ltp: row.ltp,
                ts: Date.now(),
              },
              true,
            );
          }
        }
      }
    } catch (err) {
      const now = Date.now();
      if (now - this.quoteWarnedAt >= QUOTE_WARN_EVERY_MS) {
        this.quoteWarnedAt = now;
        this.logger.warn(
          `Couldn't check resting currency orders against the quote ` +
            `(trying every ${QUOTE_POLL_MS / 1000} s): ${errorLine(err)}`,
        );
      }
    } finally {
      this.quoting = false;
    }
  }

  /**
   * Runs one fill or conversion for an order, unless one is already running
   * for it or it is waiting out a failure. `run` resolves true when it
   * changed the order. A failure waits RETRY_AFTER_MS before the next try;
   * an attempt that changed nothing untracks an order that is no longer
   * pending (filled, cancelled or settled elsewhere) and otherwise waits
   * RECHECK_AFTER_MS.
   */
  private async attempt(
    id: string,
    what: string,
    run: () => Promise<boolean>,
  ): Promise<void> {
    const now = Date.now();
    const failure = this.failures.get(id);
    if (this.busy.has(id) || (failure && failure.retryAt > now)) return;
    this.busy.add(id);
    await this.slot();
    try {
      const changed = await run();
      if (changed) {
        this.failures.delete(id);
        return;
      }
      if (!(await this.stillPending(id))) {
        this.untrack(id);
        return;
      }
      this.failures.set(id, {
        count: failure?.count ?? 0,
        retryAt: Date.now() + RECHECK_AFTER_MS,
      });
    } catch (err) {
      const count = (failure?.count ?? 0) + 1;
      const waitMs = RETRY_AFTER_MS[Math.min(count, RETRY_AFTER_MS.length) - 1];
      if (this.tracked.has(id)) {
        this.failures.set(id, { count, retryAt: Date.now() + waitMs });
      }
      this.logger.error(
        `Failed to ${what} order ${id} (failure ${count}, next try in ` +
          `${waitMs / 1000} s): ${errorLine(err)}`,
      );
    } finally {
      this.release();
      this.busy.delete(id);
    }
  }

  /** True when the order is still pending (or can't be checked right now). */
  private async stillPending(id: string): Promise<boolean> {
    try {
      const row = await this.prisma.order.findUnique({
        where: { id },
        select: { status: true },
      });
      return row?.status === OrderStatus.PENDING;
    } catch {
      return true;
    }
  }

  /** Waits for one of MAX_CONCURRENT_ATTEMPTS slots. */
  private async slot(): Promise<void> {
    if (this.running < MAX_CONCURRENT_ATTEMPTS) {
      this.running += 1;
      return;
    }
    // release() hands its slot straight to the next waiter.
    await new Promise<void>((resolve) => this.waiting.push(resolve));
  }

  private release(): void {
    const next = this.waiting.shift();
    if (next) next();
    else this.running -= 1;
  }

  /**
   * Saves the trailing triggers that moved since the last round: one write
   * per order, whatever the tick count. A save that fails is retried next
   * round unless a newer trigger has been queued meanwhile.
   */
  private async saveTrails(): Promise<void> {
    if (this.savingTrails || this.trailDirty.size === 0) return;
    this.savingTrails = true;
    const batch = [...this.trailDirty.entries()];
    this.trailDirty.clear();
    try {
      for (const [id, t] of batch) {
        if (!this.tracked.has(id)) continue;
        try {
          await this.orders.updateTrailingTrigger(id, t.triggerP, t.side);
        } catch (err) {
          if (!this.trailDirty.has(id) && this.tracked.has(id)) {
            this.trailDirty.set(id, t);
          }
          this.logger.warn(
            `trailing trigger save failed for ${id}: ${errorLine(err)}`,
          );
        }
      }
    } finally {
      this.savingTrails = false;
    }
  }
}
