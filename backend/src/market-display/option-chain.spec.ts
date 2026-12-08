import 'reflect-metadata';
import { currentBrokerLane } from '../smartapi/smartapi.rate-limiter';
import { MarketDataService } from './market-data.service';

/** The website's small option chain (the home page's F&O card). */
describe('MarketDataService.optionChain', () => {
  // Wed 4 Nov 2026, 11:30 IST: NSE open.
  const NOW = Date.parse('2026-11-04T06:00:00Z');
  const nifty = {
    inst: {
      id: 'i-nifty',
      kind: 'INDEX',
      exchange: 'NSE',
      symbol: 'NIFTY',
      name: 'Nifty 50',
      unit: null,
      position: 1,
      inTicker: true,
    },
    point: {
      ltp: 24915.45,
      open: 24600,
      high: 24950,
      low: 24580,
      prevClose: 24536.6,
      volume: 0,
      ts: NOW - 1_000,
    },
    contract: null,
  };
  const CHAIN = {
    underlying: 'NIFTY',
    expiry: '10NOV2026',
    strikes: [
      { strike: 24800, call: { ltp: 181.5, close: 150 }, put: { ltp: 52.1, close: 70 } },
      { strike: 24850, call: { ltp: 142.05, close: 120 }, put: { ltp: 63.4, close: 85 } },
      { strike: 24900, call: { ltp: null, close: null }, put: { ltp: 78.9, close: 101 } },
      { strike: 24950, call: { ltp: 80.25, close: 66 }, put: { ltp: 97.6, close: 120 } },
      { strike: 25000, call: { ltp: 57.7, close: 47 }, put: null },
    ],
  };

  function data(
    right: 'LIVE' | 'DELAYED' | 'EOD' | 'OFF',
    opts: { now?: number; chain?: () => Promise<unknown> } = {},
  ) {
    const now = opts.now ?? NOW;
    const lanes: string[] = [];
    const market = {
      getOptionChainNear: jest.fn(() => {
        lanes.push(currentBrokerLane());
        return opts.chain ? opts.chain() : Promise.resolve(CHAIN);
      }),
    };
    const keys: [string, number][] = [];
    const cache = {
      get: (key: string, ttl: number, load: () => Promise<unknown>) => {
        keys.push([key, ttl]);
        return load();
      },
    };
    const service = new MarketDataService(
      {} as never, // prisma
      { all: () => [nifty], delayed: () => null } as never,
      {
        source: () =>
          Promise.resolve({
            webRight: right,
            appRight: right,
            delayMinutes: 15,
            attribution: 'Test data',
          }),
      } as never,
      cache as never,
      {} as never,
      market as never,
      { getCachedHolidayDates: () => new Set<string>() } as never,
      {} as never,
      {} as never,
      { now: () => now },
    );
    return { service, market, keys, lanes };
  }

  it('serves five strikes around the snapshot level, cached a minute in the website lane', async () => {
    const { service, market, keys, lanes } = data('LIVE');
    const out = await service.optionChain('web', 'NIFTY');
    expect(market.getOptionChainNear).toHaveBeenCalledWith('NIFTY', 24915.45, 2, NOW);
    expect(keys[0]).toEqual(['option-chain:NIFTY', 60]);
    expect(lanes).toEqual(['website']);
    expect(out).toEqual({
      available: true,
      label: 'LIVE',
      asOf: new Date(NOW).toISOString(),
      attribution: 'Test data',
      data: {
        underlying: 'NIFTY',
        name: 'Nifty 50',
        expiry: '2026-11-10',
        spot: 24915.45,
        strikes: [
          { strike: 24800, call: 181.5, put: 52.1 },
          { strike: 24850, call: 142.05, put: 63.4 },
          { strike: 24900, call: null, put: 78.9 },
          { strike: 24950, call: 80.25, put: 97.6 },
          { strike: 25000, call: 57.7, put: null },
        ],
      },
    });
  });

  it('is end of day, as of the last close, once NSE has shut', async () => {
    const evening = Date.parse('2026-11-04T13:00:00Z'); // 6:30 pm IST
    const out = await data('LIVE', { now: evening }).service.optionChain('web', 'NIFTY');
    expect(out.label).toBe('EOD');
    expect(out.asOf).toBe('2026-11-04T10:00:00.000Z'); // 3:30 pm IST
  });

  it('asks the broker for nothing without LIVE rights', async () => {
    for (const right of ['DELAYED', 'EOD', 'OFF'] as const) {
      const { service, market } = data(right);
      await expect(service.optionChain('web', 'NIFTY')).resolves.toMatchObject({
        available: false,
        reason: 'rights',
        data: null,
      });
      expect(market.getOptionChainNear).not.toHaveBeenCalled();
    }
  });

  it('reports a failed, empty or unknown chain as upstream', async () => {
    const failing = data('LIVE', { chain: () => Promise.reject(new Error('SmartAPI 500')) });
    await expect(failing.service.optionChain('web', 'NIFTY')).resolves.toMatchObject({
      available: false,
      reason: 'upstream',
    });
    const quiet = data('LIVE', {
      chain: () =>
        Promise.resolve({
          ...CHAIN,
          strikes: CHAIN.strikes.map((s) => ({ ...s, call: null, put: null })),
        }),
    });
    await expect(quiet.service.optionChain('web', 'NIFTY')).resolves.toMatchObject({
      available: false,
      reason: 'upstream',
    });
    const none = data('LIVE', { chain: () => Promise.resolve(null) });
    await expect(none.service.optionChain('web', 'NIFTY')).resolves.toMatchObject({
      available: false,
      reason: 'upstream',
    });
    // BANKNIFTY isn't curated in this snapshot: no level to centre on.
    const { service, market } = data('LIVE');
    await expect(service.optionChain('web', 'BANKNIFTY')).resolves.toMatchObject({
      available: false,
      reason: 'upstream',
    });
    expect(market.getOptionChainNear).not.toHaveBeenCalled();
  });
});
