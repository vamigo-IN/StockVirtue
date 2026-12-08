import { Inject, Injectable, Logger, forwardRef } from '@nestjs/common';
import { OrderOrigin, OrderSide, OrderStatus } from '@prisma/client';
import { Exchange, isExchange } from '../common/exchange';
import { ScripMasterService } from '../market/scrip-master.service';
import { PrismaService } from '../prisma/prisma.service';
import { inBackgroundJob } from '../smartapi/smartapi.rate-limiter';
import { RunSegment } from './fills-plan';
import { LimitWatcherService } from './limit-watcher.service';
import { OrdersService } from './orders.service';

// SmartAPI scrip-master expiry format: DDMMMYYYY (e.g. "30JAN2025").
const MONTHS: Record<string, number> = {
  JAN: 0, FEB: 1, MAR: 2, APR: 3, MAY: 4, JUN: 5,
  JUL: 6, AUG: 7, SEP: 8, OCT: 9, NOV: 10, DEC: 11,
};

const IST_OFFSET_MS = (5 * 60 + 30) * 60 * 1000;

/// Which derivatives book a run settles. Equity derivatives (NFO/BFO/CDS)
/// settle five minutes after the F&O close; commodity derivatives (MCX/NCO)
/// trade into the evening and settle just after the MCX close (23:30, or
/// 23:55 while the US is on daylight saving). The times are in fills-plan.ts.
type Segment = RunSegment;

const SEGMENT_EXCHANGES: Record<Segment, string[]> = {
  equity: ['NFO', 'BFO', 'CDS'],
  commodity: ['MCX', 'NCO'],
};

function todayInIst(): string {
  // YYYY-MM-DD in IST (the date that an expiry like "30JAN2025" denotes).
  const ist = new Date(Date.now() + IST_OFFSET_MS);
  const y = ist.getUTCFullYear();
  const m = String(ist.getUTCMonth() + 1).padStart(2, '0');
  const d = String(ist.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function parseExpiryToIsoDate(expiry: string): string | null {
  const m = /^(\d{1,2})([A-Z]{3})(\d{4})$/.exec(expiry);
  if (!m) return null;
  const day = parseInt(m[1], 10);
  const mon = MONTHS[m[2]];
  const year = parseInt(m[3], 10);
  if (mon === undefined) return null;
  return `${year}-${String(mon + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export interface SettlementResult {
  cancelled: number;
  closed: number;
  failed: number;
  scanned: number;
  /**
   * Why nothing was tried: the scrip master isn't loaded yet (every contract
   * would look expired), or another run is in progress. Try again later.
   */
  skipped?: 'not-ready' | 'busy';
}

/**
 * Settles expiring derivatives. The timed runs are jobs on the fills queue,
 * planned and retried there (fills.processor.ts), so a restart at the wrong
 * minute can't drop one.
 */
@Injectable()
export class ExpirySettlementService {
  private readonly logger = new Logger(ExpirySettlementService.name);
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly scripMaster: ScripMasterService,
    @Inject(forwardRef(() => OrdersService))
    private readonly orders: OrdersService,
    private readonly limitWatcher: LimitWatcherService,
  ) {}

  /// Whether a contract is due for settlement: it expires on the run's day
  /// (`asOf`, an IST date) or expired before it. A contract that no longer
  /// appears in the scrip master at all has expired too — the master only
  /// lists live contracts.
  private dueContract(
    exchange: string,
    tradingsymbol: string,
    token: string,
    asOf: string,
  ): { due: boolean; quotable: boolean; overdue: boolean } {
    if (!isExchange(exchange)) {
      return { due: false, quotable: false, overdue: false };
    }
    const inst =
      this.scripMaster.getInstrument(tradingsymbol, exchange) ??
      this.scripMaster.getByToken(exchange, token);
    if (!inst) return { due: true, quotable: false, overdue: true };
    if (!inst.expiry) return { due: false, quotable: true, overdue: false };
    const iso = parseExpiryToIsoDate(inst.expiry);
    return {
      due: iso !== null && iso <= asOf,
      quotable: true,
      overdue: iso !== null && iso < asOf,
    };
  }

  /**
   * Settles every open derivative in `segment` that expires on `asOf` (an IST
   * date, YYYY-MM-DD; today when not given) or earlier. A timed run passes
   * the day it was planned for, so a run made up late — after midnight, when
   * the API was down at the close — settles that day's expiries and never
   * the next day's contracts, which still trade (8 Dec 2026: Monday's run,
   * made up at the first start with the fills queue, closed every contract
   * expiring that Tuesday at Monday's close).
   *
   * The server's own job: its broker calls wait their turn (up to 2 minutes)
   * rather than being refused when the lane is busy. Safe to repeat: a
   * second run finds only what is still open.
   */
  async run(
    segment: Segment = 'equity',
    asOf: string = todayInIst(),
  ): Promise<SettlementResult> {
    return inBackgroundJob(() => this.settle(segment, asOf));
  }

  private async settle(
    segment: Segment,
    asOf: string,
  ): Promise<SettlementResult> {
    const result: SettlementResult = {
      cancelled: 0,
      closed: 0,
      failed: 0,
      scanned: 0,
    };
    // Without a loaded scrip master every contract would look "missing" —
    // i.e. expired — so never settle blind.
    if (!this.scripMaster.isReady()) return { ...result, skipped: 'not-ready' };
    if (this.running) return { ...result, skipped: 'busy' };
    this.running = true;
    const exchanges = SEGMENT_EXCHANGES[segment];
    try {
      // Step 1: cancel resting orders on contracts that are expiring (or have
      // expired) — they'd otherwise sit PENDING with nothing to fire against
      // and keep cash / quantity reserved.
      const pending = await this.prisma.order.findMany({
        where: { status: OrderStatus.PENDING, exchange: { in: exchanges } },
      });
      for (const o of pending) {
        if (!this.dueContract(o.exchange, o.tradingsymbol, o.symboltoken, asOf).due) {
          continue;
        }
        try {
          await this.orders.cancel(o.userId, o.id);
          this.limitWatcher.untrack(o.id);
          result.cancelled += 1;
        } catch (err) {
          this.logger.warn(
            `Pre-expiry cancel failed for order ${o.id}: ${(err as Error).message}`,
          );
        }
      }

      // Step 2: close the positions.
      const positions = await this.prisma.position.findMany({
        where: { quantity: { not: 0 }, exchange: { in: exchanges } },
      });
      for (const p of positions) {
        result.scanned += 1;
        const due = this.dueContract(p.exchange, p.tradingsymbol, p.symboltoken, asOf);
        if (!due.due) continue;
        const qty = Math.abs(p.quantity) - p.reservedQty;
        if (qty <= 0) continue;
        try {
          if (due.quotable) {
            await this.orders.place({
              userId: p.userId,
              symbol: p.tradingsymbol,
              exchange: p.exchange as Exchange,
              side: p.quantity > 0 ? OrderSide.SELL : OrderSide.BUY,
              quantity: qty,
              product: p.product,
              origin: OrderOrigin.EXPIRY,
              // Settle instantly at the last (close) price — never leave a
              // cancellable pending order sitting overnight.
              forceFill: true,
            });
          } else {
            // Contract already gone from the feed (it expired on a day we
            // missed): settle flat at cost so it stops lingering as an
            // unpriceable zombie position.
            await this.orders.settleAtPrice(p.id, p.avgPriceP);
          }
          result.closed += 1;
        } catch (err) {
          // Expiring TODAY: a transient quote failure must not wipe a real
          // P&L — leave it for the retry below. Already past expiry: the
          // feed has stopped quoting it, so settle flat at cost.
          if (!due.overdue) {
            result.failed += 1;
            this.logger.warn(
              `Settlement failed for ${p.userId} ${p.tradingsymbol}: ${(err as Error).message}`,
            );
            continue;
          }
          try {
            await this.orders.settleAtPrice(p.id, p.avgPriceP);
            result.closed += 1;
          } catch (fallbackErr) {
            result.failed += 1;
            this.logger.warn(
              `Settlement failed for ${p.userId} ${p.tradingsymbol}: ${(fallbackErr as Error).message}`,
            );
          }
        }
      }
      this.logger.log(
        `Expiry settlement (${segment}) as of ${asOf}: scanned ${result.scanned}, closed ${result.closed}, cancelled ${result.cancelled}, failed ${result.failed}`,
      );
      return result;
    } finally {
      this.running = false;
    }
  }
}
