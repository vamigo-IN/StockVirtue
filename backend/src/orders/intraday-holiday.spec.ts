import { BadRequestException } from '@nestjs/common';
import { OrderProduct, OrderSide, OrderType } from '@prisma/client';
import { MarketCalendar } from '../common/market-calendar';
import { curatedHolidays } from '../market/exchange-calendar';
import {
  catchUpDue,
  intradayClosedAt,
  isPlanned,
  previousRunAt,
  squareOffTimes,
  upcomingRunTimes,
} from './fills-plan';
import { OrdersService } from './orders.service';

// Collaborators are fakes; keep Jest from loading firebase-admin (ESM-only).
jest.mock('../notifications/notifications.service', () => ({
  NotificationsService: class {},
}));
jest.mock('../achievements/achievements.service', () => ({
  AchievementsService: class {},
}));

/// Local only (never pushed). The intraday square-off ran every calendar
/// day, so intraday positions opened after 15:20 (F&O trades to 15:45,
/// currency to 17:00) were force-filled on the next day, a Saturday or a
/// holiday included. Now it runs only while the book trades, and no new
/// intraday position can be opened after the day's square-off.

const ist = (s: string) => Date.parse(`${s.replace(' ', 'T')}:00+05:30`);
const hm = (ms: number) =>
  new Date(ms + 330 * 60_000).toISOString().slice(0, 16).replace('T', ' ');
const set = curatedHolidays();
const cal = new MarketCalendar({
  holidays: set.holidays,
  entries: set.specials,
  holidaySource: 'curated',
  fetchedAt: null,
});

describe('the intraday square-off runs only while the book trades', () => {
  it('a trading day: 15:20 for equity, 15 min before the MCX close', () => {
    expect(squareOffTimes(cal, 'equity', '2026-12-08').map(hm)).toEqual(['2026-12-08 15:20']);
    expect(squareOffTimes(cal, 'commodity', '2026-12-08').map(hm)).toEqual(['2026-12-08 23:15']);
  });

  it('none on a weekend', () => {
    for (const day of ['2026-12-12', '2026-12-13']) {
      expect(squareOffTimes(cal, 'equity', day)).toEqual([]);
      expect(squareOffTimes(cal, 'commodity', day)).toEqual([]);
    }
  });

  it('none on a holiday; MCX only when its evening session is open', () => {
    expect(squareOffTimes(cal, 'equity', '2026-12-25')).toEqual([]); // Christmas
    expect(squareOffTimes(cal, 'commodity', '2026-12-25')).toEqual([]);
    // Guru Nanak Jayanti: NSE shut all day; MCX trades the evening.
    expect(squareOffTimes(cal, 'equity', '2026-11-24')).toEqual([]);
    expect(squareOffTimes(cal, 'commodity', '2026-11-24').map(hm)).toEqual(['2026-11-24 23:15']);
  });

  it('after Friday the next equity run is Monday, and a missed Friday run is still made up on the weekend', () => {
    const friday = ist('2026-12-11 16:00');
    expect(upcomingRunTimes(cal, 'auto-square', 'equity', friday, 3 * 86_400_000).map(hm)).toEqual([
      '2026-12-14 15:20',
    ]);
    const sunday = ist('2026-12-13 11:00');
    const missed = previousRunAt(cal, 'auto-square', 'equity', sunday)!;
    expect(hm(missed)).toBe('2026-12-11 15:20');
    expect(catchUpDue(cal, 'equity', missed, sunday)).toBe(true);
    expect(catchUpDue(cal, 'equity', missed, ist('2026-12-14 09:30'))).toBe(false);
  });

  it("a run already queued for a Saturday is no longer on the calendar, so it's skipped", () => {
    expect(
      isPlanned(cal, { kind: 'auto-square', segment: 'equity', at: ist('2026-12-12 15:20') }),
    ).toBe(false);
    expect(
      isPlanned(cal, { kind: 'auto-square', segment: 'equity', at: ist('2026-12-08 15:20') }),
    ).toBe(true);
  });
});

describe('intradayClosedAt', () => {
  it('equity, F&O and currency close for new intraday positions at 15:20', () => {
    expect(intradayClosedAt(cal, 'NFO', ist('2026-12-08 15:19'))).toBeNull();
    expect(intradayClosedAt(cal, 'NFO', ist('2026-12-08 15:20'))).toBe('15:20');
    expect(intradayClosedAt(cal, 'NFO', ist('2026-12-08 15:44'))).toBe('15:20');
    expect(intradayClosedAt(cal, 'CDS', ist('2026-12-08 16:30'))).toBe('15:20');
    expect(intradayClosedAt(cal, 'NSE', ist('2026-12-08 15:25'))).toBe('15:20');
  });
  it('commodities at 15 minutes before the MCX close', () => {
    expect(intradayClosedAt(cal, 'MCX', ist('2026-12-08 16:00'))).toBeNull();
    expect(intradayClosedAt(cal, 'MCX', ist('2026-12-08 23:14'))).toBeNull();
    expect(intradayClosedAt(cal, 'MCX', ist('2026-12-08 23:15'))).toBe('23:15');
  });
  it('no cut-off on a day without a square-off', () => {
    expect(intradayClosedAt(cal, 'NSE', ist('2026-12-12 11:00'))).toBeNull();
  });
});

describe('OrdersService: intraday orders after the square-off', () => {
  const INSTRUMENTS = [
    {
      token: '40002',
      symbol: 'NIFTY15DEC2624000CE',
      name: 'NIFTY',
      exchange: 'NFO',
      instrumentType: 'OPTIDX',
      lotSize: 75,
      rawLotSize: 75,
      tickSize: 0.05,
      expiry: '15DEC2026',
      strike: 24000,
      isEquity: false,
    },
    {
      token: '1170',
      symbol: 'USDINR26DECFUT',
      name: 'USDINR',
      exchange: 'CDS',
      instrumentType: 'FUTCUR',
      lotSize: 1,
      rawLotSize: 1000,
      tickSize: 0.0025,
      expiry: '29DEC2026',
      strike: -1,
      isEquity: false,
    },
  ];
  let heldQty = 0;
  const scripMaster = {
    getInstrument: (symbol: string, exchange: string) =>
      INSTRUMENTS.find((i) => i.symbol === symbol && i.exchange === exchange) ?? null,
  };
  const reachedPricing = async () => {
    throw new Error('reached pricing');
  };
  const service = () =>
    new OrdersService(
      {
        position: {
          findUnique: async (args: { where: { userId_symboltoken_exchange_product: { product: string } } }) =>
            args.where.userId_symboltoken_exchange_product.product === OrderProduct.INTRADAY &&
            heldQty !== 0
              ? { quantity: heldQty }
              : null,
        },
      } as never,
      scripMaster as never,
      { getMultiQuote: reachedPricing, getLtp: reachedPricing } as never,
      {} as never,
      {} as never,
      { tradingHalted: () => false } as never,
      {} as never,
      { getCachedHolidayDates: () => cal } as never,
    );
  const order = (
    symbol: string,
    exchange: 'NFO' | 'CDS',
    side: OrderSide,
    quantity: number,
    product: OrderProduct = OrderProduct.INTRADAY,
    forceFill = false,
  ) =>
    ({
      userId: 'u1',
      symbol,
      exchange,
      side,
      quantity,
      type: OrderType.MARKET,
      product,
      ...(forceFill ? { forceFill } : {}),
    }) as never;
  const at = (s: string) =>
    jest.useFakeTimers({ now: ist(s), doNotFake: ['nextTick', 'setImmediate'] });
  afterEach(() => {
    jest.useRealTimers();
    heldQty = 0;
  });

  it('refuses a new intraday F&O position at 15:25, with the reason', async () => {
    at('2026-12-08 15:25');
    const err = await service()
      .place(order('NIFTY15DEC2624000CE', 'NFO', OrderSide.BUY, 75))
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BadRequestException);
    expect((err as Error).message).toContain('squared off at 15:20 IST');
  });

  it('refuses adding to an open intraday position, but lets one exit', async () => {
    at('2026-12-08 15:25');
    heldQty = 150;
    const s = service();
    await expect(s.place(order('NIFTY15DEC2624000CE', 'NFO', OrderSide.BUY, 75))).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(s.place(order('NIFTY15DEC2624000CE', 'NFO', OrderSide.SELL, 150))).rejects.toThrow(
      'reached pricing',
    );
    // Selling more than is held would open a short: refused.
    await expect(s.place(order('NIFTY15DEC2624000CE', 'NFO', OrderSide.SELL, 225))).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('still takes Delivery orders, intraday ones before 15:20, and system square-offs', async () => {
    at('2026-12-08 15:25');
    const s = service();
    await expect(
      s.place(order('NIFTY15DEC2624000CE', 'NFO', OrderSide.BUY, 75, OrderProduct.DELIVERY)),
    ).rejects.toThrow('reached pricing');
    await expect(
      s.place(order('NIFTY15DEC2624000CE', 'NFO', OrderSide.SELL, 75, OrderProduct.INTRADAY, true)),
    ).rejects.toThrow('reached pricing');
    jest.setSystemTime(ist('2026-12-08 15:19'));
    await expect(s.place(order('NIFTY15DEC2624000CE', 'NFO', OrderSide.BUY, 75))).rejects.toThrow(
      'reached pricing',
    );
  });

  it('currency closes for new intraday positions at 15:20 too, though it trades to 17:00', async () => {
    at('2026-12-08 16:30');
    await expect(service().place(order('USDINR26DECFUT', 'CDS', OrderSide.BUY, 1))).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('while the market is shut, an intraday order queues for the next session as before', async () => {
    at('2026-12-12 11:00'); // Saturday
    await expect(
      service().place(order('NIFTY15DEC2624000CE', 'NFO', OrderSide.BUY, 75)),
    ).rejects.toThrow('reached pricing');
  });
});
