import { Inject, Injectable, Logger, forwardRef } from '@nestjs/common';
import {
  OrderOrigin,
  OrderProduct,
  OrderSide,
  OrderStatus,
  OrderType,
  Prisma,
} from '@prisma/client';
import { isCommodityExchange } from '../common/contract-specs';
import { isExchange } from '../common/exchange';
import { addDays, istDate, MarketCalendar } from '../common/market-calendar';
import { PrismaService } from '../prisma/prisma.service';
import { inBackgroundJob } from '../smartapi/smartapi.rate-limiter';
import {
  EQUITY_REGULAR_CLOSE_MIN,
  EQUITY_SQUARE_LEAD_MIN,
  EQUITY_SQUARE_MIN,
  RunSegment,
  squareOffTimes,
} from './fills-plan';
import { LimitWatcherService } from './limit-watcher.service';
import { OrdersService } from './orders.service';

/**
 * When NSE/BSE intraday positions are squared off on an IST date (minutes
 * after midnight), or null on a day equity doesn't trade: 15:20 on a regular
 * day, 10 minutes before a special session's close otherwise.
 */
export function equitySquareOffMinutes(
  cal: MarketCalendar,
  ymd: string,
): number | null {
  const windows = cal.plan(ymd, 'EQ').windows;
  const last = windows[windows.length - 1];
  if (!last) return null;
  return last.close === EQUITY_REGULAR_CLOSE_MIN
    ? EQUITY_SQUARE_MIN
    : Math.max(last.open, last.close - EQUITY_SQUARE_LEAD_MIN);
}

/**
 * A book's next square-off after `now` (ms). Two weeks ahead: there's none
 * on a weekend or holiday, and a long weekend can span several days.
 */
function nextSquareOff(
  cal: MarketCalendar,
  segment: Segment,
  now: number,
): number {
  const today = istDate(now);
  for (let i = 0; i < 14; i++) {
    const next = squareOffTimes(cal, segment, addDays(today, i)).find(
      (t) => t > now,
    );
    if (next !== undefined) return next;
  }
  return now + 86_400_000;
}

/** The next equity square-off after `now` (ms). */
export function nextEquitySquareOff(cal: MarketCalendar, now: number): number {
  return nextSquareOff(cal, 'equity', now);
}

/** The next MCX square-off after `now` (ms). */
export function nextCommoditySquareOff(cal: MarketCalendar, now: number): number {
  return nextSquareOff(cal, 'commodity', now);
}

export interface SquareResult {
  cancelled: number;
  squared: number;
  failed: number;
}

/// Which market's intraday book a run squares off. Equity covers NSE/BSE
/// cash and NFO/BFO/CDS derivatives (15:20 IST); commodity covers MCX/NCO,
/// which trade until late evening and are squared off just before close.
type Segment = RunSegment;

const COMMODITY_EXCHANGES = ['MCX', 'NCO'];

function exchangeFilter(segment: Segment): Prisma.StringFilter {
  return segment === 'commodity'
    ? { in: COMMODITY_EXCHANGES }
    : { notIn: COMMODITY_EXCHANGES };
}

/**
 * Squares off intraday positions. The timed runs (15:20 IST for equity, just
 * before the MCX close for commodities) are jobs on the fills queue, planned
 * and retried there (fills.processor.ts), so a restart at the wrong minute
 * can't drop one; a user's own square-off (runForUser) runs here directly.
 */
@Injectable()
export class AutoSquareService {
  private readonly logger = new Logger(AutoSquareService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(forwardRef(() => OrdersService))
    private readonly orders: OrdersService,
    @Inject(forwardRef(() => LimitWatcherService))
    private readonly limitWatcher: LimitWatcherService,
  ) {}

  /**
   * Square off intraday positions for all users in one market segment. The
   * server's own job: its broker calls wait their turn (up to 2 minutes)
   * rather than being refused when the lane is busy. Safe to repeat: a
   * second run finds only what is still open.
   *
   * `ordersUpTo`: pending intraday orders placed after this instant are left
   * alone. A timed run passes the end of its own trading day, so one made up
   * late (the API was down at 15:20) doesn't cancel the orders people queued
   * that evening for the next session.
   */
  async run(
    segment: Segment = 'equity',
    ordersUpTo?: number,
  ): Promise<SquareResult> {
    return inBackgroundJob(() => this.squareOff(segment, ordersUpTo));
  }

  private async squareOff(
    segment: Segment,
    ordersUpTo?: number,
  ): Promise<SquareResult> {
    const result: SquareResult = { cancelled: 0, squared: 0, failed: 0 };
    this.logger.log(`Auto-square (${segment}) run starting`);

    // 1) Cancel the pending intraday orders in this segment (those of the
    //    run's own trading day).
    const pending = await this.prisma.order.findMany({
      where: {
        status: OrderStatus.PENDING,
        product: OrderProduct.INTRADAY,
        exchange: exchangeFilter(segment),
        ...(ordersUpTo !== undefined && {
          createdAt: { lte: new Date(ordersUpTo) },
        }),
      },
    });
    for (const o of pending) {
      try {
        await this.orders.cancel(o.userId, o.id);
        this.limitWatcher.untrack(o.id);
        result.cancelled += 1;
      } catch (err) {
        this.logger.warn(
          `auto-square: cancel ${o.id} failed: ${(err as Error).message}`,
        );
      }
    }

    // 2) Square off every open intraday long in this segment with a market
    //    SELL at the last price.
    const positions = await this.prisma.position.findMany({
      where: {
        product: OrderProduct.INTRADAY,
        quantity: { gt: 0 },
        exchange: exchangeFilter(segment),
      },
    });
    for (const p of positions) {
      const outcome = await this.squarePosition(p, true);
      if (outcome === 'squared') result.squared += 1;
      else if (outcome === 'failed') result.failed += 1;
    }

    this.logger.log(
      `Auto-square (${segment}) done: cancelled=${result.cancelled} squared=${result.squared} failed=${result.failed}`,
    );
    return result;
  }

  /** Trigger square-off for a single user. Used by the admin endpoint. */
  async runForUser(userId: string): Promise<SquareResult> {
    const result: SquareResult = { cancelled: 0, squared: 0, failed: 0 };

    const pending = await this.prisma.order.findMany({
      where: {
        userId,
        status: OrderStatus.PENDING,
        product: OrderProduct.INTRADAY,
      },
    });
    for (const o of pending) {
      try {
        await this.orders.cancel(o.userId, o.id);
        this.limitWatcher.untrack(o.id);
        result.cancelled += 1;
      } catch {
        // skip
      }
    }

    const positions = await this.prisma.position.findMany({
      where: { userId, product: OrderProduct.INTRADAY, quantity: { gt: 0 } },
    });
    for (const p of positions) {
      // User-initiated: a normal MARKET order (queues as after-market when
      // the market is shut) — never a forced fill at a stale price.
      const outcome = await this.squarePosition(p, false);
      if (outcome === 'squared') result.squared += 1;
      else if (outcome === 'failed') result.failed += 1;
    }

    return result;
  }

  /// Market-sells the unreserved part of one intraday long. Resolves by the
  /// contract's TRADINGSYMBOL — for F&O / MCX the stored `symbol` is only the
  /// underlying ("NIFTY", "GOLD"), which doesn't identify a contract.
  /// `system` runs settle instantly at the last price (a square-off you could
  /// cancel isn't one) and book against the position's own listing, by its
  /// token, even when that listing has left the scrip master (a stock NSE
  /// moved from EQ to BE: OrdersService.closeListing); user-triggered runs
  /// place an ordinary MARKET order.
  private async squarePosition(
    p: {
      id: string;
      userId: string;
      symbol: string;
      tradingsymbol: string;
      symboltoken: string;
      exchange: string;
      quantity: number;
      reservedQty: number;
    },
    system: boolean,
  ): Promise<'squared' | 'skipped' | 'failed'> {
    const closable = p.quantity - p.reservedQty;
    if (closable <= 0) return 'skipped';
    if (!isExchange(p.exchange)) {
      this.logger.warn(
        `auto-square: skip ${p.id} (unknown exchange ${p.exchange})`,
      );
      return 'skipped';
    }
    try {
      const order = await this.orders.place({
        userId: p.userId,
        symbol: p.tradingsymbol,
        exchange: p.exchange,
        side: OrderSide.SELL,
        quantity: closable,
        type: OrderType.MARKET,
        product: OrderProduct.INTRADAY,
        origin: system ? OrderOrigin.AUTO_SQUARE : OrderOrigin.USER,
        forceFill: system,
        ...(system && { closing: { token: p.symboltoken, name: p.symbol } }),
      });
      // A user-triggered square-off off-hours queues as an after-market
      // order — hand it to the watcher so it fills at the next open.
      if (order.status === OrderStatus.PENDING) this.limitWatcher.track(order);
      return 'squared';
    } catch (err) {
      this.logger.warn(
        `auto-square: close ${p.id} (${isCommodityExchange(p.exchange) ? 'MCX' : 'equity'}) failed: ${(err as Error).message}`,
      );
      return 'failed';
    }
  }
}
