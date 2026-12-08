// Local spec (not pushed): the app's market lists priced from the live feed
// first, the demand registry behind it, and the price feed streaming the
// most-asked instruments after held and watched ones.
import {
  ASKED_FOR_MS,
  LivePricesService,
} from '../smartapi/live-prices.service';
import { PriceFeedService } from '../ticks/price-feed.service';
import { MarketService } from './market.service';

const T0 = 1_765_000_000_000;

describe('LivePricesService: what the market lists ask for', () => {
  it('counts asks, most-asked first, and forgets one idle for ASKED_FOR_MS', () => {
    const live = new LivePricesService();
    live.noteAsked('NSE', 'A', T0);
    live.noteAsked('NSE', 'B', T0);
    live.noteAsked('NSE', 'B', T0);
    live.noteAsked('NFO', 'C', T0 + 1);
    expect(live.mostAsked(T0 + 1)).toEqual([
      { exchange: 'NSE', token: 'B' },
      { exchange: 'NSE', token: 'A' },
      { exchange: 'NFO', token: 'C' },
    ]);
    // A and B last asked ASKED_FOR_MS + 1 ago; C exactly ASKED_FOR_MS ago.
    expect(live.mostAsked(T0 + ASKED_FOR_MS + 1)).toEqual([
      { exchange: 'NFO', token: 'C' },
    ]);
    expect(live.stats(T0 + ASKED_FOR_MS + 1).asked).toBe(1);
  });

  it('starts the count again after an idle spell', () => {
    const live = new LivePricesService();
    for (let i = 0; i < 5; i++) live.noteAsked('NSE', 'A', T0);
    const later = T0 + ASKED_FOR_MS + 1;
    live.noteAsked('NSE', 'A', later);
    live.noteAsked('NSE', 'B', later);
    live.noteAsked('NSE', 'B', later);
    expect(live.mostAsked(later).map((a) => a.token)).toEqual(['B', 'A']);
  });

  it('never notes currency, and keeps the 2,000 most recently asked', () => {
    const live = new LivePricesService();
    live.noteAsked('CDS', '1', T0);
    expect(live.mostAsked(T0)).toEqual([]);
    for (let i = 0; i < 2_000; i++) live.noteAsked('NSE', `T${i}`, T0);
    live.noteAsked('NSE', 'T0', T0); // asked again: now the most recent
    live.noteAsked('NSE', 'NEW', T0); // over the cap: T1 goes
    const tokens = live.mostAsked(T0).map((a) => a.token);
    expect(tokens).toHaveLength(2_000);
    expect(tokens).toContain('T0');
    expect(tokens).toContain('NEW');
    expect(tokens).not.toContain('T1');
    expect(tokens[0]).toBe('T0'); // asked twice
  });
});

/** An instrument as the scrip master hands it out. */
function inst(exchange: string, token: string, name: string) {
  return {
    token,
    symbol: `${name}-X`,
    name,
    exchange,
    instrumentType: '',
    lotSize: 1,
    rawLotSize: 1,
    tickSize: 0.05,
    expiry: '26DEC2026',
    strike: null,
    isEquity: exchange === 'NSE',
  };
}

const ohlc = (ltp: number, close: number) => ({
  ltp,
  open: close + 1,
  high: ltp + 5,
  low: close - 5,
  close,
});

/** A REST multi-quote row. */
function restRow(exchange: string, token: string, extra = {}) {
  return {
    exchange,
    tradingSymbol: token,
    symbolToken: token,
    ...ohlc(500, 490),
    ...extra,
  };
}

describe('MarketService: market lists from the live feed first', () => {
  const INSTRUMENTS: Record<string, ReturnType<typeof inst>> = {
    'NSE:NIFTY': inst('NSE', '26000', 'NIFTY'),
    'NSE:RELIANCE': inst('NSE', '2885', 'RELIANCE'),
    'NSE:TCS': inst('NSE', '11536', 'TCS'),
    // Two names for one index.
    'BSE:BSE100': inst('BSE', '99919012', 'BSE100'),
    'BSE:S&P BSE 100': inst('BSE', '99919012', 'BSE100'),
    'CDS:USDINR': inst('CDS', '1', 'USDINR'),
  };

  function setup(opts: { store?: boolean; quoteFails?: boolean } = {}) {
    const live = new LivePricesService();
    live.feedOpened();
    const scrip = {
      isReady: () => true,
      getInstrument: jest.fn(
        (s: string, ex: string) => INSTRUMENTS[`${ex}:${s}`] ?? null,
      ),
      getNearestFuture: jest.fn((name: string) =>
        name === 'GOLD'
          ? inst('MCX', 'G1', 'GOLD')
          : name === 'SILVER'
            ? inst('MCX', 'S1', 'SILVER')
            : null,
      ),
      getOptionChain: jest.fn(() => [
        {
          strike: 25000,
          call: inst('NFO', 'C25000', 'NIFTY'),
          put: inst('NFO', 'P25000', 'NIFTY'),
        },
      ]),
      getExpiries: jest.fn(() => ['26DEC2026']),
      hasLiveOptions: () => true,
      hasLiveFutures: () => true,
    };
    const smartapi = {
      // Like the real one: nothing asked, no call (and no failure).
      getMultiQuote: jest.fn(
        async (groups: Record<string, string[]>, mode: string) => {
          const asked = Object.entries(groups).filter(([, t]) => t.length);
          if (asked.length === 0) return [];
          if (opts.quoteFails) throw new Error('SmartAPI 500');
          return asked.flatMap(([ex, tokens]) =>
            tokens.map((t) =>
              restRow(
                ex,
                t,
                mode === 'FULL'
                  ? { netChange: -5, percentChange: -1.25, opnInterest: 7 }
                  : {},
              ),
            ),
          );
        },
      ),
      getLtp: jest.fn(async () => ({ ltp: 24_990, open: 1, high: 1, low: 1, close: 1 })),
    };
    const restCalls = () =>
      smartapi.getMultiQuote.mock.calls.filter(([g]) =>
        Object.values(g).some((t) => t.length > 0),
      );
    const market =
      opts.store === false
        ? new MarketService(smartapi as never, scrip as never, {} as never)
        : new MarketService(
            smartapi as never,
            scrip as never,
            {} as never,
            live,
          );
    return { live, scrip, smartapi, market, restCalls };
  }

  it("getQuotes: the feed's prices, one REST quote for the rest", async () => {
    const { live, market, smartapi, restCalls } = setup();
    live.update('NSE', '26000', ohlc(25_010, 24_900));
    live.update('NSE', '2885', { ltp: 1_400 }); // no day range: REST
    const res = await market.getQuotes(['NIFTY', 'RELIANCE', 'TCS'], 'NSE');
    expect(restCalls()).toHaveLength(1);
    expect(smartapi.getMultiQuote).toHaveBeenCalledWith(
      { NSE: ['2885', '11536'] },
      'OHLC',
    );
    expect(res.quotes.map((q) => [q.symbol, q.ltp, q.close])).toEqual([
      ['NIFTY', 25_010, 24_900],
      ['RELIANCE', 500, 490],
      ['TCS', 500, 490],
    ]);
    expect(res.quotes[0]).toEqual({
      symbol: 'NIFTY',
      tradingsymbol: 'NIFTY-X',
      exchange: 'NSE',
      symboltoken: '26000',
      lotSize: 1,
      tickSize: 0.05,
      ...ohlc(25_010, 24_900),
    });
    // Every one asked for, served or not, so they stream next time.
    expect(live.mostAsked().map((a) => a.token).sort()).toEqual([
      '11536',
      '26000',
      '2885',
    ]);
  });

  it('getQuotes: all on the feed, no REST call; two names for one index noted once', async () => {
    const { live, market, restCalls } = setup();
    live.update('BSE', '99919012', ohlc(26_000, 25_900));
    const res = await market.getQuotes(['BSE100', 'S&P BSE 100'], 'BSE');
    expect(restCalls()).toHaveLength(0);
    expect(res.quotes).toHaveLength(2);
    expect(res.quotes.every((q) => q.ltp === 26_000)).toBe(true);
    live.noteAsked('NSE', 'other');
    live.noteAsked('NSE', 'other');
    // 'other' asked twice beats the index, asked once for both its names.
    expect(live.mostAsked()[0].token).toBe('other');
  });

  it('getQuotes: a stalled feed, or no store, prices over REST as before', async () => {
    const stalled = setup();
    stalled.live.update('NSE', '26000', ohlc(25_010, 24_900));
    stalled.live.feedClosed();
    await stalled.market.getQuotes(['NIFTY', 'TCS'], 'NSE');
    expect(stalled.smartapi.getMultiQuote).toHaveBeenCalledWith(
      { NSE: ['26000', '11536'] },
      'OHLC',
    );
    const older = setup({ store: false });
    const res = await older.market.getQuotes(['NIFTY'], 'NSE');
    expect(older.restCalls()).toHaveLength(1);
    expect(res.quotes[0].ltp).toBe(500);
  });

  it('getQuotes: currency always from REST, and not counted as asked', async () => {
    const { live, market, smartapi } = setup();
    live.update('CDS', '1', ohlc(84.1, 84));
    const res = await market.getQuotes(['USDINR'], 'CDS');
    expect(smartapi.getMultiQuote).toHaveBeenCalledWith({ CDS: ['1'] }, 'OHLC');
    expect(res.quotes[0].ltp).toBe(500);
    expect(live.mostAsked()).toEqual([]);
  });

  it("commodities: feed rows work out the change from the close; REST rows keep the broker's", async () => {
    const { live, market, smartapi, restCalls } = setup();
    live.update('MCX', 'G1', ohlc(130_000, 128_000));
    const { results } = await market.getCommodities();
    expect(restCalls()).toHaveLength(1);
    expect(smartapi.getMultiQuote).toHaveBeenCalledWith({ MCX: ['S1'] }, 'FULL');
    const gold = results.find((r) => r.name === 'GOLD')!;
    const silver = results.find((r) => r.name === 'SILVER')!;
    expect(gold).toMatchObject({
      ltp: 130_000,
      open: 128_001,
      high: 130_005,
      low: 127_995,
      close: 128_000,
      change: 2_000,
      changePct: 1.5625,
    });
    expect(silver).toMatchObject({ ltp: 500, change: -5, changePct: -1.25 });
    expect(live.mostAsked().map((a) => a.token).sort()).toEqual(['G1', 'S1']);
  });

  it("option chain: the spot from the feed, else the broker's LTP; legs stay on REST for OI", async () => {
    const onFeed = setup();
    onFeed.live.update('NSE', '26000', ohlc(25_010, 24_900));
    const chain = await onFeed.market.getOptionChain('NIFTY', '26DEC2026');
    expect(chain.spot).toBe(25_010);
    expect(onFeed.smartapi.getLtp).not.toHaveBeenCalled();
    expect(onFeed.smartapi.getMultiQuote).toHaveBeenCalledWith(
      { NFO: ['C25000', 'P25000'] },
      'FULL',
    );
    expect(chain.strikes[0].call?.opnInterest).toBe(7);

    const offFeed = setup();
    const chain2 = await offFeed.market.getOptionChain('NIFTY', '26DEC2026');
    expect(chain2.spot).toBe(24_990);
    expect(offFeed.smartapi.getLtp).toHaveBeenCalledTimes(1);
  });

  it('website chain: legs from the feed, REST only for the rest, none when all are live', async () => {
    const now = Date.UTC(2026, 11, 7, 6, 0); // 7 Dec 2026, 11:30 IST
    const all = setup({ quoteFails: true });
    all.live.update('NFO', 'C25000', ohlc(120, 110));
    all.live.update('NFO', 'P25000', ohlc(80, 95));
    const chain = await all.market.getOptionChainNear('NIFTY', 25_010, 2, now);
    // Nothing missing: the failing REST quote is never needed.
    expect(all.restCalls()).toHaveLength(0);
    expect(chain?.strikes).toEqual([
      {
        strike: 25000,
        call: { ltp: 120, close: 110 },
        put: { ltp: 80, close: 95 },
      },
    ]);

    const some = setup();
    some.live.update('NFO', 'C25000', ohlc(120, 110));
    const chain2 = await some.market.getOptionChainNear('NIFTY', 25_010, 2, now);
    expect(some.smartapi.getMultiQuote).toHaveBeenCalledWith(
      { NFO: ['P25000'] },
      'OHLC',
    );
    expect(chain2?.strikes[0].put).toEqual({ ltp: 500, close: 490 });

    const failing = setup({ quoteFails: true });
    failing.live.update('NFO', 'C25000', ohlc(120, 110));
    await expect(
      failing.market.getOptionChainNear('NIFTY', 25_010, 2, now),
    ).rejects.toThrow('SmartAPI 500');
  });
});

describe('PriceFeedService: the most asked after held and watched', () => {
  function picker(live?: LivePricesService) {
    const ws = {
      isEnabled: () => true,
      screenCount: () => 0,
      setPriceFeed: jest.fn(),
    };
    const prisma = {
      position: {
        groupBy: jest.fn(async () => [
          { exchange: 'NSE', symboltoken: 'A', _count: { _all: 3 } },
        ]),
      },
      watchlistItem: {
        groupBy: jest.fn(async () => [
          { exchange: 'NSE', symboltoken: 'A', _count: { _all: 99 } },
          { exchange: 'BSE', symboltoken: 'C', _count: { _all: 5 } },
          { exchange: 'CDS', symboltoken: 'U', _count: { _all: 50 } },
        ]),
      },
    };
    const svc = new PriceFeedService(
      prisma as never,
      ws as never,
      { get: () => ({ priceFeedMax: 500 }) } as never,
      live,
    );
    return { svc, ws };
  }

  const tokens = (ws: { setPriceFeed: jest.Mock }) =>
    (ws.setPriceFeed.mock.calls[0][0] as { token: string }[]).map(
      (p) => p.token,
    );

  it('fills the room left with the most asked, once each, never currency', async () => {
    const live = new LivePricesService();
    for (let i = 0; i < 3; i++) live.noteAsked('NSE', 'D');
    live.noteAsked('NSE', 'A');
    live.noteAsked('NSE', 'A');
    live.noteAsked('MCX', 'E');
    live.noteAsked('CDS', 'X');
    const { svc, ws } = picker(live);
    await svc.refresh();
    expect(tokens(ws)).toEqual(['A', 'C', 'D', 'E']);
  });

  it('held and watched keep their places when the room runs out', async () => {
    const live = new LivePricesService();
    for (let i = 0; i < 50; i++) live.noteAsked('NSE', 'D');
    live.noteAsked('MCX', 'E');
    const { svc, ws } = picker(live);
    const pick = (svc as unknown as { pick(b: number): Promise<unknown[]> })
      .pick;
    const three = (await pick.call(svc, 3)) as { token: string }[];
    expect(three.map((p) => p.token)).toEqual(['A', 'C', 'D']);
    const two = (await pick.call(svc, 2)) as { token: string }[];
    expect(two.map((p) => p.token)).toEqual(['A', 'C']);
    expect(ws.setPriceFeed).not.toHaveBeenCalled();
  });

  it('without the store (older wiring): held and watched only', async () => {
    const { svc, ws } = picker();
    await svc.refresh();
    expect(tokens(ws)).toEqual(['A', 'C']);
  });
});
