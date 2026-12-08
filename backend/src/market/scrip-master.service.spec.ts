/**
 * Index twins in the scrip master (local spec, never staged).
 *
 *   cd backend && npx jest src/market/scrip-master.service.spec.ts
 *
 * Angel lists each F&O index twice: NSE 99926000 "Nifty 50" (AMXIDX) and
 * NSE 26000 "NIFTY" (share-typed, the exchange's index code). The short name
 * resolves to the second, which SmartAPI has no candles for, so the index
 * charts on the website and in the app came back empty. These prove that
 * indexTwin() finds the index row for every code row and for nothing else.
 * Rows are copied from Angel's public scrip master (scrip-master.testspec.ts).
 */
import 'reflect-metadata';
import { RAW_ROWS, TWINS, loadedScripMaster } from './scrip-master.testspec';

describe('ScripMasterService: index twins', () => {
  it('resolves the short index names to the code rows, as Angel lists them', () => {
    // Unchanged on purpose: quotes, ticks and saved watchlists use these.
    const sm = loadedScripMaster();
    for (const t of TWINS) {
      const inst = sm.getInstrument(t.symbol, t.exchange);
      expect({ ref: `${t.exchange}:${t.symbol}`, token: inst?.token }).toEqual({
        ref: `${t.exchange}:${t.symbol}`,
        token: t.code,
      });
      expect(inst?.instrumentType).toBe('');
    }
  });

  it('finds the index row for every code row', () => {
    const sm = loadedScripMaster();
    for (const t of TWINS) {
      const twin = sm.indexTwin(sm.getInstrument(t.symbol, t.exchange)!);
      expect({ ref: `${t.exchange}:${t.symbol}`, twin }).toMatchObject({
        ref: `${t.exchange}:${t.symbol}`,
        twin: {
          token: t.index,
          symbol: t.indexSymbol,
          exchange: t.exchange,
          instrumentType: 'AMXIDX',
          isEquity: false,
        },
      });
    }
  });

  it('gives no twin to index rows, shares, look-alikes or F&O contracts', () => {
    const sm = loadedScripMaster();
    const none: [string, 'NSE' | 'BSE' | 'NFO'][] = [
      ['SENSEX', 'BSE'], // the index row itself
      ['Nifty 50', 'NSE'], // the index row, by its symbol
      ['NIFTY IT', 'NSE'],
      ['INDIA VIX', 'NSE'],
      ['RELIANCE', 'NSE'],
      ['NIFTYBEES', 'NSE'],
      ['RELIANCE', 'BSE'],
      ['METAL', 'BSE'], // a security, not the "S&P BSE METAL" index
      ['BSX', 'BSE'],
      ['SX50', 'BSE'],
      ['NIFTY24NOV26FUT', 'NFO'],
    ];
    for (const [symbol, exchange] of none) {
      const inst = sm.getInstrument(symbol, exchange);
      expect({ ref: `${exchange}:${symbol}`, found: !!inst }).toEqual({
        ref: `${exchange}:${symbol}`,
        found: true,
      });
      expect({ ref: `${exchange}:${symbol}`, twin: sm.indexTwin(inst!) }).toEqual(
        { ref: `${exchange}:${symbol}`, twin: null },
      );
    }
    // A code row is found by its token too, and keeps its twin.
    const byToken = sm.getByToken('NSE', '26000');
    expect(sm.indexTwin(byToken!)?.token).toBe('99926000');
  });

  it('charts from the index row whichever order the rows come in', () => {
    // Reversed, BSE BANKEX's index row comes last and takes the symbol key
    // itself (its symbol is "BANKEX" too), so it needs no twin.
    const sm = loadedScripMaster([...RAW_ROWS].reverse());
    for (const t of TWINS) {
      const inst = sm.getInstrument(t.symbol, t.exchange)!;
      const series = sm.indexTwin(inst) ?? inst;
      expect(`${t.symbol} ${series.token} ${series.instrumentType}`).toBe(
        `${t.symbol} ${t.index} AMXIDX`,
      );
    }
    expect(sm.indexTwin(sm.getByToken('NSE', '26000')!)?.token).toBe(
      '99926000',
    );
  });

  it('counts the twins in stats()', () => {
    expect(loadedScripMaster().stats()).toMatchObject({
      ready: true,
      indices: 10,
      indexTwins: TWINS.length,
    });
  });
});
