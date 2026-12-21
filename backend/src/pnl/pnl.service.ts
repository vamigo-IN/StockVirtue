import { Injectable, Logger } from '@nestjs/common';
import { CorporateActionKind, OrderStatus, Prisma } from '@prisma/client';
import { addDays, istDate, istInstant } from '../common/market-calendar';
import { PrismaService } from '../prisma/prisma.service';
import {
  computePnl,
  FillPnl,
  fillPnls,
  PnlAdjustment,
  PnlFill,
  PnlReport,
  positionKey,
  StoredPosition,
} from './pnl.math';

/** Fills replayed per person at most (newest kept): far beyond real use. */
export const PNL_HISTORY_CAP = 50_000;

const FILL_SELECT = {
  id: true,
  side: true,
  quantity: true,
  fillPriceP: true,
  feesP: true,
  filledAt: true,
  createdAt: true,
  symbol: true,
  tradingsymbol: true,
  symboltoken: true,
  exchange: true,
  product: true,
} satisfies Prisma.OrderSelect;

type FillRow = Prisma.OrderGetPayload<{ select: typeof FILL_SELECT }>;

const ADJUSTMENT_SELECT = {
  exchange: true,
  symboltoken: true,
  product: true,
  qtyBefore: true,
  qtyAfter: true,
  avgAfterP: true,
  bookedP: true,
  action: {
    select: {
      symbol: true,
      kind: true,
      exDate: true,
      ratioNum: true,
      ratioDen: true,
    },
  },
} satisfies Prisma.CorporateActionEntrySelect;

type AdjustmentRow = Prisma.CorporateActionEntryGetPayload<{
  select: typeof ADJUSTMENT_SELECT;
}>;

/** A position, as the engine keys it. */
type Key = { exchange: string; symboltoken: string; product: string };

/** Last price in paise by `exchange:token` (see pnl.math `priceKey`). */
export type PriceMap = ReadonlyMap<string, bigint>;

/**
 * The centralised P&L (see pnl.math.ts for the definitions): the portfolio,
 * positions, analytics, achievements, trade history and the daily summary
 * all read it. Reads fills and positions only, with no broker or quote
 * dependency, so the worker can use it too; callers that want unrealised
 * P&L pass the prices.
 */
@Injectable()
export class PnlService {
  private readonly logger = new Logger(PnlService.name);

  constructor(private readonly prisma: PrismaService) {}

  /**
   * All-time P&L: every fill, with the stored positions (the engine's open
   * quantity and average) valued at `prices`. Pass `positions` when you have
   * already loaded them.
   */
  async allTime(
    userId: string,
    opts: { prices?: PriceMap; positions?: readonly StoredPosition[] } = {},
  ): Promise<PnlReport> {
    const [fills, adjustments, positions] = await Promise.all([
      this.history(userId),
      this.adjustments(userId),
      opts.positions ??
        this.prisma.position.findMany({
          where: { userId },
          select: {
            exchange: true,
            symboltoken: true,
            product: true,
            symbol: true,
            tradingsymbol: true,
            quantity: true,
            avgPriceP: true,
            realizedPnLP: true,
          },
        }),
    ]);
    const report = computePnl({
      fills,
      adjustments,
      positions,
      prices: opts.prices,
    });
    const off = report.positions.filter((p) => !p.reconciled);
    if (off.length > 0) {
      this.logger.debug(
        `P&L for ${userId}: ${off.length} position(s) not reproduced by their fills (${off
          .map((p) => p.key)
          .join(', ')})`,
      );
    }
    return report;
  }

  /**
   * P&L of the window [start, end): the closes and charges of the fills in
   * it, each close at the average from the position's full history, and the
   * dividends paid in it. Its positions are the ones traded or paid in the
   * window, open quantity as at `end`, valued at `prices` if given
   * (unrealised is 0 without them).
   */
  async window(
    userId: string,
    window: { start: Date; end: Date },
    opts: { prices?: PriceMap } = {},
  ): Promise<PnlReport> {
    return computePnl({
      ...(await this.windowHistory(userId, window)),
      window: { start: window.start.getTime(), end: window.end.getTime() },
      prices: opts.prices,
    });
  }

  /**
   * What the P&L of [start, end) is worked out from: of each position traded
   * or paid in it, every fill up to `end` and every corporate action.
   */
  async windowHistory(
    userId: string,
    window: { start: Date; end: Date },
  ): Promise<{ fills: PnlFill[]; adjustments: PnlAdjustment[] }> {
    const [traded, acted] = await Promise.all([
      this.prisma.order.findMany({
        where: {
          userId,
          status: OrderStatus.FILLED,
          filledAt: { gte: window.start, lt: window.end },
        },
        select: { exchange: true, symboltoken: true, product: true },
        distinct: ['exchange', 'symboltoken', 'product'],
      }),
      this.prisma.corporateActionEntry.findMany({
        where: {
          userId,
          action: { exDate: exDatesIn(window.start, window.end) },
        },
        select: { exchange: true, symboltoken: true, product: true },
        distinct: ['exchange', 'symboltoken', 'product'],
      }),
    ]);
    const keys = new Map<string, Key>();
    for (const k of [...traded, ...acted]) keys.set(positionKey(k), k);
    if (keys.size === 0) return { fills: [], adjustments: [] };
    const [fills, adjustments] = await Promise.all([
      this.history(userId, [...keys.values()], window.end),
      this.adjustments(userId, [...keys.values()]),
    ]);
    return { fills, adjustments };
  }

  /**
   * Each filled order's own P&L (what it closed, before charges, and its
   * charges), for trade history. Other orders are absent from the map.
   */
  async forOrders(
    userId: string,
    orders: readonly {
      id: string;
      status: OrderStatus;
      fillPriceP: bigint | null;
      exchange: string;
      symboltoken: string;
      product: string;
    }[],
  ): Promise<Map<string, FillPnl>> {
    const filled = orders.filter(
      (o) => o.status === OrderStatus.FILLED && o.fillPriceP !== null,
    );
    if (filled.length === 0) return new Map();
    const keys = new Map<string, Key>();
    for (const o of filled) keys.set(positionKey(o), o);
    const [history, adjustments] = await Promise.all([
      this.history(userId, [...keys.values()]),
      this.adjustments(userId, [...keys.values()]),
    ]);
    return fillPnls(history, new Set(filled.map((o) => o.id)), adjustments);
  }

  /**
   * A person's fills, oldest first: all of them, or those of the given
   * positions, filled before `end` if given.
   */
  private async history(
    userId: string,
    keys?: readonly Key[],
    end?: Date,
    db: Pick<Prisma.TransactionClient, 'order'> = this.prisma,
  ): Promise<PnlFill[]> {
    const rows = await db.order.findMany({
      where: {
        userId,
        status: OrderStatus.FILLED,
        ...(end ? { filledAt: { lt: end } } : {}),
        ...(keys
          ? {
              OR: keys.map((k) => ({
                exchange: k.exchange,
                symboltoken: k.symboltoken,
                product: k.product as FillRow['product'],
              })),
            }
          : {}),
      },
      orderBy: [{ filledAt: 'desc' }, { createdAt: 'desc' }],
      select: FILL_SELECT,
      take: PNL_HISTORY_CAP,
    });
    if (rows.length >= PNL_HISTORY_CAP) {
      this.logger.warn(
        `P&L for ${userId}: over ${PNL_HISTORY_CAP} fills, using the newest only`,
      );
    }
    const out: PnlFill[] = [];
    for (let i = rows.length - 1; i >= 0; i--) {
      const fill = toFill(rows[i]);
      if (fill) out.push(fill);
    }
    return out;
  }

  /** Every fill of one position, oldest first (in `db`'s transaction). */
  async fillsOf(
    position: Key & { userId: string },
    db?: Pick<Prisma.TransactionClient, 'order'>,
  ): Promise<PnlFill[]> {
    return this.history(position.userId, [position], undefined, db);
  }

  /**
   * A person's corporate actions (splits, bonuses, dividends), oldest first:
   * all of them, or those on the given positions.
   */
  async adjustments(
    userId: string,
    keys?: readonly Key[],
    db: Pick<Prisma.TransactionClient, 'corporateActionEntry'> = this.prisma,
  ): Promise<PnlAdjustment[]> {
    if (keys && keys.length === 0) return [];
    const rows = await db.corporateActionEntry.findMany({
      where: {
        userId,
        ...(keys
          ? {
              OR: keys.map((k) => ({
                exchange: k.exchange,
                symboltoken: k.symboltoken,
                product: k.product as FillRow['product'],
              })),
            }
          : {}),
      },
      orderBy: { createdAt: 'asc' },
      select: ADJUSTMENT_SELECT,
    });
    return rows
      .map(toAdjustment)
      .sort((a, b) => a.at.getTime() - b.at.getTime());
  }
}

/**
 * The ex-dates (plain dates, stored at UTC midnight) that take effect in
 * [start, end): those whose IST day starts in it.
 */
function exDatesIn(start: Date, end: Date): { gte: Date; lte: Date } {
  const first = addDays(istDate(start.getTime() - 1), 1);
  const last = istDate(end.getTime() - 1);
  return {
    gte: new Date(`${first}T00:00:00Z`),
    lte: new Date(`${last}T00:00:00Z`),
  };
}

/** When an action on this ex-date took effect: that day's 00:00 IST. */
export function effectiveAt(exDate: Date): Date {
  return new Date(istInstant(exDate.toISOString().slice(0, 10), 0));
}

/** A stored corporate action on a holding, as the P&L replays it. */
export function toAdjustment(r: AdjustmentRow): PnlAdjustment {
  const split = r.action.kind !== CorporateActionKind.DIVIDEND;
  return {
    // Before every fill of the ex-date and after every earlier one, however
    // late the action was applied.
    at: effectiveAt(r.action.exDate),
    kind: r.action.kind,
    exchange: r.exchange,
    symboltoken: r.symboltoken,
    product: r.product,
    symbol: r.action.symbol,
    ratioNum: split ? (r.action.ratioNum ?? 1) : 1,
    ratioDen: split ? (r.action.ratioDen ?? 1) : 1,
    qtyBefore: r.qtyBefore,
    qtyAfter: r.qtyAfter,
    avgAfterP: r.avgAfterP,
    bookedP: r.bookedP,
  };
}

/** A filled order as a fill; one without a price isn't one. */
export function toFill(r: FillRow): PnlFill | null {
  if (r.fillPriceP === null) return null;
  return {
    id: r.id,
    side: r.side,
    quantity: r.quantity,
    fillPriceP: r.fillPriceP,
    feesP: r.feesP,
    // A fill always has filledAt; very old rows may not, so fall back to
    // when the order was created rather than lose it.
    filledAt: r.filledAt ?? r.createdAt,
    exchange: r.exchange,
    symboltoken: r.symboltoken,
    product: r.product,
    symbol: r.symbol,
    tradingsymbol: r.tradingsymbol,
  };
}
