// Local spec (not pushed): the live price store, the feed's two modes, the
// held/watched picker, and the three callers that now ask the store first.
import { WebSocket } from 'ws';
import {
  FEED_STALL_MS,
  LivePricesService,
} from '../smartapi/live-prices.service';
import { SmartApiWsService } from './smartapi-ws.service';
import { PriceFeedService } from './price-feed.service';
import { PortfolioService } from '../portfolio/portfolio.service';
import { WatchlistsService } from '../watchlists/watchlists.service';

jest.mock('../notifications/notifications.service', () => ({
  NotificationsService: class {},
}));
jest.mock('../achievements/achievements.service', () => ({
  AchievementsService: class {},
}));
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { OrdersService } = require('../orders/orders.service');

const T0 = 1_765_000_000_000;

/** A SmartAPI WS V2 binary packet, as the parser reads it. Rupees in. */
function packet(opts: {
  mode: 1 | 2 | 3;
  exchangeType: number;
  token: string;
  ltp: number;
  ohlc?: [number, number, number, number];
}): Buffer {
  const len = opts.mode === 3 ? 379 : opts.mode === 2 ? 123 : 51;
  const b = Buffer.alloc(len);
  b.writeUInt8(opts.mode, 0);
  b.writeUInt8(opts.exchangeType, 1);
  b.write(opts.token, 2, 'ascii');
  b.writeBigInt64LE(1n, 27);
  b.writeBigInt64LE(BigInt(T0), 35);
  b.writeBigInt64LE(BigInt(Math.round(opts.ltp * 100)), 43);
  if (opts.mode >= 2 && opts.ohlc) {
    const [o, h, l, c] = opts.ohlc.map((r) => BigInt(Math.round(r * 100)));
    b.writeBigInt64LE(o, 91);
    b.writeBigInt64LE(h, 99);
    b.writeBigInt64LE(l, 107);
    b.writeBigInt64LE(c, 115);
  }
  return b;
}

describe('LivePricesService', () => {
  it('hands out a price only while the feed is connected and current', () => {
    const live = new LivePricesService();
    live.update('NSE', '2885', { ltp: 100 }, T0);
    expect(live.price('NSE', '2885', T0)).toBeNull(); // never opened
    live.feedOpened();
    expect(live.price('NSE', '2885', T0)).toBeNull(); // from before this connection
    live.update('NSE', '2885', { ltp: 101, close: 99 }, T0);
    expect(live.price('NSE', '2885', T0)).toMatchObject({ ltp: 101, close: 99 });
    // Still current between packets, while the feed delivers anything.
    live.update('NSE', '11536', { ltp: 50 }, T0 + 9_000);
    expect(live.price('NSE', '2885', T0 + 9_500)?.ltp).toBe(101);
    // The whole feed silent past the stall limit: back to REST.
    expect(live.price('NSE', '2885', T0 + 9_000 + FEED_STALL_MS + 1)).toBeNull();
  });

  it('drops everything from before a reconnect, and forgets on unsubscribe', () => {
    const live = new LivePricesService();
    live.feedOpened();
    live.update('NFO', '4567', { ltp: 20 }, T0);
    live.update('NSE', '2885', { ltp: 100 }, T0);
    live.feedClosed();
    expect(live.price('NFO', '4567', T0)).toBeNull();
    live.feedOpened();
    expect(live.price('NFO', '4567', T0)).toBeNull();
    live.update('NFO', '4567', { ltp: 21 }, T0 + 1);
    expect(live.price('NFO', '4567', T0 + 1)?.ltp).toBe(21);
    live.forget('NFO', '4567');
    expect(live.price('NFO', '4567', T0 + 1)).toBeNull();
  });

  it("doesn't carry a price over to the next IST day", () => {
    const live = new LivePricesService();
    live.feedOpened();
    // 23:29:59 IST, an MCX packet; then one at 09:00:01 IST next morning.
    const lateIst = Date.UTC(2026, 11, 7, 17, 59, 59);
    const morningIst = Date.UTC(2026, 11, 8, 3, 30, 1);
    live.update('MCX', '777', { ltp: 6000, close: 5950 }, lateIst);
    expect(live.price('MCX', '777', lateIst + 1)?.ltp).toBe(6000);
    live.update('NSE', '1', { ltp: 10 }, morningIst); // the feed is alive again
    expect(live.price('MCX', '777', morningIst)).toBeNull();
    live.update('MCX', '777', { ltp: 6010, close: 6000 }, morningIst + 5);
    expect(live.price('MCX', '777', morningIst + 5)).toMatchObject({ ltp: 6010, close: 6000 });
  });

  it('ignores a zero price but counts it as the feed being alive', () => {
    const live = new LivePricesService();
    live.feedOpened();
    live.update('NSE', '1', { ltp: 10 }, T0);
    live.update('NSE', '2', { ltp: 0 }, T0 + 9_000);
    expect(live.price('NSE', '2', T0 + 9_000)).toBeNull();
    expect(live.price('NSE', '1', T0 + 15_000)?.ltp).toBe(10);
  });
});

describe('SmartApiWsService: screens in SnapQuote, the price feed in Quote', () => {
  function feed() {
    const live = new LivePricesService();
    const bus = { publish: jest.fn(async () => {}) };
    const svc = new SmartApiWsService(
      { get: () => ({ pin: '1234', apiKey: 'k', clientCode: 'c' }) } as never,
      {} as never,
      bus as never,
      live,
    );
    const sent: Array<Record<string, any>> = [];
    const ws = {
      readyState: WebSocket.OPEN,
      send: jest.fn((s: string) => {
        if (s !== 'ping') sent.push(JSON.parse(s));
      }),
      close: jest.fn(),
    };
    const s = svc as any;
    const open = () => {
      s.ws = ws;
      s.onOpen();
    };
    const close = () => {
      s.onClose(1006, 'gone');
      s.ws = null;
    };
    const message = (b: Buffer) => s.onMessage(b, true);
    return { svc, live, bus, sent, ws, open, close, message, s };
  }
  const frames = (sent: Array<Record<string, any>>) =>
    sent.map((f) => ({
      action: f.action,
      mode: f.params.mode,
      tokens: f.params.tokenList.map(
        (t: { exchangeType: number; tokens: string[] }) =>
          `${t.exchangeType}:${t.tokens.join(',')}`,
      ),
    }));

  afterEach(() => jest.useRealTimers());

  it('subscribes screens in mode 3 and the price feed in mode 2', async () => {
    const f = feed();
    f.open();
    await f.svc.addRef('NSE', '2885');
    f.svc.setPriceFeed([
      { exchange: 'NSE', token: '11536' },
      { exchange: 'NFO', token: '4567' },
    ]);
    expect(frames(f.sent)).toEqual([
      { action: 1, mode: 3, tokens: ['1:2885'] },
      { action: 1, mode: 2, tokens: ['1:11536', '2:4567'] },
    ]);
    expect(f.svc.stats()).toMatchObject({
      activeSubscriptions: 3,
      screens: 1,
      priceFeedOnly: 2,
    });
    await f.svc.onModuleDestroy();
  });

  it('switches modes by dropping the old one first', async () => {
    const f = feed();
    f.open();
    f.svc.setPriceFeed([{ exchange: 'NSE', token: '2885' }]);
    f.sent.length = 0;
    await f.svc.addRef('NSE', '2885'); // a screen opens a held stock
    expect(frames(f.sent)).toEqual([
      { action: 0, mode: 2, tokens: ['1:2885'] },
      { action: 1, mode: 3, tokens: ['1:2885'] },
    ]);
    f.sent.length = 0;
    await f.svc.removeRef('NSE', '2885'); // ...and closes it
    expect(frames(f.sent)).toEqual([
      { action: 0, mode: 3, tokens: ['1:2885'] },
      { action: 1, mode: 2, tokens: ['1:2885'] },
    ]);
    f.sent.length = 0;
    await f.svc.addRef('NSE', '2885');
    await f.svc.addRef('NSE', '2885'); // a second screen: no frame
    f.svc.setPriceFeed([]); // no longer held: screens keep it in mode 3
    await f.svc.removeRef('NSE', '2885');
    expect(frames(f.sent)).toEqual([
      { action: 0, mode: 2, tokens: ['1:2885'] },
      { action: 1, mode: 3, tokens: ['1:2885'] },
    ]);
    f.sent.length = 0;
    await f.svc.removeRef('NSE', '2885');
    await f.svc.removeRef('NSE', '2885'); // below zero: ignored
    expect(frames(f.sent)).toEqual([
      { action: 0, mode: 3, tokens: ['1:2885'] },
    ]);
    expect(f.svc.stats().activeSubscriptions).toBe(0);
    await f.svc.onModuleDestroy();
  });

  it('feeds the store from every packet, and the bus only for screens', async () => {
    const f = feed();
    f.open();
    await f.svc.addRef('NSE', '2885');
    f.svc.setPriceFeed([{ exchange: 'NFO', token: '4567' }]);
    f.message(
      packet({ mode: 3, exchangeType: 1, token: '2885', ltp: 1450.5, ohlc: [1440, 1455, 1438, 1442] }),
    );
    f.message(
      packet({ mode: 2, exchangeType: 2, token: '4567', ltp: 210.25, ohlc: [200, 215, 198, 205] }),
    );
    f.message(packet({ mode: 3, exchangeType: 1, token: '9999', ltp: 1 })); // not wanted
    expect(f.bus.publish).toHaveBeenCalledTimes(1);
    expect(f.bus.publish.mock.calls[0][0]).toMatchObject({
      exchange: 'NSE',
      token: '2885',
      ltp: 1450.5,
    });
    expect(f.live.price('NSE', '2885')).toMatchObject({ ltp: 1450.5, close: 1442 });
    expect(f.live.price('NFO', '4567')).toMatchObject({
      ltp: 210.25,
      open: 200,
      high: 215,
      low: 198,
      close: 205,
    });
    expect(f.live.price('NSE', '9999')).toBeNull();
    // Off the feed: forgotten at once.
    f.svc.setPriceFeed([]);
    expect(f.live.price('NFO', '4567')).toBeNull();
    await f.svc.onModuleDestroy();
  });

  it('a reconnect distrusts old prices and replays each instrument in its mode', async () => {
    const f = feed();
    f.open();
    await f.svc.addRef('NSE', '2885');
    f.svc.setPriceFeed([{ exchange: 'NFO', token: '4567' }]);
    f.message(packet({ mode: 2, exchangeType: 2, token: '4567', ltp: 210 }));
    f.close();
    expect(f.live.price('NFO', '4567')).toBeNull();
    // Changes while away are only remembered...
    f.sent.length = 0;
    await f.svc.addRef('MCX', '777');
    f.svc.setPriceFeed([
      { exchange: 'NFO', token: '4567' },
      { exchange: 'BSE', token: '500325' },
    ]);
    expect(f.sent).toEqual([]);
    // ...and subscribed on reconnect, nothing unsubscribed.
    f.open();
    expect(frames(f.sent)).toEqual([
      { action: 1, mode: 2, tokens: ['2:4567', '3:500325'] },
      { action: 1, mode: 3, tokens: ['1:2885', '5:777'] },
    ]);
    expect(f.live.price('NFO', '4567')).toBeNull(); // until a packet on this connection
    f.message(packet({ mode: 2, exchangeType: 2, token: '4567', ltp: 211 }));
    expect(f.live.price('NFO', '4567')?.ltp).toBe(211);
    await f.svc.onModuleDestroy();
  });

  it('splits a long subscribe into frames of 500', async () => {
    const f = feed();
    f.open();
    f.svc.setPriceFeed(
      Array.from({ length: 1_200 }, (_, i) => ({ exchange: 'NFO' as const, token: String(10_000 + i) })),
    );
    const sizes = f.sent.map((fr) =>
      fr.params.tokenList.reduce((n: number, t: { tokens: string[] }) => n + t.tokens.length, 0),
    );
    expect(sizes).toEqual([500, 500, 200]);
    await f.svc.onModuleDestroy();
  });
});

describe('PriceFeedService: held first, then watched, within the room left', () => {
  function picker(opts: { screens: number; max?: number; enabled?: boolean }) {
    const ws = {
      isEnabled: () => opts.enabled ?? true,
      screenCount: () => opts.screens,
      setPriceFeed: jest.fn(),
    };
    const prisma = {
      position: {
        groupBy: jest.fn(async () => [
          { exchange: 'NSE', symboltoken: 'A', _count: { _all: 3 } },
          { exchange: 'NFO', symboltoken: 'B', _count: { _all: 9 } },
          { exchange: 'XYZ', symboltoken: 'Z', _count: { _all: 50 } },
        ]),
      },
      watchlistItem: {
        groupBy: jest.fn(async () => [
          { exchange: 'NSE', symboltoken: 'A', _count: { _all: 99 } },
          { exchange: 'BSE', symboltoken: 'C', _count: { _all: 5 } },
          { exchange: 'NSE', symboltoken: 'D', _count: { _all: 7 } },
        ]),
      },
    };
    const svc = new PriceFeedService(
      prisma as never,
      ws as never,
      { get: () => ({ priceFeedMax: opts.max ?? 500 }) } as never,
    );
    return { svc, ws, prisma };
  }
  const picked = (ws: { setPriceFeed: jest.Mock }) =>
    (ws.setPriceFeed.mock.calls.at(-1)![0] as { exchange: string; token: string }[]).map(
      (i) => `${i.exchange}:${i.token}`,
    );

  it('ranks held by holders, then watched by watchers, once each', async () => {
    const { svc, ws } = picker({ screens: 0 });
    await svc.refresh();
    expect(picked(ws)).toEqual(['NFO:B', 'NSE:A', 'NSE:D', 'BSE:C']);
  });

  it('takes only the room left after screens and headroom, and the cap', async () => {
    const a = picker({ screens: 897 }); // 1000 - 100 - 897 = 3
    await a.svc.refresh();
    expect(picked(a.ws)).toEqual(['NFO:B', 'NSE:A', 'NSE:D']);
    const b = picker({ screens: 0, max: 2 });
    await b.svc.refresh();
    expect(picked(b.ws)).toEqual(['NFO:B', 'NSE:A']);
    const c = picker({ screens: 950 });
    await c.svc.refresh();
    expect(picked(c.ws)).toEqual([]);
    expect(c.prisma.position.groupBy).not.toHaveBeenCalled();
  });

  it('never throws, and stays off without the feed or with max 0', async () => {
    const { svc, prisma, ws } = picker({ screens: 0 });
    prisma.position.groupBy.mockRejectedValueOnce(new Error('db down'));
    await expect(svc.refresh()).resolves.toBeUndefined();
    expect(ws.setPriceFeed).not.toHaveBeenCalled();
    jest.useFakeTimers();
    const off = picker({ screens: 0, max: 0 });
    off.svc.onModuleInit();
    const disabled = picker({ screens: 0, enabled: false });
    disabled.svc.onModuleInit();
    expect(jest.getTimerCount()).toBe(0);
    jest.useRealTimers();
  });
});

describe('callers ask the live feed first', () => {
  const opened = () => {
    const live = new LivePricesService();
    live.feedOpened();
    return live;
  };

  it('portfolio: live prices, one REST batch for the rest', async () => {
    const live = opened();
    live.update('NSE', '2885', { ltp: 1450 });
    const getMultiQuote = jest.fn(async () => [
      { exchange: 'NFO', symbolToken: '4567', ltp: 210 },
    ]);
    const portfolio = new PortfolioService(
      {} as never,
      {} as never,
      { getMultiQuote } as never,
      {} as never,
      {} as never,
      {} as never,
      live,
    );
    const map: Map<string, number> = await (portfolio as any).fetchLtpMap([
      { exchange: 'NSE', symboltoken: '2885' },
      { exchange: 'NFO', symboltoken: '4567' },
      { exchange: 'NSE', symboltoken: '2885' },
    ]);
    expect(getMultiQuote).toHaveBeenCalledTimes(1);
    expect(getMultiQuote).toHaveBeenCalledWith({ NFO: ['4567'] }, 'LTP');
    expect([...map]).toEqual([
      ['NSE:2885', 1450],
      ['NFO:4567', 210],
    ]);
    // All live: no REST call at all.
    live.update('NFO', '4567', { ltp: 211 });
    getMultiQuote.mockClear();
    await (portfolio as any).fetchLtpMap([{ exchange: 'NFO', symboltoken: '4567' }]);
    expect(getMultiQuote).not.toHaveBeenCalled();
  });

  it('portfolio without the store (older wiring) prices over REST as before', async () => {
    const getMultiQuote = jest.fn(async () => [
      { exchange: 'NSE', symbolToken: '2885', ltp: 1449 },
    ]);
    const portfolio = new PortfolioService(
      {} as never,
      {} as never,
      { getMultiQuote } as never,
      {} as never,
      {} as never,
      {} as never,
    );
    const map: Map<string, number> = await (portfolio as any).fetchLtpMap([
      { exchange: 'NSE', symboltoken: '2885' },
    ]);
    expect(map.get('NSE:2885')).toBe(1449);
  });

  it('market orders: the live price when current, else the REST quote', async () => {
    const live = opened();
    const smartapi = {
      getLtp: jest.fn(async () => ({ ltp: 99 })),
      getMultiQuote: jest.fn(async () => [{ ltp: 55 }]),
    };
    const orders = new OrdersService(
      ...Array.from({ length: 2 }, () => ({})),
      smartapi,
      ...Array.from({ length: 5 }, () => ({})),
      live,
    );
    const cash = { exchange: 'NSE', token: '2885', symbol: 'RELIANCE-EQ', instrumentType: '' };
    const opt = { exchange: 'NFO', token: '4567', symbol: 'X', instrumentType: 'OPTIDX' };
    expect(await orders.fetchLtpRupees(cash)).toBe(99);
    expect(await orders.fetchLtpRupees(opt)).toBe(55);
    live.update('NSE', '2885', { ltp: 1450.5 });
    live.update('NFO', '4567', { ltp: 210.25 });
    smartapi.getLtp.mockClear();
    smartapi.getMultiQuote.mockClear();
    expect(await orders.fetchLtpRupees(cash)).toBe(1450.5);
    expect(await orders.fetchLtpRupees(opt)).toBe(210.25);
    expect(smartapi.getLtp).not.toHaveBeenCalled();
    expect(smartapi.getMultiQuote).not.toHaveBeenCalled();
  });

  describe('watchlists', () => {
    const items = [
      { id: 'i1', symbol: 'RELIANCE', tradingsymbol: 'RELIANCE-EQ', symboltoken: '2885', exchange: 'NSE' },
      { id: 'i2', symbol: 'TCS', tradingsymbol: 'TCS-EQ', symboltoken: '11536', exchange: 'NSE' },
    ];
    const prisma = {
      watchlist: { findUnique: async () => ({ userId: 'u1' }) },
      watchlistItem: { findMany: async () => items },
    };
    const rest = { exchange: 'NSE', symbolToken: '11536', ltp: 4000, open: 3990, high: 4010, low: 3980, close: 3995 };

    it('live rows with the day range; REST only for the rest', async () => {
      const live = opened();
      live.update('NSE', '2885', { ltp: 1450, open: 1440, high: 1455, low: 1438, close: 1442 });
      const getMultiQuote = jest.fn(async () => [rest]);
      const svc = new WatchlistsService(prisma as never, {} as never, { getMultiQuote } as never, live);
      const out = await svc.quotes('u1', 'w1');
      expect(getMultiQuote).toHaveBeenCalledWith({ NSE: ['11536'] }, 'OHLC');
      expect(out.items.map((i) => i.quote)).toEqual([
        { ltp: 1450, open: 1440, high: 1455, low: 1438, close: 1442 },
        { ltp: 4000, open: 3990, high: 4010, low: 3980, close: 3995 },
      ]);
    });

    it('a live price without the day range still goes to REST', async () => {
      const live = opened();
      live.update('NSE', '2885', { ltp: 1450 });
      const getMultiQuote = jest.fn(async () => [rest]);
      const svc = new WatchlistsService(prisma as never, {} as never, { getMultiQuote } as never, live);
      await svc.quotes('u1', 'w1');
      expect(getMultiQuote).toHaveBeenCalledWith({ NSE: ['2885', '11536'] }, 'OHLC');
    });

    it('broker busy: shows what the feed has; with nothing, says why', async () => {
      const live = opened();
      live.update('NSE', '2885', { ltp: 1450, open: 1440, high: 1455, low: 1438, close: 1442 });
      const busy = new Error('busy');
      const getMultiQuote = jest.fn(async () => {
        throw busy;
      });
      const svc = new WatchlistsService(prisma as never, {} as never, { getMultiQuote } as never, live);
      const out = await svc.quotes('u1', 'w1');
      expect(out.items.map((i) => i.quote?.ltp ?? null)).toEqual([1450, null]);
      const cold = new WatchlistsService(prisma as never, {} as never, { getMultiQuote } as never, opened());
      await expect(cold.quotes('u1', 'w1')).rejects.toBe(busy);
    });
  });
});
