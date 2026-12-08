/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument, @typescript-eslint/require-await */
// ^ supertest response bodies are untyped JSON; fakes mirror async APIs.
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
import { PassportModule } from '@nestjs/passport';
import { Test } from '@nestjs/testing';
import type { MulticastMessage } from 'firebase-admin/messaging';
import request from 'supertest';
import { App } from 'supertest/types';
import { AuditModule } from '../src/audit/audit.module';
import { JwtStrategy } from '../src/auth/strategies/jwt.strategy';
import { grantStaffRole } from '../src/cli/grant-staff-role';
import { AllExceptionsFilter } from '../src/common/all-exceptions.filter';
import { hashPassword } from '../src/common/password';
import configuration from '../src/config/configuration';
import { FirebaseAdminService } from '../src/firebase/firebase-admin.service';
import { MailService } from '../src/mail/mail.service';
import { CompanyDirectoryService } from '../src/market/company-directory.service';
import { NewsroomModule } from '../src/newsroom/newsroom.module';
import {
  DAILY_NEWS_PUSHES,
  NEWS_CHANNEL_ID,
  NewsPushService,
} from '../src/newsroom/push/news-push.service';
import { PrismaModule } from '../src/prisma/prisma.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { RbacModule } from '../src/rbac/rbac.module';
import { RedisModule } from '../src/redis/redis.module';
import { RedisService } from '../src/redis/redis.service';
import { StaffModule } from '../src/staff/staff.module';
import { StorageModule } from '../src/storage/storage.module';
import { StorageService } from '../src/storage/storage.service';
import { UsersService } from '../src/users/users.service';
import { FAKE_STOCKS, withFakeMarket } from './newsroom-market-fakes';

// firebase-admin/auth pulls in an ESM-only package Jest can't load; the
// push service only needs the class as a provider token (FCM is faked).
jest.mock('../src/firebase/firebase-admin.service', () => ({
  FirebaseAdminService: class FirebaseAdminService {},
}));

/**
 * Phase 8: what the app reads and keeps — the native-reader document,
 * bookmarks, news alerts — and the breaking-news / followed-stock pushes.
 * Wipes newsroom and user tables, so it only runs locally against
 * throwaway Postgres + Redis:
 *
 *   E2E_ALLOW_DB_RESET=1 DATABASE_URL=postgresql://sv:sv@localhost:55432/sv \
 *   REDIS_PORT=56379 npx jest --config ./test/jest-e2e.json newsroom-readers --runInBand
 */
const allowed =
  process.env.E2E_ALLOW_DB_RESET === '1' &&
  /@(localhost|127\.0\.0\.1):\d+\//.test(process.env.DATABASE_URL ?? '');
const describeDb = allowed ? describe : describe.skip;
jest.setTimeout(60_000);

const PW = 'correct-horse-battery';
const SECRET = 'e2e-access-secret-0123456789-abcdefghij';
const CDN = 'https://cdn.sv.test/media';

class FakeMail {
  codes: { to: string; code: string }[] = [];
  async sendStaffLoginCode(to: string, code: string) {
    this.codes.push({ to, code });
  }
  async sendStaffInvitation() {}
  async sendEditorAlert() {}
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

/** FCM stand-in: records each multicast, refuses tokens marked dead. */
const fcm = {
  sent: [] as MulticastMessage[],
  dead: new Set<string>(),
  /** FCM itself is down: every message refused as server-unavailable. */
  down: false,
};
const firebase = {
  configured: true,
  messaging: () => ({
    sendEachForMulticast: async (m: MulticastMessage) => {
      fcm.sent.push(m);
      const responses = m.tokens.map((t) =>
        fcm.down
          ? { success: false, error: { code: 'messaging/server-unavailable' } }
          : fcm.dead.has(t)
            ? {
                success: false,
                error: { code: 'messaging/registration-token-not-registered' },
              }
            : { success: true, messageId: `m-${t}` },
      );
      return {
        successCount: responses.filter((r) => r.success).length,
        failureCount: responses.filter((r) => !r.success).length,
        responses,
      };
    },
  }),
};

const doc = (...blocks: unknown[]) => ({ type: 'doc', content: blocks });
const para = (...content: unknown[]) => ({ type: 'paragraph', content });
const text = (t: string, marks?: unknown[]) =>
  marks ? { type: 'text', text: t, marks } : { type: 'text', text: t };

describeDb('app reader, bookmarks, alerts and news pushes', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let redis: RedisService;
  let push: NewsPushService;
  let http: () => ReturnType<typeof request>;
  const staff: Record<string, string> = {};
  const jwt = new JwtService();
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
  async function signIn(email: string): Promise<string> {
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
  const as = (who: string) => ({
    get: (url: string) => http().get(url).set('x-staff-session', staff[who]),
    post: (url: string) => http().post(url).set('x-staff-session', staff[who]),
    patch: (url: string) =>
      http().patch(url).set('x-staff-session', staff[who]),
    put: (url: string) => http().put(url).set('x-staff-session', staff[who]),
  });
  const A = (id: string, rest = '') => `/api/v1/staff/articles/${id}${rest}`;
  const N = (rest = '') => `/api/v1/news${rest}`;
  const version = async (id: string) =>
    (await as('chief').get(A(id)).expect(200)).body.version as number;
  async function move(id: string, action: string, extra = {}) {
    return as('chief')
      .post(A(id, `/${action}`))
      .send({ version: await version(id), ...extra })
      .expect(200);
  }

  /** A story through review and live; `content` is the body document. */
  async function story(
    title: string,
    opts: {
      content?: unknown;
      stocks?: { exchange: string; symbol: string }[];
      relatedIds?: string[];
      publish?: boolean;
    } = {},
  ) {
    const created = await as('editor')
      .post('/api/v1/staff/articles')
      .send({ title, categoryId: marketsId })
      .expect(201);
    const id = created.body.id as string;
    await as('editor')
      .patch(A(id))
      .send({
        version: 1,
        summary: `${title}, in brief.`,
        content: opts.content ?? doc(para(text(`${title}.`))),
        stocks: opts.stocks ?? [],
        ...(opts.relatedIds ? { relatedIds: opts.relatedIds } : {}),
      })
      .expect(200);
    if (opts.publish !== false) {
      await as('editor')
        .post(A(id, '/submit'))
        .send({ version: await version(id) })
        .expect(200);
      await move(id, 'publish');
    }
    return { id, slug: created.body.slug as string };
  }

  /** As if it went live `minutes` ago (past the push grace period). */
  async function liveFor(id: string, minutes: number) {
    const at = new Date(Date.now() - minutes * 60_000);
    await prisma.newsArticle.update({
      where: { id },
      data: { publishedAt: at, firstPublishedAt: at },
    });
  }

  async function reader(name: string, devices: string[] = []) {
    const u = await prisma.user.create({
      data: { displayName: name, emailAlias: `${name}@reader.test` },
    });
    for (const token of devices) {
      await prisma.deviceToken.create({
        data: { userId: u.id, token, platform: 'android' },
      });
    }
    return u.id;
  }
  const bearer = (userId: string) =>
    `Bearer ${jwt.sign(
      { sub: userId, type: 'access' },
      { secret: SECRET, algorithm: 'HS256', expiresIn: '15m' },
    )}`;
  const me = (userId: string) => {
    const auth = bearer(userId);
    return {
      get: (url: string) => http().get(url).set('authorization', auth),
      post: (url: string) => http().post(url).set('authorization', auth),
      put: (url: string) => http().put(url).set('authorization', auth),
      del: (url: string) => http().delete(url).set('authorization', auth),
    };
  };

  async function follow(userId: string, symbol: string, how: 'list' | 'own') {
    if (how === 'list') {
      const w = await prisma.watchlist.upsert({
        where: { userId_name: { userId, name: 'Main' } },
        create: { userId, name: 'Main' },
        update: {},
      });
      await prisma.watchlistItem.create({
        data: {
          watchlistId: w.id,
          symbol,
          tradingsymbol: `${symbol}-EQ`,
          symboltoken: `${symbol}-tok`,
          exchange: 'NSE',
        },
      });
    } else {
      await prisma.position.create({
        data: {
          userId,
          symbol,
          tradingsymbol: `${symbol}-EQ`,
          symboltoken: `${symbol}-tok`,
          exchange: 'NSE',
          quantity: 10,
          avgPriceP: 150_000n,
        },
      });
    }
  }

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    process.env.REDIS_HOST ??= 'localhost';
    process.env.JWT_ACCESS_SECRET = SECRET;
    process.env.API_PUBLIC_URL = 'https://cdn.sv.test';
    process.env.SITE_ADMIN_KEY = 'e2e-site-key';
    process.env.SITE_REVALIDATE_URL = '';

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
          PassportModule,
        ],
        providers: [
          JwtStrategy,
          {
            provide: UsersService,
            inject: [PrismaService],
            useFactory: (p: PrismaService) => ({
              findById: (id: string) => p.user.findUnique({ where: { id } }),
            }),
          },
          { provide: FirebaseAdminService, useValue: firebase },
          {
            provide: CompanyDirectoryService,
            useValue: { nameFor: (s: string) => FAKE_STOCKS[s] ?? null },
          },
          NewsPushService,
        ],
      }),
    ).compile();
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
    push = app.get(NewsPushService);
    expect(app.get(StorageService)).toBeDefined();
    await prisma.$executeRawUnsafe(
      'TRUNCATE "audit_logs", "staff_invitations", "user_roles", "staff_profiles", "users", "news_articles", "news_categories", "news_tags", "news_authors", "media_assets", "site_config", "market_widgets", "notification_campaigns" CASCADE',
    );
    await prisma.role.deleteMany({ where: { isSystem: false } });
    await redis.client.flushdb();
    await app.init();
    http = () => request(app.getHttpServer());

    await makeStaff('chief@sv.test', 'SUPER_ADMIN', 'Aditi Rao');
    await makeStaff('editor@sv.test', 'EDITOR', 'Rahul Verma');
    for (const who of ['chief', 'editor'])
      staff[who] = await signIn(`${who}@sv.test`);
    marketsId = (
      await as('chief')
        .post('/api/v1/staff/categories')
        .send({ name: 'Markets' })
        .expect(201)
    ).body.id;
  });

  afterAll(async () => {
    await app?.close();
  });

  it('gives the app the clean document, with images, related stories and widgets resolved', async () => {
    const picture = await prisma.mediaAsset.create({
      data: {
        storageKey: 'media/2026/11/pic.webp',
        mimeType: 'image/webp',
        bytes: 1000,
        width: 1600,
        height: 900,
        alt: 'Trading floor',
        status: 'READY',
        variants: {
          w480: { key: 'media/2026/11/pic-480.webp', width: 480, height: 270 },
        },
      },
    });
    const out = await story('Already out');
    const pending = await story('Not out yet', { publish: false });
    const saved = await prisma.marketWidget.create({
      data: {
        name: 'Disclaimer',
        type: 'risk_disclaimer',
        version: 1,
        config: { variant: 'derivatives' },
      },
    });
    const s = await story('The full story', {
      stocks: [{ exchange: 'NSE', symbol: 'INFY' }],
      content: doc(
        para(
          text('Read '),
          text('this', [
            { type: 'bold' },
            { type: 'link', attrs: { href: 'https://example.com/x' } },
          ]),
          text(' now.'),
        ),
        {
          type: 'image',
          attrs: {
            mediaId: picture.id,
            alt: 'Trading floor',
            caption: 'Busy day',
            credit: 'SV',
          },
        },
        { type: 'relatedArticle', attrs: { articleId: out.id } },
        { type: 'relatedArticle', attrs: { articleId: pending.id } },
        {
          type: 'video',
          attrs: {
            provider: 'youtube',
            videoId: 'dQw4w9WgXcQ',
            caption: 'Explainer',
          },
        },
        {
          type: 'marketWidget',
          attrs: { widget: 'related_stocks', config: { symbols: [] } },
        },
        {
          type: 'marketWidget',
          attrs: {
            widget: 'risk_disclaimer',
            config: { variant: 'general' },
            widgetId: saved.id,
          },
        },
        {
          type: 'bulletList',
          content: [{ type: 'listItem', content: [para(text('One point'))] }],
        },
      ),
    });

    const res = await http()
      .get(N(`/${s.slug}?format=app`))
      .expect(200);
    const body = res.body;
    expect(body.docVersion).toBe(1);
    expect(body).not.toHaveProperty('contentHtml');
    expect(body).not.toHaveProperty('blocks');
    const nodes = body.doc.content as {
      type: string;
      attrs?: any;
      content?: any[];
    }[];
    expect(nodes.map((n) => n.type)).toEqual([
      'paragraph',
      'image',
      'relatedArticle', // only the story that is out
      'video',
      'marketWidget',
      'marketWidget',
      'bulletList',
    ]);
    expect(nodes[0].content![1]).toEqual({
      type: 'text',
      text: 'this',
      marks: [
        { type: 'bold' },
        { type: 'link', attrs: { href: 'https://example.com/x' } },
      ],
    });
    expect(nodes[1].attrs).toMatchObject({
      alt: 'Trading floor',
      caption: 'Busy day',
      credit: 'SV',
      src: {
        url: `${CDN}/2026/11/pic.webp`,
        width: 1600,
        height: 900,
        variants: [{ url: `${CDN}/2026/11/pic-480.webp`, width: 480 }],
      },
    });
    expect(nodes[2].attrs).toEqual({
      articleId: out.id,
      slug: out.slug,
      title: 'Already out',
    });
    expect(nodes[3].attrs).toMatchObject({
      url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
      thumbnail: 'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg',
    });
    // Related stocks default to the story's own; a saved widget shows its
    // current settings, with the disclaimer wording filled in.
    expect(nodes[4].attrs).toMatchObject({
      widget: 'related_stocks',
      v: 1,
      config: { symbols: ['NSE:INFY'] },
    });
    expect(nodes[5].attrs).toMatchObject({
      widget: 'risk_disclaimer',
      widgetId: saved.id,
      config: { variant: 'derivatives' },
    });
    expect(nodes[5].attrs.data.text).toMatch(/Futures and options/);
    expect(JSON.stringify(body)).not.toContain('Not out yet');

    // The website's HTML never names the story that isn't out either.
    const web = (
      await http()
        .get(N(`/${s.slug}`))
        .expect(200)
    ).body;
    expect(web.contentHtml).toContain('Already out');
    expect(web.contentHtml).not.toContain('Not out yet');
    expect(JSON.stringify(web.blocks)).not.toContain('Not out yet');
    // …but staff previews may.
    const preview = (await as('chief').get(A(s.id)).expect(200)).body;
    expect(JSON.stringify(preview)).toContain('Not out yet');

    // Once it is published, it shows up in the app's copy too.
    await as('editor')
      .post(A(pending.id, '/submit'))
      .send({ version: await version(pending.id) })
      .expect(200);
    await move(pending.id, 'publish');
    const again = (
      await http()
        .get(N(`/${s.slug}?format=app`))
        .expect(200)
    ).body;
    expect(
      again.doc.content.filter(
        (n: { type: string }) => n.type === 'relatedArticle',
      ),
    ).toHaveLength(2);
    await http()
      .get(N(`/${s.slug}?format=pdf`))
      .expect(400);
  });

  it('keeps bookmarks per account, for stories readers can see', async () => {
    const priya = await reader('priya');
    const arjun = await reader('arjun');
    const a = await story('Saved one');
    const b = await story('Saved two');
    const draft = await story('Still a draft', { publish: false });

    await http().get(N('/bookmarks')).expect(401);
    await http()
      .post(N(`/${a.id}/bookmark`))
      .expect(401);
    await me(priya)
      .post(N(`/${a.id}/bookmark`))
      .expect(200, { bookmarked: true });
    await me(priya)
      .post(N(`/${a.id}/bookmark`))
      .expect(200, { bookmarked: true });
    await me(priya)
      .post(N(`/${b.id}/bookmark`))
      .expect(200);
    await me(priya)
      .post(N(`/${draft.id}/bookmark`))
      .expect(404);
    await me(priya).post(N('/not-a-uuid/bookmark')).expect(400);

    const list = (await me(priya).get(N('/bookmarks')).expect(200)).body;
    expect(list.items.map((i: { slug: string }) => i.slug)).toEqual([
      b.slug,
      a.slug,
    ]);
    expect(list.items[0]).toMatchObject({
      title: 'Saved two',
      retracted: false,
    });
    expect(list.items[0].bookmarkedAt).toBeDefined();
    expect(list.total).toBe(2);
    expect(
      (await me(priya).get(N('/bookmarks/ids')).expect(200)).body.ids,
    ).toEqual([b.id, a.id]);
    // Someone else's list is their own.
    expect((await me(arjun).get(N('/bookmarks')).expect(200)).body.total).toBe(
      0,
    );

    // A story taken down drops out of the list; its bookmark stays.
    await move(b.id, 'unpublish', { comment: 'Checking figures' });
    expect((await me(priya).get(N('/bookmarks')).expect(200)).body.total).toBe(
      1,
    );
    expect(await prisma.newsBookmark.count({ where: { userId: priya } })).toBe(
      2,
    );

    await me(priya)
      .del(N(`/${a.id}/bookmark`))
      .expect(200, { bookmarked: false });
    await me(priya)
      .del(N(`/${a.id}/bookmark`))
      .expect(200, { bookmarked: false });
    expect((await me(priya).get(N('/bookmarks')).expect(200)).body.total).toBe(
      0,
    );

    // A blocked account, a refresh token or a forged token gets nothing.
    await prisma.user.update({
      where: { id: arjun },
      data: { status: 'BLOCKED' },
    });
    await me(arjun).get(N('/bookmarks')).expect(401);
    const refresh = jwt.sign(
      { sub: priya, type: 'refresh' },
      { secret: SECRET, algorithm: 'HS256' },
    );
    await http()
      .get(N('/bookmarks'))
      .set('authorization', `Bearer ${refresh}`)
      .expect(401);
    const forged = jwt.sign(
      { sub: priya, type: 'access' },
      { secret: 'not-the-secret-0123456789-abcdefghijk', algorithm: 'HS256' },
    );
    await http()
      .get(N('/bookmarks'))
      .set('authorization', `Bearer ${forged}`)
      .expect(401);
  });

  it('counts signed-in app readers as themselves, not their shared address', async () => {
    const s = await story('Read on many phones');
    const a = await reader('viewer-a');
    const b = await reader('viewer-b');
    // Same carrier address and the same app user agent for everyone.
    const view = (auth?: string) => {
      const r = http()
        .post(N(`/${s.id}/view`))
        .set('user-agent', 'Dart/3.11 (dart:io)');
      return auth ? r.set('authorization', auth) : r;
    };
    await view().expect(202);
    await view().expect(202);
    await view(bearer(a)).expect(202);
    await view(bearer(a)).expect(202);
    await view(bearer(b)).expect(202);
    const stat = await prisma.newsDailyStat.findFirst({
      where: { articleId: s.id },
    });
    expect(stat?.views).toBe(3);
  });

  it('keeps news alert settings, on by default, and counts followed stocks', async () => {
    const neha = await reader('neha');
    expect((await me(neha).get(N('/me/alerts')).expect(200)).body).toEqual({
      breaking: true,
      followedStocks: true,
      followedCount: 0,
    });
    await follow(neha, 'INFY', 'list');
    await follow(neha, 'TCS', 'own');
    await follow(neha, 'INFY', 'own');
    expect(
      (
        await me(neha)
          .put(N('/me/alerts'))
          .send({ breaking: false })
          .expect(200)
      ).body,
    ).toEqual({ breaking: false, followedStocks: true, followedCount: 2 });
    await me(neha).put(N('/me/alerts')).send({ breaking: 'yes' }).expect(400);
    await me(neha).put(N('/me/alerts')).send({ extra: true }).expect(400);
    expect(
      (await me(neha).get(N('/me/alerts')).expect(200)).body.breaking,
    ).toBe(false);
    // null isn't a setting: ignored, not an error.
    expect(
      (
        await me(neha)
          .put(N('/me/alerts'))
          .send({ breaking: null, followedStocks: false })
          .expect(200)
      ).body,
    ).toMatchObject({ breaking: false, followedStocks: false });
    await http().get(N('/me/alerts')).expect(401);
  });

  it('sends breaking and followed-stock pushes once per reader and story, within the daily limit', async () => {
    await prisma.notificationCampaign.deleteMany();
    fcm.sent = [];
    // r1 watches Infosys on two phones; r2 holds TCS; r3 follows nothing;
    // r4 turned both alerts off; r5 is blocked; r6 has no phone.
    const r1 = await reader('r1', ['t1a', 't1b']);
    const r2 = await reader('r2', ['t2']);
    const r3 = await reader('r3', ['t3']);
    const r4 = await reader('r4', ['t4']);
    const r5 = await reader('r5', ['t5']);
    const r6 = await reader('r6');
    await follow(r1, 'INFY', 'list');
    await follow(r2, 'TCS', 'own');
    await follow(r4, 'INFY', 'list');
    await follow(r6, 'INFY', 'list');
    await me(r4)
      .put(N('/me/alerts'))
      .send({ breaking: false, followedStocks: false })
      .expect(200);
    await prisma.user.update({
      where: { id: r5 },
      data: { status: 'BLOCKED' },
    });
    fcm.dead = new Set(['t3']);

    const big = await story('Markets crash on global sell-off', {
      stocks: [
        { exchange: 'NSE', symbol: 'INFY' },
        { exchange: 'NSE', symbol: 'TCS' },
      ],
    });
    await as('chief')
      .put(A(big.id, '/flags'))
      .send({ isBreaking: true })
      .expect(200);

    // Nothing in the first 30 seconds: a mistake can still be taken down.
    expect((await push.sweep()).planned).toBe(0);
    await liveFor(big.id, 1);
    expect(await push.sweep()).toEqual({ planned: 2, delivered: 2 });

    const campaigns = await prisma.notificationCampaign.findMany({
      where: { articleId: big.id },
      orderBy: { kind: 'asc' },
    });
    expect(
      campaigns.map((c) => [
        c.kind,
        c.status,
        c.recipients,
        c.delivered,
        c.failed,
      ]),
    ).toEqual([
      // r3's only phone was gone: not reached, so not counted.
      ['BREAKING', 'SENT', 2, 3, 1],
      // Everyone following its stocks already had the breaking push.
      ['FOLLOWED_STOCKS', 'SENT', 0, 0, 0],
    ]);
    expect(campaigns[1].note).toBe('No readers to send it to.');
    const breaking = fcm.sent[0];
    expect([...breaking.tokens].sort()).toEqual(['t1a', 't1b', 't2', 't3']);
    expect(breaking.notification).toEqual({
      title: 'Breaking news',
      body: 'Markets crash on global sell-off',
    });
    expect(breaking.data).toEqual({
      type: 'news',
      slug: big.slug,
      articleId: big.id,
      campaignId: campaigns[0].id,
    });
    expect(breaking.android?.notification?.channelId).toBe(NEWS_CHANNEL_ID);
    // FCM said t3 is gone: dropped.
    expect(await prisma.deviceToken.count({ where: { token: 't3' } })).toBe(0);

    // A later sweep sends nothing new.
    fcm.sent = [];
    expect(await push.sweep()).toEqual({ planned: 0, delivered: 0 });
    expect(fcm.sent).toHaveLength(0);

    // A story on a followed stock: just its followers, named in the title.
    const tcs = await story('TCS wins a large deal', {
      stocks: [{ exchange: 'NSE', symbol: 'TCS' }],
    });
    await liveFor(tcs.id, 1);
    await push.sweep();
    expect(fcm.sent).toHaveLength(1);
    expect(fcm.sent[0].tokens).toEqual(['t2']);
    expect(fcm.sent[0].notification?.title).toBe(
      'Tata Consultancy Services in the news',
    );

    // The daily limit: r1 has already had its share today.
    const day = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
    await redis.client.set(
      `news:push:day:${day}:${r1}`,
      String(DAILY_NEWS_PUSHES),
    );
    fcm.sent = [];
    const infy = await story('Infosys raises guidance', {
      stocks: [{ exchange: 'NSE', symbol: 'INFY' }],
    });
    await liveFor(infy.id, 1);
    await push.sweep();
    const c = await prisma.notificationCampaign.findFirstOrThrow({
      where: { articleId: infy.id },
    });
    expect([c.status, c.recipients]).toEqual(['SENT', 0]);
    expect(fcm.sent).toHaveLength(0);

    // Old stories (first published hours ago) never push, even republished.
    fcm.sent = [];
    const old = await story('Last week’s news', {
      stocks: [{ exchange: 'NSE', symbol: 'TCS' }],
    });
    await liveFor(old.id, 7 * 60);
    await push.sweep();
    expect(
      await prisma.notificationCampaign.count({ where: { articleId: old.id } }),
    ).toBe(0);

    // A story taken down before its push goes out is skipped.
    const oops = await story('Wrong figures', {
      stocks: [{ exchange: 'NSE', symbol: 'TCS' }],
    });
    await liveFor(oops.id, 1);
    await push.plan();
    await move(oops.id, 'unpublish', { comment: 'Wrong figures' });
    await push.sweep();
    const skipped = await prisma.notificationCampaign.findFirstOrThrow({
      where: { articleId: oops.id },
    });
    expect([skipped.status, skipped.note]).toEqual([
      'SKIPPED',
      'The story is no longer published.',
    ]);
    expect(fcm.sent).toHaveLength(0);

    // Without FCM credentials nothing is sent, and the reason is recorded.
    firebase.configured = false;
    const quiet = await story('HDFC Bank results', {
      stocks: [{ exchange: 'NSE', symbol: 'HDFCBANK' }],
    });
    await follow(r2, 'HDFCBANK', 'list');
    await liveFor(quiet.id, 1);
    await push.sweep();
    firebase.configured = true;
    const unset = await prisma.notificationCampaign.findFirstOrThrow({
      where: { articleId: quiet.id },
    });
    expect(unset.status).toBe('SKIPPED');
    expect(unset.note).toMatch(/FCM/);

    // Taps are counted once per reader, and only from readers it reached.
    const id = campaigns[0].id;
    await me(r1)
      .post(N(`/push/${id}/opened`))
      .expect(202);
    await me(r1)
      .post(N(`/push/${id}/opened`))
      .expect(202);
    await me(r2)
      .post(N(`/push/${id}/opened`))
      .expect(202);
    await me(r3)
      .post(N(`/push/${id}/opened`))
      .expect(202);
    await me(r4)
      .post(N(`/push/${id}/opened`))
      .expect(202);
    await me(r1)
      .post(N('/push/00000000-0000-4000-8000-000000000000/opened'))
      .expect(202);
    await http()
      .post(N(`/push/${id}/opened`))
      .expect(401);
    expect(
      (await prisma.notificationCampaign.findUniqueOrThrow({ where: { id } }))
        .opens,
    ).toBe(2);
  });

  it('keeps readers’ places through an FCM outage, retries, and drops stale alerts', async () => {
    await prisma.notificationCampaign.deleteMany();
    await redis.client.flushdb();
    fcm.sent = [];
    fcm.dead = new Set();
    const ravi = await reader('ravi', ['tr1']);
    const sana = await reader('sana', ['ts1']);
    const record = await story('Nifty hits a record high');
    await as('chief')
      .put(A(record.id, '/flags'))
      .send({ isBreaking: true })
      .expect(200);
    await liveFor(record.id, 1);

    // FCM is down: nobody is marked as sent or charged; it goes back in line.
    fcm.down = true;
    await push.sweep();
    const c = await prisma.notificationCampaign.findFirstOrThrow({
      where: { articleId: record.id, kind: 'BREAKING' },
    });
    expect(c.status).toBe('QUEUED');
    expect(c.note).toContain(
      'FCM was unavailable (messaging/server-unavailable)',
    );
    expect(c.scheduledAt.getTime()).toBeGreaterThan(Date.now() + 4 * 60_000);
    expect(c.recipients).toBe(0);
    expect(await redis.client.smembers(`news:push:sent:${record.id}`)).toEqual(
      [],
    );
    const day = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
    expect(await redis.client.get(`news:push:day:${day}:${ravi}`)).toBe('0');

    // Not before its time…
    fcm.down = false;
    fcm.sent = [];
    await push.sweep();
    expect(fcm.sent).toHaveLength(0);
    // …then to everyone it missed.
    await prisma.notificationCampaign.update({
      where: { id: c.id },
      data: { scheduledAt: new Date() },
    });
    await push.sweep();
    const done = await prisma.notificationCampaign.findUniqueOrThrow({
      where: { id: c.id },
    });
    // Everyone with breaking alerts on, including readers from earlier tests.
    expect([done.status, done.recipients, done.delivered]).toEqual([
      'SENT',
      4,
      5,
    ]);
    expect(fcm.sent[0].tokens).toEqual(expect.arrayContaining(['tr1', 'ts1']));

    // A queued alert whose story has gone stale is dropped, not sent late.
    const late = await story('Rupee weakens past 84', {
      stocks: [{ exchange: 'NSE', symbol: 'TCS' }],
    });
    await follow(sana, 'TCS', 'list');
    await liveFor(late.id, 1);
    await push.plan();
    await liveFor(late.id, 7 * 60);
    fcm.sent = [];
    await push.sweep();
    const stale = await prisma.notificationCampaign.findFirstOrThrow({
      where: { articleId: late.id },
    });
    expect([stale.status, stale.note]).toEqual([
      'SKIPPED',
      'The story was too old by the time it was due.',
    ]);
    expect(fcm.sent).toHaveLength(0);

    // Every message refused for a reason that isn't an outage: failed, with
    // the reason, and the readers keep their place.
    const bad = await story('Sensex slips at the close', {
      stocks: [{ exchange: 'NSE', symbol: 'TCS' }],
    });
    await liveFor(bad.id, 1);
    const real = firebase.messaging;
    firebase.messaging = () => ({
      sendEachForMulticast: async (m: MulticastMessage) => ({
        successCount: 0,
        failureCount: m.tokens.length,
        responses: m.tokens.map(() => ({
          success: false,
          error: { code: 'messaging/invalid-argument' },
        })),
      }),
    });
    await push.sweep();
    firebase.messaging = real;
    const refused = await prisma.notificationCampaign.findFirstOrThrow({
      where: { articleId: bad.id },
    });
    expect([refused.status, refused.note]).toEqual([
      'FAILED',
      'FCM refused every message (messaging/invalid-argument).',
    ]);
    expect(await redis.client.sismember(`news:push:sent:${bad.id}`, sana)).toBe(
      0,
    );
  });
});
