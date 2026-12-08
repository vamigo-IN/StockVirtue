/* eslint-disable @typescript-eslint/require-await, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument */
// ^ The in-memory Prisma stand-in below is loosely typed (rows are records).
import { OrderSide, OrderStatus, OrderType } from '@prisma/client';
import { CalendarEntry, MarketCalendar } from '../common/market-calendar';
import { curatedHolidays } from '../market/exchange-calendar';
import { WalletService } from '../wallet/wallet.service';
import {
  equitySquareOffMinutes,
  nextCommoditySquareOff,
  nextEquitySquareOff,
} from './auto-square.service';
import {
  CloseReminderService,
  nextReminderAt,
  reminderBody,
} from './close-reminder.service';
import { LimitWatcherService } from './limit-watcher.service';
import { OrdersService } from './orders.service';

jest.mock('../notifications/notifications.service', () => ({
  NotificationsService: class {},
}));
jest.mock('../achievements/achievements.service', () => ({
  AchievementsService: class {},
}));

/// The order engine on the market calendar: orders fill during Muhurat
/// trading on Sunday 8 Nov 2026 and never on a trading holiday (they queue
/// for the next session instead), MCX keeps its evening session on 10 Nov,
/// and the close reminder and the square-off follow the day's real close.

const R = 100n;
const START_P = 1_000_000n * R;
type Row = Record<string, any>;

class FakePrisma {
  wallets: Row[] = [];
  positions: Row[] = [];
  orders: Row[] = [];
  private seq = 0;
  private id(prefix: string) {
    this.seq += 1;
    return `${prefix}${this.seq}`;
  }
  async $transaction<T>(fn: (tx: this) => Promise<T>): Promise<T> {
    const snapshot = structuredClone({ w: this.wallets, p: this.positions, o: this.orders });
    try {
      return await fn(this);
    } catch (err) {
      this.wallets = snapshot.w;
      this.positions = snapshot.p;
      this.orders = snapshot.o;
      throw err;
    }
  }
  async $queryRaw(_strings: TemplateStringsArray, userId: string) {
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
    upsert: async ({ where, create }: Row) => {
      let w = this.wallets.find((x) => x.userId === where.userId);
      if (!w) {
        w = { id: this.id('w'), reservedP: 0n, marginReservedP: 0n, ...create } as Row;
        this.wallets.push(w);
      }
      return w;
    },
    findUnique: async ({ where }: Row) =>
      this.wallets.find((x) => x.userId === where.userId) ?? null,
    update: async ({ where, data }: Row) => {
      const w = this.wallets.find((x) => x.userId === where.userId)!;
      Object.assign(w, data);
      return w;
    },
  };
  position = {
    findUnique: async ({ where }: Row) => this.positions.find(this.posKey(where)) ?? null,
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
        openedAt: new Date(),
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
        createdAt: new Date(),
        filledAt: null,
        ...data,
      };
      this.orders.push(o);
      return o;
    },
    findUnique: async ({ where }: Row) => this.orders.find((o) => o.id === where.id) ?? null,
    update: async ({ where, data }: Row) => {
      const o = this.orders.find((x) => x.id === where.id)!;
      Object.assign(o, data);
      return o;
    },
  };
}

const INSTRUMENTS: Row[] = [
  { token: '2885', symbol: 'RELIANCE-EQ', name: 'RELIANCE', exchange: 'NSE', instrumentType: '', lotSize: 1, rawLotSize: 1, isEquity: true, expiry: null },
  { token: '575011', symbol: 'GOLDM04DEC26FUT', name: 'GOLDM', exchange: 'MCX', instrumentType: 'FUTCOM', lotSize: 1, rawLotSize: 100, isEquity: false, expiry: '04DEC2026' },
  { token: '35001', symbol: 'NIFTY29DEC26FUT', name: 'NIFTY', exchange: 'NFO', instrumentType: 'FUTIDX', lotSize: 75, rawLotSize: 75, isEquity: false, expiry: '29DEC2026' },
];

/** The rows the migration seeds for Muhurat trading 2026 (MCX without times). */
const MUHURAT: CalendarEntry[] = (
  [
    [['EQ'], 860, 930],
    [['FO'], 860, 940],
    [['CDS'], 860, 930],
    [['MCX'], null, null],
  ] as const
).map(([segments, opensAt, closesAt]) => ({
  id: null,
  date: '2026-11-08',
  kind: 'SPECIAL_SESSION' as const,
  segments: [...segments],
  name: 'Muhurat trading',
  note: null,
  opensAt,
  closesAt,
  origin: 'owner' as const,
  source: null,
  sourceUrl: null,
}));

function calendar() {
  const set = curatedHolidays();
  return new MarketCalendar({
    holidays: set.holidays,
    entries: [...set.specials, ...MUHURAT],
    holidaySource: 'curated',
    fetchedAt: null,
  });
}

function setup() {
  const prisma = new FakePrisma();
  const prices: Record<string, number> = { '2885': 1_300, '575011': 160_000, '35001': 25_000 };
  const scripMaster = {
    getInstrument: (symbol: string, exchange: string) =>
      INSTRUMENTS.find((i) => i.exchange === exchange && (i.symbol === symbol || i.name === symbol)) ?? null,
  };
  const smartapi = {
    getMultiQuote: async (tokens: Record<string, string[]>) =>
      Object.entries(tokens).flatMap(([exchange, list]) =>
        list.map((t) => ({ exchange, symbolToken: t, ltp: prices[t] })),
      ),
    getLtp: async (req: { symboltoken: string }) => ({ ltp: prices[req.symboltoken] }),
  };
  const ok = async () => undefined;
  const cal = calendar();
  const holidays = { getCachedHolidayDates: () => cal };
  const service = new OrdersService(
    prisma as any,
    scripMaster as any,
    smartapi as any,
    new WalletService(prisma as any),
    { notifyOrderFilled: ok } as any,
    { tradingHalted: () => false } as any,
    { evaluate: ok } as any,
    holidays as any,
  );
  return { prisma, service, cal, holidays };
}

const ist = (s: string) => new Date(`${s.replace(' ', 'T')}:00+05:30`);
const buy = (symbol: string, exchange: any, quantity = 1, extra: Row = {}) => ({
  userId: 'u1',
  symbol,
  exchange,
  side: OrderSide.BUY,
  quantity,
  type: OrderType.MARKET,
  ...extra,
});

describe('orders on the market calendar', () => {
  afterEach(() => jest.useRealTimers());
  const clock = (s: string) => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask'] });
    jest.setSystemTime(ist(s));
  };

  it('fills a MARKET order during Muhurat trading on Sunday 8 Nov 2026', async () => {
    clock('2026-11-08 14:30');
    const { service, prisma } = setup();
    const order = await service.place(buy('RELIANCE', 'NSE'));
    expect(order.status).toBe(OrderStatus.FILLED);
    expect(prisma.wallets[0].balanceP < START_P).toBe(true);
  });

  it('queues a MARKET order once the special session has ended', async () => {
    clock('2026-11-08 15:45');
    const { service } = setup();
    const order = await service.place(buy('RELIANCE', 'NSE'));
    expect(order.status).toBe(OrderStatus.PENDING);
  });

  it('F&O trades to 15:40 on the day; equity has closed at 15:30', async () => {
    clock('2026-11-08 15:35');
    const { service } = setup();
    expect((await service.place(buy('NIFTY29DEC26FUT', 'NFO', 75))).status).toBe(OrderStatus.FILLED);
    expect((await service.place(buy('RELIANCE', 'NSE'))).status).toBe(OrderStatus.PENDING);
  });

  it('keeps MCX shut during Muhurat trading while its timings are to be announced', async () => {
    clock('2026-11-08 14:30');
    const { service } = setup();
    expect((await service.place(buy('GOLDM04DEC26FUT', 'MCX'))).status).toBe(OrderStatus.PENDING);
  });

  it('never fills on a trading holiday (Tue 10 Nov): orders queue for the next session', async () => {
    clock('2026-11-10 11:00');
    const { service, prisma } = setup();
    const market = await service.place(buy('RELIANCE', 'NSE'));
    expect(market.status).toBe(OrderStatus.PENDING);
    const limit = await service.place(buy('RELIANCE', 'NSE', 1, { type: OrderType.LIMIT, limitPrice: 1_310 }));
    expect(limit.status).toBe(OrderStatus.PENDING);
    // A tick that crosses the limit can't fill it on the holiday...
    expect(await service.fillLimit(limit.id, 1_300)).toBeNull();
    expect(prisma.orders.find((o) => o.id === limit.id)!.status).toBe(OrderStatus.PENDING);
    // ...and does at the next open.
    jest.setSystemTime(ist('2026-11-11 09:30'));
    expect((await service.fillLimit(limit.id, 1_300))!.status).toBe(OrderStatus.FILLED);
  });

  it('MCX keeps its evening session on the 10 Nov holiday', async () => {
    clock('2026-11-10 11:00');
    const morning = setup();
    expect((await morning.service.place(buy('GOLDM04DEC26FUT', 'MCX'))).status).toBe(OrderStatus.PENDING);
    jest.setSystemTime(ist('2026-11-10 18:00'));
    const evening = setup();
    expect((await evening.service.place(buy('GOLDM04DEC26FUT', 'MCX'))).status).toBe(OrderStatus.FILLED);
  });
});

describe('the tick watcher on the calendar', () => {
  afterEach(() => jest.useRealTimers());

  function watcher() {
    const cal = calendar();
    const fills: string[] = [];
    const orders = { fillLimit: async (id: string) => (fills.push(id), { id }) };
    const w = new LimitWatcherService(
      orders as any,
      {} as any,
      { onTick: () => undefined } as any,
      { addRef: async () => undefined, removeRef: async () => undefined } as any,
      { getCachedHolidayDates: () => cal } as any,
    );
    w.track({
      id: 'o1',
      status: OrderStatus.PENDING,
      exchange: 'NSE',
      symbol: 'RELIANCE',
      symboltoken: '2885',
      side: OrderSide.BUY,
      type: OrderType.LIMIT,
      limitPriceP: 1_310n * R,
      triggerPriceP: null,
      trailAmountP: null,
    } as any);
    const tick = (ltp: number) =>
      (w as any).onTick({ exchange: 'NSE', token: '2885', ltp, ts: Date.now() });
    return { fills, tick };
  }

  it('fires a resting LIMIT during Muhurat trading, not on a holiday', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask'] });
    const holiday = watcher();
    jest.setSystemTime(ist('2026-11-10 11:00'));
    await holiday.tick(1_300);
    expect(holiday.fills).toEqual([]);

    const sunday = watcher();
    jest.setSystemTime(ist('2026-11-08 13:00'));
    await sunday.tick(1_300);
    expect(sunday.fills).toEqual([]);
    jest.setSystemTime(ist('2026-11-08 14:25'));
    await sunday.tick(1_300);
    expect(sunday.fills).toEqual(['o1']);
  });
});

describe('the close reminder and the square-off follow the day', () => {
  const cal = calendar();

  it('reminds 20 minutes before the close: Muhurat trading on Sunday, none on the holiday', () => {
    const iso = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString());
    // Friday after the close → Sunday 15:10 (Muhurat ends 15:30).
    expect(iso(nextReminderAt(cal, ist('2026-11-06 16:00').getTime()))).toBe('2026-11-08T09:40:00.000Z');
    // Monday after the close → Wednesday (Tuesday is Diwali Balipratipada).
    expect(iso(nextReminderAt(cal, ist('2026-11-09 16:00').getTime()))).toBe('2026-11-11T09:40:00.000Z');
    // A regular day: 15:10.
    expect(iso(nextReminderAt(cal, ist('2026-11-05 08:00').getTime()))).toBe('2026-11-05T09:40:00.000Z');
  });

  it('words the reminder from the day’s closing times', () => {
    expect(
      reminderBody({ intraday: true, fno: true, equityClose: 930, foClose: 940, squareOff: 920, sessionName: null }),
    ).toBe(
      'The market closes at 3:30 PM (F&O at 3:40 PM) and you still have open intraday and F&O positions. Your intraday positions auto-square at 3:20 PM.',
    );
    expect(
      reminderBody({ intraday: false, fno: true, equityClose: 930, foClose: 940, squareOff: 920, sessionName: null }),
    ).toBe('F&O trading closes at 3:40 PM and you still have open F&O positions.');
    expect(
      reminderBody({ intraday: true, fno: false, equityClose: 930, foClose: 940, squareOff: 920, sessionName: 'Muhurat trading' }),
    ).toBe(
      'Muhurat trading ends at 3:30 PM and you still have open intraday (MIS) positions. Your intraday positions auto-square at 3:20 PM.',
    );
  });

  it('sends nothing on a holiday', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask'] });
    jest.setSystemTime(ist('2026-11-10 15:10'));
    const findMany = jest.fn(async () => []);
    const svc = new CloseReminderService(
      { position: { findMany } } as any,
      { create: jest.fn() } as any,
      { getCachedHolidayDates: () => cal } as any,
    );
    expect(await svc.run()).toEqual({ notified: 0 });
    expect(findMany).not.toHaveBeenCalled();
    jest.useRealTimers();
  });

  it('squares off intraday at 15:20, and before an early close', () => {
    const iso = (ms: number) => new Date(ms).toISOString();
    expect(equitySquareOffMinutes(cal, '2026-11-08')).toBe(920);
    expect(equitySquareOffMinutes(cal, '2026-11-10')).toBeNull();
    expect(iso(nextEquitySquareOff(cal, ist('2026-11-08 12:00').getTime()))).toBe('2026-11-08T09:50:00.000Z');
    // MCX's 1 Jan morning-only day ends at 17:00: square off at 16:45.
    expect(iso(nextCommoditySquareOff(cal, ist('2026-01-01 10:00').getTime()))).toBe('2026-01-01T11:15:00.000Z');
    // A regular evening: 23:15 (23:30 close outside US summer time).
    expect(iso(nextCommoditySquareOff(cal, ist('2026-11-05 10:00').getTime()))).toBe('2026-11-05T17:45:00.000Z');
  });
});
