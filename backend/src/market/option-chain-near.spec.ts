import 'reflect-metadata';
import { MarketService } from './market.service';
import {
  expiryDate,
  nearestTradingExpiry,
  strikesAround,
} from './option-chain-near';

/** An IST wall-clock time as ms epoch. */
const ist = (s: string) => Date.parse(`${s}+05:30`);

describe('option-chain-near: the website option chain rules', () => {
  it('reads the scrip master expiry form', () => {
    expect(expiryDate('10NOV2026')).toBe('2026-11-10');
    expect(expiryDate('3NOV2026')).toBe('2026-11-03');
    expect(expiryDate('29dec2026')).toBe('2026-12-29');
    expect(expiryDate('2026-11-10')).toBeNull();
    expect(expiryDate('10XYZ2026')).toBeNull();
  });

  it('keeps an expiry-day series until the 3:30 pm close, then rolls', () => {
    const list = ['17NOV2026', '03NOV2026', '10NOV2026', 'junk'];
    expect(nearestTradingExpiry(list, ist('2026-11-03T10:30:00'))).toBe(
      '03NOV2026',
    );
    expect(nearestTradingExpiry(list, ist('2026-11-03T15:29:00'))).toBe(
      '03NOV2026',
    );
    expect(nearestTradingExpiry(list, ist('2026-11-03T15:30:00'))).toBe(
      '10NOV2026',
    );
    // A weekend, and a master still carrying yesterday's series.
    expect(nearestTradingExpiry(list, ist('2026-11-07T11:00:00'))).toBe(
      '10NOV2026',
    );
    expect(nearestTradingExpiry(['03NOV2026'], ist('2026-11-04T09:00:00'))).toBe(
      null,
    );
    expect(nearestTradingExpiry([], ist('2026-11-04T09:00:00'))).toBeNull();
  });

  it('picks the at-the-money strike and two either side', () => {
    const rows = [24700, 24750, 24800, 24850, 24900, 24950, 25000, 25050].map(
      (strike) => ({ strike }),
    );
    expect(strikesAround(rows, 24915.45, 2).map((r) => r.strike)).toEqual([
      24800, 24850, 24900, 24950, 25000,
    ]);
    // Fewer at the chain's ends; nothing without a spot.
    expect(strikesAround(rows, 24600, 2).map((r) => r.strike)).toEqual([
      24700, 24750, 24800,
    ]);
    expect(strikesAround(rows, 0, 2)).toEqual([]);
    expect(strikesAround([], 24900, 2)).toEqual([]);
  });
});

describe('MarketService.getOptionChainNear', () => {
  const NOW = ist('2026-11-04T11:00:00');
  const legs = (expiry: string) =>
    [24700, 24750, 24800, 24850, 24900, 24950, 25000, 25050].map((strike) => ({
      strike,
      call: {
        token: `C${strike}${expiry}`,
        exchange: 'NFO',
        symbol: `NIFTY${expiry}${strike}CE`,
      },
      put:
        strike === 25000
          ? null
          : {
              token: `P${strike}${expiry}`,
              exchange: 'NFO',
              symbol: `NIFTY${expiry}${strike}PE`,
            },
    }));

  function service(quoteFails = false) {
    const scrip = {
      isReady: () => true,
      getExpiries: jest.fn(() => ['03NOV2026', '10NOV2026', '17NOV2026']),
      getOptionChain: jest.fn((_u: string, expiry: string) => legs(expiry)),
    };
    const smartapi = {
      getMultiQuote: jest.fn(
        (groups: Record<string, string[]>, _mode: string) => {
          if (quoteFails) return Promise.reject(new Error('SmartAPI 500'));
          return Promise.resolve(
            Object.entries(groups).flatMap(([exchange, tokens]) =>
              tokens
                .filter((t) => t !== 'C24900' + '10NOV2026') // one leg unquoted
                .map((t) => ({
                  exchange,
                  symbolToken: t,
                  tradingSymbol: t,
                  ltp: t.startsWith('C') ? 101.5 : 98.25,
                  open: 0,
                  high: 0,
                  low: 0,
                  close: 90,
                })),
            ),
          );
        },
      ),
    };
    const market = new MarketService(
      smartapi as never,
      scrip as never,
      {} as never,
    );
    return { market, scrip, smartapi };
  }

  it('quotes five strikes at the nearest live expiry in ONE OHLC call', async () => {
    const { market, scrip, smartapi } = service();
    const chain = await market.getOptionChainNear('NIFTY', 24915.45, 2, NOW);
    expect(scrip.getOptionChain).toHaveBeenCalledWith('NIFTY', '10NOV2026');
    expect(smartapi.getMultiQuote).toHaveBeenCalledTimes(1);
    const [groups, mode] = smartapi.getMultiQuote.mock.calls[0];
    expect(mode).toBe('OHLC');
    expect(Object.keys(groups)).toEqual(['NFO']);
    // 5 calls + 4 puts (25000 has no put in this master).
    expect(groups.NFO).toHaveLength(9);
    expect(chain).toEqual({
      underlying: 'NIFTY',
      expiry: '10NOV2026',
      strikes: [
        { strike: 24800, call: { ltp: 101.5, close: 90 }, put: { ltp: 98.25, close: 90 } },
        { strike: 24850, call: { ltp: 101.5, close: 90 }, put: { ltp: 98.25, close: 90 } },
        { strike: 24900, call: { ltp: null, close: null }, put: { ltp: 98.25, close: 90 } },
        { strike: 24950, call: { ltp: 101.5, close: 90 }, put: { ltp: 98.25, close: 90 } },
        { strike: 25000, call: { ltp: 101.5, close: 90 }, put: null },
      ],
    });
  });

  it('is null without a live series, and throws when the quote fails', async () => {
    const { market, scrip } = service();
    scrip.getExpiries.mockReturnValueOnce(['03NOV2026']);
    await expect(
      market.getOptionChainNear('NIFTY', 24915, 2, NOW),
    ).resolves.toBeNull();
    const failing = service(true);
    await expect(
      failing.market.getOptionChainNear('NIFTY', 24915, 2, NOW),
    ).rejects.toThrow('SmartAPI 500');
  });
});
