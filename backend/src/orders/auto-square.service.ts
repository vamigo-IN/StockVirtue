import {
  Inject,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
  forwardRef,
} from '@nestjs/common';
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
import {
  addDays,
  calendarOf,
  DayPlan,
  istDate,
  istInstant,
  MarketCalendar,
  mcxCloseMinutes,
} from '../common/market-calendar';
import { HolidaysService } from '../market/holidays.service';
import { PrismaService } from '../prisma/prisma.service';
import { inBackgroundJob } from '../smartapi/smartapi.rate-limiter';
import { LimitWatcherService } from './limit-watcher.service';
import { OrdersService } from './orders.service';

// 15:20 IST, 10 minutes before the 15:30 close: Indian intraday squares off
// around this time at most retail brokers. It runs every day; on a day whose
// NSE and BSE session ends at another time (a special session, e.g. Muhurat
// trading) it also runs EQUITY_SQUARE_LEAD_MIN before that close.
const EQUITY_REGULAR_CLOSE_MIN = 15 * 60 + 30;
const EQUITY_SQUARE_LEAD_MIN = 10;
const EQUITY_SQUARE_MIN = EQUITY_REGULAR_CLOSE_MIN - EQUITY_SQUARE_LEAD_MIN;
// MCX intraday (MIS) is squared off this long before the evening close
// (23:30 / 23:55 IST, depending on US daylight saving), or before an earlier
// close (a morning-only holiday, a special session).
const MCX_SQUARE_LEAD_MIN = 15;
/** The timers wake at least this often to re-plan from the calendar. */
const RE_PLAN_MS = 60 * 60 * 1000;
/**
 * A timed square-off that left positions open (the broker paused or busy,
 * say) runs again this long after, up to this many runs in all, so intraday
 * positions aren't carried overnight. A forced square-off fills at the last
 * price, so a run after the close still works.
 */
const RETRY_RUN_MS = 2 * 60 * 1000;
const MAX_TIMED_RUNS = 6;

/** The square-off before a close other than the regular one, or null. */
function earlySquareOff(
  plan: DayPlan,
  regularCloseMin: number,
  leadMin: number,
): number | null {
  const last = plan.windows[plan.windows.length - 1];
  if (!last || last.close === regularCloseMin) return null;
  return istInstant(plan.date, Math.max(last.open, last.close - leadMin));
}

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

/** The next equity square-off after `now` (ms). */
export function nextEquitySquareOff(cal: MarketCalendar, now: number): number {
  const today = istDate(now);
  for (let i = 0; i < 3; i++) {
    const ymd = addDays(today, i);
    const candidates = [
      istInstant(ymd, EQUITY_SQUARE_MIN),
      earlySquareOff(cal.plan(ymd, 'EQ'), EQUITY_REGULAR_CLOSE_MIN, EQUITY_SQUARE_LEAD_MIN),
    ].filter((t): t is number => t !== null && t > now);
    if (candidates.length > 0) return Math.min(...candidates);
  }
  return now + 86_400_000;
}

/** The next MCX square-off after `now` (ms). */
export function nextCommoditySquareOff(cal: MarketCalendar, now: number): number {
  const today = istDate(now);
  for (let i = 0; i < 3; i++) {
    const ymd = addDays(today, i);
    const close = mcxCloseMinutes(ymd);
    const candidates = [
      istInstant(ymd, close - MCX_SQUARE_LEAD_MIN),
      earlySquareOff(cal.plan(ymd, 'MCX'), close, MCX_SQUARE_LEAD_MIN),
    ].filter((t): t is number => t !== null && t > now);
    if (candidates.length > 0) return Math.min(...candidates);
  }
  return now + 86_400_000;
}

export interface SquareResult {
  cancelled: number;
  squared: number;
  failed: number;
}

/// Which market's intraday book a run squares off. Equity covers NSE/BSE
/// cash and NFO/BFO/CDS derivatives (15:20 IST); commodity covers MCX/NCO,
/// which trade until late evening and are squared off just before close.
type Segment = 'equity' | 'commodity';

const COMMODITY_EXCHANGES = ['MCX', 'NCO'];

function exchangeFilter(segment: Segment): Prisma.StringFilter {
  return segment === 'commodity'
    ? { in: COMMODITY_EXCHANGES }
    : { notIn: COMMODITY_EXCHANGES };
}

@Injectable()
export class AutoSquareService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AutoSquareService.name);
  private timer: NodeJS.Timeout | null = null;
  private mcxTimer: NodeJS.Timeout | null = null;
  private equityTarget: number | null = null;
  private mcxTarget: number | null = null;
  private readonly retries = new Set<NodeJS.Timeout>();

  constructor(
    private readonly prisma: PrismaService,
    @Inject(forwardRef(() => OrdersService))
    private readonly orders: OrdersService,
    @Inject(forwardRef(() => LimitWatcherService))
    private readonly limitWatcher: LimitWatcherService,
    private readonly holidays: HolidaysService,
  ) {}

  private calendar(): MarketCalendar {
    return calendarOf(this.holidays.getCachedHolidayDates());
  }

  onModuleInit() {
    this.scheduleNext();
    this.scheduleNextCommodity();
  }

  onModuleDestroy() {
    if (this.timer) clearTimeout(this.timer);
    if (this.mcxTimer) clearTimeout(this.mcxTimer);
    for (const t of this.retries) clearTimeout(t);
    this.retries.clear();
  }

  /// The timers wake at least hourly to re-plan, so a special session the
  /// owner enters on the day still gets its square-off.
  private scheduleNext() {
    const now = Date.now();
    const target = nextEquitySquareOff(this.calendar(), now);
    if (target !== this.equityTarget) {
      this.equityTarget = target;
      this.logger.log(
        `Next intraday auto-square at ${new Date(target).toISOString()} (in ${Math.round((target - now) / 60_000)} min)`,
      );
    }
    this.timer = setTimeout(
      () => {
        if (Date.now() < target - 1000) return this.scheduleNext();
        void this.runTimed('equity').finally(() => this.scheduleNext());
      },
      Math.max(1000, Math.min(target, now + RE_PLAN_MS) - now),
    );
  }

  /// Next MCX square-off instant: (evening close − lead) IST, which moves with
  /// US daylight saving, or (an earlier close − lead) on a day MCX ends early.
  private scheduleNextCommodity() {
    const now = Date.now();
    const target = nextCommoditySquareOff(this.calendar(), now);
    if (target !== this.mcxTarget) {
      this.mcxTarget = target;
      this.logger.log(
        `Next MCX intraday auto-square at ${new Date(target).toISOString()} (in ${Math.round((target - now) / 60_000)} min)`,
      );
    }
    this.mcxTimer = setTimeout(
      () => {
        if (Date.now() < target - 1000) return this.scheduleNextCommodity();
        void this.runTimed('commodity').finally(() =>
          this.scheduleNextCommodity(),
        );
      },
      Math.max(1000, Math.min(target, now + RE_PLAN_MS) - now),
    );
  }

  /**
   * The scheduled square-off. Never rejects: a run that fails outright (the
   * database unreachable, say) is logged, since an unhandled rejection would
   * end the whole API process, taking every user's connection down with it
   * at the busiest minute. A run that leaves positions open is tried again
   * (RETRY_RUN_MS, up to MAX_TIMED_RUNS runs).
   */
  private async runTimed(segment: Segment, attempt = 1): Promise<void> {
    let failed: number;
    try {
      failed = (await this.run(segment)).failed;
    } catch (err) {
      this.logger.error(
        `Auto-square (${segment}) run failed: ${(err as Error).message}`,
      );
      failed = 1;
    }
    if (failed === 0 || attempt >= MAX_TIMED_RUNS) return;
    this.logger.warn(
      `Auto-square (${segment}): positions left open; trying again in ` +
        `${RETRY_RUN_MS / 60_000} min (run ${attempt + 1} of ${MAX_TIMED_RUNS}).`,
    );
    const retry = setTimeout(() => {
      this.retries.delete(retry);
      void this.runTimed(segment, attempt + 1);
    }, RETRY_RUN_MS);
    retry.unref?.();
    this.retries.add(retry);
  }

  /**
   * Square off intraday positions for all users in one market segment. The
   * server's own job: its broker calls wait their turn (up to 2 minutes)
   * rather than being refused when the lane is busy.
   */
  async run(segment: Segment = 'equity'): Promise<SquareResult> {
    return inBackgroundJob(() => this.squareOff(segment));
  }

  private async squareOff(segment: Segment): Promise<SquareResult> {
    const result: SquareResult = { cancelled: 0, squared: 0, failed: 0 };
    this.logger.log(`Auto-square (${segment}) run starting`);

    // 1) Cancel every pending intraday order in this segment.
    const pending = await this.prisma.order.findMany({
      where: {
        status: OrderStatus.PENDING,
        product: OrderProduct.INTRADAY,
        exchange: exchangeFilter(segment),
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
  /// cancel isn't one); user-triggered runs place an ordinary MARKET order.
  private async squarePosition(
    p: {
      id: string;
      userId: string;
      tradingsymbol: string;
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
