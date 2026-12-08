/* eslint-disable @typescript-eslint/require-await, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-return */
import { Logger } from '@nestjs/common';

jest.mock('../notifications/notifications.service', () => ({
  NotificationsService: class {},
}));
jest.mock('../achievements/achievements.service', () => ({
  AchievementsService: class {},
}));

import { MarketCalendar } from '../common/market-calendar';
import { curatedHolidays } from '../market/exchange-calendar';
import { AutoSquareService } from './auto-square.service';
import { ExpirySettlementService } from './expiry-settlement.service';
import { FillRun } from './fills-plan';
import { FillsProcessor, FillsScheduler } from './fills.processor';

/// 8 Dec 2026 (a Tuesday, NIFTY's weekly expiry): the API's first start with
/// the fills queue came after midnight, so it made up Monday's 15:50
/// settlement and 15:20 square-off before Tuesday's open. A made-up run must
/// act as of its own time: Monday's settlement closes what expired by Monday,
/// never Tuesday's contracts, and Monday's square-off leaves alone the
/// intraday orders queued afterwards for Tuesday.

const ist = (s: string) =>
  new Date(`${s.replace(' ', 'T')}:00+05:30`).getTime();

function calendar(): MarketCalendar {
  const set = curatedHolidays();
  return new MarketCalendar({
    holidays: set.holidays,
    entries: set.specials,
    holidaySource: 'curated',
    fetchedAt: null,
  });
}

const CONTRACTS: Record<string, { token: string; expiry: string }> = {
  NIFTY07DEC2626000CE: { token: '101', expiry: '07DEC2026' },
  NIFTY08DEC2626000CE: { token: '102', expiry: '08DEC2026' },
  NIFTY15DEC2626000PE: { token: '103', expiry: '15DEC2026' },
  NIFTY29DEC26FUT: { token: '104', expiry: '29DEC2026' },
};

function position(tradingsymbol: string, quantity = 65) {
  return {
    id: `p-${tradingsymbol}`,
    userId: 'u1',
    tradingsymbol,
    symboltoken: CONTRACTS[tradingsymbol].token,
    exchange: 'NFO',
    quantity,
    reservedQty: 0,
    product: 'DELIVERY',
    avgPriceP: 10_000n,
  };
}

function settlement() {
  const scripMaster = {
    isReady: () => true,
    getInstrument: (symbol: string, exchange: string) => {
      const c = CONTRACTS[symbol];
      return c && exchange === 'NFO'
        ? { ...c, symbol, exchange, name: 'NIFTY' }
        : null;
    },
    getByToken: () => null,
  };
  const positions = Object.keys(CONTRACTS).map((s) => position(s));
  const prisma = {
    order: { findMany: async () => [] },
    position: { findMany: async () => positions },
  };
  const orders = {
    place: jest.fn(async (input: { symbol: string }) => ({ ...input })),
    settleAtPrice: jest.fn(async () => undefined),
    cancel: jest.fn(async () => undefined),
  };
  const svc = new ExpirySettlementService(
    prisma as any,
    scripMaster as any,
    orders as any,
    { untrack: jest.fn() } as any,
  );
  return { svc, orders };
}

class FakeQueue {
  jobs = new Map<string, { data: FillRun; opts: any }>();
  async add(_name: string, data: FillRun, opts: any) {
    if (!this.jobs.has(opts.jobId)) this.jobs.set(opts.jobId, { data, opts });
    return { id: opts.jobId };
  }
  async getJobState(id: string) {
    return this.jobs.has(id) ? 'waiting' : 'unknown';
  }
}

describe('a run made up after midnight (8 Dec 2026)', () => {
  const cal = calendar();
  const holidays = { calendar: () => cal } as any;

  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  it('settles only what had expired by the run’s own day', async () => {
    const now = ist('2026-12-08 01:00');
    jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask'] });
    jest.setSystemTime(now);
    const queue = new FakeQueue();
    await new FillsScheduler(queue as any, holidays).plan(now);
    const madeUp = queue.jobs.get('expiry-settle.equity.2026-12-07.1550');
    expect(madeUp).toBeDefined();
    expect(madeUp!.opts.delay).toBe(0);

    const { svc, orders } = settlement();
    const processor = new FillsProcessor(
      { run: jest.fn() } as any,
      svc,
      holidays,
    );
    await processor.process({ data: madeUp!.data, opts: {} } as any);
    const settled = orders.place.mock.calls.map((c) => c[0].symbol);
    // Monday's contract, yes; Tuesday's (expiring later today) and later, no.
    expect(settled).toEqual(['NIFTY07DEC2626000CE']);
  });

  it('settles the day’s own expiries at the normal time', async () => {
    const at = ist('2026-12-08 15:50');
    jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask'] });
    jest.setSystemTime(at);
    const { svc, orders } = settlement();
    const processor = new FillsProcessor(
      { run: jest.fn() } as any,
      svc,
      holidays,
    );
    const run: FillRun = { kind: 'expiry-settle', segment: 'equity', at };
    await processor.process({ data: run, opts: {} } as any);
    expect(orders.place.mock.calls.map((c) => c[0].symbol).sort()).toEqual([
      'NIFTY07DEC2626000CE',
      'NIFTY08DEC2626000CE',
    ]);
  });

  it('a made-up square-off leaves intraday orders queued after it alone', async () => {
    const run: FillRun = {
      kind: 'auto-square',
      segment: 'equity',
      at: ist('2026-12-07 15:20'),
    };
    const pending = [
      // Placed Monday morning for Monday: cancelled with Monday's square-off.
      {
        id: 'o-mon',
        userId: 'u1',
        createdAt: new Date(ist('2026-12-07 10:00')),
      },
      // Placed Monday evening for Tuesday's open: not Monday's to cancel.
      {
        id: 'o-amo',
        userId: 'u1',
        createdAt: new Date(ist('2026-12-07 20:30')),
      },
    ];
    const prisma = {
      order: {
        findMany: jest.fn(async (args: any) =>
          pending.filter(
            (o) =>
              !args.where.createdAt ||
              o.createdAt.getTime() <= args.where.createdAt.lte.getTime(),
          ),
        ),
      },
      position: { findMany: async () => [] },
    };
    const orders = { cancel: jest.fn(async () => undefined) };
    const square = new AutoSquareService(
      prisma as any,
      orders as any,
      { untrack: jest.fn() } as any,
    );
    jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask'] });
    jest.setSystemTime(ist('2026-12-08 01:00'));
    const processor = new FillsProcessor(
      square,
      { run: jest.fn() } as any,
      holidays,
    );
    await processor.process({ data: run, opts: {} } as any);
    expect(orders.cancel.mock.calls.map((c) => c[1])).toEqual(['o-mon']);
  });
});
