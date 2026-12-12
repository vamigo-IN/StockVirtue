/* eslint-disable @typescript-eslint/require-await, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument */
import { Logger } from '@nestjs/common';
import { OrderOrigin, OrderSide, OrderStatus, OrderType } from '@prisma/client';
import { computeFees, feeSegmentFor } from '../common/fees';
import { ScripMasterService } from '../market/scrip-master.service';
import { WalletService } from '../wallet/wallet.service';
import { AutoSquareService } from './auto-square.service';
import { OrdersService } from './orders.service';

jest.mock('../notifications/notifications.service', () => ({
  NotificationsService: class {},
}));
jest.mock('../achievements/achievements.service', () => ({
  AchievementsService: class {},
}));

/// 10 Dec 2026: NSE moved OLIL and NECCLTD from EQ to BE. The 15:20
/// square-off looked their positions up by "OLIL-EQ" / "NECCLTD-EQ", which
/// had left the scrip master, and left both open. A system square-off now
/// books against the position's own row (its token) and prices it from where
/// the same shares trade today.

const R = 100n;
const START_P = 1_000_000n * R;
type Row = Record<string, any>;

class FakePrisma {
  wallets: Row[] = [
    {
      id: 'w1',
      userId: 'u1',
      balanceP: START_P,
      reservedP: 0n,
      marginReservedP: 0n,
    },
  ];
  positions: Row[] = [];
  orders: Row[] = [];
  private seq = 0;
  private id(prefix: string) {
    this.seq += 1;
    return `${prefix}${this.seq}`;
  }
  async $transaction<T>(fn: (tx: this) => Promise<T>): Promise<T> {
    const snap = structuredClone({
      w: this.wallets,
      p: this.positions,
      o: this.orders,
    });
    try {
      return await fn(this);
    } catch (err) {
      this.wallets = snap.w;
      this.positions = snap.p;
      this.orders = snap.o;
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
  wallet = {
    findUnique: async ({ where }: Row) =>
      this.wallets.find((x) => x.userId === where.userId) ?? null,
    upsert: async ({ where }: Row) =>
      this.wallets.find((x) => x.userId === where.userId),
    update: async ({ where, data }: Row) => {
      const w = this.wallets.find((x) => x.userId === where.userId)!;
      Object.assign(w, data);
      return w;
    },
  };
  position = {
    findMany: async ({ where }: Row) =>
      this.positions.filter(
        (p) =>
          (!where.userId || p.userId === where.userId) &&
          p.product === where.product &&
          p.quantity > where.quantity.gt &&
          !where.exchange?.notIn.includes(p.exchange),
      ),
    findUnique: async ({ where }: Row) =>
      this.positions.find(this.posKey(where)) ?? null,
    update: async ({ where, data }: Row) => {
      const p = this.positions.find(this.posKey(where))!;
      Object.assign(p, data);
      return p;
    },
    create: async ({ data }: Row) => {
      const p = { id: this.id('p'), reservedQty: 0, ...data };
      this.positions.push(p);
      return p;
    },
  };
  order = {
    findMany: async () => [],
    create: async ({ data }: Row) => {
      const o = { id: this.id('o'), ...data };
      this.orders.push(o);
      return o;
    },
  };
}

/** Today's master: NECCLTD only as -BE (renumbered), MOTHERSON with its D1. */
const MASTER = [
  { token: '13533', symbol: 'NECCLTD-BE', name: 'NECCLTD', exch_seg: 'NSE' },
  { token: '767192', symbol: 'OLIL-BE', name: 'OLIL', exch_seg: 'NSE' },
  { token: '534615', symbol: 'NECCLTD', name: 'NECCLTD', exch_seg: 'BSE' },
  { token: '2885', symbol: 'RELIANCE-EQ', name: 'RELIANCE', exch_seg: 'NSE' },
  { token: '4204', symbol: 'MOTHERSON-EQ', name: 'MOTHERSON', exch_seg: 'NSE' },
  { token: '9999', symbol: 'MOTHERSON-D1', name: 'MOTHERSON', exch_seg: 'NSE' },
  {
    token: '35001',
    symbol: 'NIFTY29DEC26FUT',
    name: 'NIFTY',
    exch_seg: 'NFO',
    instrumenttype: 'FUTIDX',
    lotsize: '75',
    expiry: '29DEC2026',
  },
].map((r) => ({
  expiry: '',
  strike: '-1',
  lotsize: '1',
  instrumenttype: '',
  tick_size: '5',
  ...r,
}));

function master(): ScripMasterService {
  const svc = new ScripMasterService();
  (svc as any).indexInstruments(MASTER);
  return svc;
}

function setup(opts: {
  prices?: Record<string, number>;
  live?: Record<string, number>;
  failing?: string[];
}) {
  const prisma = new FakePrisma();
  const prices = opts.prices ?? {};
  const getLtp = jest.fn(async (req: { symboltoken: string }) => {
    if (opts.failing?.includes(req.symboltoken)) {
      throw new Error(`Invalid token ${req.symboltoken}`);
    }
    return { ltp: prices[req.symboltoken] ?? 0 };
  });
  const smartapi = {
    getLtp,
    getMultiQuote: async (tokens: Record<string, string[]>) =>
      Object.entries(tokens).flatMap(([exchange, list]) =>
        list.map((t) => ({ exchange, symbolToken: t, ltp: prices[t] ?? 0 })),
      ),
  };
  const live = {
    price: (_exchange: string, token: string) =>
      opts.live?.[token] !== undefined ? { ltp: opts.live[token] } : null,
  };
  const ok = async () => undefined;
  const orders = new OrdersService(
    prisma as any,
    master(),
    smartapi as any,
    new WalletService(prisma as any),
    { notifyOrderFilled: ok } as any,
    { tradingHalted: () => false } as any,
    { evaluate: ok } as any,
    { getCachedHolidayDates: () => new Set<string>() } as any,
    live as any,
  );
  const square = new AutoSquareService(prisma as any, orders, {
    track: jest.fn(),
    untrack: jest.fn(),
  } as any);
  return { prisma, orders, square, getLtp };
}

function hold(
  prisma: FakePrisma,
  p: {
    tradingsymbol: string;
    symbol: string;
    token: string;
    exchange?: string;
    qty?: number;
    avg: number;
  },
) {
  const row = {
    id: `pos-${p.token}`,
    userId: 'u1',
    symbol: p.symbol,
    tradingsymbol: p.tradingsymbol,
    symboltoken: p.token,
    exchange: p.exchange ?? 'NSE',
    product: 'INTRADAY',
    quantity: p.qty ?? 10,
    reservedQty: 0,
    avgPriceP: BigInt(p.avg) * R,
    marginP: 0n,
    leveraged: false,
    realizedPnLP: 0n,
  };
  prisma.positions.push(row);
  // Bought at avg: the wallet paid for it already.
  prisma.wallets[0].balanceP -= row.avgPriceP * BigInt(row.quantity);
  return row;
}

const sellFees = (notionalP: bigint) =>
  computeFees({
    side: 'SELL',
    exchange: 'NSE',
    notionalP,
    intraday: true,
    segment: feeSegmentFor('NSE', 'NECCLTD-EQ'),
  }).total;

describe('system square-off of a listing that left the scrip master', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask'] });
    // Thu 10 Dec 2026, 15:20 IST.
    jest.setSystemTime(new Date('2026-12-10T09:50:00Z'));
  });
  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  it('sharesOf keeps NSE share series only', () => {
    const m = master();
    expect(m.sharesOf('NSE', 'MOTHERSON').map((i) => i.symbol)).toEqual([
      'MOTHERSON-EQ',
    ]);
    expect(m.sharesOf('NSE', 'neccltd').map((i) => i.token)).toEqual([
      '13533',
    ]);
    expect(m.sharesOf('BSE', 'NECCLTD').map((i) => i.token)).toEqual([
      '534615',
    ]);
    expect(m.sharesOf('NSE', 'NOPE')).toEqual([]);
  });

  it('closes NECCLTD-EQ on its own row at NECCLTD-BE’s price', async () => {
    const { prisma, square } = setup({ prices: { '13533': 95 } });
    const pos = hold(prisma, {
      tradingsymbol: 'NECCLTD-EQ',
      symbol: 'NECCLTD',
      token: '13522',
      avg: 100,
    });
    const before = prisma.wallets[0].balanceP;

    const result = await square.run('equity');

    expect(result).toEqual({ cancelled: 0, squared: 1, failed: 0 });
    const notionalP = 95n * R * 10n;
    const feesP = sellFees(notionalP);
    expect(pos.quantity).toBe(0);
    expect(pos.realizedPnLP).toBe((95n - 100n) * R * 10n - feesP);
    expect(prisma.wallets[0].balanceP).toBe(before + notionalP - feesP);
    expect(prisma.positions).toHaveLength(1); // nothing booked under 13533
    expect(prisma.orders).toHaveLength(1);
    expect(prisma.orders[0]).toMatchObject({
      tradingsymbol: 'NECCLTD-EQ',
      symboltoken: '13522',
      symbol: 'NECCLTD',
      exchange: 'NSE',
      side: OrderSide.SELL,
      type: OrderType.MARKET,
      product: 'INTRADAY',
      origin: OrderOrigin.AUTO_SQUARE,
      status: OrderStatus.FILLED,
      quantity: 10,
      fillPriceP: 95n * R,
      feesP,
    });
  });

  it('prefers the listing’s own live price when it traded today', async () => {
    const { prisma, square, getLtp } = setup({
      prices: { '13533': 95 },
      live: { '13522': 97 },
    });
    const pos = hold(prisma, {
      tradingsymbol: 'NECCLTD-EQ',
      symbol: 'NECCLTD',
      token: '13522',
      avg: 100,
    });
    await square.run('equity');
    expect(pos.quantity).toBe(0);
    expect(prisma.orders[0].fillPriceP).toBe(97n * R);
    expect(getLtp).not.toHaveBeenCalled();
  });

  it('falls back to its own token’s last price (no listing of the shares today)', async () => {
    const { prisma, square } = setup({ prices: { OLD1: 41.5 } });
    const pos = hold(prisma, {
      tradingsymbol: 'GONE-EQ',
      symbol: 'GONE',
      token: 'OLD1',
      avg: 40,
    });
    await square.run('equity');
    expect(pos.quantity).toBe(0);
    expect(prisma.orders[0].fillPriceP).toBe(4150n);
  });

  it('skips a quote that fails and tries the next source', async () => {
    const { prisma, square } = setup({
      prices: { '767192': 12, '700001': 11 },
      failing: ['767192'],
    });
    const pos = hold(prisma, {
      tradingsymbol: 'OLIL-EQ',
      symbol: 'OLIL',
      token: '700001',
      avg: 10,
    });
    const result = await square.run('equity');
    expect(result.squared).toBe(1);
    expect(pos.quantity).toBe(0);
    expect(prisma.orders[0].fillPriceP).toBe(11n * R);
  });

  it('stays open when nothing quotes it', async () => {
    const { prisma, square } = setup({
      prices: { '767192': 12 },
      failing: ['767192'],
    });
    const pos = hold(prisma, {
      tradingsymbol: 'OLIL-EQ',
      symbol: 'OLIL',
      token: '700001',
      avg: 10,
    });
    const before = prisma.wallets[0].balanceP;
    const result = await square.run('equity');
    expect(result.failed).toBe(1);
    expect(pos.quantity).toBe(10);
    expect(prisma.wallets[0].balanceP).toBe(before);
    expect(prisma.orders).toHaveLength(0);
  });

  it('closes by token when the symbol now names another listing', async () => {
    // RELIANCE-EQ is token 2885 today. A row left under an older token with
    // the same symbol is closed on its own row, and the 2885 row on its own.
    const { prisma, square } = setup({ prices: { '2885': 1300 } });
    const stale = hold(prisma, {
      tradingsymbol: 'RELIANCE-EQ',
      symbol: 'RELIANCE',
      token: '1111',
      qty: 2,
      avg: 1200,
    });
    const current = hold(prisma, {
      tradingsymbol: 'RELIANCE-EQ',
      symbol: 'RELIANCE',
      token: '2885',
      qty: 3,
      avg: 1250,
    });
    const result = await square.run('equity');
    expect(result).toEqual({ cancelled: 0, squared: 2, failed: 0 });
    expect(stale.quantity).toBe(0);
    expect(current.quantity).toBe(0);
    expect(
      prisma.orders.map((o) => [o.symboltoken, o.quantity, o.fillPriceP]),
    ).toEqual([
      ['1111', 2, 1300n * R],
      ['2885', 3, 1300n * R],
    ]);
  });

  it('leaves derivatives to expiry settlement (no stand-in)', async () => {
    const { prisma, orders } = setup({ prices: {} });
    hold(prisma, {
      tradingsymbol: 'NIFTY25NOV26FUT',
      symbol: 'NIFTY',
      token: '40404',
      exchange: 'NFO',
      qty: 75,
      avg: 25000,
    });
    await expect(
      orders.place({
        userId: 'u1',
        symbol: 'NIFTY25NOV26FUT',
        exchange: 'NFO',
        side: OrderSide.SELL,
        quantity: 75,
        type: OrderType.MARKET,
        product: 'INTRADAY',
        origin: OrderOrigin.AUTO_SQUARE,
        forceFill: true,
        closing: { token: '40404', name: 'NIFTY' },
      } as any),
    ).rejects.toThrow('Symbol "NIFTY25NOV26FUT" not found on NFO');
  });

  it('a user’s own square-off still refuses a listing that is gone', async () => {
    const { prisma, square } = setup({ prices: { '13533': 95 } });
    const pos = hold(prisma, {
      tradingsymbol: 'NECCLTD-EQ',
      symbol: 'NECCLTD',
      token: '13522',
      avg: 100,
    });
    const result = await square.runForUser('u1');
    expect(result.failed).toBe(1);
    expect(pos.quantity).toBe(10);
  });
});
