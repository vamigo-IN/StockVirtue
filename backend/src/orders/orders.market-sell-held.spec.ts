/* eslint-disable @typescript-eslint/require-await, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument */
import { Logger } from '@nestjs/common';
import { OrderSide, OrderStatus, OrderType } from '@prisma/client';
import { WalletService } from '../wallet/wallet.service';
import { OrdersService } from './orders.service';

jest.mock('../notifications/notifications.service', () => ({
  NotificationsService: class {},
}));
jest.mock('../achievements/achievements.service', () => ({
  AchievementsService: class {},
}));

/// A user's MARKET sell takes the shares their pending sell orders (a
/// stop-loss, a target) hold on that holding: it cancels them, newest first,
/// as many as it needs, in the same transaction as the sale.

const R = 100n;
type Row = Record<string, any>;

function matches(row: Row, where: Row): boolean {
  return Object.entries(where).every(([k, v]) => {
    if (v && typeof v === 'object' && !(v instanceof Date)) {
      if ('in' in v) return v.in.includes(row[k]);
      if ('notIn' in v) return !v.notIn.includes(row[k]);
      if ('gt' in v) return row[k] > v.gt;
      return true;
    }
    return row[k] === v;
  });
}

class FakePrisma {
  wallets: Row[] = [
    {
      id: 'w1',
      userId: 'u1',
      balanceP: 1_000_000n * R,
      reservedP: 0n,
      marginReservedP: 0n,
    },
  ];
  positions: Row[] = [];
  orders: Row[] = [];
  private seq = 0;
  private clock = 0;
  private id(prefix: string) {
    this.seq += 1;
    return `${prefix}${String(this.seq).padStart(3, '0')}`;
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
  // Wallet lock (getForUpdate) and order lock (lockOrder) both come here.
  async $queryRaw(_s: TemplateStringsArray, key: string) {
    return this.wallets.filter((w) => w.userId === key);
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
      if (p.reservedQty < 0) throw new Error('CHECK violation on position');
      return { ...p };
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
    findMany: async ({ where, orderBy }: Row) => {
      const rows = this.orders.filter((o) => matches(o, where));
      if (orderBy?.id === 'asc') rows.sort((a, b) => (a.id < b.id ? -1 : 1));
      return rows.map((o) => ({ ...o }));
    },
    aggregate: async ({ where }: Row) => ({
      _sum: {
        quantity: this.orders
          .filter((o) => matches(o, where))
          .reduce((s, o) => s + o.quantity, 0),
      },
    }),
    findUnique: async ({ where }: Row) => {
      const o = this.orders.find((x) => x.id === where.id);
      return o ? { ...o } : null;
    },
    create: async ({ data }: Row) => {
      this.clock += 1;
      const o = {
        id: this.id('o'),
        origin: 'USER',
        shortIntent: false,
        limitPriceP: null,
        triggerPriceP: null,
        trailAmountP: null,
        fillPriceP: null,
        feesP: 0n,
        reservedMarginP: 0n,
        cashReservedP: 0n,
        leveraged: false,
        createdAt: new Date(Date.now() + this.clock),
        ...data,
      };
      this.orders.push(o);
      return { ...o };
    },
    update: async ({ where, data }: Row) => {
      const o = this.orders.find((x) => x.id === where.id)!;
      Object.assign(o, data);
      return { ...o };
    },
  };
}

function setup() {
  const prisma = new FakePrisma();
  const prices: Record<string, number> = { '2885': 1300 };
  const smartapi = {
    getLtp: async (req: { symboltoken: string }) => ({
      ltp: prices[req.symboltoken],
    }),
    getMultiQuote: async () => [],
  };
  const scripMaster = {
    getInstrument: (symbol: string, exchange: string) =>
      exchange === 'NSE' && (symbol === 'RELIANCE' || symbol === 'RELIANCE-EQ')
        ? {
            token: '2885',
            symbol: 'RELIANCE-EQ',
            name: 'RELIANCE',
            exchange: 'NSE',
            instrumentType: '',
            lotSize: 1,
            rawLotSize: 1,
            tickSize: 0.05,
            expiry: null,
            strike: null,
            isEquity: true,
          }
        : null,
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
  const order = (o: Row) =>
    service.place({
      userId: 'u1',
      symbol: 'RELIANCE',
      exchange: 'NSE',
      product: 'DELIVERY',
      ...o,
    } as any);
  const position = () => prisma.positions.find((p) => p.symboltoken === '2885')!;
  const status = (id: string) => prisma.orders.find((o) => o.id === id)!.status;
  return { prisma, service, order, position, status };
}

const at = (iso: string) => jest.setSystemTime(new Date(iso));

describe('a market sell takes the shares pending sells hold', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask'] });
    at('2026-12-10T05:30:00Z'); // Thu 11:00 IST, market open
  });
  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  async function holdWithStop(qty = 10, stopQty = 10) {
    const s = setup();
    await s.order({ side: OrderSide.BUY, quantity: qty, type: OrderType.MARKET });
    const stop = await s.order({
      side: OrderSide.SELL,
      quantity: stopQty,
      type: OrderType.STOP_LOSS,
      triggerPrice: 1200,
    });
    expect(stop.status).toBe(OrderStatus.PENDING);
    expect(s.position().reservedQty).toBe(stopQty);
    return { ...s, stop };
  }

  it('exits the whole holding and cancels the stop-loss', async () => {
    const { order, position, status, stop } = await holdWithStop();
    const sale = await order({
      side: OrderSide.SELL,
      quantity: 10,
      type: OrderType.MARKET,
    });
    expect(sale.status).toBe(OrderStatus.FILLED);
    expect(sale.fillPriceP).toBe(1300n * R);
    expect(sale.cancelledOrders?.map((o) => o.id)).toEqual([stop.id]);
    expect(sale.cancelledOrders?.[0].status).toBe(OrderStatus.CANCELLED);
    expect(status(stop.id)).toBe(OrderStatus.CANCELLED);
    expect(position()).toMatchObject({ quantity: 0, reservedQty: 0 });
  });

  it('a part sale cancels the whole stop-loss it needs shares from', async () => {
    const { order, position, status, stop } = await holdWithStop();
    const sale = await order({
      side: OrderSide.SELL,
      quantity: 4,
      type: OrderType.MARKET,
    });
    expect(sale.status).toBe(OrderStatus.FILLED);
    expect(status(stop.id)).toBe(OrderStatus.CANCELLED);
    expect(position()).toMatchObject({ quantity: 6, reservedQty: 0 });
  });

  it('cancels newest first, only as many as it needs', async () => {
    const { order, position, status, stop } = await holdWithStop(10, 5);
    const target = await order({
      side: OrderSide.SELL,
      quantity: 5,
      type: OrderType.LIMIT,
      limitPrice: 1400,
    });
    expect(position().reservedQty).toBe(10);
    const sale = await order({
      side: OrderSide.SELL,
      quantity: 5,
      type: OrderType.MARKET,
    });
    expect(sale.cancelledOrders?.map((o) => o.id)).toEqual([target.id]);
    expect(status(target.id)).toBe(OrderStatus.CANCELLED);
    expect(status(stop.id)).toBe(OrderStatus.PENDING);
    expect(position()).toMatchObject({ quantity: 5, reservedQty: 5 });
  });

  it('cancels nothing when free shares cover the sale', async () => {
    const { order, position, status, stop } = await holdWithStop(10, 4);
    const sale = await order({
      side: OrderSide.SELL,
      quantity: 6,
      type: OrderType.MARKET,
    });
    expect(sale.status).toBe(OrderStatus.FILLED);
    expect(sale.cancelledOrders).toBeUndefined();
    expect(status(stop.id)).toBe(OrderStatus.PENDING);
    expect(position()).toMatchObject({ quantity: 4, reservedQty: 4 });
  });

  it('selling more than is held cancels nothing', async () => {
    const { order, position, status, stop } = await holdWithStop();
    await expect(
      order({ side: OrderSide.SELL, quantity: 11, type: OrderType.MARKET }),
    ).rejects.toThrow('Order crosses zero');
    expect(status(stop.id)).toBe(OrderStatus.PENDING);
    expect(position()).toMatchObject({ quantity: 10, reservedQty: 10 });
  });

  it('a limit sell still can’t use held shares', async () => {
    const { order, position, status, stop } = await holdWithStop();
    await expect(
      order({
        side: OrderSide.SELL,
        quantity: 10,
        type: OrderType.LIMIT,
        limitPrice: 1400,
      }),
    ).rejects.toThrow('INSUFFICIENT_QUANTITY');
    expect(status(stop.id)).toBe(OrderStatus.PENDING);
    expect(position().reservedQty).toBe(10);
  });

  it('after hours, queues the sale for the open and cancels the stop-loss', async () => {
    const { order, position, status, stop } = await holdWithStop();
    at('2026-12-10T12:30:00Z'); // 18:00 IST, NSE shut
    const sale = await order({
      side: OrderSide.SELL,
      quantity: 10,
      type: OrderType.MARKET,
    });
    expect(sale.status).toBe(OrderStatus.PENDING);
    expect(sale.type).toBe(OrderType.MARKET);
    expect(sale.cancelledOrders?.map((o) => o.id)).toEqual([stop.id]);
    expect(status(stop.id)).toBe(OrderStatus.CANCELLED);
    expect(position()).toMatchObject({ quantity: 10, reservedQty: 10 });
  });
});
