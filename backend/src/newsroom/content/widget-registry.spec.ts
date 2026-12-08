import 'reflect-metadata';
import { BadRequestException } from '@nestjs/common';
import {
  cleanWidget,
  TABLE_ROWS,
  WIDGET_TYPES,
  WidgetType,
  widgetRefs,
} from './widget-registry';
import { WidgetValidation } from './widget-validation.service';

/** n distinct NSE refs: NSE:SVA1, NSE:SVA2, … */
const refs = (n: number, ex = 'NSE') =>
  Array.from({ length: n }, (_, i) => `${ex}:SVA${i + 1}`);

const clean = (type: WidgetType, config: Record<string, unknown>) =>
  cleanWidget(type, config).config;

describe('widget registry: the catalogue', () => {
  it('offers the two tables beside the twenty earlier widgets', () => {
    expect(WIDGET_TYPES).toHaveLength(22);
    expect(WIDGET_TYPES).toEqual(
      expect.arrayContaining([
        'stock_quote',
        'index_quote',
        'related_stocks',
        'stock_compare',
        'stock_list',
        'index_table',
      ]),
    );
    expect(TABLE_ROWS).toEqual({ min: 2, max: 15 });
  });
});

describe('widget registry: stock_list', () => {
  it('keeps the writer’s order, upper-cased, with its defaults, and drops unknown fields', () => {
    expect(
      cleanWidget('stock_list', {
        symbols: [' nse:infy', 'NSE:TCS', 'bse:wipro'],
        extra: 'dropped',
      }),
    ).toEqual({
      widget: 'stock_list',
      v: 1,
      config: {
        dayRange: true,
        symbols: ['NSE:INFY', 'NSE:TCS', 'BSE:WIPRO'],
        refresh: 15,
      },
    });
  });

  it('keeps a trimmed title (60 characters at most), the range switch and a refresh choice', () => {
    const c = clean('stock_list', {
      title: `  ${'IT majors '.repeat(10)}`,
      symbols: ['NSE:INFY', 'NSE:TCS'],
      dayRange: false,
      refresh: 60,
    });
    expect(c.title).toBe('IT majors '.repeat(10).trim().slice(0, 60));
    expect((c.title as string).length).toBeLessThanOrEqual(60);
    expect(c.dayRange).toBe(false);
    expect(c.refresh).toBe(60);
    // An empty title is left out: readers see the default heading.
    expect(
      clean('stock_list', { title: '   ', symbols: ['NSE:INFY', 'NSE:TCS'] }),
    ).not.toHaveProperty('title');
    // A refresh the picker doesn't offer falls back to 15 seconds.
    expect(
      clean('stock_list', { symbols: ['NSE:INFY', 'NSE:TCS'], refresh: 7 })
        .refresh,
    ).toBe(15);
  });

  it('takes exactly 2 and exactly 15 stocks', () => {
    expect(clean('stock_list', { symbols: refs(2) }).symbols).toEqual(refs(2));
    expect(clean('stock_list', { symbols: refs(15) }).symbols).toEqual(
      refs(15),
    );
  });

  it('rejects fewer than two stocks, in plain words', () => {
    for (const config of [
      {},
      { symbols: [] },
      { symbols: ['NSE:INFY'] },
      { symbols: 'NSE:INFY,NSE:TCS' },
    ]) {
      expect(() => cleanWidget('stock_list', config)).toThrow(
        'Stock list: Choose at least 2 stocks.',
      );
    }
  });

  it('rejects more than fifteen stocks', () => {
    expect(() => cleanWidget('stock_list', { symbols: refs(16) })).toThrow(
      'Stock list: Choose up to 15 stocks.',
    );
  });

  it('rejects a stock listed twice, however it is written', () => {
    expect(() =>
      cleanWidget('stock_list', {
        symbols: ['NSE:INFY', 'NSE:TCS', ' nse:infy '],
      }),
    ).toThrow('Stock list: INFY is in the list twice. Remove one.');
  });

  it('counts the NSE and BSE listings of a company as two rows', () => {
    expect(
      clean('stock_list', { symbols: ['NSE:INFY', 'BSE:INFY'] }).symbols,
    ).toEqual(['NSE:INFY', 'BSE:INFY']);
  });

  it('rejects anything that isn’t an NSE or BSE stock ref', () => {
    expect(() =>
      cleanWidget('stock_list', { symbols: ['NSE:INFY', 'MCX:GOLD'] }),
    ).toThrow('Stock list: Choose a stock listed on the NSE or BSE.');
    for (const bad of ['INFY', '', 42, null, 'NSE:', 'NSE:<script>']) {
      expect(() =>
        cleanWidget('stock_list', { symbols: ['NSE:INFY', bad] }),
      ).toThrow('Stock list: Choose a stock.');
    }
  });

  it('names its stocks as stock refs, for the checks and the allowlist', () => {
    const c = clean('stock_list', { symbols: ['NSE:INFY', 'BSE:WIPRO'] });
    expect(widgetRefs('stock_list', c)).toEqual({
      stocks: ['NSE:INFY', 'BSE:WIPRO'],
      curated: [],
    });
  });
});

describe('widget registry: index_table', () => {
  it('keeps the writer’s order, normalised, with its defaults', () => {
    expect(
      cleanWidget('index_table', {
        symbols: ['nse:nifty', 'BSE:SENSEX', 'NSE:NIFTY   IT', 'NSE:INDIA VIX'],
      }),
    ).toEqual({
      widget: 'index_table',
      v: 1,
      config: {
        dayRange: true,
        symbols: ['NSE:NIFTY', 'BSE:SENSEX', 'NSE:NIFTY IT', 'NSE:INDIA VIX'],
        refresh: 15,
      },
    });
    const titled = clean('index_table', {
      title: ' Markets at the close ',
      symbols: ['NSE:NIFTY', 'BSE:SENSEX'],
      dayRange: false,
    });
    expect(titled.title).toBe('Markets at the close');
    expect(titled.dayRange).toBe(false);
  });

  it('rejects too few, too many and repeated indices', () => {
    expect(() =>
      cleanWidget('index_table', { symbols: ['NSE:NIFTY'] }),
    ).toThrow('Index table: Choose at least 2 indices.');
    expect(() => cleanWidget('index_table', { symbols: refs(16) })).toThrow(
      'Index table: Choose up to 15 indices.',
    );
    expect(() =>
      cleanWidget('index_table', {
        symbols: ['NSE:NIFTY', 'BSE:SENSEX', 'nse:nifty'],
      }),
    ).toThrow('Index table: NIFTY is in the list twice. Remove one.');
  });

  it('rejects commodities, currencies and malformed refs', () => {
    expect(() =>
      cleanWidget('index_table', { symbols: ['NSE:NIFTY', 'MCX:GOLD'] }),
    ).toThrow(
      'Index table: GOLD isn’t an index. Choose indices from the market list.',
    );
    expect(() =>
      cleanWidget('index_table', { symbols: ['NSE:NIFTY', 'CDS:USDINR'] }),
    ).toThrow('Index table: USDINR isn’t an index.');
    expect(() =>
      cleanWidget('index_table', { symbols: ['NSE:NIFTY', 'Nifty 50'] }),
    ).toThrow('Index table: Choose an index.');
  });

  it('names its indices as curated refs that must be indices', () => {
    const c = clean('index_table', { symbols: ['NSE:NIFTY', 'BSE:SENSEX'] });
    expect(widgetRefs('index_table', c)).toEqual({
      stocks: [],
      curated: ['NSE:NIFTY', 'BSE:SENSEX'],
      indices: ['NSE:NIFTY', 'BSE:SENSEX'],
    });
  });
});

// ── WidgetValidation: instruments must exist (and be indices) ─────────────

type Curated = { exchange: string; symbol: string; kind: string };

/** The market list and the scrip master, as plain arrays. */
function validation(curated: Curated[], equities: string[]) {
  const prisma = {
    marketInstrument: {
      findMany: jest.fn(
        ({
          where,
        }: {
          where: { OR: { exchange: string; symbol: string }[] };
        }) =>
          Promise.resolve(
            curated.filter((c) =>
              where.OR.some(
                (p) => p.exchange === c.exchange && p.symbol === c.symbol,
              ),
            ),
          ),
      ),
    },
    marketWidget: { count: jest.fn() },
  };
  const scripMaster = {
    isReady: () => true,
    getEquity: (symbol: string, exchange: string) =>
      equities.includes(`${exchange}:${symbol}`) ? { symbol } : null,
  };
  return {
    prisma,
    v: new WidgetValidation(prisma as never, scripMaster as never),
  };
}

const MARKET_LIST: Curated[] = [
  { exchange: 'NSE', symbol: 'NIFTY', kind: 'INDEX' },
  { exchange: 'BSE', symbol: 'SENSEX', kind: 'INDEX' },
  { exchange: 'NSE', symbol: 'NIFTY IT', kind: 'INDEX' },
  { exchange: 'NSE', symbol: 'INDIA VIX', kind: 'INDEX' },
  { exchange: 'NSE', symbol: 'RELIANCE', kind: 'STOCK' },
];

const use = (widget: WidgetType, symbols: string[]) => ({
  widget,
  config: clean(widget, { symbols }),
});

describe('WidgetValidation: the two tables', () => {
  it('accepts listed stocks and names an unknown one in plain words', async () => {
    const { v } = validation([], ['NSE:INFY', 'NSE:TCS', 'BSE:WIPRO']);
    await expect(
      v.check([use('stock_list', ['NSE:INFY', 'NSE:TCS', 'BSE:WIPRO'])]),
    ).resolves.toBeUndefined();
    await expect(
      v.check([use('stock_list', ['NSE:INFY', 'NSE:NOPE'])]),
    ).rejects.toThrow(
      new BadRequestException('NOPE isn’t a listed NSE stock.'),
    );
  });

  it('rejects an index in a stock list: it isn’t a listed stock', async () => {
    const { v } = validation(MARKET_LIST, ['NSE:INFY']);
    await expect(
      v.check([use('stock_list', ['NSE:INFY', 'NSE:NIFTY'])]),
    ).rejects.toThrow('NIFTY isn’t a listed NSE stock.');
  });

  it('accepts indices on the market list', async () => {
    const { v } = validation(MARKET_LIST, []);
    await expect(
      v.check([
        use('index_table', [
          'NSE:NIFTY',
          'BSE:SENSEX',
          'NSE:NIFTY IT',
          'NSE:INDIA VIX',
        ]),
      ]),
    ).resolves.toBeUndefined();
  });

  it('rejects an index that isn’t on the market list', async () => {
    const { v } = validation(MARKET_LIST, []);
    await expect(
      v.check([use('index_table', ['NSE:NIFTY', 'NSE:NIFTY PHARMA'])]),
    ).rejects.toThrow(
      'NIFTY PHARMA isn’t on the market list. Add it under Market data first.',
    );
  });

  it('rejects a stock from the market list in an index table', async () => {
    const { v } = validation(MARKET_LIST, ['NSE:RELIANCE']);
    await expect(
      v.check([use('index_table', ['NSE:NIFTY', 'NSE:RELIANCE'])]),
    ).rejects.toThrow(
      'RELIANCE isn’t an index. Choose indices from the market list.',
    );
  });

  it('leaves Index quote as it was (no kind check there)', async () => {
    const { v } = validation(MARKET_LIST, []);
    await expect(
      v.check([
        {
          widget: 'index_quote',
          config: clean('index_quote', { symbol: 'NSE:RELIANCE' }),
        },
      ]),
    ).resolves.toBeUndefined();
  });

  it('records each table’s instruments for the public quote allowlist', () => {
    const { v } = validation([], []);
    expect(
      v.symbolsOf(use('stock_list', ['NSE:INFY', 'BSE:WIPRO', 'NSE:TCS'])),
    ).toEqual(['NSE:INFY', 'BSE:WIPRO', 'NSE:TCS']);
    expect(
      v.symbolsOf(use('index_table', ['NSE:NIFTY', 'BSE:SENSEX'])),
    ).toEqual(['NSE:NIFTY', 'BSE:SENSEX']);
  });
});
