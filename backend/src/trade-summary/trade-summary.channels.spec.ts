/* eslint-disable @typescript-eslint/require-await, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-call */
// ^ Loosely typed in-memory stand-ins for Prisma (rows are plain records).
/**
 * LOCAL TEST (never staged): the daily trade summary's two channels, email
 * and in-app (owner, 1 Dec 2026: opt-in, off by default, only on days the
 * person traded, idempotent per person, day and channel).
 */
import 'reflect-metadata';
import { getQueueToken } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { OrderSide, OrderStatus } from '@prisma/client';
import { JobsOptions } from 'bullmq';
import { istInstant, MarketCalendar } from '../common/market-calendar';
import { AppConfig } from '../config/configuration';
import { MailBull, MailQueue, MailQueueHandle } from '../mail/mail-queue';
import { MailService } from '../mail/mail.service';
import { MailTransport } from '../mail/mail-transport';
import { MailJobData } from '../mail/mail.types';
import { HolidaysService } from '../market/holidays.service';
import { NotificationsService } from '../notifications/notifications.service';
import { engine } from '../pnl/pnl-fake-prisma.testspec';
import { PnlModule } from '../pnl/pnl.module';
import { PnlService } from '../pnl/pnl.service';
import { PortfolioService } from '../portfolio/portfolio.service';
import { PrismaService } from '../prisma/prisma.service';
import { QUEUES } from '../queue/queue.module';
import { RedisService } from '../redis/redis.service';
import { RealtimeBusService } from '../ticks/realtime-bus.service';
import { WorkerModule } from '../worker/worker.module';
import { renderTradeSummary } from './trade-summary.email';
import {
  inAppSummary,
  shortInr,
  signedShortInr,
  SUMMARY_NOTIFIER,
  TRADE_SUMMARY_KIND,
} from './trade-summary.in-app';
import { summaryWindow } from './trade-summary.math';
import { TradeSummaryService } from './trade-summary.service';

// firebase-admin/auth pulls in an ESM-only package Jest can't load; the
// tests hand NotificationsService their own Firebase stand-in.
jest.mock('../firebase/firebase-admin.service', () => ({
  FirebaseAdminService: class FirebaseAdminService {},
}));

Logger.overrideLogger(false);

type Row = Record<string, any>;

/** An instant from an IST wall-clock time. */
const ist = (ymd: string, hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number);
  return new Date(istInstant(ymd, h * 60 + m));
};
const rupees = (r: number) => BigInt(Math.round(r * 100));

/** Regular weekdays, no holidays. */
const calendar = () =>
  new MarketCalendar({
    holidays: [],
    entries: [],
    holidaySource: 'curated',
    fetchedAt: null,
  });

// ─── An in-memory database ────────────────────────────────────────────────

function matches(row: Row, where: Row | undefined): boolean {
  if (!where) return true;
  return Object.entries(where).every(([k, cond]) => {
    if (k === 'OR') return (cond as Row[]).some((c) => matches(row, c));
    const v = row[k];
    if (cond !== null && typeof cond === 'object' && !(cond instanceof Date)) {
      if ('in' in cond && !(cond.in as unknown[]).includes(v)) return false;
      if ('not' in cond && v === cond.not) return false;
      if ('gte' in cond && !(v !== null && v >= cond.gte)) return false;
      if ('lt' in cond && !(v !== null && v < cond.lt)) return false;
      return true;
    }
    return v === cond;
  });
}

function findMany(rows: Row[], args: Row = {}): Row[] {
  const order = (
    Array.isArray(args.orderBy)
      ? args.orderBy
      : args.orderBy
        ? [args.orderBy]
        : []
  ).map((o: Row) => Object.entries(o)[0] as [string, 'asc' | 'desc']);
  let out = rows
    .filter((r) => matches(r, args.where))
    .sort((a, b) => {
      for (const [k, dir] of order) {
        if (a[k] === b[k]) continue;
        const c = a[k] < b[k] ? -1 : 1;
        return dir === 'asc' ? c : -c;
      }
      return 0;
    });
  if (args.distinct) {
    const seen = new Set<string>();
    out = out.filter((r) => {
      const key = (args.distinct as string[]).map((k) => r[k]).join('|');
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }
  return args.take !== undefined ? out.slice(0, args.take) : out;
}

/** Users, fills, positions, the inbox (unique dedupeKey) and push tokens. */
class Db {
  users: Row[] = [];
  orders: Row[] = [];
  positions: Row[] = [];
  notifications: Row[] = [];
  devices: Row[] = [];
  userQueries: Row[] = [];

  user = {
    findMany: async (args: Row) => {
      this.userQueries.push(args.where);
      return findMany(this.users, args);
    },
  };

  order = {
    findMany: async (args: Row) => findMany(this.orders, args),
    groupBy: async (args: Row) =>
      [
        ...new Set(
          findMany(this.orders, { where: args.where }).map((o) => o.userId),
        ),
      ].map((userId) => ({ userId })),
  };

  position = {
    findMany: async (args: Row) => findMany(this.positions, args),
    count: async (args: Row) => findMany(this.positions, args).length,
  };

  notification = {
    create: async ({ data }: Row) => {
      if (
        data.dedupeKey &&
        this.notifications.some((n) => n.dedupeKey === data.dedupeKey)
      ) {
        throw Object.assign(
          new Error('Unique constraint failed on the fields: (`dedupeKey`)'),
          { code: 'P2002' },
        );
      }
      const row = {
        id: `n${this.notifications.length + 1}`,
        kind: 'info',
        data: null,
        readAt: null,
        dedupeKey: null,
        createdAt: new Date(),
        ...data,
      };
      this.notifications.push(row);
      return row;
    },
  };

  deviceToken = {
    findMany: async ({ where }: Row) =>
      this.devices.filter((d) => d.userId === where.userId),
    delete: async () => ({}),
  };
}

function person(id: string, over: Row = {}): Row {
  return {
    id,
    emailAlias: `${id}@x.test`,
    displayName: id.toUpperCase(),
    tradeEmailsOptIn: false,
    tradeSummaryInApp: false,
    status: 'ACTIVE',
    ...over,
  };
}

let seq = 0;
function fill(
  userId: string,
  side: 'BUY' | 'SELL',
  quantity: number,
  price: number,
  at: Date,
  over: Row = {},
): Row {
  seq += 1;
  return {
    id: `o${seq}`,
    userId,
    status: OrderStatus.FILLED,
    side,
    quantity,
    fillPriceP: rupees(price),
    feesP: 0n,
    filledAt: at,
    createdAt: at,
    symbol: 'RELIANCE',
    tradingsymbol: 'RELIANCE-EQ',
    symboltoken: '2885',
    exchange: 'NSE',
    product: 'DELIVERY',
    type: 'MARKET',
    origin: 'USER',
    ...over,
  };
}

// ─── Mail, Firebase, the realtime bus ─────────────────────────────────────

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
  // Like BullMQ: one job per job id / dedupe id.
  const jobs = new Map<string, { data: MailJobData; opts: JobsOptions }>();
  const bull: MailBull = {
    queue: (): MailQueueHandle => ({
      add: (_name: string, data: MailJobData, opts: JobsOptions) => {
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
  return { mail, jobs, cfg };
}

/** The summary service on [db], with the in-app channel unless told not. */
function harness(db: Db, opts: { inApp?: boolean } = {}) {
  const { mail, jobs, cfg } = mailService();
  const enqueue = jest.spyOn(mail, 'enqueue');
  const pushes: { token: string; title: string; body: string; data: any }[] =
    [];
  const firebase = {
    configured: true,
    messaging: () => ({
      send: async (m: Row) => {
        pushes.push({
          token: m.token,
          title: m.notification.title,
          body: m.notification.body,
          data: m.data,
        });
        return 'msg-id';
      },
    }),
  };
  const realtime = { emitToUser: jest.fn(async () => undefined) };
  const notifications = new NotificationsService(
    firebase as never,
    db as never,
    realtime as never,
  );
  const createOnce = jest.spyOn(notifications, 'createOnce');
  const pnl = new PnlService(db as never);
  const pnlWindow = jest.spyOn(pnl, 'window');
  const redis = {
    client: { get: async () => null, set: async () => 'OK' },
  };
  const cal = calendar();
  const svc = new TradeSummaryService(
    db as never,
    mail,
    { calendar: () => cal } as never,
    redis as never,
    cfg,
    { add: async () => ({}) } as never,
    opts.inApp === false ? undefined : pnl,
    opts.inApp === false ? undefined : notifications,
  );
  return {
    svc,
    cal,
    enqueue,
    jobs,
    pushes,
    realtime,
    createOnce,
    pnlWindow,
    pnl,
  };
}

// Tue 1 Dec 2026: the window is Mon 30 Nov 16:00 → Tue 1 Dec 16:00 IST.
const DAY = '2026-12-01';
const NOW = ist(DAY, '16:00');
const inWindow = (hhmm: string) => ist(DAY, hhmm);
const beforeWindow = ist('2026-11-30', '11:00');

const inbox = (db: Db, userId: string) =>
  db.notifications.filter(
    (n) => n.userId === userId && n.kind === TRADE_SUMMARY_KIND,
  );

// ─── Who gets it, by which channel ────────────────────────────────────────

describe('the daily trade summary channels', () => {
  function day() {
    const db = new Db();
    db.users = [
      person('e', { tradeEmailsOptIn: true }), // email only
      person('i', { tradeSummaryInApp: true, emailAlias: null }), // in app only, no address
      person('b', { tradeEmailsOptIn: true, tradeSummaryInApp: true }), // both
      person('n'), // neither (the default)
      person('q', { tradeSummaryInApp: true, tradeEmailsOptIn: true }), // on, but no trade
      person('z', { tradeSummaryInApp: true, status: 'BLOCKED' }), // on, but blocked
    ];
    for (const id of ['e', 'i', 'b', 'n', 'z']) {
      db.orders.push(fill(id, 'BUY', 10, 1300, beforeWindow));
      db.orders.push(
        fill(id, 'SELL', 10, 1310, inWindow('11:30'), { feesP: rupees(12) }),
      );
    }
    db.orders.push(fill('q', 'BUY', 1, 100, beforeWindow));
    for (const id of ['i', 'b', 'q']) {
      db.devices.push({ userId: id, token: `tok-${id}`, platform: 'android' });
    }
    return db;
  }

  it('email only, in app only, both, neither: each channel to the people who turned it on and traded', async () => {
    const db = day();
    const h = harness(db);
    const r = await h.svc.runFor(DAY, h.cal, NOW);

    expect(r).toMatchObject({
      optedIn: 4, // e, i, b, q (z is blocked, n has nothing on)
      traded: 3, // e, i, b
      queued: 2,
      failed: 0,
      email: { optedIn: 3, queued: 2, failed: 0 }, // e, b, q on
      inApp: { optedIn: 3, created: 2, existing: 0, failed: 0 }, // i, b, q on
    });
    // Email: e and b only, on the bulk lane, one job per person and day.
    expect(h.enqueue.mock.calls.map((c) => c[1].to).sort()).toEqual([
      'b@x.test',
      'e@x.test',
    ]);
    for (const [lane, , o] of h.enqueue.mock.calls) {
      expect(lane).toBe('bulk');
      expect(o.kind).toBe('trade-summary');
    }
    expect([...h.jobs.keys()].sort()).toEqual([
      'trade-summary:b:2026-12-01',
      'trade-summary:e:2026-12-01',
    ]);
    // In app: i and b only, one inbox item each, under the day's key.
    expect(db.notifications.map((n) => n.userId).sort()).toEqual(['b', 'i']);
    expect(inbox(db, 'b')[0].dedupeKey).toBe('trade-summary:b:2026-12-01');
    // Nothing at all for the person with nothing on, or the blocked one.
    for (const id of ['n', 'z', 'q']) expect(inbox(db, id)).toHaveLength(0);
    // The two queries: the email channel's (as before), the in-app one's.
    expect(db.userQueries).toEqual([
      { tradeEmailsOptIn: true, status: 'ACTIVE', emailAlias: { not: null } },
      { tradeSummaryInApp: true, status: 'ACTIVE' },
    ]);
  });

  it('nobody who did not trade in the window gets anything, on either channel', async () => {
    const db = new Db();
    db.users = [
      person('q', { tradeEmailsOptIn: true, tradeSummaryInApp: true }),
    ];
    db.orders = [fill('q', 'BUY', 1, 100, beforeWindow)];
    db.devices = [{ userId: 'q', token: 'tok-q', platform: 'android' }];
    const h = harness(db);
    const r = await h.svc.runFor(DAY, h.cal, NOW);
    expect(r).toMatchObject({ optedIn: 1, traded: 0, queued: 0 });
    expect(h.enqueue).not.toHaveBeenCalled();
    expect(h.createOnce).not.toHaveBeenCalled();
    expect(db.notifications).toHaveLength(0);
    expect(h.pushes).toHaveLength(0);
  });

  it('without the in-app wiring the run is the email one it always was', async () => {
    const db = day();
    const h = harness(db, { inApp: false });
    const r = await h.svc.runFor(DAY, h.cal, NOW);
    expect(r).toMatchObject({
      optedIn: 3,
      traded: 2,
      queued: 2,
      inApp: { optedIn: 0, created: 0 },
    });
    expect(db.userQueries).toHaveLength(1);
    expect(db.notifications).toHaveLength(0);
  });
});

// ─── The in-app summary ───────────────────────────────────────────────────

describe('the in-app summary', () => {
  function trader(over: Row = {}) {
    const db = new Db();
    db.users = [person('b', { tradeSummaryInApp: true, ...over })];
    db.devices = [
      { userId: 'b', token: 'tok-b1', platform: 'android' },
      { userId: 'b', token: 'tok-b2', platform: 'ios' },
    ];
    // Bought before the window, sold in it: +₹100 before ₹12 charges; and a
    // new buy with ₹3 charges.
    db.orders = [
      fill('b', 'BUY', 10, 1300, beforeWindow, { feesP: rupees(5) }),
      fill('b', 'SELL', 10, 1310, inWindow('11:30'), { feesP: rupees(12) }),
      fill('b', 'BUY', 5, 3000, inWindow('12:00'), {
        feesP: rupees(3),
        symbol: 'TCS',
        tradingsymbol: 'TCS-EQ',
        symboltoken: '11536',
      }),
    ];
    return db;
  }

  it('says the day, the net, the trades and the charges, with the central P&L in its data', async () => {
    const db = trader();
    const h = harness(db);
    await h.svc.runFor(DAY, h.cal, NOW);
    const [n] = inbox(db, 'b');
    expect(n.title).toBe('Your trades on Tue 1 Dec');
    expect(n.body).toBe('+₹85.00 net · 2 trades · ₹15.00 charges');
    const window = summaryWindow(h.cal, DAY);
    expect(n.data).toEqual({
      date: '2026-12-01',
      start: '2026-11-30T10:30:00.000Z', // Mon 30 Nov, 4:00 pm IST
      end: '2026-12-01T10:30:00.000Z', // Tue 1 Dec, 4:00 pm IST
      realizedGross: 100,
      charges: 15, // the window's fills only (not Monday's ₹5)
      realizedNet: 85,
      fills: 2,
      positions: 2,
      realizedPositions: 1,
      winningPositions: 1,
    });
    // Straight from PnlService.window over the summary's window.
    expect(h.pnlWindow).toHaveBeenCalledWith('b', {
      start: new Date(window.start),
      end: new Date(window.end),
    });
  });

  it('when nothing closed it says so instead of a net', async () => {
    const db = new Db();
    db.users = [person('b', { tradeSummaryInApp: true })];
    db.orders = [
      fill('b', 'BUY', 1, 3000, inWindow('10:00'), { feesP: rupees(3.4) }),
    ];
    const h = harness(db);
    await h.svc.runFor(DAY, h.cal, NOW);
    expect(inbox(db, 'b')[0].body).toBe(
      '1 trade · ₹3.40 charges · no position closed',
    );
  });

  it('pushes today’s summary to every phone, with the inbox item’s data', async () => {
    const db = trader();
    const h = harness(db);
    await h.svc.runFor(DAY, h.cal, NOW);
    expect(h.pushes.map((p) => p.token).sort()).toEqual(['tok-b1', 'tok-b2']);
    const [p] = h.pushes;
    expect(p.title).toBe('Your trades on Tue 1 Dec');
    expect(p.data).toMatchObject({
      kind: 'trade-summary',
      notificationId: inbox(db, 'b')[0].id,
      date: '2026-12-01',
      realizedNet: '85',
      charges: '15',
    });
    // And to an open app, through the API's sockets.
    expect(h.realtime.emitToUser).toHaveBeenCalledWith(
      'b',
      'notification',
      expect.objectContaining({ kind: 'trade-summary', read: false }),
    );
  });

  it('a summary for an earlier day (caught up after a break) goes to the inbox quietly', async () => {
    const db = trader();
    // Monday's fill makes Monday a day with a trade too.
    const h = harness(db);
    const r = await h.svc.runFor('2026-11-30', h.cal, NOW);
    expect(r.inApp.created).toBe(1);
    expect(inbox(db, 'b')[0].title).toBe('Your trades on Mon 30 Nov');
    expect(h.pushes).toHaveLength(0);
    expect(h.realtime.emitToUser).toHaveBeenCalledTimes(1);
  });

  it('a re-run makes no second inbox item and sends nothing again, on either channel', async () => {
    const db = trader({ tradeEmailsOptIn: true });
    const h = harness(db);
    const first = await h.svc.runFor(DAY, h.cal, NOW);
    const second = await h.svc.runFor(DAY, h.cal, NOW);
    expect(first).toMatchObject({
      email: { queued: 1 },
      inApp: { created: 1, existing: 0 },
    });
    expect(second).toMatchObject({
      email: { queued: 1 }, // the same job id again: BullMQ keeps one
      inApp: { created: 0, existing: 1 },
      failed: 0,
    });
    expect(inbox(db, 'b')).toHaveLength(1);
    expect(h.pushes).toHaveLength(2); // the first run's, to two phones
    expect(h.realtime.emitToUser).toHaveBeenCalledTimes(1);
    expect([...h.jobs.keys()]).toEqual(['trade-summary:b:2026-12-01']);
  });

  it('one person’s failure holds up nobody else, nor their own other channel', async () => {
    const db = new Db();
    db.users = [
      person('a', { tradeEmailsOptIn: true, tradeSummaryInApp: true }),
      person('c', { tradeSummaryInApp: true }),
    ];
    for (const id of ['a', 'c']) {
      db.orders.push(fill(id, 'BUY', 1, 100, inWindow('10:00')));
    }
    const h = harness(db);
    const real = PnlService.prototype.window.bind(h.pnl);
    h.pnlWindow.mockImplementation(async (userId, w, o) => {
      if (userId === 'a') throw new TypeError('bad row');
      return real(userId, w, o);
    });
    const r = await h.svc.runFor(DAY, h.cal, NOW);
    expect(r).toMatchObject({
      traded: 2,
      failed: 1,
      email: { queued: 1, failed: 0 }, // a's email still went
      inApp: { created: 1, failed: 1 }, // c's inbox item too
    });
    expect(inbox(db, 'c')).toHaveLength(1);
  });

  it('the database going away retries the run, and the retry sends nothing twice', async () => {
    const db = new Db();
    db.users = [
      person('a', { tradeSummaryInApp: true }),
      person('c', { tradeSummaryInApp: true }),
    ];
    for (const id of ['a', 'c']) {
      db.orders.push(fill(id, 'BUY', 1, 100, inWindow('10:00')));
    }
    const h = harness(db);
    const create = db.notification.create;
    let down = true;
    db.notification.create = async (args: Row) => {
      if (down && args.data.userId === 'c') {
        throw Object.assign(new Error("Can't reach database server"), {
          code: 'P1001',
        });
      }
      return create(args);
    };
    await expect(h.svc.runFor(DAY, h.cal, NOW)).rejects.toThrow(
      /retrying the run/,
    );
    expect(inbox(db, 'a')).toHaveLength(1); // a was not held up
    down = false;
    const retry = await h.svc.runFor(DAY, h.cal, NOW);
    expect(retry.inApp).toMatchObject({ created: 1, existing: 1, failed: 0 });
    expect(inbox(db, 'a')).toHaveLength(1);
    expect(inbox(db, 'c')).toHaveLength(1);
  });
});

describe('money in the notification', () => {
  it('whole rupees from ₹100, paise below, a real minus sign', () => {
    expect(shortInr(rupees(870.4))).toBe('₹870');
    expect(shortInr(rupees(123456.5))).toBe('₹1,23,457');
    expect(shortInr(rupees(40.25))).toBe('₹40.25');
    expect(shortInr(0n)).toBe('₹0.00');
    expect(signedShortInr(rupees(870))).toBe('+₹870');
    expect(signedShortInr(rupees(-12.4))).toBe('−₹12.40');
    expect(signedShortInr(0n)).toBe('₹0.00');
  });

  it('a loss reads as one', () => {
    const cal = calendar();
    const window = summaryWindow(cal, DAY);
    const { body } = inAppSummary(window, {
      window: { start: window.start, end: window.end },
      fills: 3,
      positions: [],
      realizedPositions: 1,
      winningPositions: 0,
      realizedGrossP: rupees(-1200),
      chargesP: rupees(34.5),
      realizedNetP: rupees(-1234.5),
      unrealizedP: 0n,
      netP: rupees(-1234.5),
    });
    expect(body).toBe('−₹1,235 net · 3 trades · ₹34.50 charges');
  });
});

// ─── The same numbers everywhere ──────────────────────────────────────────

describe('the summary’s numbers are GET /portfolio/pnl’s for the same window', () => {
  beforeEach(() => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask'] });
  });
  afterEach(() => jest.useRealTimers());

  /** Moves the engine (and its fill stamps) to an IST time. */
  function at(e: ReturnType<typeof engine>, ymd: string, hhmm: string) {
    const t = ist(ymd, hhmm);
    jest.setSystemTime(t);
    e.prisma.clock = t.getTime();
  }

  it('real order engine: email, in-app data and the API agree to the paisa', async () => {
    const e = engine();
    // Mon 19 Oct, before the cut: buy (in Monday's summary, not Tuesday's).
    at(e, '2026-10-19', '11:00');
    await e.trade('RELIANCE', 'NSE', OrderSide.BUY, 10);
    // Mon evening, after the cut: MCX (Tuesday's summary).
    at(e, '2026-10-19', '20:00');
    await e.trade('GOLDM04DEC26FUT', 'MCX', OrderSide.BUY, 3);
    // Tue 20 Oct: closes in cash, MCX and an option round trip.
    at(e, '2026-10-20', '11:00');
    e.prices['2885'] = 1_350;
    e.prices['575011'] = 161_250;
    await e.trade('RELIANCE', 'NSE', OrderSide.SELL, 4);
    await e.trade('GOLDM04DEC26FUT', 'MCX', OrderSide.SELL, 1);
    await e.trade('NIFTY29DEC2626000CE', 'NFO', OrderSide.BUY, 75);
    e.prices['40001'] = 95.5;
    await e.trade('NIFTY29DEC2626000CE', 'NFO', OrderSide.SELL, 75);
    // Tue evening, after the cut: Wednesday's summary.
    at(e, '2026-10-20', '17:00');
    e.prices['575011'] = 160_000;
    await e.trade('GOLDM04DEC26FUT', 'MCX', OrderSide.SELL, 1);
    expect(e.prisma.orders.filter((o) => o.status === 'FILLED')).toHaveLength(
      7,
    );

    // The rest of what the summary reads, on the engine's database.
    const db: any = e.prisma;
    db.user = {
      findMany: async ({ where }: Row) =>
        matches(
          {
            id: 'u1',
            emailAlias: 'u1@x.test',
            displayName: 'U1',
            tradeEmailsOptIn: true,
            tradeSummaryInApp: true,
            status: 'ACTIVE',
          },
          where,
        )
          ? [
              {
                id: 'u1',
                emailAlias: 'u1@x.test',
                displayName: 'U1',
              },
            ]
          : [],
    };
    db.order.groupBy = async ({ where }: Row) =>
      [
        ...new Set(
          (await db.order.findMany({ where })).map((o: Row) => o.userId),
        ),
      ].map((userId) => ({ userId }));
    db.position.count = async (args: Row) =>
      (await db.position.findMany(args)).length;
    const created: Row[] = [];
    const notifier = {
      createOnce: async (userId: string, key: string, input: Row) => {
        created.push({ userId, key, ...input });
        return { id: 'n1' };
      },
    };
    const { mail } = mailService();
    const enqueue = jest.spyOn(mail, 'enqueue');
    const pnl = new PnlService(db);
    const cal = calendar();
    const svc = new TradeSummaryService(
      db,
      mail,
      { calendar: () => cal } as never,
      { client: { get: async () => null, set: async () => 'OK' } } as never,
      mailService().cfg,
      { add: async () => ({}) } as never,
      pnl,
      notifier,
    );
    const r = await svc.runFor('2026-10-20', cal, ist('2026-10-20', '16:00'));
    expect(r).toMatchObject({ traded: 1, queued: 1, inApp: { created: 1 } });
    expect(enqueue).toHaveBeenCalledTimes(1);

    const window = summaryWindow(cal, '2026-10-20');
    const portfolio = new PortfolioService(
      db,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      pnl,
    );
    const api = await portfolio.getPnl('u1', {
      start: new Date(window.start),
      end: new Date(window.end),
    });
    expect(api.period).toBe('window');
    const data = created[0].data as Row;
    // In-app data == the API, field for field.
    for (const k of ['realizedGross', 'charges', 'realizedNet', 'fills']) {
      expect(data[k]).toBe((api as Row)[k]);
    }
    expect(data).toMatchObject({
      start: api.from,
      end: api.to,
      realizedPositions: api.realizedPositions,
      winningPositions: api.winningPositions,
      positions: api.positions.length,
    });
    // Tuesday's window: Monday evening's MCX buy and Tuesday's four day
    // fills; not Monday morning's buy, not Tuesday evening's sell.
    expect(data.fills).toBe(5);
    const windowFees = e.prisma.orders
      .filter(
        (o) =>
          o.filledAt >= new Date(window.start) &&
          o.filledAt < new Date(window.end),
      )
      .reduce((s, o) => s + Number(o.feesP), 0);
    expect(Math.round(data.charges * 100)).toBe(windowFees);
    // RELIANCE 4 × (1,350 − 1,300) + GOLDM 1 × (161,250 − 160,000)
    // + CE 75 × (95.5 − 120).
    expect(data.realizedGross).toBe(200 + 1_250 - 1_837.5);
    // The email's numbers are the same ones.
    const email = await svc.build('u1', window);
    expect(Number(email!.grossRealizedP) / 100).toBe(api.realizedGross);
    expect(Number(email!.chargesP) / 100).toBe(api.charges);
    expect(Number(email!.netRealizedP) / 100).toBe(api.realizedNet);
    expect(email!.trades).toHaveLength(api.fills);
  });
});

// ─── The email points at the new setting ─────────────────────────────────

describe('the summary email', () => {
  it('says where to turn it off: Settings › Daily trade summary › Email', async () => {
    const db = new Db();
    db.users = [person('b', { tradeEmailsOptIn: true })];
    db.orders = [fill('b', 'BUY', 1, 100, inWindow('10:00'))];
    const h = harness(db);
    const s = await h.svc.build('b', summaryWindow(h.cal, DAY));
    const msg = renderTradeSummary(
      mailService().mail,
      { to: 'b@x.test', name: null },
      s!,
    );
    expect(msg.html).toContain(
      'You get this email because Settings › Daily trade summary › Email is on in the app.',
    );
    expect(msg.text).toContain(
      'You get this email because Settings › Daily trade summary › Email is on in the app.',
    );
  });
});

// ─── Wiring ───────────────────────────────────────────────────────────────

describe('wiring', () => {
  async function build(withNotifier: boolean) {
    const notifier = { createOnce: jest.fn() };
    const moduleRef = await Test.createTestingModule({
      providers: [
        TradeSummaryService,
        { provide: PrismaService, useValue: {} },
        { provide: MailService, useValue: {} },
        { provide: HolidaysService, useValue: {} },
        { provide: RedisService, useValue: {} },
        { provide: ConfigService, useValue: { get: () => ({}) } },
        { provide: getQueueToken(QUEUES.tradeSummary), useValue: {} },
        { provide: PnlService, useValue: {} },
        ...(withNotifier
          ? [
              { provide: NotificationsService, useValue: notifier },
              { provide: SUMMARY_NOTIFIER, useExisting: NotificationsService },
            ]
          : []),
      ],
    }).compile();
    return moduleRef.get(TradeSummaryService);
  }

  it('Nest hands the summary the P&L and NotificationsService (through the token)', async () => {
    const svc = await build(true);
    expect((svc as any).inAppReady).toBe(true);
    expect((svc as any).notifications.createOnce).toBeDefined();
  });

  it('and still builds it (email only) without them', async () => {
    const svc = await build(false);
    expect((svc as any).inAppReady).toBe(false);
  });

  it('the worker provides them, without loading the notifications module', () => {
    const providers =
      (Reflect.getMetadata(
        MODULE_METADATA.PROVIDERS,
        WorkerModule,
      ) as unknown[]) ?? [];
    const imports =
      (Reflect.getMetadata(
        MODULE_METADATA.IMPORTS,
        WorkerModule,
      ) as unknown[]) ?? [];
    expect(providers).toContain(NotificationsService);
    expect(providers).toContain(RealtimeBusService);
    expect(providers).toContain(TradeSummaryService);
    expect(providers).toContainEqual({
      provide: SUMMARY_NOTIFIER,
      useExisting: NotificationsService,
    });
    expect(imports).toContain(PnlModule);
    expect(
      imports.some(
        (m) => (m as { name?: string })?.name === 'NotificationsModule',
      ),
    ).toBe(false);
  });
});
