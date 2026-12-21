import { Injectable, Logger } from '@nestjs/common';
import {
  CorporateAction,
  CorporateActionKind,
  Order,
  OrderProduct,
  OrderSide,
  OrderStatus,
  Position,
  Prisma,
} from '@prisma/client';
import { istInstant } from '../common/market-calendar';
import { PnlAdjustment, replayPosition } from '../pnl/pnl.math';
import { effectiveAt, PnlService } from '../pnl/pnl.service';
import { PrismaService } from '../prisma/prisma.service';
import { WalletService } from '../wallet/wallet.service';
import {
  dividendHolding,
  HoldingChange,
  Ratio,
  splitHolding,
  splitOrder,
} from './corporate-actions.math';

/** One holding (and its pending orders): whose, which listing, which product. */
export interface Book {
  userId: string;
  exchange: string;
  symboltoken: string;
  product: OrderProduct;
}

/** What an action did to one book. */
export interface BookResult {
  /**
   * `done`: holdings or orders changed; `nothing`: none were held or
   * pending; `already`: done by an earlier run; `mismatch`: the trades since
   * the ex-date don't add up to the stored holding, so it was left alone
   * (an admin looks at it).
   */
  outcome: 'done' | 'nothing' | 'already' | 'mismatch';
  book: Book;
  change?: HoldingChange;
  /** Pending orders changed to match, as they are now (for the watcher). */
  changed: Order[];
  /** Pending orders with no whole share left: cancelled. */
  cancelled: Order[];
}

type Tx = Prisma.TransactionClient;

/** The action's ratio; a dividend's is 1 / 1. */
export function ratioOf(a: {
  kind: CorporateActionKind;
  ratioNum: number | null;
  ratioDen: number | null;
}): Ratio {
  if (a.kind === CorporateActionKind.DIVIDEND) return { num: 1, den: 1 };
  return { num: a.ratioNum ?? 1, den: a.ratioDen ?? 1 };
}

/** "YYYY-MM-DD" of an ex-date (a plain date, stored at UTC midnight). */
export const exYmd = (a: { exDate: Date }): string =>
  a.exDate.toISOString().slice(0, 10);

/**
 * Applies one corporate action to one holding and its pending orders, in one
 * transaction, as the order engine would: the orders locked first, then the
 * wallet, so it queues with any fill of the same account. An entry per
 * holding makes a second run skip what the first one did.
 *
 * A split or bonus is taken on the shares held when the ex-date began. Before
 * the market opens that is the holding as it stands, and every pending order
 * on it is at the old price. After the open (the server was down, or NSE
 * listed the action late) people may have traded at the new price since, so
 * the holding is rebuilt from its trades with the action put in at the start
 * of the day; a holding whose trades don't reproduce it as stored is left
 * alone rather than guessed at.
 */
@Injectable()
export class CorporateActionsApplier {
  private readonly logger = new Logger(CorporateActionsApplier.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly wallet: WalletService,
    private readonly pnl: PnlService,
  ) {}

  async apply(
    action: CorporateAction,
    book: Book,
    opts: {
      /** The market has been open since the ex-date began. */
      afterOpen: boolean;
      /** The shares' last price before the action, for a fraction's cash. */
      lastPriceP: bigint | null;
    },
  ): Promise<BookResult> {
    return this.prisma.$transaction(
      async (tx) => this.applyInTx(tx, action, book, opts),
      { timeout: 30_000, maxWait: 10_000 },
    );
  }

  private async applyInTx(
    tx: Tx,
    action: CorporateAction,
    book: Book,
    opts: { afterOpen: boolean; lastPriceP: bigint | null },
  ): Promise<BookResult> {
    const result: BookResult = {
      outcome: 'nothing',
      book,
      changed: [],
      cancelled: [],
    };
    const on = {
      userId: book.userId,
      exchange: book.exchange,
      symboltoken: book.symboltoken,
      product: book.product,
    };
    // The orders first (in id order), then the wallet: the order the engine
    // locks in, so this can't deadlock with a fill.
    const dividend = action.kind === CorporateActionKind.DIVIDEND;
    const orders = dividend ? [] : await this.lockPending(tx, on);
    const wallet = await this.wallet.getForUpdate(book.userId, tx);
    let reservedP = wallet.reservedP;
    const entryKey = { actionId: action.id, ...on };
    if (
      await tx.corporateActionEntry.findUnique({
        where: { actionId_userId_exchange_symboltoken_product: entryKey },
        select: { id: true },
      })
    ) {
      return { ...result, outcome: 'already' };
    }
    const dayStart = new Date(istInstant(exYmd(action), 0));
    const position = await tx.position.findUnique({
      where: {
        userId_symboltoken_exchange_product: {
          userId: book.userId,
          symboltoken: book.symboltoken,
          exchange: book.exchange,
          product: book.product,
        },
      },
    });

    const held = dividend
      ? await this.dividendChange(tx, action, on, position, dayStart)
      : await this.splitChange(tx, action, on, position, dayStart, opts);
    if (held === 'mismatch') return { ...result, outcome: 'mismatch' };

    const r = ratioOf(action);
    if (!dividend) {
      // Orders at the old price: all of them before the open; after it, only
      // those placed before the ex-date (later ones were at the new price).
      const old = opts.afterOpen
        ? orders.filter((o) => o.createdAt < dayStart)
        : orders;
      for (const order of old) {
        const after = splitOrder(order, r);
        if (after) {
          result.changed.push(
            await tx.order.update({
              where: { id: order.id },
              data: {
                ...after,
                // Keep exactly what the order holds in the wallet: the fill
                // or a cancel releases this amount (the engine's
                // buyReservationOf reads the old threshold × quantity when
                // it's 0, which the new terms would no longer give).
                ...(order.side === OrderSide.BUY && order.cashReservedP === 0n
                  ? { cashReservedP: reservedCashOf(order) }
                  : {}),
              },
            }),
          );
        } else {
          if (order.side === OrderSide.BUY) {
            const freeP = reservedCashOf(order);
            // Never below zero, should the wallet hold less than it should.
            reservedP = reservedP > freeP ? reservedP - freeP : 0n;
          }
          result.cancelled.push(
            await tx.order.update({
              where: { id: order.id },
              data: { status: OrderStatus.CANCELLED },
            }),
          );
        }
      }
    }

    const change = held?.change;
    if (!change && result.changed.length + result.cancelled.length === 0) {
      return result;
    }
    const cashP = change?.cashP ?? 0n;
    if (cashP !== 0n || reservedP !== wallet.reservedP) {
      // The wallet row is locked, so these figures can't have moved.
      await tx.wallet.update({
        where: { userId: book.userId },
        data: { balanceP: wallet.balanceP + cashP, reservedP },
      });
    }
    if (position) {
      await tx.position.update({
        where: { id: position.id },
        data: {
          ...held?.position,
          // Re-counted from the orders that hold shares now (a SELL that
          // opens an F&O short holds margin, not shares).
          ...(dividend ? {} : { reservedQty: await this.heldByOrders(tx, on) }),
        },
      });
    }
    await tx.corporateActionEntry.create({
      data: {
        ...entryKey,
        qtyBefore: change?.qtyBefore ?? 0,
        qtyAfter: change?.qtyAfter ?? 0,
        avgBeforeP: change?.avgBeforeP ?? 0n,
        avgAfterP: change?.avgAfterP ?? 0n,
        cashP: change?.cashP ?? 0n,
        bookedP: change?.bookedP ?? 0n,
        ordersChanged: result.changed.length,
        ordersCancelled: result.cancelled.length,
      },
    });
    return { ...result, outcome: 'done', change };
  }

  /** The pending orders on a book, locked. */
  private async lockPending(tx: Tx, on: Book): Promise<Order[]> {
    const ids = await tx.order.findMany({
      where: { ...on, status: OrderStatus.PENDING },
      select: { id: true },
      orderBy: { id: 'asc' },
    });
    const out: Order[] = [];
    for (const { id } of ids) {
      await tx.$queryRaw`SELECT "id" FROM "orders" WHERE "id" = ${id} FOR UPDATE`;
      const order = await tx.order.findUnique({ where: { id } });
      if (order?.status === OrderStatus.PENDING) out.push(order);
    }
    return out;
  }

  /**
   * A dividend on the shares held when the ex-date began: the holding now,
   * less what was bought and plus what was sold since (bought on the ex-date
   * is too late for it), and before any split from that day on.
   */
  private async dividendChange(
    tx: Tx,
    action: CorporateAction,
    on: Book,
    position: Position | null,
    dayStart: Date,
  ): Promise<{
    change: HoldingChange;
    position: Prisma.PositionUpdateInput;
  } | null> {
    const [since, split] = await Promise.all([
      this.filledSince(tx, on, dayStart),
      tx.corporateActionEntry.aggregate({
        where: { ...on, action: { exDate: { gte: action.exDate } } },
        _sum: { qtyBefore: true, qtyAfter: true },
      }),
    ]);
    const qty =
      (position?.quantity ?? 0) -
      since.reduce(
        (sum, o) => sum + (o.side === OrderSide.BUY ? o.quantity : -o.quantity),
        0,
      ) -
      ((split._sum.qtyAfter ?? 0) - (split._sum.qtyBefore ?? 0));
    if (qty <= 0 || !action.amountP) return null;
    const change = dividendHolding(
      qty,
      position?.avgPriceP ?? 0n,
      action.amountP,
    );
    return {
      change,
      // Booked as realised profit: it counts as return (the owner's choice),
      // and the price falls by about as much the same day.
      position: { realizedPnLP: { increment: change.bookedP } },
    };
  }

  /** A split or bonus on the shares held when the ex-date began. */
  private async splitChange(
    tx: Tx,
    action: CorporateAction,
    on: Book,
    position: Position | null,
    dayStart: Date,
    opts: { afterOpen: boolean; lastPriceP: bigint | null },
  ): Promise<
    | { change: HoldingChange; position: Prisma.PositionUpdateInput }
    | 'mismatch'
    | null
  > {
    const r = ratioOf(action);
    const since = opts.afterOpen
      ? await this.filledSince(tx, on, dayStart)
      : [];
    if (since.length === 0) {
      if (!position || position.quantity <= 0) return null;
      const change = splitHolding(
        position.quantity,
        position.avgPriceP,
        r,
        opts.lastPriceP,
      );
      return {
        change,
        position: {
          quantity: change.qtyAfter,
          avgPriceP: change.avgAfterP,
          realizedPnLP: { increment: change.bookedP },
        },
      };
    }
    // Traded since: rebuild the holding from its trades, with the action put
    // in where it belongs.
    if (!position) return null;
    const [fills, earlier] = await Promise.all([
      this.pnl.fillsOf(on, tx),
      this.pnl.adjustments(on.userId, [on], tx),
    ]);
    const asStored = replayPosition(fills, earlier);
    const booked = bookedOf(asStored);
    if (
      asStored.state.quantity !== position.quantity ||
      booked !== position.realizedPnLP
    ) {
      this.logger.warn(
        `${action.symbol} ${action.kind}: ${on.userId}'s ${on.product} holding (${position.quantity} shares) isn't what its trades give (${asStored.state.quantity}), so it was left as it is`,
      );
      return 'mismatch';
    }
    const before = replayPosition(
      fills.filter((f) => f.filledAt < dayStart),
      earlier.filter((a) => a.at.getTime() <= dayStart.getTime()),
    ).state;
    if (before.quantity <= 0) return null;
    // The price before the action is gone after the open: a fraction is paid
    // at its cost.
    const change = splitHolding(before.quantity, before.avgPriceP, r, null);
    const own: PnlAdjustment = {
      at: effectiveAt(action.exDate),
      kind: action.kind,
      exchange: on.exchange,
      symboltoken: on.symboltoken,
      product: on.product,
      ratioNum: r.num,
      ratioDen: r.den,
      qtyBefore: change.qtyBefore,
      qtyAfter: change.qtyAfter,
      avgAfterP: change.avgAfterP,
      bookedP: change.bookedP,
    };
    const after = replayPosition(
      fills,
      [...earlier, own].sort((a, b) => a.at.getTime() - b.at.getTime()),
    );
    return {
      change,
      position: {
        quantity: after.state.quantity,
        avgPriceP: after.state.avgPriceP,
        realizedPnLP: bookedOf(after),
      },
    };
  }

  private async filledSince(tx: Tx, on: Book, dayStart: Date) {
    return tx.order.findMany({
      where: {
        ...on,
        status: OrderStatus.FILLED,
        filledAt: { gte: dayStart },
      },
      select: { side: true, quantity: true },
    });
  }

  /** Shares the book's pending sells hold, as they are now. */
  private async heldByOrders(tx: Tx, on: Book): Promise<number> {
    const held = await tx.order.aggregate({
      where: {
        ...on,
        status: OrderStatus.PENDING,
        side: OrderSide.SELL,
        shortIntent: false,
      },
      _sum: { quantity: true },
    });
    return held._sum.quantity ?? 0;
  }
}

/**
 * Cash a pending BUY holds in the wallet (OrdersService.buyReservationOf):
 * the amount it was placed with, or price × quantity on orders from before
 * that amount was stored.
 */
function reservedCashOf(order: Order): bigint {
  if (order.cashReservedP > 0n) return order.cashReservedP;
  const priceP =
    order.type === 'STOP_LOSS' || order.type === 'TRAILING_STOP'
      ? order.triggerPriceP
      : order.limitPriceP;
  return priceP === null ? 0n : priceP * BigInt(order.quantity);
}

/** What a replay says the engine booked (Position.realizedPnLP). */
function bookedOf(r: ReturnType<typeof replayPosition>): bigint {
  return (
    r.effects.reduce(
      (s, e) => s + e.grossP - (e.closedQty > 0 ? e.chargesP : 0n),
      0n,
    ) + r.adjustments.reduce((s, a) => s + a.grossP, 0n)
  );
}
