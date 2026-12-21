import { Injectable } from '@nestjs/common';
import { User } from '@prisma/client';
import { isExchange } from '../common/exchange';
import {
  istInstant,
  MarketSegment,
  segmentOf,
} from '../common/market-calendar';
import { paiseToRupees, rupeesToPaise } from '../common/money';
import { valuePosition } from '../common/valuation';
import { HolidaysService } from '../market/holidays.service';
import { ScripMasterService } from '../market/scrip-master.service';
import { STARTING_BALANCE_P, tradingSeries } from '../pnl/pnl.math';
import { PortfolioService } from '../portfolio/portfolio.service';
import { PrismaService } from '../prisma/prisma.service';
import { Asked, nextLook, tradingDay } from './home-widgets.rules';
import {
  Listing,
  listingKey,
  WidgetPrice,
  WidgetPricesService,
} from './widget-prices.service';

const round2 = (n: number) => Math.round(n * 100) / 100;

/** An account made after the midnight snapshots (00:05 IST) has none yet. */
const SNAPSHOT_MINUTE = 5;

/**
 * What a phone's home-screen widgets show (GET /home-widgets): prices, and
 * the person's own profit for the day, never a tournament account's.
 */
@Injectable()
export class HomeWidgetsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly portfolio: PortfolioService,
    private readonly scripMaster: ScripMasterService,
    private readonly holidays: HolidaysService,
    private readonly prices: WidgetPricesService,
  ) {}

  async view(
    user: Pick<User, 'id' | 'createdAt'>,
    asked: readonly Asked[],
    withDay: boolean,
    now = Date.now(),
  ) {
    const cal = this.holidays.calendar();
    const listings = asked.map((a) => this.listing(a));
    const date = withDay ? tradingDay(cal, now) : null;
    const book = date ? await this.book(user, date) : null;
    const prices = await this.prices.prices(
      [...listings, ...(book?.positions ?? [])],
      now,
    );
    const segments = new Set<MarketSegment>(
      [...listings, ...(book?.positions ?? [])].map((l) =>
        segmentOf(l.exchange),
      ),
    );
    if (withDay) segments.add('EQ');
    return {
      at: new Date(now).toISOString(),
      /** When to look again (home-widgets.rules.ts). */
      refreshAt: new Date(nextLook(cal, segments, now)).toISOString(),
      quotes: asked.flatMap((a, i) => {
        const p = prices.get(listingKey(listings[i]));
        if (!p) return [];
        const change = p.ltp - p.close;
        return [
          {
            exchange: a.exchange,
            token: a.token,
            price: p.ltp,
            change: round2(change),
            changePct: round2((change / p.close) * 100),
            open: cal.currentWindow(now, segmentOf(a.exchange)) !== null,
          },
        ];
      }),
      /** Null when it can't be worked out: never a wrong number. */
      day: date && book && this.day(date, book, prices),
    };
  }

  /**
   * Where it trades today: NSE moves stocks between series, renumbered. Not
   * for a contract: once it has expired, its name finds another one.
   */
  private listing({ exchange, token, name }: Asked): Listing {
    if (!isExchange(exchange)) return { exchange, token };
    const now =
      this.scripMaster.getByToken(exchange, token) ??
      (name && segmentOf(exchange) === 'EQ'
        ? this.scripMaster.getInstrument(name, exchange)
        : null);
    return { exchange, token: now?.token ?? token };
  }

  /**
   * The account now and as the day began: the snapshot every account gets
   * just after midnight, or the starting balance of one made since. Null for
   * an account that should have a snapshot and has none.
   */
  private async book(user: Pick<User, 'id' | 'createdAt'>, date: string) {
    const snapshot = await this.prisma.portfolioSnapshot.findUnique({
      where: {
        userId_asOfDate: {
          userId: user.id,
          asOfDate: new Date(`${date}T00:00:00.000Z`),
        },
      },
      select: { totalEquityP: true, createdAt: true },
    });
    const made = user.createdAt.getTime();
    if (!snapshot && made < istInstant(date, SNAPSHOT_MINUTE)) return null;
    const start = snapshot
      ? { at: snapshot.createdAt, equityP: snapshot.totalEquityP }
      : { at: new Date(0), equityP: STARTING_BALANCE_P };
    const books = await this.portfolio.readBooks([user.id], start.at);
    return {
      start,
      readAt: books.readAt,
      balanceP: books.wallets.get(user.id)!.balanceP,
      positions: books.positions
        .filter((p) => p.quantity !== 0)
        .map((p) => ({ ...p, token: p.symboltoken })),
      credits: (books.credits.get(user.id) ?? []).map((c) => ({
        at: c.createdAt,
        amountP: c.amountP,
      })),
    };
  }

  /** What the account made in the day, bonus credits aside. */
  private day(
    date: string,
    book: NonNullable<Awaited<ReturnType<HomeWidgetsService['book']>>>,
    prices: ReadonlyMap<string, WidgetPrice>,
  ) {
    let equityP = book.balanceP;
    for (const p of book.positions) {
      const price = prices.get(listingKey(p));
      // Valued at cost it would show a profit that isn't the day's.
      if (!price) return null;
      equityP += valuePosition(p, rupeesToPaise(price.ltp)).equityP;
    }
    const [start, now] = tradingSeries(
      [book.start, { at: book.readAt, equityP }],
      book.credits,
    );
    const profitP = now.tradingPnlP - start.tradingPnlP;
    return {
      date,
      profit: paiseToRupees(profitP),
      profitPct: round2((Number(profitP) / Number(book.start.equityP)) * 100),
    };
  }
}
