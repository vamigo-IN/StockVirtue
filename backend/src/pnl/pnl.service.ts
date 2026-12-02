import { Injectable, Logger } from '@nestjs/common';
import { OrderStatus, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  computePnl,
  FillPnl,
  fillPnls,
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
    const [fills, positions] = await Promise.all([
      this.history(userId),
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
    const report = computePnl({ fills, positions, prices: opts.prices });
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
   * it, each close at the average from the position's full history. Its
   * positions are the ones traded in the window, open quantity as at `end`,
   * valued at `prices` if given (unrealised is 0 without them).
   */
  async window(
    userId: string,
    window: { start: Date; end: Date },
    opts: { prices?: PriceMap } = {},
  ): Promise<PnlReport> {
    const traded = await this.prisma.order.findMany({
      where: {
        userId,
        status: OrderStatus.FILLED,
        filledAt: { gte: window.start, lt: window.end },
      },
      select: { exchange: true, symboltoken: true, product: true },
      distinct: ['exchange', 'symboltoken', 'product'],
    });
    const fills =
      traded.length === 0 ? [] : await this.history(userId, traded, window.end);
    return computePnl({
      fills,
      window: { start: window.start.getTime(), end: window.end.getTime() },
      prices: opts.prices,
    });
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
    const history = await this.history(userId, [...keys.values()]);
    return fillPnls(history, new Set(filled.map((o) => o.id)));
  }

  /**
   * A person's fills, oldest first: all of them, or those of the given
   * positions, filled before `end` if given.
   */
  private async history(
    userId: string,
    keys?: readonly Key[],
    end?: Date,
  ): Promise<PnlFill[]> {
    const rows = await this.prisma.order.findMany({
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
