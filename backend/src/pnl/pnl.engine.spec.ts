/* eslint-disable @typescript-eslint/require-await, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument */
// ^ A loosely typed in-memory Prisma stand-in (rows are plain records).
import {
  OrderProduct,
  OrderSide,
  OrderStatus,
  OrderType,
} from '@prisma/client';
import { requiredMarginP } from '../common/margin';
import { valuePosition } from '../common/valuation';
import { OrdersService } from '../orders/orders.service';
import { WalletService } from '../wallet/wallet.service';
import { computePnl, PnlFill, priceKey } from './pnl.math';

jest.mock('../notifications/notifications.service', () => ({
  NotificationsService: class {},
}));
jest.mock('../achievements/achievements.service', () => ({
  AchievementsService: class {},
}));

/// The centralised P&L against the real order engine: whatever the engine
/// does to the wallet, net P&L incl. open (realised − charges + unrealised)
/// must equal the change in equity. That is the proof that every charge is
/// counted exactly once (the leaderboard ranks on equity).

const R = 100n;
const START_P = 1_000_000n * R;
type Row = Record<string, any>;

class FakePrisma {
  wallets: Row[] = [];
  positions: Row[] = [];
  orders: Row[] = [];
  private seq = 0;
  private clock = Date.UTC(2026, 9, 20, 5, 30);

  private id(prefix: string) {
    this.seq += 1;
    return `${prefix}${this.seq}`;
  }

  async $transaction<T>(fn: (tx: this) => Promise<T>): Promise<T> {
    const snapshot = structuredClone({
      w: this.wallets,
      p: this.positions,
      o: this.orders,
    });
    try {
      return await fn(this);
    } catch (err) {
      this.wallets = snapshot.w;
      this.positions = snapshot.p;
      this.orders = snapshot.o;
      throw err;
    }
  }

  async $queryRaw(_s: TemplateStringsArray, userId: string) {
    return this.wallets.filter((w) => w.userId === userId);
  }

  private posKey(where: Row) {
    if (where.id) return (p: Row) => p.id === where.id;
    const k = where.userId_symboltoken_exchange_product;
    return (p: Row) =>
      p.userId === k.userId &&
      p.symboltoken === k.symboltoken &&
      p.exchange === k.exchange &&
      p.product === k.product;
  }

  /** Distinct, increasing fill times (the engine stamps `new Date()`). */
  private stamp(data: Row) {
    if (data.status === OrderStatus.FILLED && data.filledAt) {
      this.clock += 1000;
      data.filledAt = new Date(this.clock);
    }
  }

  wallet = {
    upsert: async ({ where, create }: Row) => {
      const found = this.wallets.find((x) => x.userId === where.userId);
      if (found) return found;
      const w: Row = { reservedP: 0n, marginReservedP: 0n, ...create };
      this.wallets.push(w);
      return w;
    },
    findUnique: async ({ where }: Row) =>
      this.wallets.find((x) => x.userId === where.userId) ?? null,
    update: async ({ where, data }: Row) => {
      const w = this.wallets.find((x) => x.userId === where.userId)!;
      Object.assign(w, data);
      for (const k of ['balanceP', 'reservedP', 'marginReservedP']) {
        if (w[k] < 0n) throw new Error(`CHECK violation: ${k} < 0`);
      }
      return w;
    },
  };

  position = {
    findUnique: async ({ where }: Row) =>
      this.positions.find(this.posKey(where)) ?? null,
    update: async ({ where, data }: Row) => {
      const p = this.positions.find(this.posKey(where))!;
      Object.assign(p, data);
      return p;
    },
    create: async ({ data }: Row) => {
      const p = {
        id: this.id('p'),
        reservedQty: 0,
        marginP: 0n,
        leveraged: false,
        realizedPnLP: 0n,
        ...data,
      };
      this.positions.push(p);
      return p;
    },
  };

  order = {
    create: async ({ data }: Row) => {
      const o = {
        id: this.id('o'),
        type: OrderType.MARKET,
        product: 'DELIVERY',
        origin: 'USER',
        limitPriceP: null,
        triggerPriceP: null,
        trailAmountP: null,
        fillPriceP: null,
        feesP: 0n,
        shortIntent: false,
        reservedMarginP: 0n,
        leveraged: false,
        cashReservedP: 0n,
        status: OrderStatus.PENDING,
        rejectReason: null,
        createdAt: new Date(this.clock),
        filledAt: null,
        ...data,
      };
      this.stamp(o);
      this.orders.push(o);
      return o;
    },
    findUnique: async ({ where }: Row) =>
      this.orders.find((o) => o.id === where.id) ?? null,
    findMany: async ({ where }: Row) =>
      this.orders.filter((o) =>
        Object.entries(where).every(([k, v]) => o[k] === v),
      ),
    update: async ({ where, data }: Row) => {
      const o = this.orders.find((x) => x.id === where.id)!;
      this.stamp(data);
      Object.assign(o, data);
      return o;
    },
  };
}

const INSTRUMENTS: Row[] = [
  {
    token: '2885',
    symbol: 'RELIANCE-EQ',
    name: 'RELIANCE',
    exchange: 'NSE',
    instrumentType: '',
    lotSize: 1,
    isEquity: true,
  },
  {
    token: '35001',
    symbol: 'NIFTY29DEC26FUT',
    name: 'NIFTY',
    exchange: 'NFO',
    instrumentType: 'FUTIDX',
    lotSize: 75,
    isEquity: false,
  },
  {
    token: '40001',
    symbol: 'NIFTY29DEC2626000CE',
    name: 'NIFTY',
    exchange: 'NFO',
    instrumentType: 'OPTIDX',
    lotSize: 75,
    isEquity: false,
  },
  {
    token: '575011',
    symbol: 'GOLDM04DEC26FUT',
    name: 'GOLDM',
    exchange: 'MCX',
    instrumentType: 'FUTCOM',
    lotSize: 1,
    isEquity: false,
  },
];

function setup() {
  const prisma = new FakePrisma();
  const prices: Record<string, number> = {
    '2885': 1_300,
    '35001': 25_000,
    '40001': 120,
    '575011': 160_000,
  };
  const scripMaster = {
    getInstrument: (symbol: string, exchange: string) =>
      INSTRUMENTS.find(
        (i) =>
          i.exchange === exchange && (i.symbol === symbol || i.name === symbol),
      ) ?? null,
  };
  const smartapi = {
    getMultiQuote: async (tokens: Record<string, string[]>) =>
      Object.entries(tokens).flatMap(([exchange, list]) =>
        list.map((t) => ({ exchange, symbolToken: t, ltp: prices[t] })),
      ),
    getLtp: async (req: { symboltoken: string }) => ({
      ltp: prices[req.symboltoken],
    }),
  };
  const ok = async () => undefined;
  const service = new OrdersService(
    prisma as any,
    scripMaster as any,
    smartapi as any,
    new WalletService(prisma as any),
    { notifyOrderFilled: ok } as any,
    { tradingHalted: () => false } as any,
    { evaluate: ok } as any,
    { getCachedHolidayDates: () => new Set<string>() } as any,
  );
  const trade = (
    symbol: string,
    exchange: 'NSE' | 'NFO' | 'MCX',
    side: OrderSide,
    quantity: number,
    product: OrderProduct = OrderProduct.DELIVERY,
  ) =>
    service.place({
      userId: 'u1',
      symbol,
      exchange,
      side,
      quantity,
      type: OrderType.MARKET,
      product,
    });
  return { prisma, service, prices, trade };
}

/** The central report over the fake's rows, at the fake's prices. */
function report(prisma: FakePrisma, prices: Record<string, number>) {
  const fills: PnlFill[] = prisma.orders
    .filter((o) => o.status === OrderStatus.FILLED)
    .map((o) => ({
      id: o.id,
      side: o.side,
      quantity: o.quantity,
      fillPriceP: o.fillPriceP,
      feesP: o.feesP,
      filledAt: o.filledAt,
      exchange: o.exchange,
      symboltoken: o.symboltoken,
      product: o.product,
      symbol: o.symbol,
      tradingsymbol: o.tradingsymbol,
    }));
  const priceMap = new Map<string, bigint>();
  for (const p of prisma.positions) {
    priceMap.set(priceKey(p as any), BigInt(prices[p.symboltoken] * 100));
  }
  return computePnl({
    fills,
    positions: prisma.positions as any,
    prices: priceMap,
  });
}

/** Wallet + every open position's equity, as the portfolio computes it. */
function equity(prisma: FakePrisma, prices: Record<string, number>) {
  const w = prisma.wallets.find((x) => x.userId === 'u1')!;
  let total = w.balanceP as bigint;
  for (const p of prisma.positions) {
    if (p.quantity === 0) continue;
    total += valuePosition(
      p as any,
      BigInt(prices[p.symboltoken] * 100),
    ).equityP;
  }
  return total;
}

describe('central P&L against the order engine', () => {
  beforeEach(() => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask'] });
    // Tue 20 Oct 2026, 11:00 IST: equities and MCX open.
    jest.setSystemTime(new Date('2026-10-20T05:30:00Z'));
  });
  afterEach(() => jest.useRealTimers());

  it('net incl. open = equity change, across cash, margined futures, options and MCX', async () => {
    const { prisma, prices, trade } = setup();
    await trade('RELIANCE', 'NSE', OrderSide.BUY, 10);
    await trade('RELIANCE', 'NSE', OrderSide.BUY, 5, OrderProduct.INTRADAY);
    await trade('NIFTY29DEC26FUT', 'NFO', OrderSide.BUY, 150);
    await trade('NIFTY29DEC2626000CE', 'NFO', OrderSide.BUY, 75);
    await trade('GOLDM04DEC26FUT', 'MCX', OrderSide.BUY, 3);
    prices['2885'] = 1_350;
    prices['35001'] = 24_900;
    prices['40001'] = 95.5;
    prices['575011'] = 161_250;
    await trade('RELIANCE', 'NSE', OrderSide.SELL, 4);
    await trade('RELIANCE', 'NSE', OrderSide.SELL, 5, OrderProduct.INTRADAY);
    await trade('NIFTY29DEC26FUT', 'NFO', OrderSide.SELL, 75);
    await trade('NIFTY29DEC2626000CE', 'NFO', OrderSide.SELL, 75);
    await trade('GOLDM04DEC26FUT', 'MCX', OrderSide.SELL, 1);
    prices['2885'] = 1_320;
    prices['35001'] = 25_080;
    prices['575011'] = 159_800;

    const r = report(prisma, prices);
    const fees = prisma.orders.reduce((s, o) => s + (o.feesP as bigint), 0n);
    expect(r.chargesP).toBe(fees);
    expect(r.netP).toBe(equity(prisma, prices) - START_P);
    expect(r.positions.every((p) => p.reconciled)).toBe(true);
    // The engine's booked column is our gross less the CLOSING fills'
    // charges only: the opening charges were never in it.
    const booked = prisma.positions.reduce(
      (s, p) => s + (p.realizedPnLP as bigint),
      0n,
    );
    const closingFees = prisma.orders
      .filter((o) => o.side === OrderSide.SELL)
      .reduce((s, o) => s + (o.feesP as bigint), 0n);
    expect(r.realizedGrossP).toBe(booked + closingFees);
    expect(r.realizedNetP).toBe(booked - (fees - closingFees));
  });

  it('holds through limit fills, a reopened position and a legacy short', async () => {
    const { prisma, service, prices, trade } = setup();
    // A limit buy filled by the watcher.
    const limit = await service.place({
      userId: 'u1',
      symbol: 'RELIANCE',
      exchange: 'NSE',
      side: OrderSide.BUY,
      quantity: 10,
      type: OrderType.LIMIT,
      limitPrice: 1_290,
    });
    await service.fillLimit(limit.id, 1_285);
    await trade('RELIANCE', 'NSE', OrderSide.SELL, 10);
    // Reopen at a new price.
    prices['2885'] = 1_400;
    await trade('RELIANCE', 'NSE', OrderSide.BUY, 3);
    // A legacy short (short-intent SELL from before short selling was
    // switched off), then covered in part.
    const marginP = requiredMarginP(75, 25_000n * R, 'NIFTY');
    const w = prisma.wallets.find((x) => x.userId === 'u1')!;
    w.marginReservedP += marginP;
    const short = await prisma.order.create({
      data: {
        userId: 'u1',
        symbol: 'NIFTY',
        tradingsymbol: 'NIFTY29DEC26FUT',
        symboltoken: '35001',
        exchange: 'NFO',
        side: OrderSide.SELL,
        type: OrderType.LIMIT,
        product: 'DELIVERY',
        quantity: 75,
        limitPriceP: 25_000n * R,
        shortIntent: true,
        reservedMarginP: marginP,
      },
    });
    await service.fillLimit(short.id, 25_000);
    prices['35001'] = 24_800;
    await trade('NIFTY29DEC26FUT', 'NFO', OrderSide.BUY, 75);
    prices['2885'] = 1_390;

    const r = report(prisma, prices);
    expect(r.netP).toBe(equity(prisma, prices) - START_P);
    expect(r.positions.every((p) => p.reconciled)).toBe(true);
    const nifty = r.positions.find((p) => p.symboltoken === '35001')!;
    expect(nifty.realizedGrossP).toBe(200n * R * 75n); // short 25,000 → 24,800
    expect(nifty.quantity).toBe(0);
  });
});
