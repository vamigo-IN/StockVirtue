/* eslint-disable @typescript-eslint/require-await, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument */
/**
 * LOCAL TEST HELPER (never staged): an in-memory Prisma for the P&L specs.
 * Enough of the order engine's write paths (transactions roll back on throw)
 * and of the read paths the centralised P&L, the portfolio, analytics and
 * achievements use. The name ends in "spec.ts" so the build leaves it out;
 * it isn't ".spec.ts", so jest doesn't run it as a suite.
 */
import {
  OrderProduct,
  OrderSide,
  OrderStatus,
  OrderType,
} from '@prisma/client';
import { OrdersService } from '../orders/orders.service';
import { WalletService } from '../wallet/wallet.service';

export type Row = Record<string, any>;
export const R = 100n;
export const START_P = 1_000_000n * R;

function matches(row: Row, where: Row | undefined): boolean {
  if (!where) return true;
  for (const [k, cond] of Object.entries(where)) {
    if (k === 'OR') {
      if (!(cond as Row[]).some((c) => matches(row, c))) return false;
      continue;
    }
    const v = row[k];
    if (cond !== null && typeof cond === 'object' && !(cond instanceof Date)) {
      if ('in' in cond && !(cond.in as unknown[]).includes(v)) return false;
      if ('not' in cond && v === cond.not) return false;
      if ('lt' in cond && !(v !== null && v < cond.lt)) return false;
      if ('lte' in cond && !(v !== null && v <= cond.lte)) return false;
      if ('gt' in cond && !(v !== null && v > cond.gt)) return false;
      if ('gte' in cond && !(v !== null && v >= cond.gte)) return false;
      if ('endsWith' in cond && !String(v).endsWith(cond.endsWith)) {
        return false;
      }
      continue;
    }
    if (v !== cond) return false;
  }
  return true;
}

function ordered(rows: Row[], orderBy: Row | Row[] | undefined): Row[] {
  const keys = (
    Array.isArray(orderBy) ? orderBy : orderBy ? [orderBy] : []
  ).map((o) => Object.entries(o)[0] as [string, 'asc' | 'desc']);
  return [...rows].sort((a, b) => {
    for (const [k, dir] of keys) {
      const av = a[k];
      const bv = b[k];
      if (av === bv) continue;
      // Postgres: NULLS LAST ascending, FIRST descending.
      if (av === null || av === undefined) return dir === 'asc' ? 1 : -1;
      if (bv === null || bv === undefined) return dir === 'asc' ? -1 : 1;
      const c = av < bv ? -1 : 1;
      return dir === 'asc' ? c : -c;
    }
    return 0;
  });
}

function findMany(rows: Row[], args: Row = {}): Row[] {
  let out = ordered(
    rows.filter((r) => matches(r, args.where)),
    args.orderBy,
  );
  if (args.distinct) {
    const seen = new Set<string>();
    out = out.filter((r) => {
      const key = (args.distinct as string[]).map((k) => r[k]).join('|');
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }
  return args.take !== undefined ? out.slice(0, args.take) : out;
}

export class FakePrisma {
  wallets: Row[] = [];
  positions: Row[] = [];
  orders: Row[] = [];
  credits: Row[] = [];
  snapshots: Row[] = [];
  users: Row[] = [];
  private seq = 0;
  /** Fill times: distinct and increasing, from Tue 20 Oct 2026 11:00 IST. */
  clock = Date.UTC(2026, 9, 20, 5, 30);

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
      const w: Row = {
        id: this.id('w'),
        reservedP: 0n,
        marginReservedP: 0n,
        updatedAt: new Date(this.clock),
        ...create,
      };
      this.wallets.push(w);
      return w;
    },
    findUnique: async ({ where }: Row) =>
      this.wallets.find((x) => x.userId === where.userId) ?? null,
    findMany: async (args: Row = {}) => findMany(this.wallets, args),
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
    findMany: async (args: Row = {}) => findMany(this.positions, args),
    findFirst: async (args: Row = {}) =>
      findMany(this.positions, args)[0] ?? null,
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
        openedAt: new Date(this.clock),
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
    findMany: async (args: Row = {}) => findMany(this.orders, args),
    findFirst: async (args: Row = {}) => findMany(this.orders, args)[0] ?? null,
    count: async (args: Row = {}) => findMany(this.orders, args).length,
    update: async ({ where, data }: Row) => {
      const o = this.orders.find((x) => x.id === where.id)!;
      this.stamp(data);
      Object.assign(o, data);
      return o;
    },
  };

  walletCredit = {
    findMany: async (args: Row = {}) => findMany(this.credits, args),
    aggregate: async (args: Row) => ({
      _sum: {
        amountP: findMany(this.credits, args).reduce(
          (s, c) => s + (c.amountP as bigint),
          0n,
        ),
      },
    }),
  };

  portfolioSnapshot = {
    findMany: async (args: Row = {}) => findMany(this.snapshots, args),
    upsert: async ({ where, create, update }: Row) => {
      const k = where.userId_asOfDate;
      const found = this.snapshots.find(
        (r) =>
          r.userId === k.userId &&
          (r.asOfDate as Date).getTime() === (k.asOfDate as Date).getTime(),
      );
      if (found) return Object.assign(found, update);
      // Captured "now": the fake's clock (see `clock`).
      const row: Row = {
        id: this.id('s'),
        createdAt: new Date(this.clock),
        ...create,
      };
      this.snapshots.push(row);
      return row;
    },
  };

  user = {
    count: async () => 0,
  };

  lessonProgress = { count: async () => 0 };
  quizAttempt = { findFirst: async () => null };
}

export const INSTRUMENTS: Row[] = [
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

/** The order engine on the fake, with mutable prices (rupees by token). */
export function engine() {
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
    getByToken: (exchange: string, token: string) =>
      INSTRUMENTS.find((i) => i.exchange === exchange && i.token === token) ??
      null,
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
  const wallet = new WalletService(prisma as any);
  const orders = new OrdersService(
    prisma as any,
    scripMaster as any,
    smartapi as any,
    wallet,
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
    orders.place({
      userId: 'u1',
      symbol,
      exchange,
      side,
      quantity,
      type: OrderType.MARKET,
      product,
    });
  return { prisma, prices, scripMaster, smartapi, wallet, orders, trade };
}
