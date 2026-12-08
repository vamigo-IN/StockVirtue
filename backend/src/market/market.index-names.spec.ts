/**
 * The app's index screens through MarketService, the tick socket and the
 * portal's "add index" check (local spec, never staged).
 *
 *   cd backend && npx jest src/market/market.index-names.spec.ts
 *
 * The app's home strip and Indices screen ask /market/quotes for their names
 * (one call per exchange) and key the answers by `${exchange}:${symbol}`; a
 * row tap asks /market/quote, /market/snapshot and /market/candles and
 * subscribes the tick socket with the same name. The fake broker answers
 * every token; every price is local test data on a faked clock.
 */
import 'reflect-metadata';
import { Logger, NotFoundException } from '@nestjs/common';
import { InstrumentsService } from '../market-display/instruments.service';
import { CandleRequest, CandleRow } from '../smartapi/smartapi.types';
import { TicksGateway } from '../ticks/ticks.gateway';
import { APP_INDICES, INDEX_NOT_AVAILABLE } from './index-aliases';
import { MISSING, appIndexScripMaster } from './index-aliases.testspec';
import { MarketService } from './market.service';

Logger.overrideLogger(false);

/** Friday 6 Nov 2026, 15:00 IST. */
const NOW = Date.parse('2026-11-06T09:30:00Z');

function service() {
  const scrip = appIndexScripMaster();
  const smartapi = {
    getMultiQuote: jest.fn(
      async (groups: Record<string, string[]>, _mode?: string) =>
        Object.entries(groups).flatMap(([exchange, tokens]) =>
          tokens.map((token) => ({
            exchange,
            symbolToken: token,
            tradingSymbol: token,
            ltp: 1000 + Number(token) % 97,
            open: 990,
            high: 1010,
            low: 985,
            close: 995,
          })),
        ),
    ),
    getCandles: jest.fn(
      async (_req: CandleRequest): Promise<CandleRow[]> => [
        ['2026-11-05T00:00:00+05:30', 990, 1010, 985, 1000, 0],
      ],
    ),
  };
  const directory = { nameFor: () => null, matchByName: () => [] };
  const market = new MarketService(
    smartapi as never,
    scrip,
    directory as never,
  );
  return { market, smartapi, scrip };
}

const appNames = (exchange: 'NSE' | 'BSE') =>
  APP_INDICES.filter((i) => i.exchange === exchange).map((i) => i.symbol);

/** What the app's _fetchIndexQuotes shows: its names that came back. */
async function appShows(market: MarketService, exchange: 'NSE' | 'BSE') {
  const names = appNames(exchange);
  const res = await market.getQuotes(names, exchange);
  const byKey = new Set(
    res.quotes.map((q) => `${q.exchange}:${q.symbol.toUpperCase()}`),
  );
  return {
    res,
    shown: names.filter((n) => byKey.has(`${exchange}:${n.toUpperCase()}`)),
  };
}

beforeEach(() => {
  jest.useFakeTimers({ now: NOW });
});

afterEach(() => {
  jest.useRealTimers();
});

describe('the app Indices screen (GET /market/quotes)', () => {
  it('shows all 28 NSE names it can, in one broker call', async () => {
    const { market, smartapi } = service();
    const { res, shown } = await appShows(market, 'NSE');
    expect(appNames('NSE')).toHaveLength(31);
    expect(shown).toHaveLength(28);
    expect(smartapi.getMultiQuote).toHaveBeenCalledTimes(1);
    expect(smartapi.getMultiQuote.mock.calls[0][0].NSE).toHaveLength(28);
    expect(res.quotes.find((q) => q.symbol === 'NIFTYIT')).toMatchObject({
      symbol: 'NIFTYIT',
      tradingsymbol: 'Nifty IT',
      symboltoken: '99926008',
      exchange: 'NSE',
    });
    // The F&O indices keep their code rows, as before.
    expect(res.quotes.find((q) => q.symbol === 'NIFTY')?.symboltoken).toBe(
      '26000',
    );
  });

  it('names the three Angel lacks, with the reason', async () => {
    const { market } = service();
    const { res } = await appShows(market, 'NSE');
    expect(res.unavailable).toEqual(
      MISSING.map((m) => ({
        symbol: m,
        exchange: 'NSE',
        name: APP_INDICES.find((i) => i.symbol === m)!.label,
        reason: INDEX_NOT_AVAILABLE,
      })),
    );
  });

  it('shows all 7 BSE names, Sensex 50 and the S&P BSE ones included', async () => {
    const { market } = service();
    const { res, shown } = await appShows(market, 'BSE');
    expect(shown).toEqual(appNames('BSE'));
    expect(res.unavailable).toBeUndefined();
    expect(
      res.quotes.map((q) => `${q.symbol}:${q.symboltoken}`).sort(),
    ).toEqual(
      [
        'BANKEX:12',
        'BSE100:99919002',
        'BSE500:99919004',
        'BSEMIDCAP:99919016',
        'BSESMLCAP:99919017',
        'SENSEX50:99919082',
        'SENSEX:99919000',
      ].sort(),
    );
  });

  it('answers the home strip (first six) and stocks as before', async () => {
    const { market } = service();
    const strip = APP_INDICES.slice(0, 6).filter((i) => i.exchange === 'NSE');
    const res = await market.getQuotes(
      strip.map((i) => i.symbol),
      'NSE',
    );
    expect(res.quotes.map((q) => `${q.symbol}:${q.symboltoken}`)).toEqual([
      'NIFTY:26000',
      'BANKNIFTY:26009',
      'FINNIFTY:26037',
      'NIFTYNXT50:26013',
      'MIDCPNIFTY:26074',
    ]);
    const stocks = await market.getQuotes(['RELIANCE', 'NIFTYBEES'], 'NSE');
    expect(stocks.quotes.map((q) => `${q.symbol}:${q.symboltoken}`)).toEqual([
      'RELIANCE:2885',
      'NIFTYBEES:10576',
    ]);
    expect(stocks).not.toHaveProperty('unavailable');
  });

  it('asks the broker once per index when two names are one index', async () => {
    const { market, smartapi } = service();
    const res = await market.getQuotes(['BSE100', 'S&P BSE 100'], 'BSE');
    expect(smartapi.getMultiQuote.mock.calls[0][0]).toEqual({
      BSE: ['99919002'],
    });
    expect(res.quotes.map((q) => q.symbol)).toEqual(['BSE100', 'S&P BSE 100']);
  });
});

describe('an index screen (quote, snapshot, candles)', () => {
  it('quotes and snapshots an aliased index under the app name', async () => {
    const { market, smartapi } = service();
    const quote = await market.getQuote('SENSEX50', 'BSE');
    expect(quote).toMatchObject({
      symbol: 'SENSEX50',
      tradingsymbol: 'SNSX50',
      symboltoken: '99919082',
      exchange: 'BSE',
      ltp: expect.any(Number),
      // Its BFO options are named SENSEX50, like the app.
      fnoUnderlying: 'SENSEX50',
      hasOptions: true,
    });
    const snap = await market.getSnapshot('NIFTYIT', 'NSE');
    expect(snap).toMatchObject({
      symbol: 'NIFTYIT',
      symboltoken: '99926008',
      companyName: 'Nifty IT',
      hasOptions: false,
    });
    expect(smartapi.getMultiQuote).toHaveBeenCalledWith(
      { NSE: ['99926008'] },
      'FULL',
    );
  });

  it('charts an aliased index from its index row, daily', async () => {
    const { market, smartapi } = service();
    // The app's 1M chip: ONE_HOUR over 720 h.
    const res = await market.getCandles('NIFTYIT', 'NSE', 'ONE_HOUR', 720);
    expect(smartapi.getCandles).toHaveBeenCalledTimes(1);
    expect(smartapi.getCandles.mock.calls[0][0]).toMatchObject({
      exchange: 'NSE',
      symboltoken: '99926008',
      interval: 'ONE_DAY',
    });
    expect(res).toMatchObject({
      symbol: 'NIFTYIT',
      symboltoken: '99926008',
      interval: 'ONE_DAY',
    });
    expect(res.candles).toHaveLength(1);
    const bse = await market.getCandles('BSEMIDCAP', 'BSE', 'ONE_DAY', 4320);
    expect(smartapi.getCandles.mock.calls[1][0]).toMatchObject({
      exchange: 'BSE',
      symboltoken: '99919016',
    });
    expect(bse.symbol).toBe('BSEMIDCAP');
  });

  it('answers an index Angel lacks with an empty chart and the reason', async () => {
    const { market, smartapi } = service();
    const res = await market.getCandles('NIFTYOILGAS', 'NSE', 'ONE_DAY', 720);
    expect(res).toEqual({
      symbol: 'NIFTYOILGAS',
      tradingsymbol: null,
      exchange: 'NSE',
      symboltoken: null,
      interval: 'ONE_DAY',
      candles: [],
      reason: INDEX_NOT_AVAILABLE,
    });
    expect(smartapi.getCandles).not.toHaveBeenCalled();
    // Quote and snapshot: a 404 that says so (not "delisted or renamed").
    await expect(market.getQuote('NIFTYHEALTHCARE', 'NSE')).rejects.toThrow(
      new NotFoundException(
        'Nifty Healthcare: not available from our data provider.',
      ),
    );
    await expect(
      market.getSnapshot('NIFTYCONSUMERDURABLES', 'NSE'),
    ).rejects.toThrow('Nifty Consumer Durables: not available');
    // Any other unknown name keeps its usual answer.
    await expect(market.getCandles('NOSUCHCO', 'NSE')).rejects.toThrow(
      'We couldn\'t find "NOSUCHCO" on NSE.',
    );
  });
});

describe('search (GET /market/search)', () => {
  const list = (market: MarketService, q: string, ex: 'NSE' | 'BSE' = 'NSE') =>
    market
      .search(q, ex, 20)
      .map((r) => `${r.symbol}|${r.symboltoken}|${r.type}|${r.companyName}`);

  it('lists each F&O index once, as the row its quotes and ticks use', () => {
    const { market } = service();
    for (const [q, token, label, ex] of [
      ['NIFTY', '26000', 'Nifty 50', 'NSE'],
      ['BANKNIFTY', '26009', 'Nifty Bank', 'NSE'],
      ['FINNIFTY', '26037', 'Nifty Fin Service', 'NSE'],
      ['MIDCPNIFTY', '26074', 'NIFTY MID SELECT', 'NSE'],
      ['NIFTYNXT50', '26013', 'Nifty Next 50', 'NSE'],
      ['BANKEX', '12', 'BANKEX', 'BSE'],
    ] as const) {
      const rows = list(market, q, ex).filter((r) => r.startsWith(`${q}|`));
      expect({ q, rows }).toEqual({ q, rows: [`${q}|${token}|INDEX|${label}`] });
      expect(list(market, q, ex)[0]).toBe(`${q}|${token}|INDEX|${label}`);
    }
  });

  it("finds an index by the app's name", () => {
    const { market } = service();
    expect(list(market, 'NIFTYIT')[0]).toBe('NIFTY IT|99926008|INDEX|Nifty IT');
    expect(list(market, 'niftypsu')[0]).toBe(
      'NIFTY PSU BANK|99926025|INDEX|Nifty PSU Bank',
    );
    expect(list(market, 'SENSEX50', 'BSE')[0]).toBe(
      'S&P BSE SENSEX 50|99919082|INDEX|SNSX50',
    );
    // Angel's own spelling, and stocks, as before.
    expect(list(market, 'NIFTY IT')[0]).toBe('NIFTY IT|99926008|INDEX|Nifty IT');
    expect(list(market, 'RELIANCE')).toEqual(['RELIANCE|2885|EQUITY|null']);
  });
});

describe('the tick socket (subscribe)', () => {
  function gateway() {
    const upstream = { addRef: jest.fn(async () => undefined) };
    const gw = new TicksGateway(
      upstream as never,
      {} as never,
      {} as never,
      appIndexScripMaster(),
      {} as never,
      {} as never,
      { get: () => ({ accessSecret: 'a' }) } as never,
      {} as never,
    );
    (gw as unknown as { clientSubs: Map<string, Set<string>> }).clientSubs.set(
      'c1',
      new Set(),
    );
    const client = { id: 'c1', join: jest.fn(async () => undefined) };
    return { gw, upstream, client };
  }

  it("streams an aliased index on the token its quote carries", async () => {
    const { gw, upstream, client } = gateway();
    const ack = await gw.handleSubscribe(
      {
        symbols: [
          { symbol: 'NIFTYIT', exchange: 'NSE' },
          { symbol: 'SENSEX50', exchange: 'BSE' },
          { symbol: 'NIFTYHEALTHCARE', exchange: 'NSE' },
          { symbol: 'NOSUCHCO', exchange: 'NSE' },
        ],
      } as never,
      client as never,
    );
    expect(ack).toEqual({
      ok: true,
      accepted: [
        { exchange: 'NSE', token: '99926008', symbol: 'NIFTYIT' },
        { exchange: 'BSE', token: '99919082', symbol: 'SENSEX50' },
      ],
      rejected: [
        { symbol: 'NIFTYHEALTHCARE', reason: INDEX_NOT_AVAILABLE },
        { symbol: 'NOSUCHCO', reason: 'not found' },
      ],
    });
    expect(client.join).toHaveBeenCalledWith('NSE:99926008');
    expect(upstream.addRef).toHaveBeenCalledWith('BSE', '99919082');
  });
});

describe('the portal: add an index (staff/market/instruments)', () => {
  function check(symbol: string, exchange: 'NSE' | 'BSE') {
    const svc = Object.create(InstrumentsService.prototype) as {
      scripMaster: unknown;
      assertListed: (k: string, e: string, s: string) => void;
    };
    svc.scripMaster = appIndexScripMaster();
    try {
      svc.assertListed('INDEX', exchange, symbol);
      return 'accepted';
    } catch (err) {
      return (err as Error).message;
    }
  }

  it('accepts the F&O indices it used to refuse', () => {
    for (const [s, ex] of [
      ['NIFTY', 'NSE'],
      ['BANKNIFTY', 'NSE'],
      ['FINNIFTY', 'NSE'],
      ['NIFTYNXT50', 'NSE'],
      ['MIDCPNIFTY', 'NSE'],
      ['BANKEX', 'BSE'],
      ['NIFTY IT', 'NSE'],
      ['SENSEX', 'BSE'],
      ['NIFTYIT', 'NSE'],
    ] as const) {
      expect(`${ex}:${s} ${check(s, ex)}`).toBe(`${ex}:${s} accepted`);
    }
  });

  it('still refuses shares and names it does not list', () => {
    expect(check('RELIANCE', 'NSE')).toBe('NSE:RELIANCE isn’t a listed index.');
    expect(check('NIFTYBEES', 'NSE')).toBe('NSE:NIFTYBEES isn’t a listed index.');
    expect(check('METAL', 'BSE')).toBe('BSE:METAL isn’t a listed index.');
    expect(check('NIFTYOILGAS', 'NSE')).toBe(
      'NSE:NIFTYOILGAS isn’t a listed index.',
    );
  });
});
