/**
 * Index charts: which instrument MarketService asks SmartAPI for (local
 * spec, never staged).
 *
 *   cd backend && npx jest src/market/market.candles.spec.ts
 *
 * The website's chart (MarketDataService.chart) and the app's
 * /market/candles both call MarketService.getCandles. The fake broker below
 * answers like SmartAPI's historical API did on 6 Nov 2026: candles for the
 * index rows (99926000 "Nifty 50", 99919000 "SENSEX", ...) and for shares,
 * none for the share-typed index code rows (26000 "NIFTY", 26009, ...).
 * Every number is local test data on a faked clock.
 */
import 'reflect-metadata';
import { MarketService } from './market.service';
import { TWINS, loadedScripMaster } from './scrip-master.testspec';
import { CandleRequest, CandleRow } from '../smartapi/smartapi.types';

/** Friday 6 Nov 2026, 15:00 IST. */
const NOW = Date.parse('2026-11-06T09:30:00Z');
const DAY = 86_400_000;

/** Tokens the fake historical API has candles for. */
const HISTORY = new Set([
  '99926000',
  '99926009',
  '99926013',
  '99926037',
  '99926074',
  '99926008',
  '99919000',
  '99919012',
  '2885',
]);

/** One daily candle per weekday of the request's window. */
function candlesFor(req: CandleRequest): CandleRow[] {
  if (!HISTORY.has(req.symboltoken)) return [];
  const from = Date.parse(`${req.fromdate.replace(' ', 'T')}:00+05:30`);
  const to = Date.parse(`${req.todate.replace(' ', 'T')}:00+05:30`);
  const rows: CandleRow[] = [];
  for (let t = from + DAY; t <= to; t += DAY) {
    const day = new Date(t + 330 * 60_000).getUTCDay();
    if (day === 0 || day === 6) continue;
    const date = new Date(t + 330 * 60_000).toISOString().slice(0, 10);
    rows.push([`${date}T00:00:00+05:30`, 100, 102, 99, 101, 1000]);
  }
  return rows;
}

function service() {
  const smartapi = {
    getCandles: jest.fn((req: CandleRequest) =>
      Promise.resolve(candlesFor(req)),
    ),
  };
  const market = new MarketService(
    smartapi as never,
    loadedScripMaster(),
    { nameFor: () => null } as never,
  );
  return { market, smartapi };
}

beforeEach(() => {
  jest.useFakeTimers({ now: NOW });
});

afterEach(() => {
  jest.useRealTimers();
});

describe('MarketService.getCandles: index charts', () => {
  it('charts Nifty 50 from its index row (the website /news/markets 6M chart)', async () => {
    const { market, smartapi } = service();
    const res = await market.getCandles('NIFTY', 'NSE', 'ONE_DAY', 24 * 190);
    expect(smartapi.getCandles).toHaveBeenCalledTimes(1);
    expect(smartapi.getCandles).toHaveBeenCalledWith({
      exchange: 'NSE',
      symboltoken: '99926000',
      interval: 'ONE_DAY',
      fromdate: '2026-04-30 15:00',
      todate: '2026-11-06 15:00',
    });
    expect(res.interval).toBe('ONE_DAY');
    expect(res.candles.length).toBeGreaterThan(120);
    // The answer still names the instrument the caller asked for.
    expect(res).toMatchObject({
      symbol: 'NIFTY',
      tradingsymbol: 'NIFTY',
      exchange: 'NSE',
      symboltoken: '26000',
    });
  });

  it("charts the app's 1D chip for Nifty 50 as 90 daily candles", async () => {
    const { market, smartapi } = service();
    const res = await market.getCandles('NIFTY', 'NSE', 'FIVE_MINUTE', 24);
    expect(smartapi.getCandles).toHaveBeenCalledWith({
      exchange: 'NSE',
      symboltoken: '99926000',
      interval: 'ONE_DAY',
      fromdate: '2026-08-08 15:00',
      todate: '2026-11-06 15:00',
    });
    expect(res.interval).toBe('ONE_DAY');
    expect(res.candles.length).toBeGreaterThan(55);
  });

  it('charts every twin from its index row (Bank Nifty, Fin Nifty, Midcap Select, Next 50, Bankex)', async () => {
    for (const t of TWINS) {
      const { market, smartapi } = service();
      const res = await market.getCandles(
        t.symbol,
        t.exchange,
        'ONE_DAY',
        24 * 370,
      );
      const req = smartapi.getCandles.mock.calls[0][0];
      expect(`${t.exchange}:${t.symbol} ${req.exchange}:${req.symboltoken}`).toBe(
        `${t.exchange}:${t.symbol} ${t.exchange}:${t.index}`,
      );
      expect(res.candles.length).toBeGreaterThan(250);
    }
  });

  it('leaves Sensex, Nifty IT and shares as they were', async () => {
    const { market, smartapi } = service();
    await market.getCandles('SENSEX', 'BSE', 'ONE_DAY', 24 * 35);
    await market.getCandles('NIFTY IT', 'NSE', 'ONE_DAY', 24 * 35);
    const stock = await market.getCandles(
      'RELIANCE',
      'NSE',
      'FIVE_MINUTE',
      24 * 5,
    );
    const asked = smartapi.getCandles.mock.calls.map(
      ([r]) => `${r.exchange}:${r.symboltoken} ${r.interval} ${r.fromdate}`,
    );
    expect(asked).toEqual([
      // Indices: daily, at least 90 days (as before).
      'BSE:99919000 ONE_DAY 2026-08-08 15:00',
      'NSE:99926008 ONE_DAY 2026-08-08 15:00',
      // A share keeps its interval and window.
      'NSE:2885 FIVE_MINUTE 2026-11-01 15:00',
    ]);
    expect(stock.interval).toBe('FIVE_MINUTE');
  });

  it('was empty before: without the twin it asked for the code row, read as a share', async () => {
    // The old code path: no twin lookup (as a scrip master without one).
    const scrip = loadedScripMaster();
    jest.spyOn(scrip, 'indexTwin').mockReturnValue(null);
    const smartapi = {
      getCandles: jest.fn((req: CandleRequest) =>
        Promise.resolve(candlesFor(req)),
      ),
    };
    const market = new MarketService(
      smartapi as never,
      scrip,
      { nameFor: () => null } as never,
    );
    const res = await market.getCandles('NIFTY', 'NSE', 'FIVE_MINUTE', 24 * 5);
    expect(smartapi.getCandles).toHaveBeenCalledWith(
      expect.objectContaining({ symboltoken: '26000', interval: 'FIVE_MINUTE' }),
    );
    expect(res.candles).toEqual([]);
  });
});
