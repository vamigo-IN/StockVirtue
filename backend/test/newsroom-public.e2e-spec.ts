/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument, @typescript-eslint/require-await */
// ^ supertest response bodies are untyped JSON; FakeMail mirrors async APIs.
import { createServer, IncomingHttpHeaders, Server } from 'node:http';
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
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { AuditModule } from '../src/audit/audit.module';
import { grantStaffRole } from '../src/cli/grant-staff-role';
import { AllExceptionsFilter } from '../src/common/all-exceptions.filter';
import { hashPassword } from '../src/common/password';
import configuration from '../src/config/configuration';
import { MailService } from '../src/mail/mail.service';
import { NewsroomModule } from '../src/newsroom/newsroom.module';
import { revalidateSignature } from '../src/newsroom/public/site-revalidator';
import { ArticlePublisher } from '../src/newsroom/publishing/article-publisher';
import { PrismaModule } from '../src/prisma/prisma.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { RbacModule } from '../src/rbac/rbac.module';
import { RedisModule } from '../src/redis/redis.module';
import { RedisService } from '../src/redis/redis.service';
import { StaffModule } from '../src/staff/staff.module';
import { StorageModule } from '../src/storage/storage.module';
import { withFakeMarket } from './newsroom-market-fakes';

/**
 * Phase 5: the public news API. Wipes newsroom tables, so it only runs
 * locally against throwaway Postgres + Redis:
 *
 *   E2E_ALLOW_DB_RESET=1 DATABASE_URL=postgresql://sv:svtest@localhost:55432/sv \
 *   REDIS_PORT=56379 npx jest --config ./test/jest-e2e.json newsroom-public
 */
const allowed =
  process.env.E2E_ALLOW_DB_RESET === '1' &&
  /@(localhost|127\.0\.0\.1):\d+\//.test(process.env.DATABASE_URL ?? '');
const describeDb = allowed ? describe : describe.skip;
jest.setTimeout(60_000);

const PW = 'correct-horse-battery';
const SITE_KEY = 'e2e-site-key';
/** A word only test stories contain, so search results are unambiguous. */
const MARK = 'zebracorn';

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

const doc = (...blocks: unknown[]) => ({ type: 'doc', content: blocks });
const para = (text: string) => ({
  type: 'paragraph',
  content: [{ type: 'text', text }],
});

/** Captures the API's "refresh your news pages" calls to the website. */
const refreshes: { headers: IncomingHttpHeaders; body: string }[] = [];
let website: Server;

describeDb('public news API (real Postgres + Redis)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let redis: RedisService;
  let publisher: ArticlePublisher;
  let http: () => ReturnType<typeof request>;
  const tokens: Record<string, string> = {};
  let marketsId = '';
  let indiaId = '';
  let ipoId = '';
  let tagId = '';
  const hidden: { id: string; slug: string; state: string }[] = [];
  let live: { id: string; slug: string };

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

  const as = (who: string) => {
    const t = tokens[who];
    return {
      get: (url: string) => http().get(url).set('x-staff-session', t),
      post: (url: string) => http().post(url).set('x-staff-session', t),
      put: (url: string) => http().put(url).set('x-staff-session', t),
      patch: (url: string) => http().patch(url).set('x-staff-session', t),
    };
  };
  const A = (id: string, rest = '') => `/api/v1/staff/articles/${id}${rest}`;
  const N = (rest = '') => `/api/v1/news${rest}`;
  const version = async (id: string) =>
    (await as('chief').get(A(id)).expect(200)).body.version as number;
  const msg = (res: request.Response) =>
    (res.body.message?.message ?? res.body.message) as string;
  const slugs = (items: { slug: string }[]) => items.map((i) => i.slug);

  /** An editor's story, ready to go live but still a draft. */
  async function story(
    title: string,
    opts: {
      categoryId?: string;
      body?: string;
      summary?: string;
      tagIds?: string[];
      stocks?: { exchange: string; symbol: string }[];
    } = {},
  ) {
    const created = await as('editor')
      .post('/api/v1/staff/articles')
      .send({ title, categoryId: opts.categoryId ?? marketsId })
      .expect(201);
    await as('editor')
      .patch(A(created.body.id))
      .send({
        version: 1,
        summary: opts.summary ?? `${title}, in brief.`,
        content: doc(para(opts.body ?? `${title}. The ${MARK} detail.`)),
        tagIds: opts.tagIds ?? [tagId],
        stocks: opts.stocks ?? [{ exchange: 'NSE', symbol: 'INFY' }],
      })
      .expect(200);
    return { id: created.body.id as string, slug: created.body.slug as string };
  }

  async function submit(id: string) {
    await as('editor')
      .post(A(id, '/submit'))
      .send({ version: await version(id) })
      .expect(200);
  }

  /** The editor submits; the chief signs it off and publishes. */
  async function publish(id: string) {
    await submit(id);
    await as('chief')
      .post(A(id, '/publish'))
      .send({ version: await version(id) })
      .expect(200);
  }

  async function move(id: string, action: string, extra = {}) {
    return as('chief')
      .post(A(id, `/${action}`))
      .send({ version: await version(id), ...extra })
      .expect(200);
  }

  async function waitForRefresh(after: number) {
    for (let i = 0; i < 40 && refreshes.length <= after; i++) {
      await new Promise((r) => setTimeout(r, 100));
    }
    return refreshes.slice(after);
  }

  beforeAll(async () => {
    website = createServer((req, res) => {
      let body = '';
      req.on('data', (c: Buffer) => (body += c.toString()));
      req.on('end', () => {
        refreshes.push({ headers: req.headers, body });
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end('{"revalidated":true}');
      });
    });
    await new Promise<void>((r) => website.listen(0, '127.0.0.1', r));
    const port = (website.address() as AddressInfo).port;

    process.env.NODE_ENV = 'test';
    process.env.REDIS_HOST ??= 'localhost';
    process.env.JWT_ACCESS_SECRET ??= 'e2e-access-secret-0123456789-abcdefghij';
    process.env.MEDIA_STORAGE_DRIVER = 'none';
    process.env.SITE_ADMIN_KEY = SITE_KEY;
    process.env.SITE_REVALIDATE_URL = `http://127.0.0.1:${port}/api/revalidate`;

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
        ],
        providers: [ArticlePublisher],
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
    publisher = app.get(ArticlePublisher);
    await prisma.$executeRawUnsafe(
      'TRUNCATE "audit_logs", "staff_invitations", "user_roles", "staff_profiles", "users", "news_articles", "news_categories", "news_tags", "news_authors", "media_assets", "site_config" CASCADE',
    );
    await prisma.role.deleteMany({ where: { isSystem: false } });
    await redis.client.flushdb();
    await app.init();
    http = () => request(app.getHttpServer());

    await makeStaff('chief@sv.test', 'SUPER_ADMIN', 'Aditi Rao');
    await makeStaff('editor@sv.test', 'EDITOR', 'Rahul Verma');
    await makeStaff('writer@sv.test', 'CONTENT_WRITER', 'Neha Kapoor');
    for (const who of ['chief', 'editor', 'writer']) {
      tokens[who] = await signIn(`${who}@sv.test`);
    }

    const cat = async (body: object) =>
      (
        await as('chief')
          .post('/api/v1/staff/categories')
          .send(body)
          .expect(201)
      ).body.id as string;
    marketsId = await cat({ name: 'Markets' });
    indiaId = await cat({ name: 'Indian markets', parentId: marketsId });
    ipoId = await cat({ name: 'IPO' });
    tagId = (
      await as('editor')
        .post('/api/v1/staff/tags')
        .send({ name: 'Nifty 50' })
        .expect(201)
    ).body.id;
  });

  beforeEach(async () => {
    const keys = await redis.client.keys('*rl*');
    if (keys.length) await redis.client.del(...keys);
  });

  afterAll(async () => {
    await app?.close();
    await new Promise((r) => website?.close(r));
  });

  it('keeps every story that is not live out of every public response', async () => {
    const draft = await story('Draft story');
    hidden.push({ ...draft, state: 'draft' });

    const review = await story('In review story');
    await submit(review.id);
    hidden.push({ ...review, state: 'in review' });

    const changes = await story('Changes requested story');
    await submit(changes.id);
    await move(changes.id, 'request-changes', { comment: 'Add sources.' });
    hidden.push({ ...changes, state: 'changes requested' });

    const approved = await story('Approved story');
    await submit(approved.id);
    await move(approved.id, 'approve');
    hidden.push({ ...approved, state: 'approved' });

    const scheduled = await story('Scheduled story');
    await submit(scheduled.id);
    await move(scheduled.id, 'schedule', {
      scheduledAt: new Date(Date.now() + 3600_000).toISOString(),
    });
    hidden.push({ ...scheduled, state: 'scheduled' });

    const rejected = await story('Rejected story');
    await submit(rejected.id);
    await move(rejected.id, 'reject', { comment: 'Not for us.' });
    hidden.push({ ...rejected, state: 'rejected' });

    const spiked = await story('Spiked story');
    await move(spiked.id, 'cancel');
    hidden.push({ ...spiked, state: 'spiked' });

    const archived = await story('Archived story');
    await publish(archived.id);
    await move(archived.id, 'archive');
    hidden.push({ ...archived, state: 'archived' });

    const pulled = await story('Unpublished story');
    await publish(pulled.id);
    await move(pulled.id, 'unpublish', { comment: 'Legal check' });
    hidden.push({ ...pulled, state: 'unpublished' });

    // Inconsistent data must not leak either: "published" but not yet due.
    const early = await story('Not yet due story');
    await publish(early.id);
    await prisma.newsArticle.update({
      where: { id: early.id },
      data: { publishedAt: new Date(Date.now() + 86_400_000) },
    });
    hidden.push({ ...early, state: 'published in the future' });

    // Make every hidden story as promotable as possible.
    for (const h of hidden) {
      await as('chief')
        .put(A(h.id, '/flags'))
        .send({ isFeatured: true, isBreaking: true })
        .expect(200);
      await prisma.$executeRaw`INSERT INTO news_daily_stats ("articleId", day, views) VALUES (${h.id}::uuid, CURRENT_DATE, 500)`;
    }

    live = await story('Infosys wins a large deal');
    await publish(live.id);

    const hiddenSlugs = hidden.map((h) => h.slug);
    const lists = [
      (await http().get(N()).expect(200)).body.items,
      (await http().get(N('?sort=trending')).expect(200)).body.items,
      (await http().get(N('/featured')).expect(200)).body,
      (await http().get(N('/breaking')).expect(200)).body,
      (await http().get(N('/trending')).expect(200)).body,
      (
        await http()
          .get(N(`/search?q=${MARK}`))
          .expect(200)
      ).body.items,
      (await http().get(N('/stocks/INFY')).expect(200)).body.items,
      (await http().get(N(`?category=markets`)).expect(200)).body.items,
      (await http().get(N(`?tag=nifty-50`)).expect(200)).body.items,
      (await http().get(N('/sitemap')).expect(200)).body.articles,
      ...(await http().get(N('/home')).expect(200)).body.sections.map(
        (s: { items: unknown[] }) => s.items,
      ),
    ];
    for (const list of lists) {
      for (const s of hiddenSlugs) expect(slugs(list)).not.toContain(s);
    }
    expect(slugs(lists[0])).toEqual([live.slug]);
    for (const h of hidden) {
      await http()
        .get(N(`/${h.slug}`))
        .expect(404);
      await http()
        .post(N(`/${h.id}/view`))
        .expect(404);
    }

    const article = await http()
      .get(N(`/${live.slug}`))
      .expect(200);
    expect(article.body).toMatchObject({
      title: 'Infosys wins a large deal',
      category: { slug: 'markets', name: 'Markets', parent: null },
      author: { name: 'Rahul Verma' },
      tags: [{ slug: 'nifty-50', name: 'Nifty 50' }],
      stocks: [{ exchange: 'NSE', symbol: 'INFY', name: 'Infosys Limited' }],
      seo: { noIndex: false, noFollow: false },
    });
    expect(article.body.contentHtml).toContain(MARK);
    // Nothing internal leaks.
    for (const key of ['status', 'version', 'editorialNotes', 'createdBy']) {
      expect(article.body).not.toHaveProperty(key);
    }
    expect(article.headers['cache-control']).toMatch(/max-age=15/);
  });

  it('takes a story down at once and asks the website to refresh', async () => {
    await http()
      .get(N(`/${live.slug}`))
      .expect(200); // now cached
    const before = refreshes.length;
    await move(live.id, 'unpublish', { comment: 'Checking a figure' });
    await http()
      .get(N(`/${live.slug}`))
      .expect(404);
    expect(slugs((await http().get(N()).expect(200)).body.items)).toEqual([]);

    const sent = await waitForRefresh(before);
    expect(sent.length).toBeGreaterThanOrEqual(1);
    const { headers, body } = sent[0];
    expect(JSON.parse(body)).toMatchObject({ tags: ['news'] });
    expect(headers['x-sv-signature']).toBe(
      revalidateSignature(SITE_KEY, String(headers['x-sv-timestamp']), body),
    );

    // Back through review, then live again.
    await publish(live.id);
    await http()
      .get(N(`/${live.slug}`))
      .expect(200);
  });

  it('publishes scheduled stories into the public feed', async () => {
    const s = await story('Scheduled results preview');
    await submit(s.id);
    await move(s.id, 'schedule', {
      scheduledAt: new Date(Date.now() + 61_000).toISOString(),
    });
    await http()
      .get(N(`/${s.slug}`))
      .expect(404);
    // Its time comes.
    await prisma.newsArticle.update({
      where: { id: s.id },
      data: { scheduledAt: new Date(Date.now() - 1000) },
    });
    const before = refreshes.length;
    expect(await publisher.publishDue()).toBe(1);
    await http()
      .get(N(`/${s.slug}`))
      .expect(200);
    expect((await waitForRefresh(before)).length).toBeGreaterThanOrEqual(1);
    await move(s.id, 'archive');
  });

  it('lists by category (with sub-categories), tag and author, page by page', async () => {
    const india = await story('Sensex closes higher', { categoryId: indiaId });
    await publish(india.id);
    const ipo = await story('A new IPO opens', {
      categoryId: ipoId,
      tagIds: [],
      stocks: [],
    });
    await publish(ipo.id);

    const markets = await http().get(N('?category=markets')).expect(200);
    expect(slugs(markets.body.items)).toEqual([india.slug, live.slug]);
    expect(markets.body.category).toMatchObject({
      slug: 'markets',
      children: [{ slug: 'indian-markets', name: 'Indian markets' }],
    });
    const sub = await http().get(N('?category=indian-markets')).expect(200);
    expect(slugs(sub.body.items)).toEqual([india.slug]);
    expect(sub.body.category.parent).toEqual({
      slug: 'markets',
      name: 'Markets',
    });

    const tagged = await http().get(N('?tag=nifty-50')).expect(200);
    expect(tagged.body.tag).toEqual({ slug: 'nifty-50', name: 'Nifty 50' });
    expect(slugs(tagged.body.items)).not.toContain(ipo.slug);

    const byline = await http().get(N('?author=rahul-verma')).expect(200);
    expect(byline.body.author).toMatchObject({ name: 'Rahul Verma' });
    expect(byline.body.total).toBe(3);

    const p1 = await http().get(N('?limit=2&page=1')).expect(200);
    const p2 = await http().get(N('?limit=2&page=2')).expect(200);
    expect(p1.body).toMatchObject({ page: 1, pageSize: 2, totalPages: 2 });
    expect(p1.body.total).toBe(3);
    expect(slugs(p1.body.items)).toEqual([ipo.slug, india.slug]);
    expect(slugs(p2.body.items)).toEqual([live.slug]);

    await http().get(N('?category=nope')).expect(404);
    await http().get(N('?tag=nope')).expect(404);
    await http().get(N('?author=nope')).expect(404);
    await http().get(N('?page=0')).expect(400);
    await http().get(N('?category=Bad%20Slug')).expect(400);

    // Switching a category off takes its listing (not its stories) offline.
    await as('chief')
      .put(`/api/v1/staff/categories/${ipoId}`)
      .send({ name: 'IPO', isActive: false })
      .expect(200);
    await http().get(N('?category=ipo')).expect(404);
    const card = (
      await http()
        .get(N(`/${ipo.slug}`))
        .expect(200)
    ).body;
    expect(card.category).toBeNull();
    const cats = await http().get(N('/categories')).expect(200);
    expect(cats.body.map((c: { slug: string }) => c.slug)).toEqual(['markets']);
    expect(cats.body[0].children).toEqual([
      { slug: 'indian-markets', name: 'Indian markets', description: '' },
    ]);
  });

  it('searches headline, summary and text, best match first', async () => {
    const headline = await story('Monsoon lifts rural demand', {
      body: 'Tractor sales rose in the quarter.',
      summary: 'Good rains help.',
    });
    await publish(headline.id);
    const body = await story('Auto makers report sales', {
      body: 'Dealers credit the monsoon for tractor demand.',
      summary: 'Auto sales data.',
    });
    await publish(body.id);

    const hits = await http().get(N('/search?q=monsoon')).expect(200);
    expect(hits.body).toMatchObject({ query: 'monsoon', total: 2 });
    expect(slugs(hits.body.items)).toEqual([headline.slug, body.slug]);
    const phrase = await http()
      .get(N('/search?q=%22tractor%20demand%22'))
      .expect(200);
    expect(slugs(phrase.body.items)).toEqual([body.slug]);
    const none = await http().get(N('/search?q=a')).expect(200);
    expect(none.body.total).toBe(0);
    await http().get(N('/search?q=monsoon&color=red')).expect(400);
  });

  it('keeps retracted stories readable but stops promoting them', async () => {
    const s = await story('Company X misses estimates');
    await publish(s.id);
    await move(s.id, 'retract', {
      note: 'The figures came from an unverified source.',
    });
    const got = await http()
      .get(N(`/${s.slug}`))
      .expect(200);
    expect(got.body.retractionNote).toMatch(/unverified source/);
    expect(got.body.seo.noIndex).toBe(true);
    for (const url of [N(), N(`/search?q=${MARK}`), N('/stocks/INFY')]) {
      expect(
        slugs((await http().get(url).expect(200)).body.items),
      ).not.toContain(s.slug);
    }
    const map = await http().get(N('/sitemap')).expect(200);
    expect(slugs(map.body.articles)).not.toContain(s.slug);
  });

  it('builds the homepage from the saved layout, without repeating stories', async () => {
    await as('chief')
      .put(A(live.id, '/flags'))
      .send({ isFeatured: true, isBreaking: true })
      .expect(200);

    const def = await http().get(N('/home')).expect(200);
    type Section = { id: string; type: string; items: { slug: string }[] };
    const sections = def.body.sections as Section[];
    const byId = Object.fromEntries(sections.map((s) => [s.id, s]));
    // The default layout. Breaking leads; the featured block is topped up
    // with the latest stories; app promotion closes the page.
    expect(sections[0].id).toBe('breaking');
    expect(slugs(byId.breaking.items)).toEqual([live.slug]);
    expect(slugs(byId.featured.items)[0]).toBe(live.slug);
    expect(byId.featured.items).toHaveLength(5);
    expect(sections[sections.length - 1].type).toBe('app_promo');
    // Nothing read yet, a switched-off category and missing ones: left out.
    for (const gone of ['trending', 'ipo', 'commodities', 'education']) {
      expect(byId[gone]).toBeUndefined();
    }
    // Featured and top stories never repeat a story.
    const shown = sections
      .filter((s) => s.type === 'featured' || s.type === 'latest')
      .flatMap((s) => slugs(s.items));
    expect(new Set(shown).size).toBe(shown.length);
    // A section front still shows its latest stories, even ones shown above.
    expect(slugs(byId.markets.items)[0]).toBe(
      slugs(byId.markets.items).find((x) => !shown.includes(x)) ??
        slugs(byId.markets.items)[0],
    );
    expect(byId.markets.items.length).toBeGreaterThan(0);

    // Writers can't change it; a stale save is refused; a valid one shows at once.
    const cfg = await as('chief')
      .get('/api/v1/staff/site/homepage')
      .expect(200);
    expect(cfg.body).toMatchObject({ version: 0 });
    expect(cfg.body.categories.length).toBeGreaterThanOrEqual(3);
    await as('writer').get('/api/v1/staff/site/homepage').expect(403);
    const layout = {
      version: 0,
      sections: [
        {
          id: 'latest',
          type: 'latest',
          enabled: true,
          title: 'Latest',
          limit: 2,
        },
        { id: 'featured', type: 'featured', enabled: false, title: 'Featured' },
        {
          id: 'ipo',
          type: 'category',
          enabled: true,
          title: 'IPO watch',
          categorySlug: 'ipo',
        },
        { id: 'promo', type: 'app_promo', enabled: true, title: 'Trade it' },
      ],
    };
    await as('writer')
      .put('/api/v1/staff/site/homepage')
      .send(layout)
      .expect(403);
    const dupe = await as('chief')
      .put('/api/v1/staff/site/homepage')
      .send({
        ...layout,
        sections: [
          ...layout.sections,
          { ...layout.sections[0], id: 'latest-2' },
        ],
      })
      .expect(400);
    expect(msg(dupe)).toMatch(/only one top-stories section/);
    const saved = await as('chief')
      .put('/api/v1/staff/site/homepage')
      .send(layout)
      .expect(200);
    expect(saved.body.version).toBe(1);
    await as('chief')
      .put('/api/v1/staff/site/homepage')
      .send(layout)
      .expect(409);

    const home = await http().get(N('/home')).expect(200);
    // The IPO category is switched off, so its section stays hidden.
    expect(home.body.sections.map((s: { id: string }) => s.id)).toEqual([
      'latest',
      'promo',
    ]);
    expect(home.body.sections[0]).toMatchObject({ title: 'Latest' });
    expect(home.body.sections[0].items).toHaveLength(2);

    const audit = await prisma.auditLog.findFirst({
      where: { action: 'site.homepage.update' },
    });
    expect(audit?.entityId).toBe('news.homepage');

    // Breaking stories leave the banner after a day.
    await prisma.newsArticle.update({
      where: { id: live.id },
      data: { publishedAt: new Date(Date.now() - 25 * 3600_000) },
    });
    await as('chief')
      .put(A(live.id, '/flags'))
      .send({ isBreaking: true })
      .expect(200);
    expect((await http().get(N('/breaking')).expect(200)).body).toEqual([]);
  });

  it('counts each reader once a day and ranks trending by reads', async () => {
    await prisma.$executeRaw`DELETE FROM news_daily_stats`;
    const other = await story('Other popular story');
    await publish(other.id);
    const view = (id: string, ip: string, ua: string, key = SITE_KEY) =>
      http()
        .post(N(`/${id}/view`))
        .set('user-agent', ua)
        .set('x-site-admin-key', key)
        .set('x-client-ip', ip)
        .set('x-client-user-agent', ua);
    const firefox = 'Mozilla/5.0 (X11; Linux x86_64; rv:130.0) Firefox/130.0';
    await view(live.id, '203.0.113.1', firefox).expect(202);
    await view(live.id, '203.0.113.1', firefox).expect(202); // same reader
    await view(live.id, '203.0.113.2', firefox).expect(202);
    await view(live.id, '203.0.113.3', 'Googlebot/2.1').expect(202); // a bot
    await view(other.id, '203.0.113.1', firefox).expect(202);
    // Without the site key, forwarded addresses aren't trusted: one reader.
    await view(other.id, '198.51.100.7', firefox, 'wrong').expect(202);
    await view(other.id, '198.51.100.8', firefox, 'wrong').expect(202);

    const stats = await prisma.newsDailyStat.findMany();
    const views = Object.fromEntries(stats.map((s) => [s.articleId, s.views]));
    expect(views[live.id]).toBe(2);
    expect(views[other.id]).toBe(2);

    await view(other.id, '203.0.113.9', firefox).expect(202);
    const trending = await http().get(N('/trending')).expect(200);
    expect(slugs(trending.body)).toEqual([other.slug, live.slug]);
    const sorted = await http().get(N('?sort=trending')).expect(200);
    expect(slugs(sorted.body.items)).toEqual([other.slug, live.slug]);
    await http().post(N('/not-a-uuid/view')).expect(400);
  });

  it('links stories to listed companies', async () => {
    const s = await story('TCS and Infosys lead IT', {
      stocks: [
        { exchange: 'NSE', symbol: 'tcs' },
        { exchange: 'NSE', symbol: 'INFY' },
        { exchange: 'NSE', symbol: 'TCS' },
      ],
    });
    const staff = await as('editor').get(A(s.id)).expect(200);
    expect(staff.body.stocks).toEqual([
      {
        exchange: 'NSE',
        symbol: 'TCS',
        name: 'Tata Consultancy Services Limited',
      },
      { exchange: 'NSE', symbol: 'INFY', name: 'Infosys Limited' },
    ]);
    const bad = await as('editor')
      .patch(A(s.id))
      .send({
        version: staff.body.version,
        stocks: [{ exchange: 'NSE', symbol: 'ZZZZ' }],
      })
      .expect(400);
    expect(msg(bad)).toBe("ZZZZ isn't a listed NSE stock.");
    await publish(s.id);

    const tcs = await http().get(N('/stocks/tcs')).expect(200);
    expect(tcs.body.stock).toEqual({
      symbol: 'TCS',
      exchange: 'NSE',
      name: 'Tata Consultancy Services Limited',
    });
    expect(slugs(tcs.body.items)).toEqual([s.slug]);
    // A listed company with no stories yet is a valid, empty page.
    expect(
      (await http().get(N('/stocks/HDFCBANK')).expect(200)).body.total,
    ).toBe(0);
    await http().get(N('/stocks/ZZZZ')).expect(404);

    const found = await as('writer')
      .get('/api/v1/staff/stocks/search?q=infosys')
      .expect(200);
    expect(found.body.results).toEqual([
      { symbol: 'INFY', exchange: 'NSE', name: 'Infosys Limited' },
    ]);
  });

  it('keeps section addresses out of article slugs', async () => {
    const s = await as('editor')
      .post('/api/v1/staff/articles')
      .send({ title: 'Search', categoryId: marketsId })
      .expect(201);
    expect(s.body.slug).toBe('search-2');
    const bad = await as('editor')
      .patch(A(s.body.id))
      .send({ version: 1, slug: 'markets' })
      .expect(400);
    expect(msg(bad)).toMatch(/belongs to a section of the news site/);
  });

  it('lists what search engines should index', async () => {
    await as('chief')
      .patch(A(live.id))
      .send({ version: await version(live.id), seo: { noIndex: true } })
      .expect(200);
    const map = await http().get(N('/sitemap')).expect(200);
    expect(slugs(map.body.articles)).not.toContain(live.slug);
    expect(map.body.articles.length).toBeGreaterThanOrEqual(4);
    expect(map.body.categories.map((c: { slug: string }) => c.slug)).toEqual(
      expect.arrayContaining(['markets', 'indian-markets']),
    );
    expect(map.body.tags).toEqual([{ slug: 'nifty-50' }]);
    expect(map.body.authors).toEqual([
      expect.objectContaining({ slug: 'rahul-verma' }),
    ]);
    const art = await http()
      .get(N(`/${live.slug}`))
      .expect(200);
    expect(art.body.seo.noIndex).toBe(true);
  });

  it('keeps a separate section out of Top stories and the latest list', async () => {
    // As the official-updates migration leaves it.
    const official = await prisma.newsCategory.create({
      data: {
        slug: 'official-updates',
        name: 'Official updates',
        keepSeparate: true,
      },
    });
    const release = await story('Ministry releases October GST figures', {
      categoryId: official.id,
    });
    await as('editor')
      .patch(A(release.id))
      .send({
        version: await version(release.id),
        sourceAttribution: [
          {
            name: 'Press Information Bureau',
            url: 'https://pib.gov.in/PressReleasePage.aspx?PRID=1',
            note: 'Published 3 Nov 2026',
          },
        ],
      })
      .expect(200);
    await publish(release.id);
    const cfg = await as('chief')
      .get('/api/v1/staff/site/homepage')
      .expect(200);
    await as('chief')
      .put('/api/v1/staff/site/homepage')
      .send({
        version: cfg.body.version,
        sections: [
          {
            id: 'latest',
            type: 'latest',
            enabled: true,
            title: 'Top stories',
            limit: 12,
          },
          {
            id: 'official',
            type: 'category',
            enabled: true,
            title: 'Official updates',
            categorySlug: 'official-updates',
          },
        ],
      })
      .expect(200);

    type Section = { id: string; items: { slug: string }[]; category?: object };
    const home = await http().get(N('/home')).expect(200);
    const byId = Object.fromEntries(
      (home.body.sections as Section[]).map((s) => [s.id, s]),
    );
    expect(byId.latest.items.length).toBeGreaterThan(0);
    expect(slugs(byId.latest.items)).not.toContain(release.slug);
    expect(slugs(byId.official.items)).toEqual([release.slug]);
    expect(byId.official.category).toEqual({
      slug: 'official-updates',
      name: 'Official updates',
    });
    // The latest list (website, app, RSS) is the main news; the section has its own page.
    const latest = await http().get(N('?limit=50')).expect(200);
    expect(latest.body.items.length).toBeGreaterThan(0);
    expect(slugs(latest.body.items)).not.toContain(release.slug);
    const page = await http().get(N('?category=official-updates')).expect(200);
    expect(slugs(page.body.items)).toEqual([release.slug]);
    // Tag, search and stock pages still find it.
    const tagged = await http().get(N('?tag=nifty-50&limit=50')).expect(200);
    expect(slugs(tagged.body.items)).toContain(release.slug);
    // Readers see who is credited, never a link to the source.
    const art = await http()
      .get(N(`/${release.slug}`))
      .expect(200);
    expect(art.body.sources).toEqual([
      { name: 'Press Information Bureau', note: 'Published 3 Nov 2026' },
    ]);
    expect(JSON.stringify(art.body)).not.toContain('pib.gov.in');
    // Switched off, the category's stories are main news again.
    const cats = await as('chief').get('/api/v1/staff/categories').expect(200);
    expect(
      cats.body.find((c: { id: string }) => c.id === official.id),
    ).toMatchObject({ keepSeparate: true });
    await as('writer')
      .put(`/api/v1/staff/categories/${official.id}`)
      .send({ name: 'Official updates', keepSeparate: false })
      .expect(403);
    await as('chief')
      .put(`/api/v1/staff/categories/${official.id}`)
      .send({ name: 'Official updates', keepSeparate: false })
      .expect(200);
    const after = await http().get(N('?limit=50')).expect(200);
    expect(slugs(after.body.items)).toContain(release.slug);
  });
});
