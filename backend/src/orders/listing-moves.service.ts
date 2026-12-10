import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';
import { OrderProduct, OrderStatus } from '@prisma/client';
import { ScripMasterService } from '../market/scrip-master.service';
import type { Instrument } from '../market/scrip-master.types';
import { PrismaService } from '../prisma/prisma.service';
import { errorLine, LimitWatcherService } from './limit-watcher.service';
import { OrdersService } from './orders.service';

/**
 * More listings than this moving in one load is taken to be a broken scrip
 * master rather than NSE's moves: nothing moves, and an error is logged.
 */
export const MAX_LISTING_MOVES = 200;

/** One listing whose shares now trade under another. */
interface Move {
  exchange: string;
  token: string;
  name: string;
  to: Instrument;
}

/** What one run moved. */
export interface ListingMovesReport {
  /** Listings found moved. */
  listings: number;
  /** Open positions moved (one per user and product). */
  positions: number;
  /** Pending orders moved. */
  orders: number;
  /** Books left where they are: the user holds the new listing too. */
  kept: number;
}

/**
 * Keeps holdings on the listing their shares trade under. NSE moves stocks
 * between series (EQ to BE for trade-for-trade, an SME board to EQ), which
 * renames the listing and can renumber its token, and Angel's scrip master
 * then lists the shares only under the new one. A position stays keyed by
 * the token it was bought under, so a holding NSE had moved could not be
 * sold (a sell by name finds the new listing, where the user holds
 * nothing), was priced at its old listing's last trade, and its pending
 * orders never saw a tick.
 *
 * After every load of the scrip master this finds the open positions and
 * pending orders in NSE and BSE shares whose listing has moved
 * (ScripMasterService.movedTo) and moves each user's book to the new
 * listing (OrdersService.moveToListing), then has the limit watcher follow
 * the moved orders. It runs in the API, where the watcher is, one run at a
 * time.
 */
@Injectable()
export class ListingMovesService
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(ListingMovesService.name);
  private removeListener: (() => void) | null = null;
  private running = false;
  private again = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly scripMaster: ScripMasterService,
    private readonly orders: OrdersService,
    private readonly watcher: LimitWatcherService,
  ) {}

  onApplicationBootstrap(): void {
    this.removeListener = this.scripMaster.onLoaded(
      () => void this.runSafely(),
    );
    // The start-up load came before this listened.
    if (this.scripMaster.isReady()) void this.runSafely();
  }

  onModuleDestroy(): void {
    this.removeListener?.();
  }

  /** Never throws. A load during a run runs it once more afterwards. */
  async runSafely(): Promise<void> {
    if (this.running) {
      this.again = true;
      return;
    }
    this.running = true;
    try {
      do {
        this.again = false;
        try {
          await this.run();
        } catch (err) {
          this.logger.error(
            `Moving holdings to their new listings failed: ${errorLine(err)}`,
          );
        }
      } while (this.again);
    } finally {
      this.running = false;
    }
  }

  async run(): Promise<ListingMovesReport> {
    const report: ListingMovesReport = {
      listings: 0,
      positions: 0,
      orders: 0,
      kept: 0,
    };
    const moves = await this.findMoves();
    if (moves.length === 0) return report;
    if (moves.length > MAX_LISTING_MOVES) {
      this.logger.error(
        `${moves.length} held listings look moved in one scrip master load (at most ${MAX_LISTING_MOVES} are moved), so none were: check the scrip master. First few: ${moves
          .slice(0, 5)
          .map((m) => `${m.name} ${m.exchange} ${m.token} → ${m.to.symbol}`)
          .join(', ')}`,
      );
      return report;
    }
    report.listings = moves.length;
    for (const move of moves) {
      const done = await this.moveBooks(move);
      report.positions += done.positions;
      report.orders += done.orders;
      report.kept += done.kept;
    }
    return report;
  }

  /** Listings with open positions or pending orders whose shares moved. */
  private async findMoves(): Promise<Move[]> {
    const exchange = { in: ['NSE', 'BSE'] };
    const by: ('exchange' | 'symboltoken' | 'symbol')[] = [
      'exchange',
      'symboltoken',
      'symbol',
    ];
    const [held, pending] = await Promise.all([
      this.prisma.position.groupBy({
        by,
        where: { exchange, quantity: { not: 0 } },
      }),
      this.prisma.order.groupBy({
        by,
        where: { exchange, status: OrderStatus.PENDING },
      }),
    ]);
    const moves = new Map<string, Move>();
    for (const row of [...held, ...pending]) {
      const key = `${row.exchange}:${row.symboltoken}`;
      if (moves.has(key)) continue;
      const to = this.scripMaster.movedTo(
        row.exchange,
        row.symboltoken,
        row.symbol,
      );
      if (to) {
        moves.set(key, {
          exchange: row.exchange,
          token: row.symboltoken,
          name: row.symbol,
          to,
        });
      }
    }
    return [...moves.values()];
  }

  /** Moves every user's book in one listing, one user and product at once. */
  private async moveBooks(
    move: Move,
  ): Promise<{ positions: number; orders: number; kept: number }> {
    const on = { exchange: move.exchange, symboltoken: move.token };
    const [held, pending] = await Promise.all([
      this.prisma.position.findMany({
        where: { ...on, quantity: { not: 0 } },
        select: { userId: true, product: true },
      }),
      this.prisma.order.findMany({
        where: { ...on, status: OrderStatus.PENDING },
        select: { userId: true, product: true },
      }),
    ]);
    const books = new Map<string, { userId: string; product: OrderProduct }>();
    for (const b of [...held, ...pending]) {
      books.set(`${b.userId}|${b.product}`, b);
    }
    const done = { positions: 0, orders: 0, kept: 0 };
    const kept: string[] = [];
    for (const { userId, product } of books.values()) {
      try {
        const result = await this.orders.moveToListing(
          userId,
          product,
          move,
          move.to,
        );
        for (const order of result.pending) {
          this.watcher.untrack(order.id);
          this.watcher.track(order);
        }
        if (result.outcome === 'moved') done.positions += 1;
        if (result.outcome === 'kept') kept.push(`${userId} (${product})`);
        done.orders += result.pending.length;
      } catch (err) {
        this.logger.error(
          `Couldn't move ${userId}'s ${product} ${move.name} (${move.exchange} ${move.token}) to ${move.to.symbol}: ${errorLine(err)}`,
        );
      }
    }
    done.kept = kept.length;
    this.logger.log(
      `${move.name} (${move.exchange} ${move.token}) now trades as ${move.to.symbol} (${move.to.token}): moved ${done.positions} holding(s) and ${done.orders} pending order(s) there`,
    );
    if (kept.length > 0) {
      this.logger.warn(
        `Left on ${move.name}'s old listing (${move.exchange} ${move.token}), as they hold ${move.to.symbol} too: ${kept.join(', ')}`,
      );
    }
    return done;
  }
}
