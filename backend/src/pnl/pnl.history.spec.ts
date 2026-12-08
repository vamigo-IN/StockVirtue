/* eslint-disable @typescript-eslint/no-unsafe-argument */
import { Logger } from '@nestjs/common';
import { OrderSide } from '@prisma/client';
import { PortfolioAnalyticsService } from '../portfolio/portfolio-analytics.service';
import { PortfolioSnapshotService } from '../portfolio/portfolio-snapshot.service';
import { PortfolioService } from '../portfolio/portfolio.service';
import { engine, R } from './pnl-fake-prisma.testspec';
import { STARTING_BALANCE_P, tradingSeries } from './pnl.math';
import { PnlService } from './pnl.service';

jest.mock('../notifications/notifications.service', () => ({
  NotificationsService: class {},
}));

Logger.overrideLogger(false);

const L = 100_000n * R; // ₹1 lakh in paise
const at = (iso: string) => new Date(iso);
const paise = (r: number) => Math.round(r * 100);

describe('trading-only history (pure)', () => {
  it('takes bonus credits out of every point, the same way rooms do', () => {
    const credits = [
      // Listed out of order on purpose.
      { at: at('2026-11-03T12:00:00Z'), amountP: 50_000n * R }, // between P1 and P2
      { at: at('2026-10-30T09:00:00Z'), amountP: 25_000n * R }, // before P0
    ];
    const series = tradingSeries(
      [
        { at: at('2026-11-02T00:00:00Z'), equityP: 10n * L + 25_000n * R },
        { at: at('2026-11-03T00:00:00Z'), equityP: 10n * L + 35_000n * R }, // +10k trading
        { at: at('2026-11-04T00:00:00Z'), equityP: 10n * L + 80_000n * R }, // −5k trading + 50k bonus
      ],
      credits,
    );
    expect(series.map((p) => p.creditsP)).toEqual([
      25_000n * R,
      25_000n * R,
      75_000n * R,
    ]);
    // Trading P&L to date = equity − ₹10L − credits.
    expect(series.map((p) => p.tradingPnlP)).toEqual([
      0n,
      10_000n * R,
      5_000n * R,
    ]);
    // Day by day: +10k, then −5k (not +45k: the bonus isn't profit).
    expect(series[1].tradingPnlP - series[0].tradingPnlP).toBe(10_000n * R);
    expect(series[2].tradingPnlP - series[1].tradingPnlP).toBe(-5_000n * R);
    // The curve without the window's credits, anchored at the first point.
    expect(series.map((p) => p.tradingEquityP)).toEqual([
      10n * L + 25_000n * R,
      10n * L + 35_000n * R,
      10n * L + 30_000n * R,
    ]);
  });

  it('counts a credit captured at the same instant as the point', () => {
    const t = at('2026-11-02T00:00:00Z');
    const [p] = tradingSeries(
      [{ at: t, equityP: STARTING_BALANCE_P + 25_000n * R }],
      [{ at: t, amountP: 25_000n * R }],
    );
    expect(p.tradingPnlP).toBe(0n);
  });

  it('without credits it is the equity itself', () => {
    const series = tradingSeries(
      [
        { at: at('2026-11-02T00:00:00Z'), equityP: 10n * L },
        { at: at('2026-11-03T00:00:00Z'), equityP: 10n * L - 1_500n * R },
      ],
      [],
    );
    expect(series.map((p) => p.tradingEquityP)).toEqual([
      10n * L,
      10n * L - 1_500n * R,
    ]);
    expect(series[1].tradingPnlP).toBe(-1_500n * R);
  });
});

describe('GET /portfolio/history and risk, end to end', () => {
  beforeEach(() => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask'] });
    // Tue 20 Oct 2026, 11:00 IST: equities open.
    jest.setSystemTime(new Date('2026-10-20T05:30:00Z'));
  });
  afterEach(() => jest.useRealTimers());

  it('a referral bonus moves the equity but never the day’s P&L', async () => {
    const e = engine();
    const pnl = new PnlService(e.prisma as any);
    const portfolio = new PortfolioService(
      e.prisma as any,
      e.wallet,
      e.smartapi as any,
      e.scripMaster as any,
      { nameFor: () => null } as any,
      pnl,
    );
    const snapshots = new PortfolioSnapshotService(e.prisma as any, portfolio, {
      evaluate: () => Promise.resolve([]),
    } as any);

    await e.trade('RELIANCE', 'NSE', OrderSide.BUY, 10);
    await snapshots.writeSnapshotForUser('u1', at('2026-10-20T18:30:00Z'));

    // The next day: a ₹25,000 referral bonus lands, RELIANCE gains ₹10.
    e.prisma.clock += 12 * 3_600_000;
    const bonusP = 25_000n * R;
    e.prisma.credits.push({
      userId: 'u1',
      amountP: bonusP,
      createdAt: new Date(e.prisma.clock),
    });
    e.prisma.wallets[0].balanceP += bonusP;
    e.prices['2885'] = 1_310;
    e.prisma.clock += 12 * 3_600_000;
    await snapshots.writeSnapshotForUser('u1', at('2026-10-21T18:30:00Z'));

    const { points } = await portfolio.getHistory('u1', null);
    expect(points).toHaveLength(2);
    const [d1, d2] = points;
    // The equity (unchanged meaning) includes the bonus …
    expect(d2.totalEquity - d1.totalEquity).toBe(25_100);
    // … the trading P&L doesn't: 10 shares × ₹10.
    expect(d2.credits - d1.credits).toBe(25_000);
    expect(d2.tradingPnL - d1.tradingPnL).toBe(100);

    // The history's trading P&L to date is the central net P&L incl. open.
    const now = await portfolio.getPortfolio('u1');
    expect(paise(d2.tradingPnL)).toBe(paise(now.summary.pnl.net));

    // Risk metrics run on the same trading-only curve.
    const risk = await new PortfolioAnalyticsService(
      e.prisma as any,
      pnl,
    ).riskMetrics('u1');
    expect(risk.points).toBe(2);
    expect(risk.totalReturnPct).toBeCloseTo((100 / d1.totalEquity) * 100, 8);
  });

  it('risk metrics: a bonus is not a return, nor does it hide a drawdown', async () => {
    const e = engine();
    const snap = (d: string, equityP: bigint) =>
      e.prisma.snapshots.push({
        userId: 'u1',
        asOfDate: at(`${d}T18:30:00Z`),
        createdAt: at(`${d}T18:35:00Z`),
        totalEquityP: equityP,
      });
    snap('2026-11-02', 10n * L);
    snap('2026-11-03', 10n * L - 20_000n * R); // −₹20k trading
    // A ₹50k bonus the next day, while trading stays flat.
    e.prisma.credits.push({
      userId: 'u1',
      amountP: 50_000n * R,
      createdAt: at('2026-11-04T09:00:00Z'),
    });
    snap('2026-11-04', 10n * L + 30_000n * R);
    const risk = await new PortfolioAnalyticsService(
      e.prisma as any,
      new PnlService(e.prisma as any),
    ).riskMetrics('u1');
    // Trading alone lost 2% and never recovered; the bonus would have
    // shown a +3% return and a drawdown that "recovered".
    expect(risk.totalReturnPct).toBeCloseTo(-2, 8);
    expect(risk.maxDrawdownPct).toBeCloseTo(2, 8);
  });
});
