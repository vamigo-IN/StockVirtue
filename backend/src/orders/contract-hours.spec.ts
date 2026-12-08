import { BadRequestException } from '@nestjs/common';
import { OrderSide, OrderStatus, OrderType } from '@prisma/client';
import { foCloseMinutes, MarketCalendar } from '../common/market-calendar';
import { isMarketOpen } from '../common/market-hours';
import { curatedHolidays } from '../market/exchange-calendar';
import {
  isIndexDerivative,
  stoppedForExpiry,
} from './contract-hours';
import { expirySettleTimes } from './fills-plan';
import { OrdersService } from './orders.service';

// Collaborators are fakes; keep Jest from loading firebase-admin (ESM-only).
jest.mock('../notifications/notifications.service', () => ({
  NotificationsService: class {},
}));
jest.mock('../achievements/achievements.service', () => ({
  AchievementsService: class {},
}));

/** "2026-12-08 15:30" IST → ms. */
const ist = (s: string) => Date.parse(`${s.replace(' ', 'T')}:00+05:30`);
const hm = (ms: number) =>
  new Date(ms + 330 * 60_000).toISOString().slice(11, 16);

const calendar = () =>
  new MarketCalendar({
    holidays: curatedHolidays().holidays,
    entries: [],
    holidaySource: 'curated',
    fetchedAt: null,
  });

const NIFTY_EXPIRING = {
  token: '40001',
  symbol: 'NIFTY08DEC2624000CE',
  name: 'NIFTY',
  exchange: 'NFO' as const,
  instrumentType: 'OPTIDX',
  lotSize: 75,
  rawLotSize: 75,
  tickSize: 0.05,
  expiry: '08DEC2026',
  strike: 24000,
  isEquity: false,
};
const NIFTY_NEXT_WEEK = {
  ...NIFTY_EXPIRING,
  token: '40002',
  symbol: 'NIFTY15DEC2624000CE',
  expiry: '15DEC2026',
};
const SENSEX_EXPIRING = {
  ...NIFTY_EXPIRING,
  token: '50001',
  symbol: 'SENSEX08DEC2680000CE',
  name: 'SENSEX',
  exchange: 'BFO' as const,
  lotSize: 20,
  rawLotSize: 20,
};
const RELIANCE_EXPIRING = {
  ...NIFTY_EXPIRING,
  token: '60001',
  symbol: 'RELIANCE08DEC261500CE',
  name: 'RELIANCE',
  instrumentType: 'OPTSTK',
  lotSize: 500,
  rawLotSize: 500,
};

describe('F&O hours from 7 Dec 2026', () => {
  it('closes at 15:30, then 15:40 from 3 Aug, then 15:45 from 7 Dec', () => {
    expect(foCloseMinutes('2026-07-31')).toBe(15 * 60 + 30);
    expect(foCloseMinutes('2026-08-03')).toBe(15 * 60 + 40);
    expect(foCloseMinutes('2026-12-04')).toBe(15 * 60 + 40);
    expect(foCloseMinutes('2026-12-07')).toBe(15 * 60 + 45);
    expect(foCloseMinutes('2027-03-01')).toBe(15 * 60 + 45);
  });

  it('the calendar trades NFO and BFO to 15:45 from today; equity still 15:30', () => {
    const cal = calendar();
    expect(cal.plan('2026-12-08', 'FO').windows).toEqual([
      { open: 9 * 60 + 15, close: 15 * 60 + 45 },
    ]);
    expect(isMarketOpen(new Date(ist('2026-12-08 15:44')), cal, 'NFO')).toBe(true);
    expect(isMarketOpen(new Date(ist('2026-12-08 15:44')), cal, 'BFO')).toBe(true);
    expect(isMarketOpen(new Date(ist('2026-12-08 15:45')), cal, 'NFO')).toBe(false);
    expect(isMarketOpen(new Date(ist('2026-12-04 15:42')), cal, 'NFO')).toBe(false);
    expect(isMarketOpen(new Date(ist('2026-12-08 15:31')), cal, 'NSE')).toBe(false);
  });

  it('equity derivatives settle 5 minutes after the new close', () => {
    expect(expirySettleTimes('equity', '2026-12-08').map(hm)).toEqual(['15:50']);
    expect(expirySettleTimes('equity', '2026-12-04').map(hm)).toEqual(['15:45']);
  });
});

describe('expiring index contracts stop at 15:30 on expiry day', () => {
  it('knows index derivatives on NSE and BSE', () => {
    expect(isIndexDerivative(NIFTY_EXPIRING)).toBe(true);
    expect(isIndexDerivative(SENSEX_EXPIRING)).toBe(true);
    expect(isIndexDerivative({ ...SENSEX_EXPIRING, instrumentType: 'OPTFUT' })).toBe(true);
    expect(isIndexDerivative(RELIANCE_EXPIRING)).toBe(false);
    expect(isIndexDerivative({ ...NIFTY_EXPIRING, exchange: 'NSE' })).toBe(false);
  });

  it('stops only the expiring index contracts, only from 15:30, only from 7 Dec', () => {
    expect(stoppedForExpiry(NIFTY_EXPIRING, ist('2026-12-08 15:29'))).toBeNull();
    expect(stoppedForExpiry(NIFTY_EXPIRING, ist('2026-12-08 15:30'))).toBe('15:30');
    expect(stoppedForExpiry(NIFTY_EXPIRING, ist('2026-12-08 15:44'))).toBe('15:30');
    expect(stoppedForExpiry(SENSEX_EXPIRING, ist('2026-12-08 15:31'))).toBe('15:30');
    expect(stoppedForExpiry(NIFTY_NEXT_WEEK, ist('2026-12-08 15:35'))).toBeNull();
    expect(stoppedForExpiry(RELIANCE_EXPIRING, ist('2026-12-08 15:35'))).toBeNull();
    // Before the change, an expiring index contract traded to the F&O close.
    expect(
      stoppedForExpiry({ ...NIFTY_EXPIRING, expiry: '01DEC2026' }, ist('2026-12-01 15:35')),
    ).toBeNull();
  });
});

describe('OrdersService and the expiry-day stop', () => {
  const instruments = [NIFTY_EXPIRING, NIFTY_NEXT_WEEK, SENSEX_EXPIRING, RELIANCE_EXPIRING];
  const scripMaster = {
    getInstrument: (symbol: string, exchange: string) =>
      instruments.find((i) => i.symbol === symbol && i.exchange === exchange) ?? null,
  };
  const smartapi = {
    getMultiQuote: async () => {
      throw new Error('reached pricing');
    },
    getLtp: async () => {
      throw new Error('reached pricing');
    },
  };
  const wallet = {
    getForUpdate: async () => {
      throw new Error('reached the wallet');
    },
  };
  const holidays = { getCachedHolidayDates: () => calendar() };
  const featureFlags = { tradingHalted: () => false };
  let pendingOrder: Record<string, unknown>;
  const prisma = {
    $transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn({}),
  };
  const service = () => {
    const s = new OrdersService(
      prisma as never,
      scripMaster as never,
      smartapi as never,
      wallet as never,
      {} as never,
      featureFlags as never,
      {} as never,
      holidays as never,
    );
    (s as unknown as { lockOrder: () => Promise<unknown> }).lockOrder = async () =>
      pendingOrder;
    return s;
  };
  const buy = (symbol: string, exchange: 'NFO' | 'BFO', quantity: number, forceFill = false) => ({
    userId: 'u1',
    symbol,
    exchange,
    side: OrderSide.BUY,
    quantity,
    type: OrderType.MARKET,
    ...(forceFill ? { forceFill } : {}),
  });

  afterEach(() => jest.useRealTimers());

  it('refuses an order for an expiring index contract after 15:30, with a clear reason', async () => {
    jest.useFakeTimers({ now: ist('2026-12-08 15:35'), doNotFake: ['nextTick', 'setImmediate'] });
    const s = service();
    const err = await s.place(buy(NIFTY_EXPIRING.symbol, 'NFO', 75) as never).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BadRequestException);
    expect((err as Error).message).toContain('stopped trading at 15:30 IST');
    await expect(s.place(buy(SENSEX_EXPIRING.symbol, 'BFO', 20) as never)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('still takes orders for stock options, next week\'s index options, before 15:30, and settlement', async () => {
    jest.useFakeTimers({ now: ist('2026-12-08 15:35'), doNotFake: ['nextTick', 'setImmediate'] });
    const s = service();
    await expect(s.place(buy(RELIANCE_EXPIRING.symbol, 'NFO', 500) as never)).rejects.toThrow('reached pricing');
    await expect(s.place(buy(NIFTY_NEXT_WEEK.symbol, 'NFO', 75) as never)).rejects.toThrow('reached pricing');
    await expect(s.place(buy(NIFTY_EXPIRING.symbol, 'NFO', 75, true) as never)).rejects.toThrow(
      'reached pricing',
    );
    jest.setSystemTime(ist('2026-12-08 15:25'));
    await expect(s.place(buy(NIFTY_EXPIRING.symbol, 'NFO', 75) as never)).rejects.toThrow('reached pricing');
  });

  it('a resting order in an expiring index contract does not fill after 15:30', async () => {
    pendingOrder = {
      id: 'o1',
      userId: 'u1',
      status: OrderStatus.PENDING,
      type: OrderType.LIMIT,
      side: OrderSide.BUY,
      exchange: 'NFO',
      symbol: NIFTY_EXPIRING.name,
      tradingsymbol: NIFTY_EXPIRING.symbol,
      symboltoken: NIFTY_EXPIRING.token,
      limitPriceP: 10_000n,
      triggerPriceP: null,
    };
    jest.useFakeTimers({ now: ist('2026-12-08 15:31'), doNotFake: ['nextTick', 'setImmediate'] });
    const s = service();
    await expect(s.fillLimit('o1', 100)).resolves.toBeNull();
    jest.setSystemTime(ist('2026-12-08 15:29'));
    await expect(s.fillLimit('o1', 100)).rejects.toThrow('reached the wallet');
    // A stock option's resting order still fills to 15:45.
    pendingOrder = {
      ...pendingOrder,
      symbol: RELIANCE_EXPIRING.name,
      tradingsymbol: RELIANCE_EXPIRING.symbol,
      symboltoken: RELIANCE_EXPIRING.token,
    };
    jest.setSystemTime(ist('2026-12-08 15:40'));
    await expect(s.fillLimit('o1', 100)).rejects.toThrow('reached the wallet');
  });
});
