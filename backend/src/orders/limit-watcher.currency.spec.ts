import { Logger } from '@nestjs/common';
import { OrderSide, OrderStatus, OrderType } from '@prisma/client';
import { MarketCalendar } from '../common/market-calendar';
import { curatedHolidays } from '../market/exchange-calendar';
import { PublishedTick } from '../ticks/tick.types';
import {
  LimitWatcherService,
  QUOTED_PRICE_MAX,
  QUOTE_POLL_MS,
} from './limit-watcher.service';

// Collaborators are fakes; keep Jest from loading firebase-admin (ESM-only).
jest.mock('../notifications/notifications.service', () => ({
  NotificationsService: class {},
}));
jest.mock('../achievements/achievements.service', () => ({
  AchievementsService: class {},
}));

/// Local only (never pushed). Resting currency orders go by the broker's
/// quote, never by the socket's ticks.

const ist = (s: string) => Date.parse(`${s.replace(' ', 'T')}:00+05:30`);
const calendar = new MarketCalendar({
  holidays: curatedHolidays().holidays,
  entries: [],
  holidaySource: 'curated',
  fetchedAt: null,
});

type Row = {
  id: string;
  exchange: string;
  symboltoken: string;
  side: OrderSide;
  type: OrderType;
  limitPriceP?: bigint | null;
  triggerPriceP?: bigint | null;
};
const order = (r: Row) => ({
  symbol: r.exchange === 'CDS' ? 'USDINR' : 'RELIANCE',
  status: OrderStatus.PENDING,
  limitPriceP: null,
  triggerPriceP: null,
  trailAmountP: null,
  ...r,
});

function setup(rows: Row[], quotes: Record<string, number> = {}) {
  let onTick: ((t: PublishedTick) => void) | null = null;
  const ws = { addRef: jest.fn(async () => undefined), removeRef: jest.fn(async () => undefined) };
  const orders = {
    fillLimit: jest.fn(async (id: string) => ({ id })),
    convertStopLossLimitToLimit: jest.fn(async () => null),
    updateTrailingTrigger: jest.fn(async () => undefined),
  };
  const smartapi = {
    getMultiQuote: jest.fn(
      async (byExchange: Record<string, string[]>, _mode: string, _cache: boolean) =>
        Object.entries(byExchange).flatMap(([exchange, tokens]) =>
          tokens
            .filter((t) => t in quotes)
            .map((t) => ({ exchange, symbolToken: t, ltp: quotes[t] })),
        ),
    ),
  };
  const prisma = {
    order: {
      findMany: async () => rows.map(order),
      findUnique: async () => ({ status: OrderStatus.PENDING }),
    },
  };
  const watcher = new LimitWatcherService(
    orders as never,
    prisma as never,
    { onTick: (fn: (t: PublishedTick) => void) => ((onTick = fn), () => undefined) } as never,
    ws as never,
    { getCachedHolidayDates: () => calendar } as never,
    smartapi as never,
  );
  const tick = (exchange: string, token: string, ltp: number) =>
    onTick!({ exchange: exchange as never, exchangeType: 0, token, ltp, ts: Date.now() });
  return { watcher, ws, orders, smartapi, tick };
}
/** Lets the watcher's queued fills run. */
const settle = async () => {
  for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
};

describe('resting currency orders', () => {
  beforeEach(() => {
    jest.useFakeTimers({
      now: ist('2026-12-08 11:00'),
      doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'],
    });
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  const SELL_USDINR = {
    id: 'c-sell',
    exchange: 'CDS',
    symboltoken: '1170',
    side: OrderSide.SELL,
    type: OrderType.LIMIT,
    limitPriceP: 8450n, // ₹84.50
  };
  const BUY_RELIANCE = {
    id: 'e-buy',
    exchange: 'NSE',
    symboltoken: '2885',
    side: OrderSide.BUY,
    type: OrderType.LIMIT,
    limitPriceP: 250_000n,
  };

  it("aren't subscribed on the socket; other orders are", async () => {
    const { watcher, ws } = setup([SELL_USDINR, BUY_RELIANCE]);
    await watcher.onModuleInit();
    expect(ws.addRef).toHaveBeenCalledTimes(1);
    expect(ws.addRef).toHaveBeenCalledWith('NSE', '2885');
    watcher.untrack('c-sell');
    expect(ws.removeRef).not.toHaveBeenCalled();
    await watcher.onModuleDestroy();
  });

  it("ignore the socket's currency ticks, even ones that cross", async () => {
    const { watcher, orders, tick } = setup([SELL_USDINR]);
    await watcher.onModuleInit();
    // The price the socket gave before the fix: 100,000 times too high.
    tick('CDS', '1170', 8_412_340);
    await settle();
    expect(orders.fillLimit).not.toHaveBeenCalled();
    await watcher.onModuleDestroy();
  });

  it('fill at the quote when it crosses, with one fresh LTP call', async () => {
    const quotes = { '1170': 84.2 };
    const { watcher, orders, smartapi } = setup([SELL_USDINR], quotes);
    await watcher.onModuleInit();
    await watcher.pollQuotes();
    await settle();
    expect(smartapi.getMultiQuote).toHaveBeenCalledWith({ CDS: ['1170'] }, 'LTP', false);
    expect(orders.fillLimit).not.toHaveBeenCalled(); // 84.20 < 84.50

    quotes['1170'] = 84.55;
    await watcher.pollQuotes();
    await settle();
    expect(orders.fillLimit).toHaveBeenCalledWith('c-sell', 84.55);
    expect(watcher.stats().pendingCount).toBe(0);
    await watcher.onModuleDestroy();
  });

  it('are checked on a timer, every QUOTE_POLL_MS', async () => {
    const { watcher, orders } = setup([SELL_USDINR], { '1170': 84.6 });
    await watcher.onModuleInit();
    jest.advanceTimersByTime(QUOTE_POLL_MS);
    await settle();
    expect(orders.fillLimit).toHaveBeenCalledWith('c-sell', 84.6);
    await watcher.onModuleDestroy();
  });

  it('ignore a quote in the wrong units', async () => {
    const { watcher, orders } = setup([SELL_USDINR], { '1170': QUOTED_PRICE_MAX });
    await watcher.onModuleInit();
    await watcher.pollQuotes();
    await settle();
    expect(orders.fillLimit).not.toHaveBeenCalled();
    await watcher.onModuleDestroy();
  });

  it("aren't checked while currency is shut (after 17:00), nor quoted", async () => {
    jest.setSystemTime(ist('2026-12-08 17:05'));
    const { watcher, orders, smartapi } = setup([SELL_USDINR], { '1170': 85 });
    await watcher.onModuleInit();
    await watcher.pollQuotes();
    await settle();
    expect(smartapi.getMultiQuote).not.toHaveBeenCalled();
    expect(orders.fillLimit).not.toHaveBeenCalled();
    await watcher.onModuleDestroy();
  });

  it('a queued currency MARKET order fills on the first quote in session', async () => {
    const { watcher, orders } = setup(
      [
        {
          id: 'c-mkt',
          exchange: 'CDS',
          symboltoken: '1170',
          side: OrderSide.BUY,
          type: OrderType.MARKET,
          limitPriceP: 8400n,
        },
      ],
      { '1170': 84.31 },
    );
    await watcher.onModuleInit();
    await watcher.pollQuotes();
    await settle();
    expect(orders.fillLimit).toHaveBeenCalledWith('c-mkt', 84.31);
    await watcher.onModuleDestroy();
  });

  it('ask 50 contracts per call', async () => {
    const rows = Array.from({ length: 60 }, (_, i) => ({
      ...SELL_USDINR,
      id: `c-${i}`,
      symboltoken: String(1000 + i),
    }));
    const { watcher, smartapi } = setup(rows);
    await watcher.onModuleInit();
    await watcher.pollQuotes();
    expect(smartapi.getMultiQuote).toHaveBeenCalledTimes(2);
    const sizes = smartapi.getMultiQuote.mock.calls.map(([b]) => b.CDS.length);
    expect(sizes).toEqual([50, 10]);
    await watcher.onModuleDestroy();
  });

  it("a broker refusal doesn't throw; the next round tries again", async () => {
    const { watcher, smartapi, orders } = setup([SELL_USDINR], { '1170': 84.6 });
    await watcher.onModuleInit();
    smartapi.getMultiQuote.mockRejectedValueOnce(new Error('Market data is busy'));
    await expect(watcher.pollQuotes()).resolves.toBeUndefined();
    await watcher.pollQuotes();
    await settle();
    expect(orders.fillLimit).toHaveBeenCalledWith('c-sell', 84.6);
    await watcher.onModuleDestroy();
  });
});
