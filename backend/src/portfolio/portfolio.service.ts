import { Injectable, Optional } from '@nestjs/common';
import { Position, Prisma, Wallet } from '@prisma/client';
import { commoditySpec } from '../common/contract-specs';
import { Exchange } from '../common/exchange';
import { addDays, istDate, istInstant } from '../common/market-calendar';
import { paiseToRupees, rupeesToPaise } from '../common/money';
import { valuePosition } from '../common/valuation';
import { PriceBasis } from '../corporate-actions/price-basis';
import { CompanyDirectoryService } from '../market/company-directory.service';
import { ScripMasterService } from '../market/scrip-master.service';
import {
  positionKey,
  priceKey,
  totalsOf,
  tradingSeries,
} from '../pnl/pnl.math';
import { pnlJson, reportJson } from '../pnl/pnl.serializer';
import { PnlService } from '../pnl/pnl.service';
import { PrismaService } from '../prisma/prisma.service';
import { LivePricesService } from '../smartapi/live-prices.service';
import { SmartApiService } from '../smartapi/smartapi.service';
import { WalletService } from '../wallet/wallet.service';

export interface TotalsP {
  totalEquityP: bigint;
  investedP: bigint;
  realizedPnLP: bigint;
  unrealizedPnLP: bigint;
  balanceP: bigint;
  marginReservedP: bigint;
}

/// SmartAPI's multi-quote accepts at most 50 tokens per request.
const QUOTE_BATCH = 50;

/// How many contracts' last known prices are kept (oldest dropped first).
const LAST_PRICE_CAP = 20_000;

/** Open contracts priced for a valuation. */
export interface PricedContracts {
  /** `exchange:token` → rupees: priced now, or the last known price. */
  prices: Map<string, number>;
  /** Contracts priced from their last known price: the quote failed now. */
  stale: Set<string>;
  /** Contracts with no price at all, so valued at cost. */
  unpriced: Set<string>;
}

/** A bonus credit, for trading-only returns. */
export interface CreditRow {
  amountP: bigint;
  createdAt: Date;
}

/** Several users' books, read in one snapshot (PortfolioService.readBooks). */
export interface Books {
  /** When they were read. */
  readAt: Date;
  userIds: string[];
  wallets: Map<string, Wallet>;
  positions: Position[];
  /** Each user's bonus credits since the date asked for. */
  credits: Map<string, CreditRow[]>;
}

/** Books priced (PortfolioService.priceBooks). */
export interface PricedBooks {
  totals: Map<string, TotalsP>;
  /** Users holding a contract priced from its last known price. */
  stale: Set<string>;
  /** Users holding a contract with no price at all (valued at cost). */
  unpriced: Set<string>;
}

@Injectable()
export class PortfolioService {
  /// The price each contract last had (`exchange:token` → rupees), from the
  /// live feed or a quote. When the broker's quote fails, a holding is valued
  /// at this price rather than at cost: a cost value shows no P&L at all, and
  /// moves every ranking the holder is in until the quote comes back.
  private readonly lastPrices = new Map<string, number>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly wallet: WalletService,
    private readonly smartapi: SmartApiService,
    private readonly scripMaster: ScripMasterService,
    private readonly directory: CompanyDirectoryService,
    private readonly pnl: PnlService,
    @Optional() private readonly live?: LivePricesService,
    @Optional() private readonly basis?: PriceBasis,
  ) {}

  /// The portfolio, with P&L from the centralised calculation (pnl/): for
  /// the whole book and for each open position, realised (before charges),
  /// charges, net realised, unrealised (live) and net incl. open.
  ///
  /// Legacy fields: `realizedPnL` / `totalRealizedPnL` are realised P&L
  /// BEFORE charges (they used to be the engine's booked figure, net of the
  /// closing fill's charges only, so with `totalFeesPaid` beside them every
  /// closing charge was counted twice); `totalFeesPaid` is every fill's
  /// charges, once. Unrealised and equity are unchanged.
  async getPortfolio(userId: string) {
    const [wallet, allPositions] = await Promise.all([
      this.wallet.get(userId),
      this.prisma.position.findMany({
        where: { userId },
        orderBy: { openedAt: 'asc' },
      }),
    ]);

    const openPositions = allPositions.filter((p) => p.quantity !== 0);
    const ltpByKey = await this.fetchLtpMap(openPositions);

    const [report, creditsAgg] = await Promise.all([
      this.pnl.allTime(userId, {
        prices: toPaiseMap(ltpByKey),
        positions: allPositions,
      }),
      this.prisma.walletCredit.aggregate({
        where: { userId },
        _sum: { amountP: true },
      }),
    ]);
    const pnlByKey = new Map(report.positions.map((p) => [p.key, p]));

    let investedP = 0n;
    let currentP = 0n;
    let unrealizedP = 0n;
    let equityP = wallet.balanceP;
    const positions = openPositions.map((position) => {
      const ltp = ltpByKey.get(priceKey(position)) ?? null;
      const v = valuePosition(
        position,
        ltp !== null ? rupeesToPaise(ltp) : null,
      );
      investedP += v.investedP;
      currentP += position.quantity < 0 ? -v.currentP : v.currentP;
      unrealizedP += v.unrealizedP;
      equityP += v.equityP;
      const inst = this.scripMaster.getByToken(
        position.exchange as Exchange,
        position.symboltoken,
      );
      const spec = commoditySpec(position.exchange, position.symbol);
      // This position's own fills (all time) and its live unrealised.
      const pnl =
        pnlByKey.get(positionKey(position)) ?? totalsOf(0n, 0n, v.unrealizedP);
      return {
        symbol: position.symbol,
        tradingsymbol: position.tradingsymbol,
        symboltoken: position.symboltoken,
        exchange: position.exchange,
        companyName:
          position.exchange === 'NSE' || position.exchange === 'BSE'
            ? this.directory.nameFor(position.symbol)
            : null,
        // Contract lot size (1 for cash) — lets the client constrain F&O
        // square-off quantity to whole lots, like the buy flow.
        lotSize: inst?.lotSize ?? 1,
        quoteUnit: spec?.quoteUnit ?? null,
        product: position.product,
        quantity: position.quantity, // signed
        isShort: position.quantity < 0,
        // Futures held on margin: `invested` is the blocked margin and the
        // position adds only its P&L to equity (see common/valuation).
        leveraged: position.leveraged,
        reservedQty: position.reservedQty,
        availableQty: position.quantity - position.reservedQty,
        avgPrice: paiseToRupees(position.avgPriceP),
        invested: paiseToRupees(v.investedP),
        margin: paiseToRupees(position.marginP),
        contractValue: paiseToRupees(v.exposureP),
        ltp,
        currentValue: paiseToRupees(v.currentP),
        unrealizedPnL: paiseToRupees(v.unrealizedP),
        unrealizedPnLPct:
          v.investedP === 0n
            ? 0
            : (Number(v.unrealizedP) / Number(v.investedP)) * 100,
        // Realised P&L before charges (this position's charges: pnl.charges).
        realizedPnL: paiseToRupees(pnl.realizedGrossP),
        pnl: pnlJson(pnl),
        openedAt: position.openedAt.toISOString(),
      };
    });

    const totalCreditsP = creditsAgg._sum.amountP ?? 0n;

    return {
      wallet: {
        balance: paiseToRupees(wallet.balanceP),
        reserved: paiseToRupees(wallet.reservedP),
        marginReserved: paiseToRupees(wallet.marginReservedP),
        available: paiseToRupees(
          wallet.balanceP - wallet.reservedP - wallet.marginReservedP,
        ),
        balanceInPaise: wallet.balanceP.toString(),
        reservedInPaise: wallet.reservedP.toString(),
        marginReservedInPaise: wallet.marginReservedP.toString(),
      },
      positions,
      summary: {
        invested: paiseToRupees(investedP),
        currentValue: paiseToRupees(currentP),
        unrealizedPnL: paiseToRupees(unrealizedP),
        // Realised P&L before charges; the charges are totalFeesPaid.
        totalRealizedPnL: paiseToRupees(report.realizedGrossP),
        totalFeesPaid: paiseToRupees(report.chargesP),
        totalMarginReserved: paiseToRupees(wallet.marginReservedP),
        totalEquity: paiseToRupees(equityP),
        // Referral bonuses & promos received — money in, not trading profit.
        totalCredits: paiseToRupees(totalCreditsP),
        // Dividends received, all time: part of the realised P&L.
        totalDividends: paiseToRupees(report.dividendsP),
        positionsCount: positions.length,
        // The broker-style split, all time. net = realizedNet + unrealized
        // = totalEquity − starting balance − totalCredits.
        pnl: {
          ...pnlJson(report),
          realizedPositions: report.realizedPositions,
          winningPositions: report.winningPositions,
        },
      },
    };
  }

  /// P&L for a period, from the centralised calculation. No period: all
  /// time, open positions at live prices. `today`, or `from`/`to` (IST
  /// dates, both inclusive): realised (before charges), charges and net
  /// realised of the fills in it, each close at the position's running
  /// average. Open positions aren't priced for a period.
  async getPnl(
    userId: string,
    period: {
      today?: boolean;
      from?: string;
      to?: string;
      /** An exact window [start, end), e.g. a daily trade summary's. */
      start?: Date;
      end?: Date;
    },
    now = new Date(),
  ) {
    if (period.start && period.end) {
      const report = await this.pnl.window(userId, {
        start: period.start,
        end: period.end,
      });
      return { period: 'window', ...reportJson(report, false) };
    }
    if (period.today || period.from || period.to) {
      const today = istDate(now);
      const fromDay = period.today ? today : (period.from ?? '2000-01-01');
      const toDay = period.today ? today : (period.to ?? today);
      const report = await this.pnl.window(userId, {
        start: new Date(istInstant(fromDay, 0)),
        end: new Date(istInstant(addDays(toDay, 1), 0)),
      });
      return {
        period: period.today ? 'today' : 'range',
        ...reportJson(report, false),
      };
    }
    const positions = await this.prisma.position.findMany({
      where: { userId },
    });
    const ltpByKey = await this.fetchLtpMap(
      positions.filter((p) => p.quantity !== 0),
    );
    const report = await this.pnl.allTime(userId, {
      prices: toPaiseMap(ltpByKey),
      positions,
    });
    return { period: 'all', ...reportJson(report, true) };
  }

  /// Paise-level totals reused by the snapshot writer, rooms and the
  /// leaderboard. The keys match the PortfolioSnapshot columns exactly.
  async computeTotalsP(userId: string): Promise<TotalsP> {
    const map = await this.computeTotalsForUsersP([userId]);
    return map.get(userId)!;
  }

  /// Batched variant: one wallet query, one positions query and ONE set of
  /// multi-quote calls for every user — a room leaderboard with 40 members
  /// no longer fans out into 40 separate quote round-trips.
  async computeTotalsForUsersP(
    userIds: string[],
  ): Promise<Map<string, TotalsP>> {
    const unique = [...new Set(userIds)];
    if (unique.length === 0) return new Map<string, TotalsP>();

    const [wallets, allPositions] = await Promise.all([
      this.prisma.wallet.findMany({ where: { userId: { in: unique } } }),
      this.prisma.position.findMany({ where: { userId: { in: unique } } }),
    ]);
    const walletByUser = await this.walletsOf(unique, wallets);
    const open = allPositions.filter((p) => p.quantity !== 0);
    const { prices } = await this.priceContracts(open);
    return totalsFrom(unique, walletByUser, allPositions, prices);
  }

  /// Several users' books for a record that can't be redone, such as a
  /// tournament's opening or closing bell: wallets, positions and bonus
  /// credits read in one snapshot, so a fill or a credit landing meanwhile
  /// is either wholly in it or wholly out (read separately, a fill's cash
  /// could be counted without its position). Priced with priceBooks, as
  /// often as it takes to get fresh prices, without reading them again.
  async readBooks(userIds: string[], creditsSince?: Date): Promise<Books> {
    const unique = [...new Set(userIds)];
    const readAt = new Date();
    const where = { userId: { in: unique } };
    const [wallets, positions, creditRows] = await this.prisma.$transaction(
      [
        this.prisma.wallet.findMany({ where }),
        this.prisma.position.findMany({ where }),
        this.prisma.walletCredit.findMany({
          where: creditsSince
            ? { ...where, createdAt: { gte: creditsSince } }
            : { userId: { in: [] } }, // none asked for
          select: { userId: true, amountP: true, createdAt: true },
          orderBy: { createdAt: 'asc' },
        }),
      ],
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
    const credits = new Map<string, CreditRow[]>();
    for (const c of creditRows) {
      const list = credits.get(c.userId) ?? [];
      list.push({ amountP: c.amountP, createdAt: c.createdAt });
      credits.set(c.userId, list);
    }
    return {
      readAt,
      userIds: unique,
      wallets: await this.walletsOf(unique, wallets),
      positions,
      credits,
    };
  }

  /// Totals of books read by readBooks, at the prices now. Reports the users
  /// holding a contract the quote couldn't price now, so the caller can wait
  /// for a fresh quote and price them again.
  async priceBooks(books: Books): Promise<PricedBooks> {
    const open = books.positions.filter((p) => p.quantity !== 0);
    const priced = await this.priceContracts(open);
    const out: PricedBooks = {
      totals: totalsFrom(
        books.userIds,
        books.wallets,
        books.positions,
        priced.prices,
      ),
      stale: new Set(),
      unpriced: new Set(),
    };
    for (const p of open) {
      const key = priceKey(p);
      if (priced.unpriced.has(key)) out.unpriced.add(p.userId);
      else if (priced.stale.has(key)) out.stale.add(p.userId);
    }
    return out;
  }

  /// Each user's wallet. A user who has never traded may not have a wallet
  /// row yet: it's created with the starting balance.
  private async walletsOf(
    userIds: string[],
    wallets: Wallet[],
  ): Promise<Map<string, Wallet>> {
    const byUser = new Map<string, Wallet>(wallets.map((w) => [w.userId, w]));
    for (const id of userIds) {
      if (!byUser.has(id)) byUser.set(id, await this.wallet.get(id));
    }
    return byUser;
  }

  /// Reads the user's daily portfolio snapshots back as a series.
  /// `days = null` returns all snapshots; otherwise returns the trailing N.
  ///
  /// P&L is trading only, as in rooms and on the leaderboard: each point
  /// also carries the bonus credits received by the time it was captured
  /// (`credits`) and the trading P&L to date (`tradingPnL` = equity −
  /// starting balance − credits). A day's P&L is the change in
  /// `tradingPnL`, never the change in `totalEquity`, which a referral
  /// bonus also moves. `totalEquity` stays the real equity.
  async getHistory(userId: string, days: number | null) {
    const [rows, credits] = await Promise.all([
      this.prisma.portfolioSnapshot.findMany({
        where: {
          userId,
          ...(days != null
            ? {
                asOfDate: {
                  gte: new Date(Date.now() - days * 24 * 60 * 60 * 1000),
                },
              }
            : {}),
        },
        orderBy: { asOfDate: 'asc' },
      }),
      this.prisma.walletCredit.findMany({
        where: { userId },
        select: { amountP: true, createdAt: true },
      }),
    ]);
    // A snapshot's equity is captured when its row is written (createdAt);
    // a credit lands in the same transaction as the balance it grows.
    const trading = tradingSeries(
      rows.map((r) => ({ at: r.createdAt, equityP: r.totalEquityP })),
      credits.map((c) => ({ at: c.createdAt, amountP: c.amountP })),
    );
    return {
      points: rows.map((r, i) => ({
        asOfDate: r.asOfDate.toISOString().slice(0, 10),
        totalEquity: paiseToRupees(r.totalEquityP),
        invested: paiseToRupees(r.investedP),
        realizedPnL: paiseToRupees(r.realizedPnLP),
        unrealizedPnL: paiseToRupees(r.unrealizedPnLP),
        balance: paiseToRupees(r.balanceP),
        marginReserved: paiseToRupees(r.marginReservedP),
        credits: paiseToRupees(trading[i].creditsP),
        tradingPnL: paiseToRupees(trading[i].tradingPnlP),
      })),
      fetchedAt: new Date().toISOString(),
    };
  }

  /// `exchange:token` → LTP for every distinct contract (see priceContracts).
  private async fetchLtpMap(
    positions: { exchange: string; symboltoken: string }[],
  ): Promise<Map<string, number>> {
    return (await this.priceContracts(positions)).prices;
  }

  /// Prices every distinct contract: from the live feed where it has a
  /// current price (LivePricesService), the rest in ≤50-token multi-quote
  /// batches. Best-effort: a contract the quote didn't price (a failed or
  /// refused batch, a contract left out of the answer) gets its last known
  /// price, and only one never priced since the server started is left
  /// unpriced (valued at cost). Never fails the caller.
  private async priceContracts(
    positions: { exchange: string; symboltoken: string }[],
  ): Promise<PricedContracts> {
    const tokens = new Map<string, Set<string>>();
    for (const p of positions) {
      let set = tokens.get(p.exchange);
      if (!set) tokens.set(p.exchange, (set = new Set()));
      set.add(p.symboltoken);
    }
    const priced: PricedContracts = {
      prices: new Map(),
      stale: new Set(),
      unpriced: new Set(),
    };
    const flat: { exchange: string; token: string }[] = [];
    for (const [exchange, set] of tokens) {
      for (const token of set) {
        const live = this.live?.price(exchange, token);
        if (live) this.priced(priced, `${exchange}:${token}`, live.ltp);
        else flat.push({ exchange, token });
      }
    }
    for (let i = 0; i < flat.length; i += QUOTE_BATCH) {
      const batch: Record<string, string[]> = {};
      for (const { exchange, token } of flat.slice(i, i + QUOTE_BATCH)) {
        (batch[exchange] ??= []).push(token);
      }
      try {
        const fetched = await this.smartapi.getMultiQuote(batch, 'LTP');
        for (const q of fetched) {
          if (q.ltp > 0) {
            this.priced(priced, `${q.exchange}:${q.symbolToken}`, q.ltp);
          }
        }
      } catch {
        // this batch falls back to the last known prices below
      }
    }
    for (const { exchange, token } of flat) {
      const key = `${exchange}:${token}`;
      if (priced.prices.has(key)) continue;
      const last = this.lastPrices.get(key);
      if (last === undefined) {
        priced.unpriced.add(key);
      } else {
        // Kept from before a split today: in today's shares (PriceBasis).
        priced.prices.set(
          key,
          this.basis?.price(exchange, token, last) ?? last,
        );
        priced.stale.add(key);
      }
    }
    return priced;
  }

  /// A price just read: used, and kept as the contract's last known price.
  private priced(out: PricedContracts, key: string, ltp: number): void {
    out.prices.set(key, ltp);
    this.lastPrices.delete(key); // re-inserted last: the newest
    this.lastPrices.set(key, ltp);
    if (this.lastPrices.size > LAST_PRICE_CAP) {
      const oldest = this.lastPrices.keys().next();
      if (!oldest.done) this.lastPrices.delete(oldest.value);
    }
  }
}

/** Each user's totals from their wallet, positions and contract prices. */
function totalsFrom(
  userIds: string[],
  walletByUser: Map<string, Wallet>,
  positions: Position[],
  prices: Map<string, number>,
): Map<string, TotalsP> {
  const out = new Map<string, TotalsP>();
  for (const id of userIds) {
    const w = walletByUser.get(id)!;
    out.set(id, {
      totalEquityP: w.balanceP,
      investedP: 0n,
      realizedPnLP: 0n,
      unrealizedPnLP: 0n,
      balanceP: w.balanceP,
      marginReservedP: w.marginReservedP,
    });
  }
  for (const p of positions) {
    const t = out.get(p.userId);
    if (!t) continue;
    t.realizedPnLP += p.realizedPnLP;
    if (p.quantity === 0) continue;
    const ltp = prices.get(priceKey(p));
    const v = valuePosition(p, ltp !== undefined ? rupeesToPaise(ltp) : null);
    t.investedP += v.investedP;
    t.unrealizedPnLP += v.unrealizedP;
    t.totalEquityP += v.equityP;
  }
  return out;
}

/** Rupee LTPs (`exchange:token`) as paise, for the P&L calculation. */
function toPaiseMap(ltpByKey: Map<string, number>): Map<string, bigint> {
  const out = new Map<string, bigint>();
  for (const [key, ltp] of ltpByKey) out.set(key, rupeesToPaise(ltp));
  return out;
}
