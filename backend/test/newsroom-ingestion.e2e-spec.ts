/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument, @typescript-eslint/require-await, @typescript-eslint/no-unsafe-return */
// ^ supertest bodies and the fake servers' JSON are untyped.
import {
  Global,
  INestApplication,
  Module,
  ValidationPipe,
  VERSION_NEUTRAL,
  VersioningType,
} from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { mkdtempSync } from 'node:fs';
import {
  createServer,
  IncomingMessage,
  Server,
  ServerResponse,
} from 'node:http';
import { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import request from 'supertest';
import { App } from 'supertest/types';
import { AiRunner } from '../src/ai/ai-runner.service';
import { AiModule } from '../src/ai/ai.module';
import { AuditModule } from '../src/audit/audit.module';
import { grantStaffRole } from '../src/cli/grant-staff-role';
import { AllExceptionsFilter } from '../src/common/all-exceptions.filter';
import { hashPassword } from '../src/common/password';
import configuration from '../src/config/configuration';
import { IngestService } from '../src/ingestion/ingest.service';
import { IngestionModule } from '../src/ingestion/ingestion.module';
import { StockMatcherService } from '../src/ingestion/stock-matcher.service';
import { MailService } from '../src/mail/mail.service';
import { CompanyDirectoryService } from '../src/market/company-directory.service';
import { MarketModule } from '../src/market/market.module';
import { NewsroomModule } from '../src/newsroom/newsroom.module';
import { PrismaModule } from '../src/prisma/prisma.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { RbacModule } from '../src/rbac/rbac.module';
import { RedisModule } from '../src/redis/redis.module';
import { RedisService } from '../src/redis/redis.service';
import { StaffModule } from '../src/staff/staff.module';
import { StorageModule } from '../src/storage/storage.module';
import { withFakeMarket } from './newsroom-market-fakes';

/**
 * Phase 7: news ingestion and the AI assistant against REAL Postgres and
 * Redis, a local feed server and a fake OpenAI-compatible AI server. Wipes
 * newsroom tables, so it only runs locally:
 *
 *   E2E_ALLOW_DB_RESET=1 DATABASE_URL=postgresql://sv:sv@localhost:55432/sv \
 *   REDIS_PORT=56379 npx jest --config ./test/jest-e2e.json newsroom-ingestion --runInBand
 */
const allowed =
  process.env.E2E_ALLOW_DB_RESET === '1' &&
  /@(localhost|127\.0\.0\.1):\d+\//.test(process.env.DATABASE_URL ?? '');
const describeDb = allowed ? describe : describe.skip;
jest.setTimeout(60_000);

const PW = 'correct-horse-battery';

class FakeMail {
  codes: { to: string; code: string }[] = [];
  alerts: { to: string; subject: string; text: string }[] = [];
  async sendStaffLoginCode(to: string, code: string) {
    this.codes.push({ to, code });
  }
  async sendStaffInvitation() {}
  para(html: string) {
    return `<p>${html}</p>`;
  }
  note(html: string) {
    return `<p>${html}</p>`;
  }
  quote(text: string) {
    return `<blockquote>${text}</blockquote>`;
  }
  button(label: string, url: string) {
    return `<a href="${url}">${label}</a>`;
  }
  async notify(
    to: string,
    subject: string,
    _h: string,
    _html: string,
    text: string,
  ) {
    this.alerts.push({ to, subject, text });
  }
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

/** NSE company names the matcher knows in these tests. */
const COMPANIES: Record<string, string> = {
  INFY: 'Infosys Limited',
  TCS: 'Tata Consultancy Services Limited',
  HDFCBANK: 'HDFC Bank Limited',
  RELIANCE: 'Reliance Industries Limited',
  BANKINDIA: 'Bank of India',
};
const directory = {
  nameFor: (s: string) => COMPANIES[s.toUpperCase()] ?? null,
  snapshot: () => ({
    version: 1,
    source: 'snapshot',
    updatedAt: '',
    count: Object.keys(COMPANIES).length,
    names: COMPANIES,
  }),
  matchByName: (q: string) =>
    Object.entries(COMPANIES)
      .filter(([, n]) => n.toUpperCase().startsWith(q.toUpperCase()))
      .map(([symbol]) => ({ symbol, score: 700 })),
};

// ── A local news site: feeds, a keyed JSON API, a broken feed, a web page ──

let rbiItems: { title: string; path: string; desc: string; date: string }[] =
  [];
let rbiEtag = 'v1';
let feedBase = '';
/** Feeds of the automatic-story sources (set per test). */
const deskFeeds: Record<
  string,
  { title: string; path: string; desc: string; date: string }[]
> = { '/desk.xml': [], '/desk2.xml': [] };
const rss = (
  items: { title: string; link: string; desc: string; date: string }[],
) =>
  `<?xml version="1.0" encoding="utf-8"?><rss version="2.0"><channel><title>Feed</title>${items
    .map(
      (i) =>
        `<item><title><![CDATA[${i.title}]]></title><link>${i.link}</link><description><![CDATA[${i.desc}]]></description><pubDate>${i.date}</pubDate></item>`,
    )
    .join('')}</channel></rss>`;

/** A licensed wire: full text and pictures (a photo, a tracking pixel, the photo again). */
const pictures: { photo: Buffer; pixel: Buffer } = {
  photo: Buffer.alloc(0),
  pixel: Buffer.alloc(0),
};
const licensedRss = () =>
  `<?xml version="1.0" encoding="utf-8"?><rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/"><channel><title>Licensed</title>
<item><title>Steel output rises 8% in October</title><link>${feedBase}/lic/1</link><description>Steel output rose.</description><content:encoded><![CDATA[<p>India's crude steel output rose 8% in October from a year earlier, the ministry said.</p><p>Demand from construction stayed strong.</p>]]></content:encoded><enclosure type="image/png" url="${feedBase}/pics/photo.png"/><pubDate>Tue, 03 Nov 2026 09:00:00 +0530</pubDate></item>
<item><title>Cement makers raise prices in the south</title><link>${feedBase}/lic/2</link><description>Prices up.</description><content:encoded><![CDATA[<p>Cement makers raised prices by Rs 10 a bag across southern states.</p><img src="${feedBase}/pics/pixel.gif" width="1" height="1">]]></content:encoded><pubDate>Tue, 03 Nov 2026 09:10:00 +0530</pubDate></item>
<item><title>Power demand hits a seasonal high</title><link>${feedBase}/lic/3</link><description>Power.</description><content:encoded><![CDATA[<p>Peak power demand touched a seasonal high on Monday evening, grid data showed.</p>]]></content:encoded><enclosure type="image/png" url="${feedBase}/pics/photo.png?again=1"/><pubDate>Tue, 03 Nov 2026 09:20:00 +0530</pubDate></item>
</channel></rss>`;

function feedServer(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url ?? '/', 'http://x');
  if (url.pathname === '/licensed.xml') {
    res.writeHead(200, { 'content-type': 'application/rss+xml' });
    res.end(licensedRss());
    return;
  }
  if (url.pathname === '/pics/photo.png') {
    res.writeHead(200, { 'content-type': 'image/png' });
    res.end(pictures.photo);
    return;
  }
  if (url.pathname === '/pics/pixel.gif') {
    res.writeHead(200, { 'content-type': 'image/gif' });
    res.end(pictures.pixel);
    return;
  }
  if (url.pathname === '/rbi.xml') {
    if (req.headers['if-none-match'] === rbiEtag) {
      res.writeHead(304).end();
      return;
    }
    res.writeHead(200, {
      'content-type': 'application/rss+xml',
      etag: rbiEtag,
    });
    res.end(rss(rbiItems.map((i) => ({ ...i, link: `${feedBase}${i.path}` }))));
    return;
  }
  if (deskFeeds[url.pathname]) {
    res.writeHead(200, { 'content-type': 'application/rss+xml' });
    res.end(
      rss(
        deskFeeds[url.pathname].map((i) => ({
          ...i,
          link: `${feedBase}${i.path}`,
        })),
      ),
    );
    return;
  }
  if (url.pathname === '/wire.xml') {
    res.writeHead(200, { 'content-type': 'text/xml' });
    res.end(
      rss([
        {
          title: 'RBI keeps repo rate at 5.5%, signals long pause',
          link: `${feedBase}/rbi/1?utm_source=wire&utm_medium=rss`,
          desc: 'Wire copy.',
          date: 'Mon, 26 Oct 2026 10:05:00 +0530',
        },
        {
          title: 'RBI keeps repo rate at 5.5 per cent, signals long pause',
          link: `${feedBase}/wire/other`,
          desc: 'Same story.',
          date: 'Mon, 26 Oct 2026 10:06:00 +0530',
        },
        {
          title: 'Infosys and HDFC Bank lead gains as Sensex rises 300 points',
          link: `${feedBase}/wire/2`,
          desc: 'IT and banks rallied.',
          date: 'Mon, 26 Oct 2026 15:40:00 +0530',
        },
        {
          title: 'Sensex rises 450 points as Infosys and HDFC Bank lead gains',
          link: `${feedBase}/wire/3`,
          desc: 'Different day.',
          date: 'Tue, 27 Oct 2026 15:40:00 +0530',
        },
        {
          title: 'RIL shares jump after quarterly results',
          link: `${feedBase}/wire/4`,
          desc: 'Reliance results.',
          date: 'Tue, 27 Oct 2026 16:00:00 +0530',
        },
      ]),
    );
    return;
  }
  if (url.pathname === '/api.json') {
    if (req.headers['x-api-key'] !== 'k-123') {
      res
        .writeHead(401, { 'content-type': 'application/json' })
        .end('{"error":"unauthorised"}');
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({
        data: {
          articles: [
            {
              headline: 'TCS wins large deal from European bank',
              link: `${feedBase}/api/1`,
              ts: 1793520000,
              body: 'Tata Consultancy Services signed a contract worth $1.2 billion. The deal runs for 7 years.',
            },
          ],
        },
      }),
    );
    return;
  }
  if (url.pathname === '/fail.xml') {
    res.writeHead(500).end('boom');
    return;
  }
  if (url.pathname === '/page.html') {
    res
      .writeHead(200, { 'content-type': 'text/html' })
      .end('<!doctype html><html><body>Hello</body></html>');
    return;
  }
  res.writeHead(404).end();
}

// ── A fake OpenAI-compatible AI server ──────────────────────────────────

const aiCalls: { auth?: string; prompt: string }[] = [];
function aiServer(req: IncomingMessage, res: ServerResponse) {
  let raw = '';
  req.on('data', (c) => (raw += c));
  req.on('end', () => {
    const body = JSON.parse(raw || '{}');
    const prompt: string = body.messages?.[1]?.content ?? '';
    aiCalls.push({ auth: req.headers.authorization, prompt });
    let answer: unknown;
    if (prompt.includes('{"ok": true}')) {
      answer = { ok: true };
    } else if (prompt.includes('Suggest five different headlines')) {
      answer = {
        headlines: [
          'RBI holds the repo rate at 5.5%',
          'Sensex jumps 700 points after RBI decision',
          'Central bank keeps rates on hold',
        ],
      };
    } else if (prompt.includes('Write an original news story')) {
      answer = {
        headline: 'RBI holds the repo rate at 5.5%',
        standfirst: 'The central bank kept its policy stance unchanged',
        summary: 'The RBI left the repo rate at 5.5% and signalled a pause.',
        keyPoints: [
          'The repo rate stays at 5.5%',
          'Bank stocks rose 4% on the news',
        ],
        sections: [
          {
            heading: '',
            paragraphs: [
              'The Reserve Bank of India kept its repo rate at 5.5% on Monday. Analysts expect a cut of 25 basis points next year.',
              'The central bank said inflation remained within its target band.',
            ],
          },
        ],
      };
    } else {
      answer = {};
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({
        model: 'fake-model-1',
        choices: [
          {
            finish_reason: 'stop',
            message: { content: JSON.stringify(answer) },
          },
        ],
        usage: { prompt_tokens: 1200, completion_tokens: 300 },
      }),
    );
  });
}

function listen(
  handler: (req: IncomingMessage, res: ServerResponse) => void,
): Promise<Server> {
  return new Promise((resolve) => {
    const s = createServer(handler);
    s.listen(0, '127.0.0.1', () => resolve(s));
  });
}
const portOf = (s: Server) => (s.address() as AddressInfo).port;

describeDb(
  'newsroom ingestion and AI assistant (real Postgres + Redis)',
  () => {
    let app: INestApplication<App>;
    let prisma: PrismaService;
    let redis: RedisService;
    let ingest: IngestService;
    let runner: AiRunner;
    let feeds: Server;
    let ai: Server;
    let http: () => ReturnType<typeof request>;
    const tokens: Record<string, string> = {};
    const ids: Record<string, string> = {};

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
    async function signIn(email: string): Promise<string> {
      const login = await http()
        .post('/api/v1/staff/auth/login')
        .send({ email, password: PW })
        .expect(200);
      const verified = await http()
        .post('/api/v1/staff/auth/verify')
        .send({
          challengeId: login.body.challengeId,
          code: mail.lastCode(email),
        })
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
    const msg = (res: request.Response) =>
      (res.body.message?.message ?? res.body.message) as string;
    const S = '/api/v1/staff';

    beforeAll(async () => {
      feeds = await listen(feedServer);
      ai = await listen(aiServer);
      feedBase = `http://127.0.0.1:${portOf(feeds)}`;
      rbiItems = [
        {
          title: 'RBI keeps repo rate at 5.5%, signals long pause',
          path: '/rbi/1',
          desc: 'The Monetary Policy Committee kept the repo rate at 5.5 per cent. It voted 4-2. Inflation eased to 2.1% in September.',
          date: 'Mon, 26 Oct 2026 10:00:00 +0530',
        },
        {
          title: 'RBI issues directions on gold loans',
          path: '/rbi/2',
          desc: 'New rules for lenders.',
          date: 'Mon, 26 Oct 2026 11:00:00 +0530',
        },
      ];

      process.env.NODE_ENV = 'test';
      process.env.REDIS_HOST ??= 'localhost';
      process.env.JWT_ACCESS_SECRET ??=
        'e2e-access-secret-0123456789-abcdefghij';
      process.env.SMARTAPI_PIN = '';
      process.env.INGEST_PRIVATE_HOSTS = '127.0.0.1';
      process.env.NEWSROOM_PORTAL_URL = 'https://stockvirtue.test/admin';
      process.env.MEDIA_LOCAL_DIR = mkdtempSync(
        join(tmpdir(), 'sv-ingest-e2e-'),
      );
      pictures.photo = await sharp({
        create: { width: 800, height: 500, channels: 3, background: '#2f6fd6' },
      })
        .png()
        .toBuffer();
      pictures.pixel = await sharp({
        create: { width: 1, height: 1, channels: 3, background: '#ffffff' },
      })
        .gif()
        .toBuffer();

      const moduleRef = await withFakeMarket(
        Test.createTestingModule({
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
            MarketModule,
            AiModule,
            IngestionModule,
          ],
          // The worker's AI runner, driven directly instead of through BullMQ.
          providers: [AiRunner, StockMatcherService],
        }),
      )
        .overrideProvider(CompanyDirectoryService)
        .useValue(directory)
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
      ingest = app.get(IngestService);
      runner = app.get(AiRunner);
      await prisma.$executeRawUnsafe(
        'TRUNCATE "audit_logs", "staff_invitations", "user_roles", "staff_profiles", "users", "news_articles", "news_categories", "news_tags", "news_authors", "news_sources", "news_stock_aliases", "ai_jobs", "ai_providers", "ai_settings" CASCADE',
      );
      await prisma.role.deleteMany({ where: { isSystem: false } });
      await redis.client.flushdb();
      await app.init();
      http = () => request(app.getHttpServer());

      await makeStaff('chief@sv.test', 'SUPER_ADMIN', 'Aditi Rao');
      await makeStaff('editor@sv.test', 'EDITOR', 'Rahul Verma');
      await makeStaff('writer@sv.test', 'CONTENT_WRITER', 'Neha Kapoor');
      await makeStaff('researcher@sv.test', 'NEWS_RESEARCHER', 'Ishaan Gupta');
      await makeStaff('viewer@sv.test', 'VIEWER', 'Kavya Nair');
      await makeStaff('admin@sv.test', 'ADMIN', 'Meera Iyer');
      for (const who of [
        'chief',
        'editor',
        'writer',
        'researcher',
        'viewer',
        'admin',
      ]) {
        tokens[who] = await signIn(`${who}@sv.test`);
      }
      const cat = await prisma.newsCategory.create({
        data: { slug: 'economy', name: 'Economy' },
      });
      ids.economy = cat.id;
    });

    beforeEach(async () => {
      const keys = await redis.client.keys('*rl*');
      if (keys.length) await redis.client.del(...keys);
    });

    afterAll(async () => {
      await app?.close();
      await new Promise((r) => feeds?.close(r));
      await new Promise((r) => ai?.close(r));
    });

    it('enforces source permissions on the server', async () => {
      await as('writer').get(`${S}/sources`).expect(200);
      const denied = await as('writer')
        .post(`${S}/sources`)
        .send({ name: 'Nope', type: 'RSS', url: `${feedBase}/rbi.xml` })
        .expect(403);
      expect(msg(denied)).toMatch(/sources\.create/);
      await http().get(`${S}/sources`).expect(401);
    });

    it('adds sources, tests them without storing, and never returns secrets', async () => {
      const preview = await as('researcher')
        .post(`${S}/sources/test`)
        .send({
          name: 'RBI',
          type: 'RBI',
          url: `${feedBase}/rbi.xml`,
          usage: 'SUMMARY',
        })
        .expect(201);
      expect(preview.body.found).toBe(2);
      expect(preview.body.items[0].summary).toMatch(
        /Monetary Policy Committee/,
      );
      expect(await prisma.newsSourceItem.count()).toBe(0);

      const rbi = await as('researcher')
        .post(`${S}/sources`)
        .send({
          name: 'RBI press releases',
          type: 'RBI',
          url: `${feedBase}/rbi.xml`,
          usage: 'SUMMARY',
          attribution: 'Reserve Bank of India',
          categoryId: ids.economy,
          notifyEditors: true,
          pollMinutes: 15,
        })
        .expect(201);
      ids.rbi = rbi.body.id;
      expect(rbi.body.health).toBe('pending');

      const api = await as('chief')
        .post(`${S}/sources`)
        .send({
          name: 'Licensed wire',
          type: 'LICENSED_API',
          format: 'JSON_API',
          url: `${feedBase}/api.json`,
          auth: { mode: 'header', name: 'X-API-Key' },
          secret: 'k-123',
          mapping: {
            itemsPath: 'data.articles',
            fields: {
              title: 'headline',
              url: 'link',
              publishedAt: 'ts',
              content: 'body',
            },
          },
          usage: 'FULL_TEXT',
          allowAiDrafts: true,
        })
        .expect(201);
      ids.api = api.body.id;
      const body = JSON.stringify(api.body);
      expect(body).not.toContain('k-123');
      expect(api.body.hasSecret).toBe(true);
      const row = await prisma.newsSource.findUniqueOrThrow({
        where: { id: ids.api },
      });
      expect(row.secret).toMatch(/^sb1:/);
      expect(row.secret).not.toContain('k-123');
      const audit = await prisma.auditLog.findFirst({
        where: { action: 'news.source.create', entityId: ids.api },
      });
      expect(JSON.stringify(audit)).not.toContain('k-123');

      // The saved key is used when testing a saved source; a wrong one is refused.
      const ok = await as('chief')
        .post(`${S}/sources/test`)
        .send({ sourceId: ids.api })
        .expect(201);
      expect(ok.body.items[0]).toMatchObject({
        title: 'TCS wins large deal from European bank',
        hasFullText: true,
      });
      const bad = await as('chief')
        .post(`${S}/sources/test`)
        .send({ sourceId: ids.api, secret: 'wrong' })
        .expect(400);
      expect(msg(bad)).toMatch(/refused access \(HTTP 401\)/);
      const page = await as('chief')
        .post(`${S}/sources/test`)
        .send({ name: 'Page', type: 'RSS', url: `${feedBase}/page.html` })
        .expect(400);
      expect(msg(page)).toMatch(/web page, not a feed/);
    });

    it('refuses addresses on private networks', async () => {
      for (const url of [
        'http://169.254.169.254/latest/meta-data',
        'http://localhost:6379/',
        'http://10.0.0.5/feed.xml',
      ]) {
        const res = await as('chief')
          .post(`${S}/sources/test`)
          .send({ name: 'Bad', type: 'RSS', url })
          .expect(400);
        expect(msg(res)).toMatch(/private or reserved network/);
      }
      const creds = await as('chief')
        .post(`${S}/sources/test`)
        .send({
          name: 'Bad',
          type: 'RSS',
          url: 'https://user:pw@example.com/feed',
        })
        .expect(400);
      expect(msg(creds)).toMatch(/credentials/);
    });

    it('fetches, normalises, maps stocks, classifies and logs', async () => {
      const run = await ingest.run(ids.rbi, 'SCHEDULE');
      expect(run).toMatchObject({
        status: 'SUCCESS',
        itemsSeen: 2,
        itemsNew: 2,
        itemsDuplicate: 0,
      });
      const items = await prisma.newsSourceItem.findMany({
        where: { sourceId: ids.rbi },
        orderBy: { publishedAt: 'asc' },
      });
      expect(items).toHaveLength(2);
      expect(items[0]).toMatchObject({
        status: 'NEW',
        usage: 'SUMMARY',
        attribution: 'Reserve Bank of India',
        suggestedCategoryId: ids.economy,
      });
      expect(items[0].topics).toContain('policy');
      expect(items[0].publishedAt?.toISOString()).toBe(
        '2026-10-26T04:30:00.000Z',
      );
      // "Reserve Bank of India" is never matched as Bank of India.
      expect(items[0].stockRefs).toEqual([]);
      const source = await prisma.newsSource.findUniqueOrThrow({
        where: { id: ids.rbi },
      });
      expect(source).toMatchObject({ consecutiveFailures: 0, etag: 'v1' });
      expect(source.nextPollAt!.getTime()).toBeGreaterThan(
        Date.now() + 14 * 60_000,
      );

      // Same feed again: the server says nothing changed.
      const again = await ingest.run(ids.rbi, 'MANUAL', {
        requestedBy: 'Test',
      });
      expect(again).toMatchObject({ status: 'NOT_MODIFIED', itemsNew: 0 });
      // Feed changed but repeats its items: nothing stored twice.
      rbiEtag = 'v2';
      const third = await ingest.run(ids.rbi, 'MANUAL');
      expect(third).toMatchObject({
        status: 'SUCCESS',
        itemsSeen: 2,
        itemsNew: 0,
      });
      expect(
        await prisma.newsSourceItem.count({ where: { sourceId: ids.rbi } }),
      ).toBe(2);

      // Editors were emailed once (and only once within half an hour).
      const alerts = mail.alerts.filter((a) =>
        a.subject.includes('RBI press releases'),
      );
      expect(alerts.map((a) => a.to).sort()).toEqual([
        'admin@sv.test',
        'chief@sv.test',
        'editor@sv.test',
      ]);
      expect(alerts[0].text).toContain(
        'https://stockvirtue.test/admin/inbox?source=',
      );

      const licensed = await ingest.run(ids.api, 'MANUAL');
      expect(licensed).toMatchObject({ status: 'SUCCESS', itemsNew: 1 });
      const deal = await prisma.newsSourceItem.findFirstOrThrow({
        where: { sourceId: ids.api },
      });
      expect(deal.content).toMatch(/\$1\.2 billion/);
      expect(deal.stockRefs).toEqual(['NSE:TCS']);
    });

    it('catches duplicates across sources and keeps different events apart', async () => {
      const wire = await as('chief')
        .post(`${S}/sources`)
        .send({
          name: 'Market wire',
          type: 'RSS',
          url: `${feedBase}/wire.xml`,
          usage: 'HEADLINE_ONLY',
        })
        .expect(201);
      ids.wire = wire.body.id;
      await as('chief')
        .post(`${S}/stock-mapping`)
        .send({ phrase: 'RIL', symbol: 'RELIANCE' })
        .expect(409); // a starting alias
      const run = await ingest.run(ids.wire, 'MANUAL');
      expect(run).toMatchObject({
        status: 'SUCCESS',
        itemsSeen: 5,
        itemsNew: 5,
        itemsDuplicate: 2,
      });
      const items = await prisma.newsSourceItem.findMany({
        where: { sourceId: ids.wire },
        orderBy: { publishedAt: 'asc' },
      });
      const [sameLink, sameHeadline, gains300, gains450, ril] = items;
      const original = await prisma.newsSourceItem.findFirstOrThrow({
        where: { sourceId: ids.rbi, url: `${feedBase}/rbi/1` },
      });
      expect(sameLink).toMatchObject({
        status: 'DUPLICATE',
        duplicateOfId: original.id,
        duplicateScore: 1,
      });
      expect(sameHeadline).toMatchObject({
        status: 'DUPLICATE',
        duplicateOfId: original.id,
      });
      expect(gains300.status).toBe('NEW');
      expect(gains450.status).toBe('NEW');
      expect(gains300.stockRefs.sort()).toEqual(['NSE:HDFCBANK', 'NSE:INFY']);
      expect(ril.stockRefs).toEqual(['NSE:RELIANCE']);
      // Headline-only source: no summary kept even though the feed sent one.
      expect(gains300.summary).toBeNull();
    });

    it('records failures, backs off and retries', async () => {
      const bad = await as('chief')
        .post(`${S}/sources`)
        .send({ name: 'Broken feed', type: 'RSS', url: `${feedBase}/fail.xml` })
        .expect(201);
      ids.bad = bad.body.id;
      const run = await ingest.run(ids.bad, 'SCHEDULE');
      expect(run).toMatchObject({ status: 'FAILED', httpStatus: 500 });
      expect(run!.error).toMatch(/had a problem \(HTTP 500\)/);
      const s = await prisma.newsSource.findUniqueOrThrow({
        where: { id: ids.bad },
      });
      expect(s.consecutiveFailures).toBe(1);
      const list = await as('chief').get(`${S}/sources`).expect(200);
      expect(
        list.body.find((x: { id: string }) => x.id === ids.bad).health,
      ).toBe('degraded');
      const logs = await as('writer')
        .get(`${S}/sources/logs?status=FAILED`)
        .expect(200);
      expect(logs.body.items[0]).toMatchObject({
        source: { id: ids.bad },
        status: 'FAILED',
        httpStatus: 500,
      });
      await as('writer')
        .post(`${S}/sources/logs/${logs.body.items[0].id}/retry`)
        .expect(403);
      await as('chief')
        .post(`${S}/sources/logs/${logs.body.items[0].id}/retry`)
        .expect(201);
      const okLog = await prisma.newsFetchLog.findFirstOrThrow({
        where: { status: 'SUCCESS' },
      });
      await as('chief').post(`${S}/sources/logs/${okLog.id}/retry`).expect(409);
    });

    it('claims due sources for the sweep exactly once', async () => {
      await prisma.newsSource.updateMany({
        data: { nextPollAt: new Date(Date.now() - 60_000) },
      });
      const first = await ingest.claimDue();
      expect(first.sort()).toEqual(
        [ids.api, ids.bad, ids.rbi, ids.wire].sort(),
      );
      expect(await ingest.claimDue()).toEqual([]);
    });

    it('lets people triage the incoming list, but not viewers', async () => {
      const list = await as('writer')
        .get(`${S}/source-items?status=NEW`)
        .expect(200);
      expect(list.body.counts).toMatchObject({ NEW: 6, DUPLICATE: 2 });
      const gold = list.body.items.find((i: { title: string }) =>
        i.title.includes('gold loans'),
      );
      await as('viewer')
        .post(`${S}/source-items/${gold.id}/dismiss`)
        .expect(403);
      const dismissed = await as('writer')
        .post(`${S}/source-items/${gold.id}/dismiss`)
        .expect(201);
      expect(dismissed.body).toMatchObject({
        status: 'DISMISSED',
        handledBy: { displayName: 'Neha Kapoor' },
      });
      await as('writer')
        .post(`${S}/source-items/${gold.id}/dismiss`)
        .expect(409);
      await as('writer')
        .post(`${S}/source-items/${gold.id}/restore`)
        .expect(201);
      const filtered = await as('writer')
        .get(`${S}/source-items?stock=NSE:INFY&status=ALL`)
        .expect(200);
      expect(
        filtered.body.items.map((i: { title: string }) => i.title),
      ).toEqual(
        expect.arrayContaining([
          'Infosys and HDFC Bank lead gains as Sensex rises 300 points',
        ]),
      );
    });

    it('starts a story as an ordinary draft, never published', async () => {
      const gains = await prisma.newsSourceItem.findFirstOrThrow({
        where: { title: { startsWith: 'Infosys and HDFC Bank' } },
      });
      const res = await as('writer')
        .post(`${S}/source-items/${gains.id}/story`)
        .send({})
        .expect(201);
      const article = await prisma.newsArticle.findUniqueOrThrow({
        where: { id: res.body.articleId },
        include: { stocks: true, createdBy: true },
      });
      expect(article).toMatchObject({
        status: 'DRAFT',
        isAiGenerated: false,
        title: gains.title,
      });
      expect(article.createdBy?.displayName).toBe('Neha Kapoor');
      expect(article.stocks.map((s) => s.symbol).sort()).toEqual([
        'HDFCBANK',
        'INFY',
      ]);
      expect(article.sourceAttribution).toEqual([
        expect.objectContaining({
          name: 'Market wire',
          url: `${feedBase}/wire/2`,
        }),
      ]);
      expect(article.editorialNotes).toMatch(/Started from Market wire/);
      const item = await prisma.newsSourceItem.findUniqueOrThrow({
        where: { id: gains.id },
      });
      expect(item).toMatchObject({ status: 'DRAFTED', articleId: article.id });
      await as('editor')
        .post(`${S}/source-items/${gains.id}/story`)
        .send({})
        .expect(409);
      ids.storyFromItem = article.id;
      // Not on the public site.
      await http().get(`/api/v1/news/${article.slug}`).expect(404);
    });

    it('takes manual submissions through the same checks', async () => {
      await as('writer')
        .post(`${S}/source-items`)
        .send({ title: 'Tip about a merger' })
        .expect(403);
      const tip = await as('researcher')
        .post(`${S}/source-items`)
        .send({
          title: 'TCS board to consider share buyback on Friday',
          summary: 'Exchange filing says the board meets on Friday.',
          url: 'https://example.com/tcs?utm_campaign=x',
        })
        .expect(201);
      expect(tip.body).toMatchObject({
        status: 'NEW',
        url: 'https://example.com/tcs',
        source: { name: 'Manual submissions', type: 'MANUAL' },
      });
      expect(tip.body.topics).toContain('corporate_action');
      expect(tip.body.stocks).toEqual([
        expect.objectContaining({ symbol: 'TCS' }),
      ]);
      await as('researcher')
        .post(`${S}/source-items`)
        .send({
          title: 'TCS board to consider share buyback on Friday',
          url: 'https://example.com/tcs',
        })
        .expect(409);
    });

    it('manages stock mapping with server-side checks', async () => {
      await as('writer')
        .post(`${S}/stock-mapping`)
        .send({ phrase: 'HUL', symbol: 'INFY' })
        .expect(403);
      const bad = await as('chief')
        .post(`${S}/stock-mapping`)
        .send({ phrase: 'Zed', symbol: 'NOTREAL' })
        .expect(400);
      expect(msg(bad)).toMatch(/isn’t an NSE-listed company/);
      const alias = await as('chief')
        .post(`${S}/stock-mapping`)
        .send({ phrase: 'Infy', symbol: 'INFY' })
        .expect(201);
      const test = await as('writer')
        .post(`${S}/stock-mapping/test`)
        .send({ text: 'Infy and RIL rise; Reserve Bank of India holds' })
        .expect(201);
      expect(
        test.body.matches.map(
          (m: { symbol: string; via: string }) => `${m.symbol}:${m.via}`,
        ),
      ).toEqual(['INFY:alias', 'RELIANCE:alias']);
      await as('chief').del(`${S}/stock-mapping/${alias.body.id}`).expect(204);
    });

    it('keeps AI off until it is set up, and AI settings to ai.configure', async () => {
      const status = await as('writer').get(`${S}/ai/status`).expect(200);
      expect(status.body).toMatchObject({ enabled: false, ready: false });
      const off = await as('writer')
        .post(`${S}/ai/jobs`)
        .send({ task: 'HEADLINES', articleId: ids.storyFromItem })
        .expect(409);
      expect(off.body.message.code).toBe('ai_off');
      await as('writer').get(`${S}/ai/settings`).expect(403);
      await as('editor').get(`${S}/ai/settings`).expect(403);
      const settings = await as('chief').get(`${S}/ai/settings`).expect(200);
      expect(settings.body).toMatchObject({
        enabled: false,
        providerId: null,
        version: 1,
      });
      const noProvider = await as('chief')
        .put(`${S}/ai/settings`)
        .send({ version: 1, enabled: true })
        .expect(400);
      expect(msg(noProvider)).toMatch(/Pick a provider/);
    });

    it('adds a provider with a write-only key, tests it and switches AI on', async () => {
      const p = await as('chief')
        .post(`${S}/ai/providers`)
        .send({
          kind: 'OPENAI_COMPATIBLE',
          name: 'Fake model',
          baseUrl: `http://127.0.0.1:${portOf(ai)}/v1`,
          model: 'fake-model-1',
          apiKey: 'sk-fake-999',
          inputCostPerMTok: 2,
          outputCostPerMTok: 10,
        })
        .expect(201);
      ids.provider = p.body.id;
      expect(JSON.stringify(p.body)).not.toContain('sk-fake-999');
      expect(p.body).toMatchObject({ hasKey: true, keyReadable: true });
      const row = await prisma.aiProvider.findUniqueOrThrow({
        where: { id: ids.provider },
      });
      expect(row.apiKey).not.toContain('sk-fake-999');
      const tested = await as('chief')
        .post(`${S}/ai/providers/${ids.provider}/test`)
        .expect(201);
      expect(tested.body).toMatchObject({ ok: true, model: 'fake-model-1' });
      expect(aiCalls.at(-1)?.auth).toBe('Bearer sk-fake-999');
      const on = await as('chief')
        .put(`${S}/ai/settings`)
        .send({ version: 1, enabled: true, providerId: ids.provider })
        .expect(200);
      expect(on.body).toMatchObject({ enabled: true, version: 2 });
      await as('chief')
        .put(`${S}/ai/settings`)
        .send({ version: 1, dailyJobsPerUser: 5 })
        .expect(409);
      await as('chief').del(`${S}/ai/providers/${ids.provider}`).expect(409);
    });

    it('withholds AI suggestions with figures that are not in the story', async () => {
      const draft = await as('writer')
        .get(`${S}/articles/${ids.storyFromItem}`)
        .expect(200);
      await as('writer')
        .patch(`${S}/articles/${ids.storyFromItem}`)
        .send({
          version: draft.body.version,
          content: {
            type: 'doc',
            content: [
              {
                type: 'paragraph',
                content: [
                  {
                    type: 'text',
                    text: 'The RBI kept its repo rate at 5.5% on Monday, and the Sensex rose 300 points as Infosys and HDFC Bank gained in afternoon trade.',
                  },
                ],
              },
            ],
          },
        })
        .expect(200);
      await as('viewer')
        .post(`${S}/ai/jobs`)
        .send({ task: 'HEADLINES', articleId: ids.storyFromItem })
        .expect(403);
      // Another writer's story: no AI for it.
      await as('researcher')
        .post(`${S}/ai/jobs`)
        .send({ task: 'HEADLINES', articleId: ids.storyFromItem })
        .expect(404);
      const job = await as('writer')
        .post(`${S}/ai/jobs`)
        .send({ task: 'HEADLINES', articleId: ids.storyFromItem })
        .expect(201);
      expect(job.body.status).toBe('QUEUED');
      // The same request while the first is waiting returns the first.
      const dup = await as('writer')
        .post(`${S}/ai/jobs`)
        .send({ task: 'HEADLINES', articleId: ids.storyFromItem })
        .expect(201);
      expect(dup.body.id).toBe(job.body.id);
      expect(await runner.run(job.body.id)).toBe('SUCCEEDED');
      expect(await runner.run(job.body.id)).toBeNull();
      const done = await as('writer')
        .get(`${S}/ai/jobs/${job.body.id}`)
        .expect(200);
      expect(done.body.output.headlines).toEqual([
        'RBI holds the repo rate at 5.5%',
        'Central bank keeps rates on hold',
      ]);
      expect(done.body.checks.withheld).toEqual([
        {
          text: 'Sensex jumps 700 points after RBI decision',
          figures: ['700'],
        },
      ]);
      expect(done.body).toMatchObject({
        inputTokens: 1200,
        outputTokens: 300,
        costUsd: 0.0054,
        model: 'fake-model-1',
      });
      expect(done.body.input.article.text).toMatch(/Sensex rose 300 points/);

      // Using a headline labels the story AI-assisted, and the label then stays.
      await as('writer')
        .post(`${S}/ai/jobs/${job.body.id}/applied`)
        .expect(201);
      const after = await prisma.newsArticle.findUniqueOrThrow({
        where: { id: ids.storyFromItem },
      });
      expect(after.isAiGenerated).toBe(true);
      const clear = await as('writer')
        .patch(`${S}/articles/${ids.storyFromItem}`)
        .send({ version: after.version, isAiGenerated: false })
        .expect(400);
      expect(msg(clear)).toMatch(/keeps its AI-assisted label/);
      // Nothing was published along the way.
      expect(after.status).toBe('DRAFT');
    });

    it('drafts from a source only where its terms allow, and keeps the draft for a person', async () => {
      const wireItem = await prisma.newsSourceItem.findFirstOrThrow({
        where: { sourceId: ids.wire, status: 'NEW' },
      });
      const blocked = await as('writer')
        .post(`${S}/ai/jobs`)
        .send({ task: 'DRAFT_FROM_SOURCE', sourceItemId: wireItem.id })
        .expect(403);
      expect(msg(blocked)).toMatch(/don’t allow AI drafts/);

      await as('chief')
        .patch(`${S}/sources/${ids.rbi}`)
        .send({ allowAiDrafts: true })
        .expect(200);
      // Items keep the terms they arrived under: the RBI items stay closed to AI.
      const rbiItem = await prisma.newsSourceItem.findFirstOrThrow({
        where: { sourceId: ids.rbi, url: `${feedBase}/rbi/1` },
      });
      await as('writer')
        .post(`${S}/ai/jobs`)
        .send({ task: 'DRAFT_FROM_SOURCE', sourceItemId: rbiItem.id })
        .expect(403);

      // A new item after the change may be drafted.
      rbiItems.push({
        title: 'RBI keeps CRR unchanged at 3%',
        path: '/rbi/3',
        desc: 'The cash reserve ratio stays at 3 per cent. The repo rate is 5.5%. The decision was unanimous.',
        date: 'Tue, 27 Oct 2026 10:00:00 +0530',
      });
      rbiEtag = 'v3';
      const articlesBefore = await prisma.newsArticle.count();
      await as('chief')
        .put(`${S}/ai/settings`)
        .send({ version: 2, autoDraft: true })
        .expect(200);
      const run = await ingest.run(ids.rbi, 'MANUAL');
      expect(run).toMatchObject({ itemsNew: 1 });
      const crr = await prisma.newsSourceItem.findFirstOrThrow({
        where: { url: `${feedBase}/rbi/3` },
      });
      const auto = await prisma.aiJob.findFirstOrThrow({
        where: { sourceItemId: crr.id },
      });
      expect(auto).toMatchObject({
        task: 'DRAFT_FROM_SOURCE',
        status: 'QUEUED',
        requestedById: null,
      });
      expect(await runner.run(auto.id)).toBe('SUCCEEDED');
      // Automatic drafting created no story, and published nothing.
      expect(await prisma.newsArticle.count()).toBe(articlesBefore);

      const item = await as('writer')
        .get(`${S}/source-items/${crr.id}`)
        .expect(200);
      const out = item.body.draft.output;
      expect(out.keyPoints).toEqual(['The repo rate stays at 5.5%']);
      expect(out.sections[0].paragraphs).toEqual([
        'The Reserve Bank of India kept its repo rate at 5.5% on Monday.',
        'The central bank said inflation remained within its target band.',
      ]);
      expect(
        item.body.draft.checks.removed.map((r: { text: string }) => r.text),
      ).toEqual(['Analysts expect a cut of 25 basis points next year.']);
      expect(
        item.body.draft.checks.withheld.map((w: { text: string }) => w.text),
      ).toEqual(['Bank stocks rose 4% on the news']);

      // A person starts the story from the draft: their DRAFT, labelled AI-assisted.
      const started = await as('editor')
        .post(`${S}/source-items/${crr.id}/story`)
        .send({ aiJobId: auto.id })
        .expect(201);
      const story = await prisma.newsArticle.findUniqueOrThrow({
        where: { id: started.body.articleId },
        include: { createdBy: true },
      });
      expect(story).toMatchObject({
        status: 'DRAFT',
        isAiGenerated: true,
        title: 'RBI holds the repo rate at 5.5%',
      });
      expect(story.createdBy?.displayName).toBe('Rahul Verma');
      expect(story.contentText).toContain(
        'inflation remained within its target band',
      );
      expect(story.contentText).not.toContain('25 basis points');
      expect(story.editorialNotes).toMatch(/AI draft/);
      expect(
        (await prisma.aiJob.findUniqueOrThrow({ where: { id: auto.id } }))
          .articleId,
      ).toBe(story.id);
      ids.aiStory = story.id;
      // The editor wrote it (via the AI), so they can't sign it off themselves.
      const v = (
        await as('editor').get(`${S}/articles/${story.id}`).expect(200)
      ).body.version;
      await as('editor')
        .post(`${S}/articles/${story.id}/submit`)
        .send({ version: v })
        .expect(200);
      const v2 = (
        await as('editor').get(`${S}/articles/${story.id}`).expect(200)
      ).body.version;
      await as('editor')
        .post(`${S}/articles/${story.id}/publish`)
        .send({ version: v2 })
        .expect(403);
    });

    it('enforces the budget and the daily allowance', async () => {
      const s = await as('chief').get(`${S}/ai/settings`).expect(200);
      await as('chief')
        .put(`${S}/ai/settings`)
        .send({ version: s.body.version, dailyJobsPerUser: 1 })
        .expect(200);
      const capped = await as('writer')
        .post(`${S}/ai/jobs`)
        .send({ task: 'SUMMARY', articleId: ids.storyFromItem })
        .expect(429);
      expect(msg(capped)).toMatch(/today’s 1 AI requests/);
      const s2 = await as('chief').get(`${S}/ai/settings`).expect(200);
      await as('chief')
        .put(`${S}/ai/settings`)
        .send({
          version: s2.body.version,
          dailyJobsPerUser: 60,
          monthlyBudgetUsd: 0.01,
        })
        .expect(200);
      const broke = await as('writer')
        .post(`${S}/ai/jobs`)
        .send({ task: 'SUMMARY', articleId: ids.storyFromItem })
        .expect(429);
      expect(msg(broke)).toMatch(/budget has been used/);
      const usage = await as('chief').get(`${S}/ai/usage`).expect(200);
      expect(usage.body.spendUsd).toBeGreaterThan(0.01);
      const history = await as('chief')
        .get(`${S}/ai/jobs?scope=all`)
        .expect(200);
      expect(history.body.total).toBeGreaterThanOrEqual(2);
      await as('writer').get(`${S}/ai/jobs?scope=all`).expect(403);
    });

    it('finds similar stories without the AI, and reports source health', async () => {
      const sim = await as('editor')
        .get(`${S}/articles/${ids.aiStory}/similar`)
        .expect(200);
      expect(sim.body.items.map((i: { title: string }) => i.title)).toContain(
        'RBI keeps repo rate at 5.5%, signals long pause',
      );
      // Different figures are different events, not repeats.
      const other = await as('writer')
        .get(`${S}/articles/${ids.storyFromItem}/similar`)
        .expect(200);
      expect(
        other.body.items.map((i: { title: string }) => i.title),
      ).not.toContain(
        'Sensex rises 450 points as Infosys and HDFC Bank lead gains',
      );
      const dash = await as('chief').get(`${S}/dashboard`).expect(200);
      expect(dash.body.sources).toMatchObject({ total: 5, manual: 1 });
      expect(dash.body.sources.waiting).toBeGreaterThan(0);
      const writerDash = await as('viewer').get(`${S}/dashboard`).expect(200);
      expect(writerDash.body.sources).not.toBeNull();
    });

    it('never published anything on its own', async () => {
      expect(
        await prisma.newsArticle.count({
          where: { status: { in: ['PUBLISHED', 'SCHEDULED', 'APPROVED'] } },
        }),
      ).toBe(0);
    });

    it('lets only a Super Admin choose what happens to new items', async () => {
      const source = {
        name: 'Desk wire',
        type: 'RSS',
        format: 'FEED',
        url: `${feedBase}/desk.xml`,
        usage: 'SUMMARY',
        attribution: 'Desk Wire',
      };
      const early = await as('researcher')
        .post(`${S}/sources`)
        .send({ ...source, arrivalMode: 'DRAFT' })
        .expect(403);
      expect(msg(early)).toMatch(/Only a Super Admin/);
      const created = await as('researcher')
        .post(`${S}/sources`)
        .send(source)
        .expect(201);
      ids.desk = created.body.id;
      expect(created.body).toMatchObject({
        arrivalMode: 'INBOX',
        autoDailyLimit: 20,
      });
      // Even an Admin, who may edit sources, can't change it.
      const refused = await as('admin')
        .patch(`${S}/sources/${ids.desk}`)
        .send({ arrivalMode: 'PUBLISH' })
        .expect(403);
      expect(msg(refused)).toMatch(/Only a Super Admin/);
      const headlineOnly = await as('chief')
        .post(`${S}/sources`)
        .send({
          name: 'Headlines only',
          type: 'RSS',
          format: 'FEED',
          url: `${feedBase}/desk2.xml`,
          usage: 'HEADLINE_ONLY',
          arrivalMode: 'PUBLISH',
        })
        .expect(400);
      expect(msg(headlineOnly)).toMatch(/summary or full text/);
      const set = await as('chief')
        .patch(`${S}/sources/${ids.desk}`)
        .send({ arrivalMode: 'PUBLISH', autoDailyLimit: 2 })
        .expect(200);
      expect(set.body).toMatchObject({
        arrivalMode: 'PUBLISH',
        autoDailyLimit: 2,
      });
      // Its other settings stay editable by those who may edit sources.
      await as('admin')
        .patch(`${S}/sources/${ids.desk}`)
        .send({ pollMinutes: 60 })
        .expect(200);
    });

    it('publishes a source’s new items itself, once each, within its daily limit', async () => {
      deskFeeds['/desk.xml'] = [
        {
          title: 'Fed holds rates steady at 4.25%',
          path: '/desk/1',
          desc: 'The Federal Open Market Committee kept the target range for the federal funds rate unchanged and said it would keep watching inflation, wages and jobs data closely before deciding on further adjustments, while members noted that economic activity expanded at a solid pace and that uncertainty about the outlook remained elevated across global markets.',
          date: 'Mon, 02 Nov 2026 09:00:00 +0530',
        },
        {
          title: 'Treasury yields climb after the decision',
          path: '/desk/2',
          desc: 'Yields on ten year Treasury notes rose after the decision as traders trimmed bets on rate reductions this year.',
          date: 'Mon, 02 Nov 2026 09:10:00 +0530',
        },
        {
          title: 'Dollar firms against major currencies',
          path: '/desk/3',
          desc: 'The dollar index gained half a percent against a basket of major currencies in early trade.',
          date: 'Mon, 02 Nov 2026 09:20:00 +0530',
        },
      ];
      await ingest.run(ids.desk, 'MANUAL');
      const items = await prisma.newsSourceItem.findMany({
        where: { sourceId: ids.desk },
        orderBy: { publishedAt: 'asc' },
      });
      // Daily limit 2: the third waits in Incoming news.
      expect(items.map((i) => i.status)).toEqual(['DRAFTED', 'DRAFTED', 'NEW']);
      const stories = await prisma.newsArticle.findMany({
        where: { id: { in: items.map((i) => i.articleId!).filter(Boolean) } },
        include: { author: true },
        orderBy: { title: 'asc' },
      });
      expect(stories).toHaveLength(2);
      for (const story of stories) {
        expect(story).toMatchObject({
          status: 'PUBLISHED',
          createdById: null,
          isAiGenerated: false,
        });
        expect(story.publishedAt).not.toBeNull();
        expect(story.author?.name).toBe('StockVirtue News Desk');
      }
      const fed = stories.find((st) => st.title.startsWith('Fed'))!;
      expect(fed.contentText).toContain('Federal Open Market Committee');
      expect(fed.sourceAttribution).toEqual([
        expect.objectContaining({
          name: 'Desk Wire',
          url: `${feedBase}/desk/1`,
        }),
      ]);
      const pub = await http().get(`/api/v1/news/${fed.slug}`).expect(200);
      expect(pub.body.title).toBe('Fed holds rates steady at 4.25%');
      const audit = await prisma.auditLog.findFirstOrThrow({
        where: { entityId: fed.id, action: 'news.article.create' },
      });
      expect(audit.actorEmail).toBe('automation (Desk wire)');

      // The same items again: nothing new, the limit still holds.
      await ingest.run(ids.desk, 'MANUAL');
      expect(
        await prisma.newsArticle.count({ where: { authorId: fed.authorId } }),
      ).toBe(2);
    });

    it('holds back what another source already covers, and saves drafts when asked to', async () => {
      const other = await as('chief')
        .post(`${S}/sources`)
        .send({
          name: 'Other wire',
          type: 'RSS',
          format: 'FEED',
          url: `${feedBase}/desk2.xml`,
          usage: 'SUMMARY',
          attribution: 'Other Wire',
          arrivalMode: 'DRAFT',
        })
        .expect(201);
      deskFeeds['/desk2.xml'] = [
        {
          // The Fed story again, told under another headline.
          title: 'US central bank leaves policy rate unchanged',
          path: '/desk2/1',
          desc: 'The Federal Open Market Committee kept the target range for the federal funds rate unchanged and said it would keep watching inflation, wages and jobs data closely before deciding on further adjustments, while members noted that economic activity expanded at a solid pace and that uncertainty about the outlook remained elevated across global markets, officials said.',
          date: 'Mon, 02 Nov 2026 09:30:00 +0530',
        },
        {
          title: 'Gold climbs to a record as the dollar weakens',
          path: '/desk2/2',
          desc: 'Gold prices rose to a record high in Asian trade as investors bought the metal on hopes of easier policy.',
          date: 'Mon, 02 Nov 2026 09:40:00 +0530',
        },
      ];
      await ingest.run(other.body.id, 'MANUAL');
      const items = await prisma.newsSourceItem.findMany({
        where: { sourceId: other.body.id },
        orderBy: { publishedAt: 'asc' },
      });
      const fedItem = await prisma.newsSourceItem.findFirstOrThrow({
        where: { sourceId: ids.desk, url: `${feedBase}/desk/1` },
      });
      expect(items[0]).toMatchObject({
        status: 'DUPLICATE',
        duplicateOfId: fedItem.id,
        articleId: null,
      });
      expect(items[1].status).toBe('DRAFTED');
      const draft = await prisma.newsArticle.findUniqueOrThrow({
        where: { id: items[1].articleId! },
      });
      expect(draft.status).toBe('DRAFT');
      expect(draft.editorialNotes).toMatch(/Check it against the source/);
      // Editors find it among the drafts; readers don't see it.
      const list = await as('editor')
        .get(`${S}/articles`)
        .query({ status: 'DRAFT' })
        .expect(200);
      expect(
        list.body.items.some((a: { id: string }) => a.id === draft.id),
      ).toBe(true);
      await http().get(`/api/v1/news/${draft.slug}`).expect(404);
    });

    it('offers a catalogue of official sources with their terms', async () => {
      const cat = await as('viewer').get(`${S}/sources/catalogue`).expect(200);
      const fed = cat.body.find(
        (c: { key: string }) => c.key === 'fed-monetary',
      );
      expect(fed).toMatchObject({
        usage: 'FULL_TEXT',
        added: false,
        termsUrl: 'https://www.federalreserve.gov/disclaimer.htm',
      });
      expect(
        cat.body.find((c: { key: string }) => c.key === 'nse-circulars'),
      ).toMatchObject({ usage: 'HEADLINE_ONLY' });
      await as('viewer')
        .post(`${S}/sources/catalogue/fed-monetary`)
        .expect(403);
      const added = await as('researcher')
        .post(`${S}/sources/catalogue/fed-monetary`)
        .expect(201);
      expect(added.body).toMatchObject({
        name: 'US Federal Reserve – monetary policy',
        usage: 'FULL_TEXT',
        arrivalMode: 'INBOX',
        pollMinutes: 15,
      });
      expect(added.body.licenceNote).toMatch(/Public domain/);
      // Not fetched here: keep the test off the internet.
      await prisma.newsSource.update({
        where: { id: added.body.id },
        data: { isActive: false },
      });
      await as('researcher')
        .post(`${S}/sources/catalogue/fed-monetary`)
        .expect(409);
      await as('researcher').post(`${S}/sources/catalogue/nope`).expect(404);
      const again = await as('viewer')
        .get(`${S}/sources/catalogue`)
        .expect(200);
      expect(
        again.body.find((c: { key: string }) => c.key === 'fed-monetary').added,
      ).toBe(true);
    });

    it('files government and regulator sources in Official updates', async () => {
      // As the official-updates migration leaves it.
      const official = await prisma.newsCategory.create({
        data: {
          slug: 'official-updates',
          name: 'Official updates',
          keepSeparate: true,
        },
      });
      const cat = await as('viewer').get(`${S}/sources/catalogue`).expect(200);
      const find = (key: string) =>
        cat.body.find((c: { key: string }) => c.key === key);
      expect(find('rbi-press')).toMatchObject({ official: true });
      expect(find('pib-all')).toMatchObject({ official: true });
      expect(find('nse-circulars')).toMatchObject({ official: false });
      const rbi = await as('researcher')
        .post(`${S}/sources/catalogue/rbi-press`)
        .expect(201);
      expect(rbi.body.category).toEqual({
        id: official.id,
        name: 'Official updates',
      });
      const nse = await as('researcher')
        .post(`${S}/sources/catalogue/nse-circulars`)
        .expect(201);
      expect(nse.body.category).toBeNull();
      // Not fetched here: keep the test off the internet.
      await prisma.newsSource.updateMany({
        where: { id: { in: [rbi.body.id, nse.body.id] } },
        data: { isActive: false },
      });
    });

    it('brings a licensed source’s pictures into the library, credited, and names sources without links', async () => {
      // Pictures only ever come with licensed full text.
      const summary = await as('chief')
        .post(`${S}/sources`)
        .send({
          name: 'Summary wire',
          type: 'RSS',
          format: 'FEED',
          url: `${feedBase}/summary.xml`,
          usage: 'SUMMARY',
          useImages: true,
          isActive: false,
        })
        .expect(201);
      expect(summary.body.useImages).toBe(false);
      const licensed = await as('chief')
        .post(`${S}/sources`)
        .send({
          name: 'Licensed wire',
          type: 'LICENSED_API',
          format: 'FEED',
          url: `${feedBase}/licensed.xml`,
          usage: 'FULL_TEXT',
          useImages: true,
          attribution: 'Licensed Wire',
          arrivalMode: 'PUBLISH',
        })
        .expect(201);
      expect(licensed.body).toMatchObject({
        useImages: true,
        arrivalMode: 'PUBLISH',
      });
      // Test shows which items bring a picture, before anything is stored.
      const preview = await as('chief')
        .post(`${S}/sources/test`)
        .send({ sourceId: licensed.body.id })
        .expect(201);
      expect(
        preview.body.items.map((i: { hasImage: boolean }) => i.hasImage),
      ).toEqual([true, true, true]);
      const audit = await prisma.auditLog.findFirstOrThrow({
        where: { action: 'news.source.create', entityId: licensed.body.id },
      });
      expect(audit.after).toMatchObject({ useImages: true });

      await ingest.run(licensed.body.id, 'MANUAL');
      const items = await prisma.newsSourceItem.findMany({
        where: { sourceId: licensed.body.id },
        orderBy: { title: 'desc' },
      });
      expect(items.map((i) => [i.title, i.imageUrl])).toEqual([
        ['Steel output rises 8% in October', `${feedBase}/pics/photo.png`],
        [
          'Power demand hits a seasonal high',
          `${feedBase}/pics/photo.png?again=1`,
        ],
        [
          'Cement makers raise prices in the south',
          `${feedBase}/pics/pixel.gif`,
        ],
      ]);
      expect(items.map((i) => i.status)).toEqual([
        'DRAFTED',
        'DRAFTED',
        'DRAFTED',
      ]);
      const stories = await prisma.newsArticle.findMany({
        where: { id: { in: items.map((i) => i.articleId!) } },
        include: { featuredImage: true },
      });
      const byTitle = new Map(stories.map((st) => [st.title, st]));
      const steel = byTitle.get('Steel output rises 8% in October')!;
      expect(steel.status).toBe('PUBLISHED');
      expect(steel.contentText).toContain('Demand from construction');
      expect(steel.featuredImage).toMatchObject({
        status: 'READY',
        credit: 'Licensed Wire',
        alt: 'Steel output rises 8% in October',
        width: 800,
        height: 500,
        uploadedById: null,
        originalName: 'photo.png',
      });
      // A tracking pixel isn't a picture; the same photo again is the same asset.
      expect(
        byTitle.get('Cement makers raise prices in the south')!.featuredImageId,
      ).toBeNull();
      expect(
        byTitle.get('Power demand hits a seasonal high')!.featuredImageId,
      ).toBe(steel.featuredImageId);
      expect(
        await prisma.mediaAsset.count({ where: { credit: 'Licensed Wire' } }),
      ).toBe(1);
      const imported = await prisma.auditLog.findFirstOrThrow({
        where: { action: 'media.import', entityId: steel.featuredImageId! },
      });
      expect(imported.actorEmail).toBe('automation (Licensed wire)');
      // The newsroom keeps the link (duplicate checks, the editor) ...
      expect(steel.sourceAttribution).toEqual([
        expect.objectContaining({ url: `${feedBase}/lic/1` }),
      ]);
      // ... readers get the picture, its credit and the source's name only.
      const pub = await http().get(`/api/v1/news/${steel.slug}`).expect(200);
      expect(pub.body.image).toMatchObject({ credit: 'Licensed Wire' });
      expect(pub.body.sources).toEqual([
        { name: 'Licensed Wire', note: expect.stringMatching(/^Published /) },
      ]);
      expect(JSON.stringify(pub.body)).not.toContain('/lic/1');
      const inApp = await http()
        .get(`/api/v1/news/${steel.slug}`)
        .query({ format: 'app' })
        .expect(200);
      expect(JSON.stringify(inApp.body)).not.toContain('/lic/1');

      // A person starting a story from such an item gets the picture too.
      const waiting = await prisma.newsSourceItem.create({
        data: {
          sourceId: licensed.body.id,
          externalHash: 'manual-photo',
          title: 'Coal stocks at plants improve',
          titleKey: 'coal stocks plants improve',
          usage: 'FULL_TEXT',
          attribution: 'Licensed Wire',
          imageUrl: `${feedBase}/pics/photo.png?third=1`,
        },
      });
      const started = await as('editor')
        .post(`${S}/source-items/${waiting.id}/story`)
        .send({})
        .expect(201);
      const draft = await prisma.newsArticle.findUniqueOrThrow({
        where: { id: started.body.articleId },
      });
      expect(draft).toMatchObject({
        status: 'DRAFT',
        featuredImageId: steel.featuredImageId,
      });
    });
  },
);
