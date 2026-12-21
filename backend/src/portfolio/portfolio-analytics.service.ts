import { Injectable } from '@nestjs/common';
import { OrderSide, OrderStatus, OrderProduct } from '@prisma/client';
import { paiseToRupees } from '../common/money';
import {
  adjustmentsByPosition,
  PnlAdjustment,
  positionKey,
  tradingSeries,
} from '../pnl/pnl.math';
import { realizedPnlJson } from '../pnl/pnl.serializer';
import { PnlService } from '../pnl/pnl.service';
import { PrismaService } from '../prisma/prisma.service';

/// One row of the per-symbol P&L table on /portfolio/analytics: one
/// position (exchange + contract + product), from the centralised P&L.
export interface SymbolPnL {
  symbol: string;
  exchange: string;
  /// The contract and product of this row (an underlying can have several).
  tradingsymbol: string;
  product: OrderProduct;
  /// Total filled buys of this position (lifetime), in rupees.
  invested: number;
  /// Realised P&L BEFORE charges (lifetime); the charges are `fees`.
  realizedPnL: number;
  /// Open quantity (signed: positive = long, negative = short).
  openQty: number;
  avgPrice: number;
  /// The open leg at its average price (analytics doesn't fetch quotes;
  /// the live value is on the portfolio).
  currentValue: number | null;
  /// Net realised P&L: realizedPnL − fees (open legs aren't priced here).
  totalPnL: number;
  /// Filled orders of this position.
  trades: number;
  /// Charges and taxes on this position's fills, each fill once.
  fees: number;
  /// The same split under the shared names.
  pnl: { realizedGross: number; charges: number; realizedNet: number };
}

/// Aggregate risk metrics derived from the trailing equity curve in
/// `portfolio_snapshots`. We compute daily returns and standard
/// metrics — annualised assuming 252 trading days.
export interface RiskMetrics {
  /// Number of snapshot points used. Metrics below are unreliable
  /// when points < 30.
  points: number;
  /// (last - first) / first × 100 on the trading-only curve (bonus
  /// credits excluded). Same number the history screen's header shows;
  /// included so the analytics page is self-contained.
  totalReturnPct: number;
  /// Annualised standard deviation of daily returns × √252.
  annualisedVolPct: number;
  /// Annualised Sharpe = (mean daily return × 252 − rf) / annualisedVol.
  /// We use a 0% risk-free rate since the simulator has no cash earning
  /// interest; document if/when you wire one.
  sharpe: number;
  /// Like Sharpe but only considers downside deviation (returns < 0).
  /// Less penalising of upside volatility.
  sortino: number;
  /// Max peak-to-trough drawdown as a positive percent.
  maxDrawdownPct: number;
  /// Compound annual growth rate (geometric). Useful when the user
  /// wants a single "how good is my strategy" headline number.
  cagrPct: number;
  /// Beta vs Nifty 50 — covariance(user, nifty) / var(nifty), computed
  /// over the same daily windows when available. null when we don't
  /// have the benchmark series cached locally (we use the user's own
  /// snapshots as a proxy fallback; future revision can attach a
  /// snapshotted Nifty curve).
  beta: number | null;
}

/// One disposal row in the capital-gains report.
export interface CapGainRow {
  symbol: string;
  exchange: string;
  /// Quantity sold/closed in this disposal.
  quantity: number;
  buyDate: string;
  sellDate: string;
  buyPrice: number;
  sellPrice: number;
  gain: number;
  /// Indian tax classification: equity held > 365 days = LONG, else SHORT.
  /// F&O contracts and intraday MIS are always SHORT regardless of holding.
  term: 'SHORT' | 'LONG';
  /// Bonus shares: they cost nothing, and count from the day they came.
  bonus: boolean;
}

export interface CapGainsReport {
  rows: CapGainRow[];
  shortTermTotal: number;
  longTermTotal: number;
  total: number;
  /// Window the report covered: from the earliest BUY we found to "now".
  /// Used by the mobile UI to label the report.
  from: string | null;
  to: string;
  /// There were bonus shares, so this can differ a lot from the P&L until
  /// they are sold too (the P&L spreads the cost over all the shares).
  bonusShares: boolean;
}

/// Shares bought together, for the first-in-first-out report.
interface Lot {
  qty: number;
  pricePerShare: number; // gross of fees
  feeAlloc: number; // remaining fee budget allocated to this lot
  filledAt: Date;
  bonus: boolean;
}

@Injectable()
export class PortfolioAnalyticsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly pnl: PnlService,
  ) {}

  /// Lifetime P&L per position, from the centralised calculation: each
  /// row's realised (before charges), charges, trade count and buys come
  /// from that position's own fills. (They used to be grouped by the
  /// underlying name, so every NIFTY contract and the CNC and MIS rows of a
  /// stock repeated each other's fees and trades, and the realised figure
  /// already had the closing charges deducted with the fees shown beside
  /// it.) No quotes: the open leg is shown at its average price.
  async perSymbolPnL(userId: string): Promise<SymbolPnL[]> {
    const positions = await this.prisma.position.findMany({
      where: { userId },
      orderBy: { openedAt: 'asc' },
    });
    const report = await this.pnl.allTime(userId, { positions });
    const byKey = new Map(report.positions.map((p) => [p.key, p]));

    return positions.map((p) => {
      const r = byKey.get(positionKey(p));
      const split = realizedPnlJson({
        realizedGrossP: r?.realizedGrossP ?? 0n,
        chargesP: r?.chargesP ?? 0n,
        realizedNetP: r?.realizedNetP ?? 0n,
        unrealizedP: 0n,
        netP: 0n,
      });
      return {
        symbol: p.symbol,
        exchange: p.exchange,
        tradingsymbol: p.tradingsymbol,
        product: p.product,
        invested: paiseToRupees(r?.boughtP ?? 0n),
        realizedPnL: split.realizedGross,
        openQty: p.quantity,
        avgPrice: paiseToRupees(p.avgPriceP),
        currentValue: paiseToRupees(p.avgPriceP * BigInt(Math.abs(p.quantity))),
        totalPnL: split.realizedNet,
        trades: r?.fills ?? 0,
        fees: split.charges,
        pnl: split,
      };
    });
  }

  /// Compute Sharpe / Sortino / Max DD / CAGR / Beta from the user's
  /// PortfolioSnapshot history. Beta vs Nifty stays null for now —
  /// we'd need to snapshot a benchmark curve to wire it; the field is
  /// in the response shape so the client doesn't break when we do.
  ///
  /// Trading only, like rooms and the leaderboard: the curve is the
  /// equity with every bonus credit received after the first snapshot
  /// taken out, so a referral bonus never counts as a return.
  async riskMetrics(userId: string): Promise<RiskMetrics> {
    const [snaps, credits] = await Promise.all([
      this.prisma.portfolioSnapshot.findMany({
        where: { userId },
        orderBy: { asOfDate: 'asc' },
        select: { asOfDate: true, totalEquityP: true, createdAt: true },
      }),
      this.prisma.walletCredit.findMany({
        where: { userId },
        select: { amountP: true, createdAt: true },
      }),
    ]);
    if (snaps.length < 2) {
      return {
        points: snaps.length,
        totalReturnPct: 0,
        annualisedVolPct: 0,
        sharpe: 0,
        sortino: 0,
        maxDrawdownPct: 0,
        cagrPct: 0,
        beta: null,
      };
    }

    const equities = tradingSeries(
      snaps.map((s) => ({ at: s.createdAt, equityP: s.totalEquityP })),
      credits.map((c) => ({ at: c.createdAt, amountP: c.amountP })),
    ).map((p) => Number(p.tradingEquityP));
    const first = equities[0];
    const last = equities[equities.length - 1];
    const totalReturnPct = first > 0 ? ((last - first) / first) * 100 : 0;

    // Daily simple returns r_i = (P_i / P_{i-1}) − 1.
    const returns: number[] = [];
    for (let i = 1; i < equities.length; i++) {
      if (equities[i - 1] <= 0) continue;
      returns.push(equities[i] / equities[i - 1] - 1);
    }
    const mean = avg(returns);
    const variance = returns.length > 1
      ? returns.reduce((a, r) => a + (r - mean) ** 2, 0) / (returns.length - 1)
      : 0;
    const stdev = Math.sqrt(variance);
    const annualisedVol = stdev * Math.sqrt(252);
    const sharpe = stdev === 0 ? 0 : (mean * 252) / annualisedVol;

    const downsideReturns = returns.filter((r) => r < 0);
    const downVariance = downsideReturns.length > 0
      ? downsideReturns.reduce((a, r) => a + r * r, 0) / downsideReturns.length
      : 0;
    const downStdev = Math.sqrt(downVariance);
    const sortino =
      downStdev === 0 ? 0 : (mean * 252) / (downStdev * Math.sqrt(252));

    // Max drawdown — walk the equity curve tracking running peak.
    let peak = equities[0];
    let maxDD = 0;
    for (const e of equities) {
      if (e > peak) peak = e;
      const dd = peak > 0 ? (peak - e) / peak : 0;
      if (dd > maxDD) maxDD = dd;
    }

    // CAGR — geometric annualised. Days span between first and last snapshot.
    const dayMs = 24 * 60 * 60 * 1000;
    const days = Math.max(
      1,
      (snaps[snaps.length - 1].asOfDate.getTime() -
        snaps[0].asOfDate.getTime()) /
        dayMs,
    );
    const years = days / 365.25;
    const cagr = first > 0 && years > 0
      ? Math.pow(last / first, 1 / years) - 1
      : 0;

    return {
      points: snaps.length,
      totalReturnPct,
      annualisedVolPct: annualisedVol * 100,
      sharpe,
      sortino,
      maxDrawdownPct: maxDD * 100,
      cagrPct: cagr * 100,
      beta: null,
    };
  }

  /// FIFO capital gains: walks every filled order chronologically,
  /// maintains a per-(symbol, exchange, product) buy lot queue, and
  /// produces a disposal row for every sell. Loss disposals are
  /// included so the user can net them against gains for tax
  /// reporting.
  ///
  /// Indian-tax rules implemented:
  ///   * Equity delivery (CNC) held > 365 days → LONG term
  ///   * Equity delivery (CNC) held ≤ 365 days → SHORT term
  ///   * Equity intraday (MIS) and F&O → SHORT term (business income)
  ///   * Fees on each leg are amortised pro-rata into the gain.
  ///   * A split spreads a lot's cost over its new shares and keeps its
  ///     date; bonus shares cost nothing and are held from the ex-date
  ///     (Income-tax Act, section 55(2)(aa)(iiia)).
  async capitalGains(
    userId: string,
    opts: { from?: Date; to?: Date } = {},
  ): Promise<CapGainsReport> {
    // Every fill up to `to`: a sale inside the window can come out of lots
    // bought before it, so `from` only filters the disposals below.
    const [orders, adjustments] = await Promise.all([
      this.prisma.order.findMany({
        where: {
          userId,
          status: OrderStatus.FILLED,
          ...(opts.to ? { filledAt: { lte: opts.to } } : {}),
        },
        orderBy: [{ filledAt: 'asc' }, { createdAt: 'asc' }],
      }),
      this.pnl.adjustments(userId),
    ]);
    const actions = adjustmentsByPosition(adjustments);

    // FIFO buy queue per (contract, exchange, product). Long lots only —
    // short positions aren't really "capital gains"; for the simulator
    // they're realized P&L tracked separately on the Position row.
    const lots = new Map<string, Lot[]>();
    const shorts = new Map<string, number>();
    const rows: CapGainRow[] = [];
    let earliest: Date | null = null;

    for (const o of orders) {
      if (o.fillPriceP == null || o.filledAt == null) continue;
      if (!earliest) earliest = o.filledAt;
      // Per contract (token), not per underlying: a NIFTY option lot must
      // never be "sold" by a NIFTY futures fill.
      const key = positionKey(o);
      let queue = lots.get(key) ?? [];
      const due = actions.get(key);
      while (due?.length && due[0].at <= o.filledAt) {
        queue = adjustLots(queue, due.shift()!);
      }
      lots.set(key, queue);
      const price = paiseToRupees(o.fillPriceP);
      const fees = paiseToRupees(o.feesP);

      if (o.side === OrderSide.BUY) {
        // Shares that cover a short aren't there to be sold later.
        const covers = Math.min(o.quantity, shorts.get(key) ?? 0);
        shorts.set(key, (shorts.get(key) ?? 0) - covers);
        const qty = o.quantity - covers;
        if (qty > 0) {
          queue.push({
            qty,
            pricePerShare: price,
            feeAlloc: (fees * qty) / o.quantity,
            filledAt: o.filledAt,
            bonus: false,
          });
        }
        continue;
      }

      // SELL — consume lots FIFO.
      let remaining = o.quantity;
      const sellFeePerShare = fees / Math.max(1, o.quantity);
      while (remaining > 0 && queue.length > 0) {
        const head = queue[0];
        const take = Math.min(remaining, head.qty);
        // Allocate buy-side fees pro-rata to this slice.
        const buyFeeSlice = (head.feeAlloc * take) / head.qty;
        const buyCost = head.pricePerShare * take + buyFeeSlice;
        const sellProceeds = price * take - sellFeePerShare * take;
        const gain = sellProceeds - buyCost;
        const term = capGainTerm(
          o.product,
          o.exchange,
          head.filledAt,
          o.filledAt,
        );
        // A window lists only its own disposals (their lots may predate it).
        if (!opts.from || o.filledAt >= opts.from) {
          rows.push({
            symbol: o.symbol,
            exchange: o.exchange,
            quantity: take,
            buyDate: head.filledAt.toISOString().slice(0, 10),
            sellDate: o.filledAt.toISOString().slice(0, 10),
            buyPrice: head.pricePerShare,
            sellPrice: price,
            gain,
            term,
            bonus: head.bonus,
          });
        }
        head.qty -= take;
        head.feeAlloc -= buyFeeSlice;
        remaining -= take;
        if (head.qty === 0) queue.shift();
      }
      if (remaining > 0) shorts.set(key, (shorts.get(key) ?? 0) + remaining);
    }

    const shortTermTotal = rows
      .filter((r) => r.term === 'SHORT')
      .reduce((a, r) => a + r.gain, 0);
    const longTermTotal = rows
      .filter((r) => r.term === 'LONG')
      .reduce((a, r) => a + r.gain, 0);

    return {
      rows: rows.sort((a, b) => b.sellDate.localeCompare(a.sellDate)),
      shortTermTotal,
      longTermTotal,
      total: shortTermTotal + longTermTotal,
      from: (opts.from ?? earliest)?.toISOString().slice(0, 10) ?? null,
      to: new Date().toISOString().slice(0, 10),
      bonusShares: adjustments.some(
        (a) => a.kind === 'BONUS' && a.qtyAfter > a.qtyBefore,
      ),
    };
  }
}

/// The lots after a split or bonus (a dividend leaves them as they are).
function adjustLots(lots: Lot[], a: PnlAdjustment): Lot[] {
  if (a.kind === 'BONUS') {
    const qty = a.qtyAfter - a.qtyBefore;
    return qty > 0
      ? [
          ...lots,
          { qty, pricePerShare: 0, feeAlloc: 0, filledAt: a.at, bonus: true },
        ]
      : lots;
  }
  if (a.kind !== 'SPLIT' || a.qtyBefore === a.qtyAfter) return lots;
  // Whole shares in every lot, and in all of them as many as the holding has.
  let before = 0;
  let after = 0;
  return lots
    .map((lot) => {
      before += lot.qty;
      const upTo = Math.floor((before * a.ratioNum) / a.ratioDen);
      const qty = upTo - after;
      after = upTo;
      return {
        ...lot,
        qty,
        pricePerShare: (lot.pricePerShare * a.ratioDen) / a.ratioNum,
      };
    })
    .filter((lot) => lot.qty > 0);
}

function avg(arr: number[]): number {
  if (arr.length === 0) return 0;
  return arr.reduce((a, b) => a + b, 0) / arr.length;
}

/// Indian tax classification:
///   * MIS (intraday) → SHORT (treated as business income, but the
///     simulator collapses everything onto "short-term gains" so we
///     don't pretend to compute presumptive ITR 3 entries).
///   * F&O (NFO / BFO) → SHORT.
///   * Equity delivery (CNC) on NSE/BSE → LONG if held > 365 days.
function capGainTerm(
  product: OrderProduct,
  exchange: string,
  buyDate: Date,
  sellDate: Date,
): 'SHORT' | 'LONG' {
  if (product === OrderProduct.INTRADAY) return 'SHORT';
  const isFno = exchange === 'NFO' || exchange === 'BFO';
  if (isFno) return 'SHORT';
  const days =
    (sellDate.getTime() - buyDate.getTime()) / (24 * 60 * 60 * 1000);
  return days > 365 ? 'LONG' : 'SHORT';
}
