/* eslint-disable @typescript-eslint/no-unsafe-argument */
import { Logger } from '@nestjs/common';
import {
  Order,
  OrderProduct,
  OrderSide,
  OrderStatus,
  OrderType,
  User,
} from '@prisma/client';
import { AchievementsService } from '../achievements/achievements.service';
import { BADGE_BY_ID } from '../achievements/badge-catalog';
import { computeFees } from '../common/fees';
import { OrdersController } from '../orders/orders.controller';
import { serializeOrder } from '../orders/order.serializer';
import { PortfolioAnalyticsService } from '../portfolio/portfolio-analytics.service';
import { PortfolioService } from '../portfolio/portfolio.service';
import { engine, R } from './pnl-fake-prisma.testspec';
import { PnlService } from './pnl.service';

jest.mock('../notifications/notifications.service', () => ({
  NotificationsService: class {},
}));

Logger.overrideLogger(false);

const user = { id: 'u1' } as User;

/** Rupees compared to the paisa. */
const paise = (r: number) => Math.round(r * 100);

function portfolioOf(e: ReturnType<typeof engine>) {
  const pnl = new PnlService(e.prisma as any);
  const portfolio = new PortfolioService(
    e.prisma as any,
    e.wallet,
    e.smartapi as any,
    e.scripMaster as any,
    { nameFor: () => 'Reliance Industries' } as any,
    pnl,
  );
  return { pnl, portfolio };
}

/** A day of trading: closes in cash, margined futures, options and MCX. */
async function tradeADay(e: ReturnType<typeof engine>) {
  await e.trade('RELIANCE', 'NSE', OrderSide.BUY, 10);
  await e.trade('RELIANCE', 'NSE', OrderSide.BUY, 5, OrderProduct.INTRADAY);
  await e.trade('NIFTY29DEC26FUT', 'NFO', OrderSide.BUY, 150);
  await e.trade('NIFTY29DEC2626000CE', 'NFO', OrderSide.BUY, 75);
  await e.trade('GOLDM04DEC26FUT', 'MCX', OrderSide.BUY, 3);
  e.prices['2885'] = 1_350;
  e.prices['35001'] = 24_900;
  e.prices['40001'] = 95.5;
  e.prices['575011'] = 161_250;
  await e.trade('RELIANCE', 'NSE', OrderSide.SELL, 4);
  await e.trade('RELIANCE', 'NSE', OrderSide.SELL, 5, OrderProduct.INTRADAY);
  await e.trade('NIFTY29DEC26FUT', 'NFO', OrderSide.SELL, 75);
  await e.trade('NIFTY29DEC2626000CE', 'NFO', OrderSide.SELL, 75);
  await e.trade('GOLDM04DEC26FUT', 'MCX', OrderSide.SELL, 1);
  e.prices['2885'] = 1_320;
  e.prices['35001'] = 25_080;
  e.prices['575011'] = 159_800;
}

beforeEach(() => {
  jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask'] });
  // Tue 20 Oct 2026, 11:00 IST: equities and MCX open.
  jest.setSystemTime(new Date('2026-10-20T05:30:00Z'));
});
afterEach(() => jest.useRealTimers());

describe('GET /portfolio on the centralised P&L', () => {
  it('splits realised, charges, net and unrealised, and adds up to equity', async () => {
    const e = engine();
    await tradeADay(e);
    // A referral bonus: money in, not profit.
    const bonusP = 25_000n * R;
    e.prisma.credits.push({ userId: 'u1', amountP: bonusP });
    e.prisma.wallets[0].balanceP += bonusP;

    const { portfolio } = portfolioOf(e);
    const out = await portfolio.getPortfolio('u1');
    const s = out.summary;
    const fees = e.prisma.orders.reduce((t, o) => t + Number(o.feesP), 0);

    expect(paise(s.pnl.charges)).toBe(fees);
    expect(paise(s.pnl.realizedNet)).toBe(
      paise(s.pnl.realizedGross) - paise(s.pnl.charges),
    );
    expect(paise(s.pnl.net)).toBe(
      paise(s.pnl.realizedNet) + paise(s.pnl.unrealized),
    );
    // Charges once: net incl. open = equity − starting ₹10L − bonus.
    expect(paise(s.pnl.net)).toBe(
      paise(s.totalEquity) - 100_000_000 - paise(s.totalCredits),
    );
    // The old fields: realised BEFORE charges, charges beside it, once.
    expect(s.totalRealizedPnL).toBe(s.pnl.realizedGross);
    expect(s.totalFeesPaid).toBe(s.pnl.charges);
    expect(s.unrealizedPnL).toBe(s.pnl.unrealized);
    expect(s.pnl.realizedPositions).toBe(5);

    for (const p of out.positions) {
      expect(p.pnl.unrealized).toBe(p.unrealizedPnL);
      expect(p.realizedPnL).toBe(p.pnl.realizedGross);
      expect(paise(p.pnl.net)).toBe(
        paise(p.pnl.realizedGross) -
          paise(p.pnl.charges) +
          paise(p.unrealizedPnL),
      );
    }
    // RELIANCE delivery: bought 10 @ 1,300, sold 4 @ 1,350, 6 open @ 1,320.
    const rel = out.positions.find(
      (p) => p.symbol === 'RELIANCE' && p.product === 'DELIVERY',
    )!;
    expect(rel.pnl.realizedGross).toBe(200);
    expect(rel.pnl.unrealized).toBe(120);
    const relFees = e.prisma.orders
      .filter((o) => o.symboltoken === '2885' && o.product === 'DELIVERY')
      .reduce((t, o) => t + Number(o.feesP), 0);
    expect(paise(rel.pnl.charges)).toBe(relFees);
  });

  it('GET /portfolio/pnl?period=today counts only today’s fills', async () => {
    const e = engine();
    await e.trade('RELIANCE', 'NSE', OrderSide.BUY, 10);
    // Next day (Wed 21 Oct, 11:00 IST): sell part of it.
    jest.setSystemTime(new Date('2026-10-21T05:30:00Z'));
    e.prisma.clock = Date.UTC(2026, 9, 21, 5, 30);
    e.prices['2885'] = 1_330;
    const sell = await e.trade('RELIANCE', 'NSE', OrderSide.SELL, 4);

    const { portfolio } = portfolioOf(e);
    const today = await portfolio.getPnl(
      'u1',
      { today: true },
      new Date('2026-10-21T10:00:00Z'),
    );
    expect(today.period).toBe('today');
    expect(today.realizedGross).toBe(120); // 4 × (1,330 − 1,300)
    expect(paise(today.charges)).toBe(Number(sell.feesP)); // not yesterday's buy
    expect(paise(today.realizedNet)).toBe(12_000 - Number(sell.feesP));
    expect(today).not.toHaveProperty('unrealized');
    expect(today.fills).toBe(1);

    const yesterday = await portfolio.getPnl('u1', {
      from: '2026-10-20',
      to: '2026-10-20',
    });
    expect(yesterday.realizedGross).toBe(0);
    expect(yesterday.fills).toBe(1);

    const all = await portfolio.getPnl('u1', {});
    // 6 open @ 1,300 → 1,330: all time is priced.
    expect(all).toMatchObject({ period: 'all', unrealized: 180 });
    expect(paise(all.charges)).toBe(
      e.prisma.orders.reduce((t, o) => t + Number(o.feesP), 0),
    );
  });
});

describe('analytics by position', () => {
  it('keeps each contract’s and product’s own charges and trades', async () => {
    const e = engine();
    await tradeADay(e);
    const analytics = new PortfolioAnalyticsService(
      e.prisma as any,
      new PnlService(e.prisma as any),
    );
    const rows = await analytics.perSymbolPnL('u1');
    // Two NIFTY contracts and two RELIANCE products: four separate rows.
    expect(rows.filter((r) => r.symbol === 'NIFTY')).toHaveLength(2);
    for (const r of rows) {
      const own = e.prisma.orders.filter(
        (o) =>
          o.tradingsymbol === r.tradingsymbol &&
          o.product === r.product &&
          o.status === OrderStatus.FILLED,
      );
      expect(r.trades).toBe(own.length);
      expect(paise(r.fees)).toBe(own.reduce((t, o) => t + Number(o.feesP), 0));
      expect(r.realizedPnL).toBe(r.pnl.realizedGross);
      expect(paise(r.totalPnL)).toBe(paise(r.realizedPnL) - paise(r.fees));
    }
    const ce = rows.find((r) => r.tradingsymbol === 'NIFTY29DEC2626000CE')!;
    expect(ce.realizedPnL).toBe(-1_837.5); // 75 × (95.5 − 120)
  });

  it('capital gains: a window keeps earlier lots, and contracts never share lots', async () => {
    const e = engine();
    await e.trade('NIFTY29DEC2626000CE', 'NFO', OrderSide.BUY, 75);
    jest.setSystemTime(new Date('2026-10-21T05:30:00Z'));
    e.prisma.clock = Date.UTC(2026, 9, 21, 5, 30);
    await e.trade('NIFTY29DEC26FUT', 'NFO', OrderSide.BUY, 75);
    e.prices['35001'] = 25_100;
    await e.trade('NIFTY29DEC26FUT', 'NFO', OrderSide.SELL, 75);
    const analytics = new PortfolioAnalyticsService(
      e.prisma as any,
      new PnlService(e.prisma as any),
    );
    const report = await analytics.capitalGains('u1', {
      from: new Date('2026-10-21T00:00:00Z'),
    });
    expect(report.rows).toHaveLength(1);
    // The futures sale came out of the futures lot (₹25,000), not the option.
    expect(report.rows[0]).toMatchObject({ buyPrice: 25_000, quantity: 75 });
    expect(report.from).toBe('2026-10-21');
  });
});

describe('trade history', () => {
  it('gives each fill its own P&L; the CSV cash flow follows the wallet', async () => {
    const e = engine();
    await e.trade('NIFTY29DEC26FUT', 'NFO', OrderSide.BUY, 75);
    e.prices['35001'] = 25_100;
    await e.trade('NIFTY29DEC26FUT', 'NFO', OrderSide.SELL, 75);
    const controller = new OrdersController(
      e.orders,
      { track: () => undefined, untrack: () => undefined } as any,
      {} as any,
      new PnlService(e.prisma as any),
    );
    const list = await controller.list(user, '50');
    const [sell, buy] = list; // newest first
    expect(buy.pnl).toMatchObject({ closedQuantity: 0, realizedGross: 0 });
    expect(paise(buy.pnl!.realizedNet)).toBe(-paise(buy.fees));
    expect(sell.pnl).toMatchObject({
      closedQuantity: 75,
      entryPrice: 25_000,
      realizedGross: 7_500,
    });
    expect(paise(sell.pnl!.realizedNet)).toBe(750_000 - paise(sell.fees));

    const sent: string[] = [];
    const res = {
      setHeader: () => undefined,
      send: (b: string) => sent.push(b),
    };
    await controller.export(user, res as any, 'csv');
    const [header, ...lines] = sent[0].split('\n');
    expect(header.endsWith(',realizedGross,realizedNet')).toBe(true);
    const cols = header.split(',');
    const at = (line: string, col: string) =>
      Number(line.split(',')[cols.indexOf(col)]);
    // The margined BUY only paid charges; the SELL settled P&L − charges.
    const buyLine = lines.find((l) => l.includes(',BUY,'))!;
    const sellLine = lines.find((l) => l.includes(',SELL,'))!;
    expect(at(buyLine, 'cashFlow')).toBe(-buy.fees);
    expect(at(sellLine, 'cashFlow')).toBe(sell.pnl!.realizedNet);
    expect(at(sellLine, 'realizedGross')).toBe(7_500);
    // Wallet check: the two cash flows are exactly what the balance moved.
    expect(paise(at(buyLine, 'cashFlow') + at(sellLine, 'cashFlow'))).toBe(
      Number(e.prisma.wallets[0].balanceP - 100_000_000n),
    );
  });

  it('itemises charges only when the lines add up to what was taken', () => {
    const base = {
      id: 'o1',
      userId: 'u1',
      symbol: 'NIFTY',
      tradingsymbol: 'NIFTY29DEC26FUT',
      symboltoken: '35001',
      exchange: 'NFO',
      side: OrderSide.SELL,
      type: OrderType.MARKET,
      product: 'DELIVERY',
      origin: 'USER',
      quantity: 75,
      limitPriceP: null,
      triggerPriceP: null,
      trailAmountP: null,
      fillPriceP: 25_000n * R,
      shortIntent: false,
      reservedMarginP: 0n,
      leveraged: true,
      cashReservedP: 0n,
      status: OrderStatus.FILLED,
      rejectReason: null,
      createdAt: new Date(),
      filledAt: new Date(),
    } as unknown as Order;
    const charged = computeFees({
      side: 'SELL',
      exchange: 'NFO',
      notionalP: 25_000n * R * 75n,
      segment: 'FUTURES',
    }).total;
    const today = serializeOrder({ ...base, feesP: charged });
    expect(today.feesBreakdown?.total).toBe(today.fees);
    // Expiry settlement at a fixed price: no charges, nothing to itemise.
    const settled = serializeOrder({ ...base, origin: 'EXPIRY', feesP: 0n });
    expect(settled.feesBreakdown?.total).toBe(0);
    // Charged under the old equity schedule: the lines wouldn't add up.
    const legacy = serializeOrder({ ...base, feesP: charged + 12_345n });
    expect(legacy.feesBreakdown).toBeNull();
    expect(legacy.pnl).toBeNull();
  });
});

describe('achievements', () => {
  it('profit badges read net realised: a gross profit eaten by charges is no profit', async () => {
    const e = engine();
    await e.trade('RELIANCE', 'NSE', OrderSide.BUY, 1);
    e.prices['2885'] = 1_300.5; // +₹0.50 gross, far less than the charges
    await e.trade('RELIANCE', 'NSE', OrderSide.SELL, 1);
    const achievements = new AchievementsService(
      e.prisma as any,
      {} as any,
      {} as any,
      new PnlService(e.prisma as any),
      { publishedLessonIds: () => Promise.resolve([]) } as any,
    );
    const stats = await achievements.computeStats('u1');
    const fees = e.prisma.orders.reduce((t, o) => t + (o.feesP as bigint), 0n);
    expect(stats.realizedNetP).toBe(50n - fees);
    expect(BADGE_BY_ID.first_profit.test(stats)).toBe(false);

    e.prices['2885'] = 1_300;
    await e.trade('RELIANCE', 'NSE', OrderSide.BUY, 10);
    e.prices['2885'] = 1_400;
    await e.trade('RELIANCE', 'NSE', OrderSide.SELL, 10);
    const later = await achievements.computeStats('u1');
    expect(later.realizedNetP > 0n).toBe(true);
    expect(BADGE_BY_ID.first_profit.test(later)).toBe(true);
  });
});
