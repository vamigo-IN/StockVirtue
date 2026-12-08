/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument, @typescript-eslint/require-await */
// ^ supertest bodies are untyped JSON; fakes mirror async upstream APIs.
import {
  createServer,
  get as httpGet,
  IncomingHttpHeaders,
  IncomingMessage,
  Server,
} from 'node:http';
import { AddressInfo } from 'node:net';
import {
  Global,
  INestApplication,
  Module,
  ValidationPipe,
  VERSION_NEUTRAL,
  VersioningType,
} from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { AuditModule } from '../src/audit/audit.module';
import { grantStaffRole } from '../src/cli/grant-staff-role';
import { AllExceptionsFilter } from '../src/common/all-exceptions.filter';
import { hashPassword } from '../src/common/password';
import configuration from '../src/config/configuration';
import { IpoService } from '../src/ipo/ipo.service';
import { MailService } from '../src/mail/mail.service';
import { MarketClock } from '../src/market-display/market-clock';
import { MarketDisplayModule } from '../src/market-display/market-display.module';
import { MarketSnapshotService } from '../src/market-display/market-snapshot.service';
import { MarketStreamService } from '../src/market-display/market-stream.service';
import { CompanyDirectoryService } from '../src/market/company-directory.service';
import { HolidaysService } from '../src/market/holidays.service';
import { MarketService } from '../src/market/market.service';
import { ScripMasterService } from '../src/market/scrip-master.service';
import { NewsroomModule } from '../src/newsroom/newsroom.module';
import { PrismaModule } from '../src/prisma/prisma.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { RbacModule } from '../src/rbac/rbac.module';
import { RedisModule } from '../src/redis/redis.module';
import { RedisService } from '../src/redis/redis.service';
import { SmartApiService } from '../src/smartapi/smartapi.service';
import { StaffModule } from '../src/staff/staff.module';
import { StorageModule } from '../src/storage/storage.module';
import { SmartApiWsService } from '../src/ticks/smartapi-ws.service';
import { TickBusService } from '../src/ticks/tick-bus.service';
import { PublishedTick } from '../src/ticks/tick.types';

/**
 * Phase 6: the public market API, data licence, curated list, ticker and
 * widgets, against real Postgres + Redis and a fake broker. Only `Date` is
 * faked (trading hours decide the labels). Local only:
 *
 *   E2E_ALLOW_DB_RESET=1 DATABASE_URL=postgresql://sv:svtest@localhost:55432/sv \
 *   REDIS_PORT=56379 npx jest --config ./test/jest-e2e.json market-display
 */
const allowed =
  process.env.E2E_ALLOW_DB_RESET === '1' &&
  /@(localhost|127\.0\.0\.1):\d+\//.test(process.env.DATABASE_URL ?? '');
const describeDb = allowed ? describe : describe.skip;
jest.setTimeout(60_000);

const PW = 'correct-horse-battery';
const SITE_KEY = 'e2e-site-key';
/** Tuesday 3 Nov 2026, 10:30 IST: markets open. */
const OPEN = new Date('2026-11-03T05:00:00Z');
/** The same day at 20:00 IST: equities and currencies closed. */
const CLOSED = new Date('2026-11-03T14:30:00Z');

// ── A tiny fake market ────────────────────────────────────────────────────

const TOKENS: Record<
  string,
  { token: string; type: string; symbol: string; price: number }
> = {
  'NSE:NIFTY': {
    token: '99926000',
    type: 'AMXIDX',
    symbol: 'Nifty 50',
    price: 24_000,
  },
  'BSE:SENSEX': {
    token: '99919000',
    type: 'AMXIDX',
    symbol: 'SENSEX',
    price: 80_000,
  },
  'NSE:BANKNIFTY': {
    token: '99926009',
    type: 'AMXIDX',
    symbol: 'Nifty Bank',
    price: 52_000,
  },
  'NSE:NIFTY IT': {
    token: '99926008',
    type: 'AMXIDX',
    symbol: 'Nifty IT',
    price: 40_000,
  },
  'NSE:FINNIFTY': {
    token: '99926037',
    type: 'AMXIDX',
    symbol: 'Nifty Fin Service',
    price: 23_500,
  },
  'NSE:NIFTYNXT50': {
    token: '99926013',
    type: 'AMXIDX',
    symbol: 'Nifty Next 50',
    price: 68_000,
  },
  'NSE:INDIA VIX': {
    token: '99926017',
    type: 'AMXIDX',
    symbol: 'India VIX',
    price: 14,
  },
  'NSE:NIFTY AUTO': {
    token: '99926029',
    type: 'AMXIDX',
    symbol: 'Nifty Auto',
    price: 21_000,
  },
  'NSE:NIFTY METAL': {
    token: '99926030',
    type: 'AMXIDX',
    symbol: 'Nifty Metal',
    price: 9_000,
  },
  'NSE:RELIANCE': {
    token: '2885',
    type: '',
    symbol: 'RELIANCE-EQ',
    price: 1_400,
  },
  'NSE:HDFCBANK': {
    token: '1333',
    type: '',
    symbol: 'HDFCBANK-EQ',
    price: 1_700,
  },
  'NSE:TCS': { token: '11536', type: '', symbol: 'TCS-EQ', price: 3_900 },
  'NSE:INFY': { token: '1594', type: '', symbol: 'INFY-EQ', price: 1_850 },
  'NSE:ICICIBANK': {
    token: '4963',
    type: '',
    symbol: 'ICICIBANK-EQ',
    price: 1_300,
  },
  'NSE:WIPRO': { token: '3787', type: '', symbol: 'WIPRO-EQ', price: 300 },
  'MCX:GOLD': {
    token: '440001',
    type: 'FUTCOM',
    symbol: 'GOLD05DEC26FUT',
    price: 78_000,
  },
  'MCX:SILVER': {
    token: '440002',
    type: 'FUTCOM',
    symbol: 'SILVER05DEC26FUT',
    price: 95_000,
  },
  'MCX:CRUDEOIL': {
    token: '440003',
    type: 'FUTCOM',
    symbol: 'CRUDEOIL19NOV26FUT',
    price: 6_000,
  },
  'MCX:NATURALGAS': {
    token: '440004',
    type: 'FUTCOM',
    symbol: 'NATURALGAS24NOV26FUT',
    price: 250,
  },
  'CDS:USDINR': {
    token: '1100',
    type: 'FUTCUR',
    symbol: 'USDINR26NOVFUT',
    price: 84.1234,
  },
  'CDS:EURINR': {
    token: '1101',
    type: 'FUTCUR',
    symbol: 'EURINR26NOVFUT',
    price: 91.5,
  },
};
const byToken = new Map(
  Object.entries(TOKENS).map(([ref, t]) => [t.token, { ref, ...t }]),
);
const inst = (ref: string) => {
  const t = TOKENS[ref];
  if (!t) return null;
  const [exchange, name] = ref.split(':');
  return {
    token: t.token,
    name,
    symbol: t.symbol,
    exchange,
    instrumentType: t.type,
    expiry: t.type.startsWith('FUT') ? '26NOV2026' : null,
    lotSize: 1,
    tickSize: 0.05,
    isEquity: t.type === '',
  };
};
const scrip = {
  isReady: () => true,
  getEquity: (s: string, ex = 'NSE') =>
    TOKENS[`${ex}:${s.toUpperCase()}`]?.type === ''
      ? inst(`${ex}:${s.toUpperCase()}`)
      : null,
  getInstrument: (s: string, ex: string) => inst(`${ex}:${s.toUpperCase()}`),
  getNearestFuture: (s: string, ex: string) => inst(`${ex}:${s.toUpperCase()}`),
  searchEquities: () => [inst('NSE:WIPRO')],
  searchInstruments: () => [inst('NSE:NIFTY AUTO')],
  // No share-typed index code rows in this universe (N1, R7).
  indexTwin: () => null,
};
let quoteCalls = 0;
const smartapi = {
  getMultiQuote: async (groups: Record<string, string[]>) => {
    quoteCalls++;
    return Object.entries(groups).flatMap(([exchange, tokens]) =>
      tokens.map((token) => {
        const t = byToken.get(token)!;
        return {
          exchange,
          tradingSymbol: t.symbol,
          symbolToken: token,
          ltp: t.price,
          open: t.price * 0.995,
          high: t.price * 1.01,
          low: t.price * 0.99,
          close: t.price * 0.98,
          tradeVolume: 1000,
        };
      }),
    );
  },
};
const wsRefs: string[] = [];
const ws = {
  addRef: async (ex: string, token: string) =>
    void wsRefs.push(`${ex}:${token}`),
  removeRef: async () => undefined,
  isConnected: () => false,
  stats: () => ({ connected: false }),
};
const tickHandlers: ((t: PublishedTick) => void)[] = [];
const bus = {
  onTick: (h: (t: PublishedTick) => void) => {
    tickHandlers.push(h);
    return () => undefined;
  },
  publish: async () => undefined,
};
const quoteRow = (ref: string) => {
  const t = TOKENS[ref];
  return {
    symbol: ref.split(':')[1],
    ltp: t.price,
    open: t.price,
    high: t.price,
    low: t.price,
    close: t.price * 0.98,
    tradeVolume: 5000,
  };
};
const market = {
  getQuotes: async (symbols: string[], exchange: string) => ({
    exchange,
    quotes: symbols
      .filter((s) => TOKENS[`${exchange}:${s.toUpperCase()}`])
      .map((s) => quoteRow(`${exchange}:${s.toUpperCase()}`)),
    fetchedAt: new Date(clockNow).toISOString(),
  }),
  getMovers: async (segment: string, type: string, limit: number) => ({
    segment,
    type,
    results: ['NSE:INFY', 'NSE:TCS', 'NSE:RELIANCE']
      .slice(0, limit)
      .map(quoteRow),
    fetchedAt: new Date(clockNow).toISOString(),
  }),
  runScanner: async (_type: string, limit: number) => ({
    results: ['NSE:HDFCBANK', 'NSE:ICICIBANK'].slice(0, limit).map(quoteRow),
    fetchedAt: new Date(clockNow).toISOString(),
  }),
  getCandles: async (symbol: string, exchange: string, interval: string) => {
    const day = 86_400_000;
    const base = Date.parse('2026-10-01T03:45:00Z');
    const count = interval === 'ONE_DAY' ? 25 : 30;
    const step = interval === 'ONE_DAY' ? day : 5 * 60_000;
    const start =
      interval === 'ONE_DAY' ? base : Date.parse('2026-11-03T03:45:00Z');
    return {
      symbol,
      tradingsymbol: symbol,
      exchange,
      symboltoken: '1',
      interval,
      candles: Array.from({ length: count }, (_, i) => ({
        t: new Date(start + i * step).toISOString(),
        o: 100 + i,
        h: 102 + i,
        l: 99 + i,
        c: 101 + i,
        v: 10,
      })),
    };
  },
  search: () => [],
};
const ipo = {
  getBoard: async () => ({
    available: true,
    fetchedAt: new Date(clockNow).toISOString(),
    open: [
      {
        symbol: 'NEWCO',
        companyName: 'New Co',
        segment: 'MAINBOARD',
        priceRange: '₹100 – ₹110',
        priceBandLow: 100,
        priceBandHigh: 110,
        issueSize: 1,
        openDate: '2026-11-02',
        closeDate: '2026-11-04',
        subscription: 2.5,
      },
    ],
    upcoming: [],
    listingSoon: [],
    recentlyListed: [
      {
        symbol: 'OLDCO',
        companyName: 'Old Co',
        segment: 'MAINBOARD',
        issuePrice: 100,
        listingDate: '2026-10-20',
        tradeable: true,
        exchange: 'NSE',
        tradingsymbol: 'OLDCO-EQ',
        symboltoken: '9',
        ltp: 130,
        dayChangePct: 1.2,
        gainPct: 30,
      },
    ],
  }),
};

class FakeMail {
  codes: { to: string; code: string }[] = [];
  async sendStaffLoginCode(to: string, code: string) {
    this.codes.push({ to, code });
  }
  async sendStaffInvitation() {}
  lastCode(to: string): string {
    const hit = [...this.codes].reverse().find((c) => c.to === to);
    if (!hit) throw new Error(`no code mailed to ${to}`);
    return hit.code;
  }
}
const mail = new FakeMail();

@Global()
@Module({
  providers: [{ provide: MailService, useValue: mail }],
  exports: [MailService],
})
class FakeMailModule {}

/** Market time (trading sessions, price ages): moved by the tests. */
let clockNow = OPEN.getTime();
const refreshes: { headers: IncomingHttpHeaders; body: string }[] = [];
let website: Server;
const doc = (...blocks: unknown[]) => ({ type: 'doc', content: blocks });
const para = (text: string) => ({
  type: 'paragraph',
  content: [{ type: 'text', text }],
});
const widget = (w: string, config: unknown, widgetId?: string) => ({
  type: 'marketWidget',
  attrs: { widget: w, v: 1, config, ...(widgetId ? { widgetId } : {}) },
});

describeDb('market display (real Postgres + Redis, fake broker)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let redis: RedisService;
  let feed: MarketSnapshotService;
  let http: () => ReturnType<typeof request>;
  const tokens: Record<string, string> = {};
  let marketsId = '';

  async function makeStaff(email: string, role: string, name: string) {
    await prisma.user.create({
      data: {
        emailAlias: email,
        passwordHash: await hashPassword(PW),
        emailVerified: true,
        displayName: name,
      },
    });
    await grantStaffRole(prisma, { email, roleKey: role, displayName: name });
  }
  async function signIn(email: string) {
    const login = await http()
      .post('/api/v1/staff/auth/login')
      .send({ email, password: PW })
      .expect(200);
    const verified = await http()
      .post('/api/v1/staff/auth/verify')
      .send({ challengeId: login.body.challengeId, code: mail.lastCode(email) })
      .expect(200);
    return verified.body.token as string;
  }
  const as = (who: string) => {
    const t = tokens[who];
    return {
      get: (url: string) => http().get(url).set('x-staff-session', t),
      post: (url: string) => http().post(url).set('x-staff-session', t),
      put: (url: string) => http().put(url).set('x-staff-session', t),
      patch: (url: string) => http().patch(url).set('x-staff-session', t),
      del: (url: string) => http().delete(url).set('x-staff-session', t),
    };
  };
  const web = (url: string) =>
    http().get(url).set('x-site-admin-key', SITE_KEY);
  const M = (rest: string) => `/api/v1/market${rest}`;
  const A = (id: string, rest = '') => `/api/v1/staff/articles/${id}${rest}`;
  const msg = (res: request.Response) =>
    (res.body.message?.message ?? res.body.message) as string;
  const at = (d: Date) => (clockNow = d.getTime());
  async function version(id: string) {
    return (await as('chief').get(A(id)).expect(200)).body.version as number;
  }
  async function publish(id: string) {
    await as('editor')
      .post(A(id, '/submit'))
      .send({ version: await version(id) })
      .expect(200);
    await as('chief')
      .post(A(id, '/publish'))
      .send({ version: await version(id) })
      .expect(200);
  }
  async function story(title: string, blocks: unknown[], extra: object = {}) {
    const created = await as('editor')
      .post('/api/v1/staff/articles')
      .send({ title, categoryId: marketsId })
      .expect(201);
    const res = await as('editor')
      .patch(A(created.body.id))
      .send({
        version: 1,
        summary: `${title}.`,
        content: doc(para(`${title}.`), ...blocks),
        ...extra,
      });
    return {
      id: created.body.id as string,
      slug: created.body.slug as string,
      res,
    };
  }

  beforeAll(async () => {
    website = createServer((req, res) => {
      let body = '';
      req.on('data', (c: Buffer) => (body += c.toString()));
      req.on('end', () => {
        refreshes.push({ headers: req.headers, body });
        res.writeHead(200).end('{}');
      });
    });
    await new Promise<void>((r) => website.listen(0, '127.0.0.1', r));
    process.env.NODE_ENV = 'test';
    process.env.REDIS_HOST ??= 'localhost';
    process.env.JWT_ACCESS_SECRET ??= 'e2e-access-secret-0123456789-abcdefghij';
    process.env.MEDIA_STORAGE_DRIVER = 'none';
    process.env.SITE_ADMIN_KEY = SITE_KEY;
    process.env.SITE_REVALIDATE_URL = `http://127.0.0.1:${(website.address() as AddressInfo).port}/api/revalidate`;

    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          load: [configuration],
          ignoreEnvFile: true,
        }),
        PrismaModule,
        RedisModule,
        FakeMailModule,
        RbacModule,
        AuditModule,
        StorageModule,
        StaffModule,
        NewsroomModule,
        MarketDisplayModule,
      ],
    })
      .overrideProvider(MarketClock)
      .useValue({ now: () => clockNow })
      .overrideProvider(ScripMasterService)
      .useValue(scrip)
      .overrideProvider(SmartApiService)
      .useValue(smartapi)
      .overrideProvider(SmartApiWsService)
      .useValue(ws)
      .overrideProvider(TickBusService)
      .useValue(bus)
      .overrideProvider(MarketService)
      .useValue(market)
      .overrideProvider(IpoService)
      .useValue(ipo)
      .overrideProvider(HolidaysService)
      .useValue({ getCachedHolidayDates: () => new Set<string>() })
      .overrideProvider(CompanyDirectoryService)
      .useValue({ nameFor: (s: string) => `${s.toUpperCase()} Ltd` })
      .compile();
    app = moduleRef.createNestApplication();
    app.setGlobalPrefix('api');
    app.enableVersioning({
      type: VersioningType.URI,
      defaultVersion: VERSION_NEUTRAL,
    });
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    app.useGlobalFilters(new AllExceptionsFilter());
    prisma = app.get(PrismaService);
    redis = app.get(RedisService);
    feed = app.get(MarketSnapshotService);
    await prisma.$executeRawUnsafe(
      'TRUNCATE "audit_logs", "staff_invitations", "user_roles", "staff_profiles", "users", "news_articles", "news_categories", "news_tags", "news_authors", "media_assets", "site_config", "market_widgets", "market_quotes", "market_instruments", "market_data_sources" CASCADE',
    );
    await prisma.role.deleteMany({ where: { isSystem: false } });
    await redis.client.flushdb();
    await app.init();
    http = () => request(app.getHttpServer());

    await makeStaff('chief@sv.test', 'SUPER_ADMIN', 'Aditi Rao');
    await makeStaff('editor@sv.test', 'EDITOR', 'Rahul Verma');
    await makeStaff('writer@sv.test', 'CONTENT_WRITER', 'Neha Kapoor');
    for (const who of ['chief', 'editor', 'writer'])
      tokens[who] = await signIn(`${who}@sv.test`);
    marketsId = (
      await as('chief')
        .post('/api/v1/staff/categories')
        .send({ name: 'Markets' })
        .expect(201)
    ).body.id;
    await feed.reload();
  });

  beforeEach(async () => {
    const keys = await redis.client.keys('*rl*');
    if (keys.length) await redis.client.del(...keys);
  });

  afterAll(async () => {
    await app?.close();
    await new Promise((r) => website?.close(r));
  });

  it('seeds the licence and a curated list, and subscribes it once (no currency ticks)', async () => {
    const source = await prisma.marketDataSource.findUniqueOrThrow({
      where: { key: 'angel-one' },
    });
    // Both start hooks need this row; whichever runs first, it is complete.
    expect(source).toMatchObject({
      webRight: 'LIVE',
      appRight: 'LIVE',
      delayMinutes: 15,
      attribution: 'NSE, BSE, MCX and NSE currency data',
    });
    expect(await prisma.marketInstrument.count()).toBe(18);
    expect(wsRefs).toContain('NSE:99926000');
    expect(wsRefs).toContain('MCX:440001');
    expect(wsRefs.some((r) => r.startsWith('CDS:'))).toBe(false);
  });

  it('labels every price with its time and LIVE / DELAYED / EOD, per the licence', async () => {
    const snap = await web(M('/snapshot')).expect(200);
    expect(snap.headers['cache-control']).toMatch(/max-age=5/);
    expect(snap.body).toMatchObject({
      right: 'LIVE',
      sessions: { equity: true, commodity: true, currency: true },
    });
    expect(snap.body.attribution).toBe('NSE, BSE, MCX and NSE currency data');
    const nifty = snap.body.instruments.find(
      (i: { ref: string }) => i.ref === 'NSE:NIFTY',
    );
    expect(nifty).toMatchObject({
      kind: 'INDEX',
      name: 'Nifty 50',
      ltp: 24000,
      label: 'LIVE',
      changePct: 2.04,
    });
    expect(Date.parse(nifty.asOf)).toBe(OPEN.getTime());
    const usd = snap.body.instruments.find(
      (i: { ref: string }) => i.ref === 'CDS:USDINR',
    );
    expect(usd).toMatchObject({
      ltp: 84.1234,
      contract: 'USDINR26NOVFUT',
      label: 'LIVE',
    });

    // A live tick moves the price and its time.
    at(new Date(OPEN.getTime() + 60_000));
    tickHandlers.forEach((h) =>
      h({
        exchange: 'NSE',
        exchangeType: 1,
        token: '99926000',
        ltp: 24120.55,
        ts: OPEN.getTime() + 59_000,
      }),
    );
    await as('chief')
      .put('/api/v1/staff/market/source')
      .send({ attribution: 'NSE, BSE, MCX via Angel One' })
      .expect(200);
    const fresh = (await web(M('/snapshot')).expect(200)).body.instruments.find(
      (i: { ref: string }) => i.ref === 'NSE:NIFTY',
    );
    expect(fresh).toMatchObject({
      ltp: 24120.55,
      label: 'LIVE',
      asOf: new Date(OPEN.getTime() + 59_000).toISOString(),
    });

    // EOD rights while the market is open: the previous close, no change figures.
    await as('chief')
      .put('/api/v1/staff/market/source')
      .send({ webRight: 'EOD' })
      .expect(200);
    const eod = (await web(M('/snapshot')).expect(200)).body.instruments.find(
      (i: { ref: string }) => i.ref === 'NSE:NIFTY',
    );
    expect(eod).toMatchObject({ label: 'EOD', ltp: 23520, change: null });

    // DELAYED: the price from 15 minutes ago, once the feed has that history.
    await as('chief')
      .put('/api/v1/staff/market/source')
      .send({ webRight: 'DELAYED' })
      .expect(200);
    at(new Date(OPEN.getTime() + 17 * 60_000));
    tickHandlers.forEach((h) =>
      h({
        exchange: 'NSE',
        exchangeType: 1,
        token: '99926000',
        ltp: 24300,
        ts: clockNow,
      }),
    );
    const delayed = (
      await web(M('/snapshot')).expect(200)
    ).body.instruments.find((i: { ref: string }) => i.ref === 'NSE:NIFTY');
    expect(delayed.label).toBe('DELAYED');
    expect(delayed.ltp).not.toBe(24300);

    // Anyone without the site key gets the stricter of web and app.
    await as('chief')
      .put('/api/v1/staff/market/source')
      .send({ webRight: 'LIVE', appRight: 'OFF' })
      .expect(200);
    expect((await http().get(M('/snapshot')).expect(200)).body).toMatchObject({
      right: 'OFF',
      instruments: [],
    });
    expect((await web(M('/snapshot')).expect(200)).body.right).toBe('LIVE');
    await as('chief')
      .put('/api/v1/staff/market/source')
      .send({ appRight: 'LIVE' })
      .expect(200);

    // After hours, prices are end-of-day, timed at the last trade.
    at(CLOSED);
    const closed = (await web(M('/snapshot')).expect(200)).body;
    expect(closed.sessions).toMatchObject({ equity: false, currency: false });
    const n = closed.instruments.find(
      (i: { ref: string }) => i.ref === 'NSE:NIFTY',
    );
    expect(n.label).toBe('EOD');
    at(OPEN);

    // Editors can't change the licence; every change is audited.
    await as('writer')
      .put('/api/v1/staff/market/source')
      .send({ webRight: 'OFF' })
      .expect(403);
    expect(
      await prisma.auditLog.count({
        where: { action: 'market.source.update' },
      }),
    ).toBeGreaterThanOrEqual(5);
    // The website is asked to refresh its market pages (debounced ~1 s).
    const tagsSent = () =>
      refreshes.flatMap((r) => JSON.parse(r.body).tags as string[]);
    for (let i = 0; i < 40 && !tagsSent().includes('market'); i++) {
      await new Promise((r) => setTimeout(r, 100));
    }
    expect(tagsSent()).toContain('market');
  });

  it('manages the curated list within its cap', async () => {
    await as('writer')
      .post('/api/v1/staff/market/instruments')
      .send({
        kind: 'INDEX',
        exchange: 'NSE',
        symbol: 'NIFTY AUTO',
        name: 'Nifty Auto',
      })
      .expect(403);
    const bad = await as('chief')
      .post('/api/v1/staff/market/instruments')
      .send({ kind: 'INDEX', exchange: 'NSE', symbol: 'RELIANCE', name: 'x' })
      .expect(400);
    expect(msg(bad)).toMatch(/isn’t a listed index/);
    const wrongEx = await as('chief')
      .post('/api/v1/staff/market/instruments')
      .send({
        kind: 'COMMODITY',
        exchange: 'NSE',
        symbol: 'GOLD',
        name: 'Gold',
      })
      .expect(400);
    expect(msg(wrongEx)).toMatch(/Commodities come from MCX/);
    const auto = await as('chief')
      .post('/api/v1/staff/market/instruments')
      .send({
        kind: 'INDEX',
        exchange: 'NSE',
        symbol: 'nifty auto',
        name: 'Nifty Auto',
        inTicker: true,
      })
      .expect(201);
    expect(auto.body).toMatchObject({ symbol: 'NIFTY AUTO', position: 18 });
    await as('chief')
      .post('/api/v1/staff/market/instruments')
      .send({
        kind: 'INDEX',
        exchange: 'NSE',
        symbol: 'NIFTY AUTO',
        name: 'Again',
      })
      .expect(409);

    const list = (
      await as('editor').get('/api/v1/staff/market/instruments').expect(200)
    ).body as { id: string }[];
    const reversed = list.map((i) => i.id).reverse();
    const reordered = await as('chief')
      .put('/api/v1/staff/market/instruments/order')
      .send({ ids: reversed })
      .expect(200);
    expect(reordered.body[0].id).toBe(auto.body.id);

    // The cap: fill up to 60 enabled, then one more is refused.
    const rows = Array.from({ length: 60 - 19 }, (_, i) => ({
      kind: 'STOCK' as const,
      exchange: 'NSE',
      symbol: `FILL${i}`,
      name: `Fill ${i}`,
      sourceKey: 'angel-one',
      position: 100 + i,
    }));
    await prisma.marketInstrument.createMany({ data: rows });
    const full = await as('chief')
      .post('/api/v1/staff/market/instruments')
      .send({ kind: 'STOCK', exchange: 'NSE', symbol: 'WIPRO', name: 'Wipro' })
      .expect(409);
    expect(msg(full)).toMatch(/up to 60 active instruments/);
    await prisma.marketInstrument.deleteMany({
      where: { symbol: { startsWith: 'FILL' } },
    });

    await as('chief')
      .patch(`/api/v1/staff/market/instruments/${auto.body.id}`)
      .send({ isEnabled: false })
      .expect(200);
    const snap = (await web(M('/snapshot')).expect(200)).body;
    expect(
      snap.instruments.find((i: { ref: string }) => i.ref === 'NSE:NIFTY AUTO'),
    ).toBeUndefined();
    await as('chief')
      .patch(`/api/v1/staff/market/instruments/${auto.body.id}`)
      .send({ isEnabled: true })
      .expect(200);
  });

  it('runs the ticker from its saved settings', async () => {
    const def = await as('editor')
      .get('/api/v1/staff/market/ticker')
      .expect(200);
    expect(def.body).toMatchObject({
      version: 0,
      config: {
        enabled: true,
        placement: 'news_and_site',
        show: { percent: true },
      },
    });
    const settings = {
      version: 0,
      enabled: true,
      placement: 'news',
      speed: 'fast',
      direction: 'right',
      theme: 'light',
      show: { change: true, percent: true, labels: false },
      nameStyle: 'symbol',
      mobile: 'hide',
      marketClosed: 'hide',
    };
    await as('editor')
      .put('/api/v1/staff/market/ticker')
      .send(settings)
      .expect(403);
    await as('chief')
      .put('/api/v1/staff/market/ticker')
      .send(settings)
      .expect(200);
    await as('chief')
      .put('/api/v1/staff/market/ticker')
      .send(settings)
      .expect(409);
    const ticker = (await web(M('/ticker')).expect(200)).body;
    expect(ticker.config).toMatchObject({
      placement: 'news',
      speed: 'fast',
      nameStyle: 'symbol',
    });
    expect(ticker.items.map((i: { ref: string }) => i.ref)).toContain(
      'NSE:NIFTY',
    );
    expect(ticker.items.map((i: { ref: string }) => i.ref)).not.toContain(
      'NSE:ICICIBANK',
    );
    at(new Date('2026-11-07T06:00:00Z')); // Saturday: everything closed
    expect((await web(M('/ticker')).expect(200)).body.items).toEqual([]);
    at(OPEN);
  });

  it('checks widgets on save, indexes their stocks, and serves them as blocks', async () => {
    const bad = await story('Bad widget', [widget('stock_quote', {})]);
    expect(bad.res.status).toBe(400);
    expect(msg(bad.res)).toBe('Stock quote: Choose a stock.');
    const unknown = await story('Unknown stock', [
      widget('stock_quote', { symbol: 'NSE:NOPE' }),
    ]);
    expect(msg(unknown.res)).toBe('NOPE isn’t a listed NSE stock.');
    const notCurated = await story('Not curated', [
      widget('index_quote', { symbol: 'NSE:NIFTY PHARMA' }),
    ]);
    expect(msg(notCurated.res)).toMatch(
      /NIFTY PHARMA isn’t on the market list/,
    );
    const script = await story('Script', [
      {
        type: 'marketWidget',
        attrs: {
          widget: 'promo_banner',
          config: {
            headline: 'x',
            ctaLabel: 'Go',
            ctaUrl: 'javascript:alert(1)',
          },
        },
      },
    ]);
    expect(msg(script.res)).toMatch(/must link to a web address/);

    // A saved widget, used by reference.
    const preset = await as('editor')
      .post('/api/v1/staff/widgets')
      .send({
        name: 'F&O warning',
        type: 'risk_disclaimer',
        config: { variant: 'derivatives' },
      })
      .expect(201);
    await as('writer')
      .post('/api/v1/staff/widgets')
      .send({ name: 'x', type: 'risk_disclaimer', config: {} })
      .expect(403);

    const s = await story(
      'Wipro rallies',
      [
        widget('stock_quote', { symbol: 'nse:wipro', refresh: 5 }),
        para('Middle paragraph.'),
        widget('key_takeaways', { items: ['Deal wins', 'Margins up'] }),
        widget('related_stocks', {}),
        widget('risk_disclaimer', { variant: 'general' }, preset.body.id),
      ],
      { stocks: [{ exchange: 'NSE', symbol: 'INFY' }] },
    );
    expect(s.res.status).toBe(200);
    const indexed = await prisma.newsWidgetInstance.findMany({
      where: { articleId: s.id },
      orderBy: { position: 'asc' },
    });
    expect(indexed.map((w) => w.type)).toEqual([
      'stock_quote',
      'key_takeaways',
      'related_stocks',
      'risk_disclaimer',
    ]);
    expect(indexed[0].symbols).toEqual(['NSE:WIPRO']);
    expect(indexed[3].widgetId).toBe(preset.body.id);

    // Not published yet: the public may not quote WIPRO; the preview may.
    const before = (await web(M('/quotes?symbols=NSE:WIPRO')).expect(200)).body;
    expect(before.missing).toEqual(['NSE:WIPRO']);
    const preview = (
      await as('writer')
        .get('/api/v1/staff/market/preview/quotes?symbols=NSE:WIPRO')
        .expect(200)
    ).body;
    expect(preview.quotes[0]).toMatchObject({
      ref: 'NSE:WIPRO',
      ltp: 300,
      label: 'LIVE',
      name: 'WIPRO Ltd',
    });

    await publish(s.id);
    at(new Date(OPEN.getTime() + 20_000)); // past the allowlist's 15 s "no" memory
    const after = (
      await web(M('/quotes?symbols=NSE:WIPRO,NSE:NIFTY')).expect(200)
    ).body;
    expect(after.missing).toEqual([]);
    expect(after.quotes.map((q: { ref: string }) => q.ref)).toEqual([
      'NSE:WIPRO',
      'NSE:NIFTY',
    ]);
    at(OPEN);

    const article = (await http().get(`/api/v1/news/${s.slug}`).expect(200))
      .body;
    expect(
      article.blocks.map(
        (b: { type: string; widget?: string }) => b.widget ?? b.type,
      ),
    ).toEqual([
      'html',
      'stock_quote',
      'html',
      'key_takeaways',
      'related_stocks',
      'risk_disclaimer',
    ]);
    const [, quote, , takeaways, related, disclaimer] = article.blocks;
    expect(quote).toMatchObject({
      v: 1,
      config: { symbol: 'NSE:WIPRO', refresh: 5 },
    });
    expect(takeaways.config).toEqual({
      title: 'Key takeaways',
      items: ['Deal wins', 'Margins up'],
    });
    expect(related.config.symbols).toEqual(['NSE:INFY']);
    // The saved widget's own settings win over the copy in the story.
    expect(disclaimer).toMatchObject({
      widgetId: preset.body.id,
      config: { variant: 'derivatives' },
    });
    expect(disclaimer.data.text).toMatch(/Futures and options are leveraged/);
    expect(article.contentHtml).toContain('<li>Deal wins</li>');
    expect(article.contentHtml).not.toMatch(/<script|javascript:/);

    // Editing the saved widget changes the published story at once.
    await as('editor')
      .put(`/api/v1/staff/widgets/${preset.body.id}`)
      .send({ config: { variant: 'ipo' } })
      .expect(200);
    const updated = (await http().get(`/api/v1/news/${s.slug}`).expect(200))
      .body;
    expect(updated.blocks[5].config.variant).toBe('ipo');
    const used = await as('chief')
      .del(`/api/v1/staff/widgets/${preset.body.id}`)
      .expect(409);
    expect(msg(used)).toMatch(/This widget is in 1 story/);
    const lib = (await as('writer').get('/api/v1/staff/widgets').expect(200))
      .body;
    expect(lib[0]).toMatchObject({ name: 'F&O warning', uses: 1 });
  });

  it('takes curated indices or listed stocks in charts, and guards instruments in use', async () => {
    // Chart fields take a curated index (NSE:NIFTY) or any listed stock.
    const charts = await story('Nifty chart', [
      widget('mini_chart', { symbol: 'NSE:NIFTY' }),
      widget('candle_chart', { symbol: 'NSE:WIPRO', range: '1M' }),
      widget('stock_compare', { symbols: ['NSE:NIFTY', 'NSE:INFY'] }),
      widget('mini_chart', { symbol: 'NSE:NIFTY', range: '5D' }),
    ]);
    expect(charts.res.status).toBe(200);
    const neither = await story('Neither', [
      widget('mini_chart', { symbol: 'NSE:NOPE' }),
    ]);
    expect(msg(neither.res)).toBe(
      'NOPE isn’t a listed NSE stock or on the market list.',
    );

    // Removing an instrument a story uses would stop that story saving;
    // switching it off is allowed and the story still saves.
    const nifty = await prisma.marketInstrument.findFirstOrThrow({
      where: { exchange: 'NSE', symbol: 'NIFTY' },
    });
    const blocked = await as('chief')
      .del(`/api/v1/staff/market/instruments/${nifty.id}`)
      .expect(409);
    expect(msg(blocked)).toMatch(
      /^Nifty 50 is in widgets in 1 story, so it can’t be removed\. Switch it off instead/,
    );
    await as('chief')
      .patch(`/api/v1/staff/market/instruments/${nifty.id}`)
      .send({ isEnabled: false })
      .expect(200);
    await as('editor')
      .patch(A(charts.id))
      .send({
        version: await version(charts.id),
        summary: 'Still saves with Nifty switched off.',
      })
      .expect(200);
    await as('chief')
      .patch(`/api/v1/staff/market/instruments/${nifty.id}`)
      .send({ isEnabled: true })
      .expect(200);
    const spare = await as('chief')
      .post('/api/v1/staff/market/instruments')
      .send({
        kind: 'INDEX',
        exchange: 'NSE',
        symbol: 'NIFTY METAL',
        name: 'Nifty Metal',
      })
      .expect(201);
    await as('chief')
      .del(`/api/v1/staff/market/instruments/${spare.body.id}`)
      .expect(204);

    // A saved widget used twice in one story counts that story once.
    const [preset] = (
      await as('writer').get('/api/v1/staff/widgets').expect(200)
    ).body as { id: string; uses: number }[];
    const twice = await story('Twice', [
      widget('risk_disclaimer', { variant: 'general' }, preset.id),
      widget('risk_disclaimer', { variant: 'general' }, preset.id),
    ]);
    expect(twice.res.status).toBe(200);
    const lib = (await as('writer').get('/api/v1/staff/widgets').expect(200))
      .body as { id: string; uses: number }[];
    expect(lib.find((w) => w.id === preset.id)?.uses).toBe(preset.uses + 1);
    const inUse = await as('chief')
      .del(`/api/v1/staff/widgets/${preset.id}`)
      .expect(409);
    expect(msg(inUse)).toMatch(
      new RegExp(`This widget is in ${preset.uses + 1} stories`),
    );
  });

  it('serves movers, sectors, heatmaps, charts and IPOs under the licence', async () => {
    const gainers = (await web(M('/movers?type=gainers&limit=3')).expect(200))
      .body;
    expect(gainers).toMatchObject({ available: true, label: 'LIVE' });
    expect(gainers.data.map((r: { symbol: string }) => r.symbol)).toEqual([
      'INFY',
      'TCS',
      'RELIANCE',
    ]);
    const active = (await web(M('/movers?type=active')).expect(200)).body;
    expect(active.data[0]).toMatchObject({ symbol: 'HDFCBANK', volume: 5000 });
    const sectors = (await web(M('/sectors')).expect(200)).body;
    expect(sectors.data.map((r: { name: string }) => r.name)).toEqual(
      expect.arrayContaining(['Banks', 'IT', 'Auto']),
    );
    await web(M('/heatmap?index=NOPE')).expect(400);

    const chart = (await web(M('/chart?symbol=NSE:NIFTY&range=1M')).expect(200))
      .body;
    expect(chart).toMatchObject({ available: true, label: 'LIVE' });
    expect(chart.data.candles.length).toBeGreaterThan(5);
    // Charts of stocks no published story mentions aren't public.
    await web(M('/chart?symbol=NSE:ICICIBANK&range=1M')).expect(200);
    await web(M('/chart?symbol=NSE:TCS&range=1M')).expect(200);
    await http().get(M('/chart?symbol=BSE:TCS&range=1M')).expect(404);

    const ipos = (await web(M('/ipos')).expect(200)).body;
    expect(ipos.recentlyListed[0]).toMatchObject({ ltp: 130, gainPct: 30 });

    await as('chief')
      .put('/api/v1/staff/market/source')
      .send({ webRight: 'EOD' })
      .expect(200);
    expect(
      (await web(M('/movers?type=losers')).expect(200)).body,
    ).toMatchObject({ available: false, reason: 'rights' });
    const intraday = (
      await web(M('/chart?symbol=NSE:NIFTY&range=1D')).expect(200)
    ).body;
    expect(intraday).toMatchObject({ available: false, reason: 'rights' });
    // No price, and no gain since listing (worked out from the price).
    expect(
      (await web(M('/ipos')).expect(200)).body.recentlyListed[0],
    ).toMatchObject({ ltp: null, dayChangePct: null, gainPct: null });
    await as('chief')
      .put('/api/v1/staff/market/source')
      .send({ webRight: 'LIVE' })
      .expect(200);
  });

  it('gives the signed-in app the app licence, privately, with its own limits', async () => {
    const reader = await prisma.user.create({
      data: { displayName: 'Reader', emailAlias: 'reader@app.test' },
    });
    const jwt = new JwtService();
    const secret = process.env.JWT_ACCESS_SECRET!;
    const token = jwt.sign(
      { sub: reader.id, type: 'access' },
      { secret, algorithm: 'HS256', expiresIn: '15m' },
    );
    const appGet = (url: string) =>
      http().get(url).set('authorization', `Bearer ${token}`);
    await as('chief')
      .put('/api/v1/staff/market/source')
      .send({ webRight: 'EOD', appRight: 'LIVE' })
      .expect(200);

    const mine = await appGet(M('/snapshot')).expect(200);
    expect(mine.body.right).toBe('LIVE');
    expect(mine.headers['cache-control']).toBe(
      'private, max-age=5, stale-while-revalidate=10',
    );
    expect(mine.headers.vary).toMatch(/Authorization/);
    expect(mine.headers.vary).toMatch(/X-Site-Admin-Key/i);
    const anon = await http().get(M('/snapshot')).expect(200);
    expect(anon.body.right).toBe('EOD');
    expect(anon.headers['cache-control']).toMatch(/^public/);
    expect(anon.headers.vary).toMatch(/Authorization/);
    const site = await web(M('/snapshot')).expect(200);
    expect(site.body.right).toBe('EOD');
    // Licensed to the website's server: never for a shared cache either.
    expect(site.headers['cache-control']).toMatch(/^private/);
    // A refresh token, or one signed with another key, is just the public.
    for (const t of [
      jwt.sign(
        { sub: reader.id, type: 'refresh' },
        { secret, algorithm: 'HS256' },
      ),
      jwt.sign(
        { sub: reader.id, type: 'access' },
        { secret: 'another-secret-0123456789-abcdefghij', algorithm: 'HS256' },
      ),
    ]) {
      const res = await http()
        .get(M('/snapshot'))
        .set('authorization', `Bearer ${t}`)
        .expect(200);
      expect(res.body.right).toBe('EOD');
    }

    const idx = (await appGet(M('/indices')).expect(200)).body;
    expect(idx.right).toBe('LIVE');
    expect(idx.indices.length).toBeGreaterThan(0);
    expect(idx.indices.every((i: { kind: string }) => i.kind === 'INDEX')).toBe(
      true,
    );
    expect(idx.indices[0]).toHaveProperty('label');
    expect(idx.indices[0]).toHaveProperty('asOf');

    // The app's limits are per reader, not per address (carriers share IPs).
    for (let i = 0; i < 60; i++)
      await appGet(M('/chart?symbol=NSE:NIFTY&range=1M'));
    await appGet(M('/chart?symbol=NSE:NIFTY&range=1M')).expect(429);
    await http().get(M('/chart?symbol=NSE:NIFTY&range=1M')).expect(200);

    await as('chief')
      .put('/api/v1/staff/market/source')
      .send({ webRight: 'LIVE', appRight: 'LIVE' })
      .expect(200);
  });

  it('streams live prices to the website, sending only what moved', async () => {
    await http().get(M('/stream')).expect(403);
    await as('chief')
      .put('/api/v1/staff/market/source')
      .send({ webRight: 'LIVE' })
      .expect(200);
    at(OPEN);
    const server = app.getHttpServer() as unknown as Server;
    if (!server.listening)
      await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const { port } = server.address() as AddressInfo;
    const events: { event: string; data: any }[] = [];
    const req = httpGet({
      host: '127.0.0.1',
      port,
      path: M('/stream'),
      headers: { 'x-site-admin-key': SITE_KEY, 'accept-encoding': 'gzip' },
    });
    const res = await new Promise<IncomingMessage>((resolve, reject) => {
      req.on('response', resolve);
      req.on('error', reject);
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toMatch(/^text\/event-stream/);
    // Never compressed: a compressor would sit on the events.
    expect(res.headers['content-encoding']).toBeUndefined();
    expect(res.headers['x-accel-buffering']).toBe('no');
    let buf = '';
    res.setEncoding('utf8');
    res.on('data', (chunk: string) => {
      buf += chunk;
      let cut: number;
      while ((cut = buf.indexOf('\n\n')) >= 0) {
        const block = buf.slice(0, cut);
        buf = buf.slice(cut + 2);
        const event = /^event: (.+)$/m.exec(block)?.[1];
        const data = /^data: (.+)$/m.exec(block)?.[1];
        if (event && data) events.push({ event, data: JSON.parse(data) });
      }
    });
    const next = async (event: string, from: number) => {
      for (let i = 0; i < 100; i++) {
        const hit = events.slice(from).find((e) => e.event === event);
        if (hit) return hit.data;
        await new Promise((r) => setTimeout(r, 50));
      }
      throw new Error(`no ${event} event`);
    };
    try {
      const init = await next('init', 0);
      expect(
        init.snapshot.instruments.find(
          (i: { ref: string }) => i.ref === 'NSE:NIFTY',
        ),
      ).toMatchObject({ kind: 'INDEX', name: 'Nifty 50', label: 'LIVE' });
      expect(init.ticker.items.map((i: { ref: string }) => i.ref)).toContain(
        'NSE:NIFTY',
      );
      expect(init.ticker.config).toMatchObject({ placement: 'news' });

      // A tick goes out within a second, alone and without the fixed parts.
      let mark = events.length;
      tickHandlers.forEach((h) =>
        h({
          exchange: 'NSE',
          exchangeType: 1,
          token: '99926000',
          ltp: 24555.5,
          ts: clockNow,
        }),
      );
      const moved = await next('quotes', mark);
      expect(moved.quotes).toEqual([
        expect.objectContaining({
          ref: 'NSE:NIFTY',
          ltp: 24555.5,
          label: 'LIVE',
          asOf: new Date(clockNow).toISOString(),
        }),
      ]);
      expect(moved.quotes[0].name).toBeUndefined();

      // The equity market closes: the whole picture again.
      mark = events.length;
      at(CLOSED);
      const closed = await next('init', mark);
      expect(closed.snapshot.sessions.equity).toBe(false);
      expect(
        closed.snapshot.instruments.find(
          (i: { ref: string }) => i.ref === 'NSE:NIFTY',
        ).label,
      ).toBe('EOD');
    } finally {
      at(OPEN);
      req.destroy();
    }
    // The last listener left: the stream stops working.
    const live = app.get(MarketStreamService) as unknown as {
      listeners: Set<unknown>;
      timer: unknown;
    };
    for (let i = 0; i < 40 && live.listeners.size; i++)
      await new Promise((r) => setTimeout(r, 50));
    expect(live.listeners.size).toBe(0);
    expect(live.timer).toBeNull();
  }, 30_000);

  it('keeps the public API small and in bounds', async () => {
    await http().get(M('/quotes?symbols=')).expect(400);
    await http().get(M('/quotes?symbols=NIFTY')).expect(400);
    const many = Array.from({ length: 21 }, (_, i) => `NSE:S${i}`).join(',');
    await http()
      .get(M(`/quotes?symbols=${many}`))
      .expect(400);
    await http().get(M('/chart?symbol=NSE:NIFTY&range=10Y')).expect(400);
    // Per-IP limits apply to callers without the site key.
    for (let i = 0; i < 60; i++)
      await http().get(M('/chart?symbol=NSE:NIFTY&range=1M'));
    await http().get(M('/chart?symbol=NSE:NIFTY&range=1M')).expect(429);
    await web(M('/chart?symbol=NSE:NIFTY&range=1M')).expect(200);
    expect(quoteCalls).toBeGreaterThan(0);
  });
});
