import 'reflect-metadata';
import { BadRequestException } from '@nestjs/common';
import { WidgetValidation } from '../newsroom/content/widget-validation.service';
import { WidgetPresetsService } from './widget-presets.service';

type Row = Record<string, unknown> & { id: string };
type Curated = { exchange: string; symbol: string; kind: string };

const MARKET_LIST: Curated[] = [
  { exchange: 'NSE', symbol: 'NIFTY', kind: 'INDEX' },
  { exchange: 'BSE', symbol: 'SENSEX', kind: 'INDEX' },
  { exchange: 'NSE', symbol: 'BANKNIFTY', kind: 'INDEX' },
  { exchange: 'NSE', symbol: 'RELIANCE', kind: 'STOCK' },
  { exchange: 'MCX', symbol: 'GOLD', kind: 'COMMODITY' },
];
const EQUITIES = ['NSE:INFY', 'NSE:TCS', 'NSE:WIPRO', 'BSE:WIPRO'];

/**
 * The saved-widget library over an in-memory table, with the real registry
 * and the real WidgetValidation (the market list and the scrip master as
 * plain arrays). `uses` = stories embedding saved widget w1.
 */
function library(uses = 0) {
  const rows = new Map<string, Row>();
  let n = 0;
  const tx = {
    marketWidget: {
      create: jest.fn(({ data }: { data: Record<string, unknown> }) => {
        const row: Row = { id: `w${++n}`, ...data };
        rows.set(row.id, row);
        return Promise.resolve(row);
      }),
      update: jest.fn(
        ({
          where,
          data,
        }: {
          where: { id: string };
          data: Record<string, unknown>;
        }) => {
          const row: Row = { ...rows.get(where.id)!, ...data };
          rows.set(where.id, row);
          return Promise.resolve(row);
        },
      ),
    },
  };
  const prisma = {
    $transaction: jest.fn((fn: (t: typeof tx) => Promise<unknown>) => fn(tx)),
    marketWidget: {
      findUnique: jest.fn(({ where }: { where: { id: string } }) =>
        Promise.resolve(rows.get(where.id) ?? null),
      ),
      count: jest.fn(),
    },
    newsWidgetInstance: {
      groupBy: jest.fn(() =>
        Promise.resolve(
          Array.from({ length: uses }, (_, i) => ({
            widgetId: 'w1',
            articleId: `a${i}`,
          })),
        ),
      ),
    },
    marketInstrument: {
      findMany: jest.fn(
        ({
          where,
        }: {
          where: { OR: { exchange: string; symbol: string }[] };
        }) =>
          Promise.resolve(
            MARKET_LIST.filter((c) =>
              where.OR.some(
                (p) => p.exchange === c.exchange && p.symbol === c.symbol,
              ),
            ),
          ),
      ),
    },
  };
  const scripMaster = {
    isReady: () => true,
    getEquity: (symbol: string, exchange: string) =>
      EQUITIES.includes(`${exchange}:${symbol}`) ? { symbol } : null,
  };
  const audit = { record: jest.fn(() => Promise.resolve()) };
  const newsCache = { invalidate: jest.fn(() => Promise.resolve()) };
  const service = new WidgetPresetsService(
    prisma as never,
    audit as never,
    new WidgetValidation(prisma as never, scripMaster as never),
    newsCache as never,
  );
  return { service, tx, rows, newsCache, audit };
}

const actor = {
  staffId: 'staff-1',
  userId: 'user-1',
  email: 'chief@sv.test',
} as never;
const client = { ip: '127.0.0.1', userAgent: 'jest' };

/** The 400 a create is refused with (or a failure if it wasn't). */
async function refusal(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (err) {
    expect(err).toBeInstanceOf(BadRequestException);
    return (err as BadRequestException).message;
  }
  throw new Error('expected a 400');
}

describe('WidgetPresetsService: saved stock lists and index tables', () => {
  it('saves a stock list with the symbols the public quote allowlist reads', async () => {
    const { service, tx } = library();
    const saved = await service.create(
      actor,
      {
        name: 'IT majors',
        type: 'stock_list',
        config: {
          title: ' IT majors ',
          symbols: ['nse:infy', 'NSE:TCS', 'BSE:WIPRO'],
          refresh: 30,
        },
      },
      client,
    );
    expect(tx.marketWidget.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        type: 'stock_list',
        version: 1,
        config: {
          title: 'IT majors',
          dayRange: true,
          symbols: ['NSE:INFY', 'NSE:TCS', 'BSE:WIPRO'],
          refresh: 30,
        },
        symbols: ['NSE:INFY', 'NSE:TCS', 'BSE:WIPRO'],
      }) as unknown,
    });
    expect(saved).toEqual(
      expect.objectContaining({ id: 'w1', name: 'IT majors', uses: 0 }),
    );
  });

  it('saves an index table and records its indices', async () => {
    const { service, tx } = library();
    await service.create(
      actor,
      {
        name: 'The majors',
        type: 'index_table',
        config: {
          symbols: ['NSE:NIFTY', 'BSE:SENSEX', 'NSE:BANKNIFTY'],
          dayRange: false,
        },
      },
      client,
    );
    expect(tx.marketWidget.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        type: 'index_table',
        config: {
          dayRange: false,
          symbols: ['NSE:NIFTY', 'BSE:SENSEX', 'NSE:BANKNIFTY'],
          refresh: 15,
        },
        symbols: ['NSE:NIFTY', 'BSE:SENSEX', 'NSE:BANKNIFTY'],
      }) as unknown,
    });
  });

  it('refuses a bad list with a 400 in plain words, and saves nothing', async () => {
    const { service, tx } = library();
    const create = (type: 'stock_list' | 'index_table', symbols: unknown) =>
      service.create(actor, { name: 'x', type, config: { symbols } }, client);
    await expect(refusal(create('stock_list', ['NSE:INFY']))).resolves.toBe(
      'Stock list: Choose at least 2 stocks.',
    );
    await expect(
      refusal(
        create(
          'stock_list',
          Array.from({ length: 16 }, (_, i) => `NSE:SV${i}`),
        ),
      ),
    ).resolves.toBe('Stock list: Choose up to 15 stocks.');
    await expect(
      refusal(create('stock_list', ['NSE:INFY', 'NSE:TCS', 'NSE:INFY'])),
    ).resolves.toBe('Stock list: INFY is in the list twice. Remove one.');
    await expect(
      refusal(create('index_table', ['NSE:NIFTY', 'NSE:NIFTY'])),
    ).resolves.toBe('Index table: NIFTY is in the list twice. Remove one.');
    expect(tx.marketWidget.create).not.toHaveBeenCalled();
  });

  it('refuses unknown instruments and wrong kinds', async () => {
    const { service, tx } = library();
    const create = (type: 'stock_list' | 'index_table', symbols: string[]) =>
      service.create(actor, { name: 'x', type, config: { symbols } }, client);
    await expect(
      refusal(create('stock_list', ['NSE:INFY', 'NSE:NOPE'])),
    ).resolves.toBe('NOPE isn’t a listed NSE stock.');
    await expect(
      refusal(create('index_table', ['NSE:NIFTY', 'NSE:NOPE'])),
    ).resolves.toBe(
      'NOPE isn’t on the market list. Add it under Market data first.',
    );
    await expect(
      refusal(create('index_table', ['NSE:NIFTY', 'NSE:RELIANCE'])),
    ).resolves.toBe(
      'RELIANCE isn’t an index. Choose indices from the market list.',
    );
    await expect(
      refusal(create('index_table', ['NSE:NIFTY', 'MCX:GOLD'])),
    ).resolves.toBe(
      'Index table: GOLD isn’t an index. Choose indices from the market list.',
    );
    expect(tx.marketWidget.create).not.toHaveBeenCalled();
  });

  it('re-records the symbols on an edit, and refreshes the stories using it', async () => {
    const { service, tx, newsCache } = library(2);
    await service.create(
      actor,
      {
        name: 'Banks',
        type: 'stock_list',
        config: { symbols: ['NSE:INFY', 'NSE:TCS'] },
      },
      client,
    );
    await service.update(
      actor,
      'w1',
      { config: { symbols: ['NSE:WIPRO', 'NSE:INFY'] } },
      client,
    );
    expect(tx.marketWidget.update).toHaveBeenCalledWith({
      where: { id: 'w1' },
      data: expect.objectContaining({
        config: {
          dayRange: true,
          symbols: ['NSE:WIPRO', 'NSE:INFY'],
          refresh: 15,
        },
        symbols: ['NSE:WIPRO', 'NSE:INFY'],
      }) as unknown,
    });
    expect(newsCache.invalidate).toHaveBeenCalledWith('saved widget');
  });
});
