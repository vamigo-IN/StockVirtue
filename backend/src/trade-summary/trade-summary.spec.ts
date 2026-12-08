import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JobsOptions } from 'bullmq';
import {
  CalendarEntry,
  ExchangeHoliday,
  istInstant,
  MarketCalendar,
  weekdayOf,
} from '../common/market-calendar';
import { AppConfig } from '../config/configuration';
import { MailBull, MailQueue, MailQueueHandle } from '../mail/mail-queue';
import { MailService } from '../mail/mail.service';
import { MailTransport } from '../mail/mail-transport';
import { MailJobData, messageOf } from '../mail/mail.types';
import { renderTradeSummary } from './trade-summary.email';
import {
  closesInWindow,
  Fill,
  isSummaryDay,
  replayCloses,
  summarize,
  summaryCutoffMinutes,
  summaryDaysBetween,
  summaryWindow,
} from './trade-summary.math';
import {
  LAST_DAY_KEY,
  SUMMARY_DEDUPE_MS,
  TRADE_SUMMARY_RUN_JOB,
  TradeSummaryService,
} from './trade-summary.service';

Logger.overrideLogger(false);

const iso = (ms: number) => new Date(ms).toISOString();
/** An instant from an IST wall-clock time. */
const ist = (ymd: string, hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number);
  return istInstant(ymd, h * 60 + m);
};
const rupees = (r: number) => BigInt(Math.round(r * 100));

const ALL = ['EQ', 'FO', 'CDS', 'MCX'] as const;

/** Wed 25 Nov 2026 is a holiday (MCX keeps its evening); Sun 8 Nov has Muhurat trading 18:00–19:00. */
function calendar(extra: CalendarEntry[] = []): MarketCalendar {
  const holidays: ExchangeHoliday[] = [
    { date: '2026-11-25', segment: 'EQ', name: 'Test holiday' },
    { date: '2026-11-25', segment: 'FO', name: 'Test holiday' },
    { date: '2026-11-25', segment: 'CDS', name: 'Test holiday' },
    { date: '2026-11-25', segment: 'MCX', name: 'Test holiday', evening: true },
  ];
  const muhurat: CalendarEntry = {
    id: 'muhurat',
    date: '2026-11-08',
    kind: 'SPECIAL_SESSION',
    segments: [...ALL],
    name: 'Muhurat trading',
    note: null,
    opensAt: 18 * 60,
    closesAt: 19 * 60,
    origin: 'owner',
    source: null,
    sourceUrl: null,
  };
  return new MarketCalendar({
    holidays,
    entries: [muhurat, ...extra],
    holidaySource: 'curated',
    fetchedAt: null,
  });
}

// ─── Which days, which trades ─────────────────────────────────────────────

describe('trade summary window', () => {
  const cal = calendar();

  it('uses real weekdays', () => {
    expect(weekdayOf('2026-12-01')).toBe(2); // Tue
    expect(weekdayOf('2026-11-30')).toBe(1); // Mon
    expect(weekdayOf('2026-11-08')).toBe(0); // Sun
  });

  it('a normal day: from yesterday 16:00 to today 16:00 IST', () => {
    const w = summaryWindow(cal, '2026-12-01');
    expect(w.since).toBe('2026-11-30');
    expect(iso(w.start)).toBe('2026-11-30T10:30:00.000Z');
    expect(iso(w.end)).toBe('2026-12-01T10:30:00.000Z');
  });

  it('Monday after a weekend: from Friday 16:00', () => {
    const w = summaryWindow(cal, '2026-11-30');
    expect(w.since).toBe('2026-11-27');
    expect(iso(w.start)).toBe('2026-11-27T10:30:00.000Z');
    expect(iso(w.end)).toBe('2026-11-30T10:30:00.000Z');
    expect(isSummaryDay(cal, '2026-11-28')).toBe(false);
    expect(isSummaryDay(cal, '2026-11-29')).toBe(false);
  });

  it('the day after a holiday: from the last trading day before it', () => {
    expect(isSummaryDay(cal, '2026-11-25')).toBe(false); // MCX's evening alone doesn't count
    const w = summaryWindow(cal, '2026-11-26');
    expect(w.since).toBe('2026-11-24');
    expect(iso(w.start)).toBe('2026-11-24T10:30:00.000Z');
  });

  it('a Sunday Muhurat session gets its own summary, cut 20 minutes after it ends', () => {
    expect(isSummaryDay(cal, '2026-11-08')).toBe(true);
    expect(summaryCutoffMinutes(cal, '2026-11-08')).toBe(19 * 60 + 20);
    const sunday = summaryWindow(cal, '2026-11-08');
    expect(sunday.since).toBe('2026-11-06');
    expect(iso(sunday.start)).toBe('2026-11-06T10:30:00.000Z');
    expect(iso(sunday.end)).toBe('2026-11-08T13:50:00.000Z'); // 19:20 IST
    // Monday picks up where Sunday's summary stopped.
    const monday = summaryWindow(cal, '2026-11-09');
    expect(monday.since).toBe('2026-11-08');
    expect(monday.start).toBe(sunday.end);
    expect(iso(monday.end)).toBe('2026-11-09T10:30:00.000Z');
  });

  it('regular days are cut at 16:00 exactly, before and after F&O moved to 15:40', () => {
    expect(summaryCutoffMinutes(cal, '2026-12-01')).toBe(16 * 60);
    expect(summaryCutoffMinutes(cal, '2026-07-01')).toBe(16 * 60);
  });

  it('a special session whose times are not announced is no session yet', () => {
    const tba = calendar([
      {
        id: 'tba',
        date: '2026-11-29',
        kind: 'SPECIAL_SESSION',
        segments: ['EQ', 'FO'],
        name: 'Special session',
        note: null,
        opensAt: null,
        closesAt: null,
        origin: 'exchange',
        source: 'nse',
        sourceUrl: null,
      },
    ]);
    expect(isSummaryDay(tba, '2026-11-29')).toBe(false);
  });

  it('owes today, plus any summary day a stopped worker missed', () => {
    expect(summaryDaysBetween(cal, null, '2026-12-01')).toEqual(['2026-12-01']);
    expect(summaryDaysBetween(cal, '2026-11-30', '2026-12-01')).toEqual([
      '2026-12-01',
    ]);
    expect(summaryDaysBetween(cal, '2026-12-01', '2026-12-01')).toEqual([]);
    // Friday was missed; the Saturday run catches it up.
    expect(summaryDaysBetween(cal, '2026-11-26', '2026-11-28')).toEqual([
      '2026-11-27',
    ]);
    expect(summaryDaysBetween(cal, '2026-11-26', '2026-11-30')).toEqual([
      '2026-11-27',
      '2026-11-30',
    ]);
    // Weekends and holidays owe nothing.
    expect(summaryDaysBetween(cal, '2026-11-27', '2026-11-29')).toEqual([]);
    expect(summaryDaysBetween(cal, null, '2026-11-25')).toEqual([]);
  });
});

// ─── P&L ──────────────────────────────────────────────────────────────────

let seq = 0;
function fill(
  side: 'BUY' | 'SELL',
  quantity: number,
  price: number,
  at: number,
  over: Partial<Fill> = {},
): Fill {
  return {
    id: `o${++seq}`,
    side,
    quantity,
    fillPriceP: rupees(price),
    feesP: 0n,
    filledAt: new Date(at),
    symbol: 'RELIANCE',
    symboltoken: '2885',
    exchange: 'NSE',
    product: 'INTRADAY',
    type: 'MARKET',
    origin: 'USER',
    ...over,
  };
}

describe('realized P&L (the order engine’s rules)', () => {
  const t = (h: number) =>
    ist('2026-12-01', `${String(h).padStart(2, '0')}:00`);

  it('closes a long at the weighted average price', () => {
    const closes = replayCloses([
      fill('BUY', 10, 100, t(9)),
      fill('BUY', 10, 110, t(10)),
      fill('SELL', 15, 120, t(11)),
    ]);
    expect(closes).toHaveLength(1);
    expect(closes[0]).toMatchObject({
      direction: 'long',
      quantity: 15,
      entryPriceP: rupees(105),
      exitPriceP: rupees(120),
      grossP: rupees(225),
    });
  });

  it('rounds the average down to whole paise, like the engine', () => {
    const [close] = replayCloses([
      fill('BUY', 1, 100.01, t(9)),
      fill('BUY', 2, 100.02, t(10)),
      fill('SELL', 3, 100.03, t(11)),
    ]);
    expect(close.entryPriceP).toBe(10001n); // 30005 / 3, rounded down
    expect(close.grossP).toBe(6n);
  });

  it('a covered short books (entry − exit) × qty', () => {
    const [close] = replayCloses([
      fill('SELL', 75, 200, t(9), { exchange: 'NFO', product: 'DELIVERY' }),
      fill('BUY', 75, 190, t(10), { exchange: 'NFO', product: 'DELIVERY' }),
    ]);
    expect(close).toMatchObject({ direction: 'short', grossP: rupees(750) });
  });

  it('a position reopened from flat starts a fresh average', () => {
    const closes = replayCloses([
      fill('BUY', 10, 100, t(9)),
      fill('SELL', 10, 110, t(10)),
      fill('BUY', 10, 200, t(11)),
      fill('SELL', 10, 190, t(12)),
    ]);
    expect(closes.map((c) => c.grossP)).toEqual([rupees(100), rupees(-100)]);
  });

  it('the engine’s booked P&L is our gross minus that fill’s charges', () => {
    // orders.service.ts: realized = (fill − avg) × qty − feesP
    const sell = fill('SELL', 10, 1424, t(14), { feesP: rupees(25) });
    const [close] = replayCloses([fill('BUY', 10, 1300, t(9)), sell]);
    const engine = (sell.fillPriceP - rupees(1300)) * 10n - sell.feesP;
    expect(close.grossP - sell.feesP).toBe(engine);
  });

  it('only closes inside the window count; earlier fills still set the average', () => {
    const day = summaryWindow(calendar(), '2026-12-01');
    const history = [
      fill('BUY', 10, 100, ist('2026-11-27', '10:00')),
      fill('SELL', 5, 120, ist('2026-11-30', '11:00')), // before the window
      fill('SELL', 5, 90, ist('2026-12-01', '11:00')), // inside
      fill('SELL', 0, 90, ist('2026-12-01', '11:30')), // nothing
    ];
    const closes = closesInWindow(history, day);
    const all = [...closes.values()].flat();
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({
      grossP: rupees(-50),
      entryPriceP: rupees(100),
    });
  });
});

/** A day with a winner, a loser, an opening buy and charges on every fill. */
function sampleDay() {
  const window = summaryWindow(calendar(), '2026-12-01');
  const tcs = { symbol: 'TCS', symboltoken: '11536', product: 'DELIVERY' };
  const infy = { symbol: 'INFY', symboltoken: '1594', product: 'DELIVERY' };
  const prior = fill('BUY', 5, 3200, ist('2026-11-27', '10:00'), {
    ...tcs,
    feesP: rupees(8),
  });
  const trades = [
    fill('BUY', 10, 1300, ist('2026-12-01', '09:20'), { feesP: rupees(20) }),
    fill('BUY', 2, 1500, ist('2026-12-01', '10:00'), {
      ...infy,
      feesP: rupees(5),
    }),
    fill('SELL', 5, 3138, ist('2026-12-01', '11:00'), {
      ...tcs,
      feesP: rupees(10),
    }),
    fill('SELL', 10, 1424, ist('2026-12-01', '14:00'), { feesP: rupees(25) }),
  ];
  const closes = closesInWindow([prior, ...trades], window);
  return {
    window,
    trades,
    summary: summarize(window, trades, closes, {
      rows: [
        {
          symbol: 'INFY',
          exchange: 'NSE',
          product: 'DELIVERY',
          quantity: 2,
          avgPriceP: rupees(1500),
        },
      ],
      count: 1,
    }),
  };
}

describe('the day’s totals', () => {
  it('adds up every plus and minus, charges once', () => {
    const { summary } = sampleDay();
    expect(summary.buys).toBe(2);
    expect(summary.sells).toBe(2);
    expect(summary.closed.map((c) => [c.symbol, c.grossP])).toEqual([
      ['TCS', rupees(-310)], // closed first
      ['RELIANCE', rupees(1240)],
    ]);
    expect(summary.grossRealizedP).toBe(rupees(930));
    expect(summary.chargesP).toBe(rupees(60)); // today's four fills, not Friday's
    expect(summary.netRealizedP).toBe(rupees(870));
    expect(summary.closed[0]).toMatchObject({
      entryAvgP: rupees(3200),
      exitAvgP: rupees(3138),
      quantity: 5,
      direction: 'long',
    });
  });
});

// ─── The email ────────────────────────────────────────────────────────────

function mailService() {
  const values: Record<string, unknown> = {
    nodeEnv: 'test',
    smtp: {
      host: 'smtp.test',
      port: 587,
      secure: false,
      user: 'mailer',
      pass: 'not-a-real-password',
      from: 'StockVirtue <no-reply@stockvirtue.com>',
      siteUrl: 'https://stockvirtue.com',
      assetsUrl: 'https://stockvirtue.com/email',
    },
    mail: {
      priorityConcurrency: 4,
      priorityPool: 2,
      priorityAttempts: 4,
      bulkConcurrency: 2,
      bulkPool: 2,
      bulkRateMax: 5,
      bulkRateWindowMs: 1000,
      bulkAttempts: 8,
      bulkBackoffMs: 60_000,
      enqueueTimeoutMs: 500,
      tradeSummaryEnabled: true,
    },
    queue: { prefix: 'sv' },
    redis: { host: 'localhost', port: 6379, password: '' },
  };
  const cfg = { get: (k: string) => values[k] } as unknown as ConfigService<
    AppConfig,
    true
  >;
  // A queue that, like BullMQ, keeps one job per job id / dedupe id.
  const jobs = new Map<string, { data: MailJobData; opts: JobsOptions }>();
  const redis = { down: false };
  const bull: MailBull = {
    queue: (): MailQueueHandle => ({
      add: (_name: string, data: MailJobData, opts: JobsOptions) => {
        if (redis.down)
          return Promise.reject(
            new Error('connect ECONNREFUSED 127.0.0.1:6379'),
          );
        const id = opts.deduplication?.id ?? opts.jobId ?? `${jobs.size + 1}`;
        if (!jobs.has(id)) jobs.set(id, { data, opts });
        return Promise.resolve({ id, remove: () => Promise.resolve() });
      },
      getJobState: () => Promise.resolve('unknown'),
      getFailed: () => Promise.resolve([]),
      clean: () => Promise.resolve([]),
      on: () => undefined,
      close: () => Promise.resolve(),
    }),
    worker: () => ({ on: () => undefined, close: () => Promise.resolve() }),
  };
  const transport = { configured: true, deliver: jest.fn() };
  const mail = new MailService(
    cfg,
    transport as unknown as MailTransport,
    new MailQueue(cfg, bull),
  );
  return { mail, jobs, cfg, redis, transport };
}

describe('the summary email', () => {
  it('says the day, the net, every plus and minus, and since when', () => {
    const { mail } = mailService();
    const { summary } = sampleDay();
    const msg = renderTradeSummary(
      mail,
      { to: 'a@x.test', name: 'Asha' },
      summary,
    );
    expect(msg.subject).toBe('Your trades on Tue 1 Dec: +₹870 net');
    expect(msg.html).toContain('since <b>Mon 30 Nov, 4:00 pm</b>');
    // Gains in green, losses in red, each with its sign.
    expect(msg.html).toContain('color:#15803D;white-space:nowrap;">+₹1,240.00');
    expect(msg.html).toContain('color:#B91C1C;white-space:nowrap;">−₹310.00');
    expect(msg.html).toContain('+₹870.00');
    expect(msg.html).toContain('−₹60.00'); // charges
    expect(msg.html).toContain('Open positions carried');
    expect(msg.text).toContain(
      '+ RELIANCE (NSE · Intraday · 10 closed): +₹1,240.00',
    );
    expect(msg.text).toContain('- TCS (NSE · Delivery · 5 closed): -₹310.00');
    expect(msg.text).toContain('Charges and taxes: -₹60.00');
    expect(msg.text).toContain('since Mon 30 Nov, 4:00 pm IST');
  });

  it('escapes everything that comes from the database', () => {
    const { mail } = mailService();
    const window = summaryWindow(calendar(), '2026-12-01');
    const evil = fill('BUY', 1, 10, ist('2026-12-01', '10:00'), {
      symbol: '<img src=x onerror=alert(1)>',
    });
    const s = summarize(window, [evil], new Map(), { rows: [], count: 0 });
    const msg = renderTradeSummary(
      mail,
      { to: 'a@x.test', name: '<b>Eve</b>' },
      s,
    );
    expect(msg.html).not.toContain('<img src=x');
    expect(msg.html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(msg.html).not.toContain('<b>Eve</b>');
  });

  it('keeps a long day short: the first 50 trades, then a count', () => {
    const { mail } = mailService();
    const window = summaryWindow(calendar(), '2026-12-01');
    const many = Array.from({ length: 62 }, (_, i) =>
      fill(
        i % 2 ? 'SELL' : 'BUY',
        1,
        100,
        ist('2026-12-01', '10:00') + i * 1000,
      ),
    );
    const s = summarize(window, many, new Map(), { rows: [], count: 0 });
    const msg = renderTradeSummary(mail, { to: 'a@x.test', name: null }, s);
    expect(msg.html).toContain('…and 12 more in the app.');
    expect(msg.text).toContain('...and 12 more in the app.');
    expect(
      msg.html.split('>Buy 1<').length -
        1 +
        msg.html.split('>Sell 1<').length -
        1,
    ).toBe(50);
  });

  it('with no position closed, the subject counts the trades instead', () => {
    const { mail } = mailService();
    const window = summaryWindow(calendar(), '2026-12-01');
    const s = summarize(
      window,
      [fill('BUY', 3, 100, ist('2026-12-01', '10:00'))],
      new Map(),
      {
        rows: [],
        count: 0,
      },
    );
    expect(
      renderTradeSummary(mail, { to: 'a@x.test', name: null }, s).subject,
    ).toBe('Your trades on Tue 1 Dec: 1 buy');
  });
});

// ─── The run ──────────────────────────────────────────────────────────────

interface UserRow {
  id: string;
  emailAlias: string | null;
  displayName: string | null;
  tradeEmailsOptIn: boolean;
  status: string;
}
interface OrderRow extends Fill {
  userId: string;
  status: string;
  createdAt: Date;
}

/** Just enough of Prisma for the summary's queries. */
function fakePrisma(users: UserRow[], orders: OrderRow[], brokenUser?: string) {
  const inRange = (o: OrderRow, f?: { gte?: Date; lt?: Date }) =>
    (!f?.gte || o.filledAt >= f.gte) && (!f?.lt || o.filledAt < f.lt);
  const queries: { userWhere?: unknown } = {};
  return {
    queries,
    user: {
      findMany: (args: {
        where: { tradeEmailsOptIn: boolean; status: string };
      }) => {
        queries.userWhere = args.where;
        return Promise.resolve(
          users.filter(
            (u) =>
              u.tradeEmailsOptIn === args.where.tradeEmailsOptIn &&
              u.status === args.where.status &&
              u.emailAlias !== null,
          ),
        );
      },
    },
    order: {
      groupBy: (args: {
        where: {
          userId: { in: string[] };
          status: string;
          filledAt: { gte: Date; lt: Date };
        };
      }) => {
        const ids = new Set(
          orders
            .filter(
              (o) =>
                args.where.userId.in.includes(o.userId) &&
                o.status === args.where.status &&
                inRange(o, args.where.filledAt),
            )
            .map((o) => o.userId),
        );
        return Promise.resolve([...ids].map((userId) => ({ userId })));
      },
      findMany: (args: {
        where: {
          userId: string;
          status: string;
          filledAt: { gte?: Date; lt?: Date };
          OR?: { exchange: string; symboltoken: string; product: string }[];
        };
        orderBy: { filledAt: 'asc' | 'desc' }[];
        take?: number;
      }) => {
        const w = args.where;
        let rows = orders.filter(
          (o) =>
            o.userId === w.userId &&
            o.status === w.status &&
            inRange(o, w.filledAt) &&
            (!w.OR ||
              w.OR.some(
                (k) =>
                  k.exchange === o.exchange &&
                  k.symboltoken === o.symboltoken &&
                  k.product === o.product,
              )),
        );
        rows = rows.sort((a, b) => a.filledAt.getTime() - b.filledAt.getTime());
        if (args.orderBy[0].filledAt === 'desc') rows.reverse();
        return Promise.resolve(rows.slice(0, args.take ?? rows.length));
      },
    },
    position: {
      findMany: (args: { where: { userId: string } }) =>
        args.where.userId === brokenUser
          ? Promise.reject(new TypeError('bad row'))
          : Promise.resolve([]),
      count: () => Promise.resolve(0),
    },
  };
}

function run(opts: {
  users: UserRow[];
  orders: OrderRow[];
  lastDay?: string | null;
  enabled?: boolean;
  brokenUser?: string;
}) {
  const { mail, jobs, redis: queueRedis, transport } = mailService();
  const enqueue = jest.spyOn(mail, 'enqueue');
  const store = new Map<string, string>();
  if (opts.lastDay) store.set(LAST_DAY_KEY, opts.lastDay);
  const redis = {
    client: {
      get: (k: string) => Promise.resolve(store.get(k) ?? null),
      set: (k: string, v: string) => {
        store.set(k, v);
        return Promise.resolve('OK');
      },
    },
  };
  const deferred: { name: string; data: unknown; opts: JobsOptions }[] = [];
  const queue = {
    add: (name: string, data: unknown, o: JobsOptions) => {
      deferred.push({ name, data, opts: o });
      return Promise.resolve({});
    },
  };
  const cfg = {
    get: () => ({ tradeSummaryEnabled: opts.enabled ?? true }),
  } as unknown as ConfigService<AppConfig, true>;
  const prisma = fakePrisma(opts.users, opts.orders, opts.brokenUser);
  const cal = calendar();
  const svc = new TradeSummaryService(
    prisma as never,
    mail,
    { calendar: () => cal } as never,
    redis as never,
    cfg,
    queue as never,
  );
  return {
    svc,
    enqueue,
    jobs,
    store,
    deferred,
    prisma,
    cal,
    queueRedis,
    transport,
  };
}

const user = (id: string, over: Partial<UserRow> = {}): UserRow => ({
  id,
  emailAlias: `${id}@x.test`,
  displayName: id.toUpperCase(),
  tradeEmailsOptIn: true,
  status: 'ACTIVE',
  ...over,
});
const order = (userId: string, f: Fill): OrderRow => ({
  ...f,
  userId,
  status: 'FILLED',
  createdAt: f.filledAt,
});

describe('the daily run', () => {
  const today = '2026-12-01';
  const inWindow = (h: string) => ist(today, h);

  function people() {
    return {
      users: [
        user('a'), // opted in, traded today
        user('b'), // opted in, traded only before the window
        user('c', { tradeEmailsOptIn: false }), // traded, never opted in
        user('d', { status: 'BLOCKED' }), // opted in but blocked
        user('e', { emailAlias: null }), // opted in, no email
      ],
      orders: [
        // Bought yesterday morning (before the window), sold today.
        order('a', fill('BUY', 10, 1300, ist('2026-11-30', '09:30'))),
        order(
          'a',
          fill('SELL', 10, 1310, inWindow('11:30'), { feesP: rupees(12) }),
        ),
        order('b', fill('BUY', 1, 100, ist('2026-11-30', '12:00'))),
        order('c', fill('BUY', 1, 100, inWindow('10:00'))),
        order('d', fill('BUY', 1, 100, inWindow('10:00'))),
        order('e', fill('BUY', 1, 100, inWindow('10:00'))),
        {
          ...order('a', fill('BUY', 99, 1, inWindow('12:00'))),
          status: 'CANCELLED',
        },
      ],
    };
  }

  it('emails only people who opted in and traded, one bulk summary each', async () => {
    const { svc, enqueue, prisma, cal } = run(people());
    const result = await svc.runFor(today, cal);
    expect(prisma.queries.userWhere).toEqual({
      tradeEmailsOptIn: true,
      status: 'ACTIVE',
      emailAlias: { not: null },
    });
    expect(result).toMatchObject({
      optedIn: 2,
      traded: 1,
      queued: 1,
      failed: 0,
    });
    expect(enqueue).toHaveBeenCalledTimes(1);
    const [lane, message, opts] = enqueue.mock.calls[0];
    expect(lane).toBe('bulk');
    expect(message.to).toBe('a@x.test');
    // ₹100 gained on the close, ₹12 charges.
    expect(message.subject).toBe('Your trades on Tue 1 Dec: +₹88 net');
    expect(opts).toEqual({
      kind: 'trade-summary',
      jobId: 'trade-summary:a:2026-12-01',
      dedupe: { id: 'trade-summary:a:2026-12-01', ttlMs: SUMMARY_DEDUPE_MS },
      priority: 10,
      directFallback: false,
    });
    expect(SUMMARY_DEDUPE_MS).toBe(3 * 24 * 3600 * 1000);
  });

  it('sends nothing to someone with no trades', async () => {
    const { svc, enqueue, cal } = run({
      users: [user('b')],
      orders: [order('b', fill('BUY', 1, 100, ist('2026-11-30', '12:00')))],
    });
    const result = await svc.runFor(today, cal);
    expect(result).toMatchObject({ optedIn: 1, traded: 0, queued: 0 });
    expect(enqueue).not.toHaveBeenCalled();
  });

  it('a re-run queues the same job id, so nobody gets two', async () => {
    const { svc, enqueue, jobs, cal } = run(people());
    await svc.runFor(today, cal);
    await svc.runFor(today, cal);
    expect(enqueue).toHaveBeenCalledTimes(2);
    expect(enqueue.mock.calls[1][2].jobId).toBe(enqueue.mock.calls[0][2].jobId);
    expect([...jobs.keys()]).toEqual(['trade-summary:a:2026-12-01']);
    const body = messageOf(jobs.get('trade-summary:a:2026-12-01')!.data).html;
    expect(body).toContain('RELIANCE');
  });

  it('uses the full history for the average: a position bought before the window', async () => {
    const { svc } = run(people());
    const window = summaryWindow(calendar(), today);
    const s = await svc.build('a', window);
    expect(s!.closed).toHaveLength(1);
    expect(s!.closed[0].grossP).toBe(rupees(100));
    expect(s!.netRealizedP).toBe(rupees(88));
    await expect(svc.build('b', window)).resolves.toBeNull();
  });

  it('does nothing on a weekend', async () => {
    const { svc, enqueue } = run({ ...people(), lastDay: '2026-11-27' });
    const r = await svc.runDue(new Date(ist('2026-11-28', '16:00')));
    expect(r.skipped).toBe('no-session');
    expect(enqueue).not.toHaveBeenCalled();
  });

  it('catches up a day the worker missed, then remembers the last day', async () => {
    const { svc, store } = run({
      users: [],
      orders: [],
      lastDay: '2026-11-26',
    });
    const r = await svc.runDue(new Date(ist('2026-11-30', '16:00')));
    expect(r.days.map((d) => d.date)).toEqual(['2026-11-27', '2026-11-30']);
    expect(store.get(LAST_DAY_KEY)).toBe('2026-11-30');
  });

  it('waits for a late special session to end before summing up the day', async () => {
    const { svc, deferred, enqueue } = run({
      ...people(),
      lastDay: '2026-11-06',
    });
    const now = new Date(ist('2026-11-08', '16:00'));
    const r = await svc.runDue(now);
    expect(r.deferred).toEqual(['2026-11-08']);
    expect(enqueue).not.toHaveBeenCalled();
    expect(deferred).toHaveLength(1);
    expect(deferred[0].name).toBe(TRADE_SUMMARY_RUN_JOB);
    expect(deferred[0].data).toEqual({ date: '2026-11-08' });
    expect(deferred[0].opts.delay).toBe((3 * 60 + 20) * 60_000); // 19:20 IST
  });

  it('can be switched off', async () => {
    const { svc, enqueue } = run({ ...people(), enabled: false });
    const r = await svc.runDue(new Date(ist(today, '16:00')));
    expect(r.skipped).toBe('disabled');
    expect(enqueue).not.toHaveBeenCalled();
  });

  it('a worker restarted on Monday morning catches up Friday and waits for Monday', async () => {
    const { svc, store, deferred } = run({
      users: [],
      orders: [],
      lastDay: '2026-11-26',
    });
    const r = await svc.runDue(new Date(ist('2026-11-30', '10:00')));
    expect(r.days.map((d) => d.date)).toEqual(['2026-11-27']);
    expect(r.deferred).toEqual(['2026-11-30']);
    expect(store.get(LAST_DAY_KEY)).toBe('2026-11-27');
    expect(deferred[0].opts.delay).toBe(6 * 3_600_000);
  });

  it('after a long pause it sends today only, never a pile of old summaries', async () => {
    const { svc } = run({ users: [], orders: [], lastDay: '2026-11-10' });
    const r = await svc.runDue(new Date(ist(today, '16:00')));
    expect(r.days.map((d) => d.date)).toEqual([today]);
  });

  it('one person’s bad data never blocks everyone else', async () => {
    const p = people();
    p.users.push(user('x'));
    p.orders.push(order('x', fill('BUY', 1, 100, inWindow('10:30'))));
    const { svc, enqueue, cal } = run({ ...p, brokenUser: 'x' });
    const r = await svc.runFor(today, cal);
    expect(r).toMatchObject({ traded: 2, queued: 1, failed: 1 });
    expect(enqueue).toHaveBeenCalledTimes(1);
  });

  it('Redis down: the run fails (BullMQ retries it) and nothing is sent directly', async () => {
    const { svc, cal, queueRedis, transport, jobs } = run(people());
    queueRedis.down = true;
    await expect(svc.runFor(today, cal)).rejects.toThrow(/retrying the run/);
    expect(transport.deliver).not.toHaveBeenCalled();
    // The retry after Redis is back queues it once.
    queueRedis.down = false;
    await new Promise((r) => setTimeout(r, 0));
    jest.useFakeTimers({
      now: Date.now() + 20_000,
      doNotFake: ['setImmediate', 'nextTick'],
    });
    try {
      await expect(svc.runFor(today, cal)).resolves.toMatchObject({
        queued: 1,
      });
    } finally {
      jest.useRealTimers();
    }
    expect([...jobs.keys()]).toEqual(['trade-summary:a:2026-12-01']);
  });
});
