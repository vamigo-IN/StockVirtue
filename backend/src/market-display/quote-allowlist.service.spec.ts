import 'reflect-metadata';
import { CAP_LISTS } from '../market/cap-segments';
import { constituentsFor } from '../market/index-constituents';
import { cleanWidget } from '../newsroom/content/widget-registry';
import { WidgetValidation } from '../newsroom/content/widget-validation.service';
import { MarketDataService } from './market-data.service';
import {
  QuoteAllowlistService,
  TRACKED_STOCK_REFS,
} from './quote-allowlist.service';

const NOW = Date.parse('2026-11-04T06:00:00Z');
const clock = { now: () => NOW };

/** A Prisma stand-in on which every allowlist query finds nothing. */
function emptyPrisma() {
  const none = () => jest.fn().mockResolvedValue([]);
  return {
    marketInstrument: { findMany: none() },
    newsArticleStock: { findMany: none() },
    newsWidgetInstance: { findMany: none() },
    marketWidget: { findMany: none() },
  };
}

function allowlist() {
  const prisma = emptyPrisma();
  const service = new QuoteAllowlistService(prisma as never, clock);
  return { prisma, service };
}

/** The union of the lists, worked out here without the service's help. */
function trackedUnion(): Set<string> {
  const symbols = [
    ...CAP_LISTS.largecap,
    ...CAP_LISTS.midcap,
    ...CAP_LISTS.smallcap,
  ];
  for (const index of ['NIFTY', 'BANKNIFTY', 'SENSEX']) {
    const set = constituentsFor(index);
    if (!set) throw new Error(`No members listed for ${index}`);
    symbols.push(...set.members.map((m) => m.symbol));
  }
  return new Set(symbols.map((s) => `NSE:${s}`));
}

describe('QuoteAllowlistService: tracked stocks (B1)', () => {
  it('admits tracked stocks without asking the database', async () => {
    const { prisma, service } = allowlist();
    const ok = await service.allowed(['NSE:DIXON', 'NSE:HDFCBANK', 'NSE:NOPE']);
    expect([...ok]).toEqual(['NSE:DIXON', 'NSE:HDFCBANK']);
    // Only the untracked ref reached the lookup.
    expect(prisma.marketInstrument.findMany).toHaveBeenCalledTimes(1);
    expect(prisma.marketInstrument.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          OR: [{ exchange: 'NSE', symbol: 'NOPE' }],
        }) as unknown,
      }),
    );
  });

  it('makes no query at all when every ref is tracked', async () => {
    const { prisma, service } = allowlist();
    // Large cap, on two lists, punctuated symbols, an index-only member.
    const refs = [
      'NSE:RELIANCE',
      'NSE:CONCOR',
      'NSE:BAJAJ-AUTO',
      'NSE:M&M',
      'NSE:TATACONSUM',
    ];
    expect([...(await service.allowed(refs))]).toEqual(refs);
    for (const model of Object.values(prisma)) {
      expect(model.findMany).not.toHaveBeenCalled();
    }
  });

  it('tracks NSE listings only', async () => {
    const { service } = allowlist();
    expect(TRACKED_STOCK_REFS.has('BSE:TCS')).toBe(false);
    expect(await service.allowed(['BSE:TCS'])).toEqual(new Set());
  });

  it('is the union of the cap lists and the three heatmap indices', () => {
    const union = trackedUnion();
    expect(TRACKED_STOCK_REFS.size).toBe(union.size);
    expect([...TRACKED_STOCK_REFS].sort()).toEqual([...union].sort());
  });
});

describe('QuoteAllowlistService: stocks in published stock lists (round 2)', () => {
  // Untracked refs (on no cap list and in no heatmap index), so only a
  // story can admit them.
  const LIST = ['NSE:SVLISTA', 'BSE:SVLISTB', 'NSE:SVLISTC'];
  /** What a saved story's stock list writes to its widget index. */
  const indexed = () =>
    new WidgetValidation({} as never, {} as never).symbolsOf(
      cleanWidget('stock_list', { symbols: LIST.map((r) => r.toLowerCase()) }),
    );
  const listed = expect.objectContaining({
    status: 'PUBLISHED',
    retractedAt: null,
  }) as unknown;

  it('indexes every stock of the list, in order', () => {
    expect(indexed()).toEqual(LIST);
    for (const ref of LIST) expect(TRACKED_STOCK_REFS.has(ref)).toBe(false);
  });

  it('admits the stocks a listed story’s stock list quotes, and only those', async () => {
    const { prisma, service } = allowlist();
    prisma.newsWidgetInstance.findMany.mockResolvedValue([
      { symbols: indexed() },
    ]);
    const asked = [...LIST, 'NSE:SVNOTINLIST'];
    const ok = await service.allowed(asked);
    expect([...ok].sort()).toEqual([...LIST].sort());
    // Only widgets in listed stories count: never a draft's.
    expect(prisma.newsWidgetInstance.findMany).toHaveBeenCalledWith({
      where: { symbols: { hasSome: asked }, article: listed },
      select: { symbols: true },
    });
  });

  it('admits them through a saved stock list that a listed story embeds', async () => {
    const { prisma, service } = allowlist();
    prisma.marketWidget.findMany.mockResolvedValue([{ symbols: indexed() }]);
    const ok = await service.allowed(['BSE:SVLISTB']);
    expect([...ok]).toEqual(['BSE:SVLISTB']);
    expect(prisma.marketWidget.findMany).toHaveBeenCalledWith({
      where: {
        symbols: { hasSome: ['BSE:SVLISTB'] },
        instances: { some: { article: listed } },
      },
      select: { symbols: true },
    });
  });

  it('refuses them while no listed story uses the list', async () => {
    const { service } = allowlist();
    expect(await service.allowed(LIST)).toEqual(new Set());
  });
});

describe('MarketDataService.snapshot: quotableStocks (B1)', () => {
  function data(right: 'LIVE' | 'OFF') {
    const source = {
      webRight: right,
      appRight: right,
      delayMinutes: 15,
      attribution: 'Test attribution',
    };
    return new MarketDataService(
      {} as never, // prisma
      { all: () => [], delayed: () => null } as never, // snapshot feed
      { source: () => Promise.resolve(source) } as never, // config
      {} as never, // cache
      {} as never, // allowlist
      {} as never, // market
      { getCachedHolidayDates: () => new Set<string>() } as never, // holidays
      {} as never, // company directory
      {} as never, // IPOs
      clock,
    );
  }

  it('lists every tracked stock, sorted, for every caller', async () => {
    const want = [...trackedUnion()].sort();
    for (const channel of ['web', 'app', 'public'] as const) {
      const snap = await data('LIVE').snapshot(channel);
      expect(snap.quotableStocks).toEqual(want);
      // What goes over the wire: a plain array of "NSE:SYMBOL" strings.
      const wire = JSON.parse(JSON.stringify(snap)) as {
        quotableStocks: unknown;
      };
      expect(wire.quotableStocks).toEqual(want);
    }
  });

  it('keeps the list when prices are off (refs, not prices)', async () => {
    const snap = await data('OFF').snapshot('public');
    expect(snap.right).toBe('OFF');
    expect(snap.instruments).toEqual([]);
    expect(snap.quotableStocks).toHaveLength(trackedUnion().size);
  });
});
