/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-argument, @typescript-eslint/require-await */
// Local only (PGlite on :15433, all migrations applied): the Search Console
// setup, the worker's sweep, "Check now", the Articles list's Google filter
// and the Publisher settings, against a fake Google.
process.env.DATABASE_URL =
  'postgresql://postgres:postgres@127.0.0.1:15433/postgres?sslmode=disable';
process.env.DATABASE_POOL_MAX = '4';

import { Logger } from '@nestjs/common';
import { NewsStatus } from '@prisma/client';
import { generateKeyPairSync } from 'node:crypto';
import { AuditService } from '../audit/audit.service';
import { SecretBox } from '../common/secret-box';
import { ArticlesService } from '../newsroom/articles/articles.service';
import { PrismaService } from '../prisma/prisma.service';
import { SiteService } from '../site/site.service';
import {
  GoogleSearchConsole,
  Inspection,
  SearchConsoleError,
} from './google-search-console';
import { quotaDay } from './search-console-config';
import { SearchConsoleService } from './search-console.service';

const SITE = 'https://stockvirtue.test';
const MIN = 60_000;
const H = 60 * MIN;
const D = 24 * H;

const { privateKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});
const EMAIL = 'checker@sv.iam.gserviceaccount.com';
const KEY_FILE = JSON.stringify({
  type: 'service_account',
  private_key_id: 'kid',
  private_key: privateKey,
  client_email: EMAIL,
});

/** INCR, DECR, EXPIRE and GET, as ioredis answers them. */
function fakeRedis() {
  const m = new Map<string, number>();
  return {
    store: m,
    async incr(k: string) {
      m.set(k, (m.get(k) ?? 0) + 1);
      return m.get(k)!;
    },
    async decr(k: string) {
      m.set(k, (m.get(k) ?? 0) - 1);
      return m.get(k)!;
    },
    async expire() {
      return 1;
    },
    async get(k: string) {
      return m.has(k) ? String(m.get(k)) : null;
    },
  };
}

type Answer = Inspection | SearchConsoleError;

/** Google: answers per page address, PASS unless told otherwise. */
class FakeGoogle extends GoogleSearchConsole {
  asked: string[] = [];
  answers = new Map<string, Answer>();
  fallback: Answer | null = null;
  forgot = 0;
  override forget() {
    this.forgot++;
  }
  override async inspect(
    key: { clientEmail: string; privateKey: string },
    property: string,
    url: string,
  ): Promise<Inspection> {
    expect(key.clientEmail).toBe(EMAIL);
    expect(key.privateKey).toBe(privateKey);
    expect(property).toBe('sc-domain:stockvirtue.test');
    this.asked.push(url);
    const a = this.answers.get(url) ?? this.fallback ?? indexed(true);
    if (a instanceof SearchConsoleError) throw a;
    return a;
  }
}

const indexed = (on: boolean): Inspection => ({
  indexed: on,
  verdict: on ? 'PASS' : 'NEUTRAL',
  coverageState: on ? 'Submitted and indexed' : 'Crawled - currently not indexed',
  indexingState: 'INDEXING_ALLOWED',
  pageFetchState: 'SUCCESSFUL',
  robotsTxtState: 'ALLOWED',
  googleCanonical: null,
  lastCrawlAt: new Date('2026-12-11T08:00:00Z'),
  link: 'https://search.google.com/search-console/inspect?x',
});

describe('Search Console (PGlite)', () => {
  let prisma: PrismaService;
  let service: SearchConsoleService;
  let articles: ArticlesService;
  let site: SiteService;
  const google = new FakeGoogle();
  const redis = fakeRedis();
  const box = new SecretBox('k'.repeat(40));
  const client = { ip: '127.0.0.1', userAgent: 'jest' };
  let actor: any;
  const ids: Record<string, string> = {};
  const url = (key: string) => `${SITE}/news/sc-test-${key}`;

  async function story(
    key: string,
    o: {
      hoursAgo?: number;
      words?: number;
      status?: NewsStatus;
      seo?: Record<string, unknown>;
      retracted?: boolean;
    } = {},
  ) {
    const at = new Date(Date.now() - (o.hoursAgo ?? 3) * H);
    const a = await prisma.newsArticle.create({
      data: {
        slug: `sc-test-${key}`,
        title: `Story ${key}`,
        contentText: 'word '.repeat(o.words ?? 320),
        seo: (o.seo ?? {}) as object,
        status: o.status ?? NewsStatus.PUBLISHED,
        publishedAt: at,
        firstPublishedAt: at,
        retractedAt: o.retracted ? at : null,
      },
    });
    ids[key] = a.id;
    return a;
  }

  const row = (key: string) =>
    prisma.newsIndexStatus.findUnique({ where: { articleId: ids[key] } });

  beforeAll(async () => {
    Logger.overrideLogger(['error']);
    prisma = new PrismaService();
    await prisma.newsIndexStatus.deleteMany({});
    await prisma.newsArticle.deleteMany({
      where: { slug: { startsWith: 'sc-test-' } },
    });
    await prisma.siteConfig.deleteMany({
      where: { key: { startsWith: 'search_console.' } },
    });
    await prisma.siteSetting.deleteMany({});
    await prisma.staffProfile.deleteMany({ where: { displayName: 'sc-test' } });
    await prisma.user.deleteMany({ where: { displayName: 'sc-test' } });
    const user = await prisma.user.create({ data: { displayName: 'sc-test' } });
    const staff = await prisma.staffProfile.create({
      data: { userId: user.id, displayName: 'sc-test' },
    });
    actor = {
      sessionId: 's',
      staffId: staff.id,
      userId: user.id,
      email: 'seo@sv.test',
      displayName: 'SEO',
      roles: ['SUPER_ADMIN'],
      permissions: new Set<string>(),
      ip: null,
      userAgent: null,
    };
    const config = {
      get: (k: string) =>
        k === 'site' ? { publicUrl: `${SITE}/`, adminKey: '' } : undefined,
    } as any;
    const audit = new AuditService(prisma);
    service = new SearchConsoleService(
      prisma,
      box as any,
      config,
      audit,
      { client: redis } as any,
      google,
    );
    articles = new ArticlesService(
      prisma,
      audit,
      { view: () => ({ thumbUrl: null }) } as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
    );
    site = new SiteService(prisma, {} as any, audit, config, {} as any);
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it('saves the setup with the key sealed, and refuses bad input', async () => {
    const empty = await service.view();
    expect(empty).toMatchObject({
      version: 0,
      ready: false,
      hasKey: false,
      enabled: false,
      dailyLimit: 500,
    });
    // Nothing to check with yet.
    await expect(service.sweep()).resolves.toMatchObject({ skipped: 'off' });
    await expect(service.test()).rejects.toThrow(/Set up Search Console first/);

    await expect(
      service.save(actor, { version: 0, property: 'not a property!' }, client),
    ).rejects.toThrow(/Enter the property as Search Console lists it/);
    await expect(
      service.save(actor, { version: 0, key: '{"type":"x"}' }, client),
    ).rejects.toThrow(/isn’t a service account key/);
    await expect(
      service.save(actor, { version: 0, enabled: true }, client),
    ).rejects.toThrow(/before switching on/);

    const saved = await service.save(
      actor,
      { version: 0, property: 'stockvirtue.test', key: KEY_FILE, dailyLimit: 40 },
      client,
    );
    expect(saved).toMatchObject({
      version: 1,
      property: 'sc-domain:stockvirtue.test',
      clientEmail: EMAIL,
      hasKey: true,
      keyProblem: null,
      ready: true,
      enabled: false,
      dailyLimit: 40,
    });
    const stored = await prisma.siteConfig.findUnique({
      where: { key: 'search_console.setup' },
    });
    expect(JSON.stringify(stored!.value)).not.toContain('PRIVATE KEY');
    expect(stored!.updatedById).toBe(actor.staffId);
    expect(google.forgot).toBe(1);
    const audit = await prisma.auditLog.findFirst({
      where: { action: 'search_console.setup.update' },
      orderBy: { createdAt: 'desc' },
    });
    expect(JSON.stringify(audit)).not.toContain('PRIVATE KEY');
    expect(audit!.after).toMatchObject({ key: true, clientEmail: EMAIL });

    // A stale form is refused; a key the server can't open is reported.
    await expect(
      service.save(actor, { version: 0, enabled: true }, client),
    ).rejects.toThrow(/Someone else changed/);
    const other = new SearchConsoleService(
      prisma,
      new SecretBox('z'.repeat(40)) as any,
      { get: () => ({ publicUrl: SITE }) } as any,
      new AuditService(prisma),
      { client: redis } as any,
      google,
    );
    expect((await other.view()).keyProblem).toMatch(/Paste the JSON key again/);
    expect((await other.view()).ready).toBe(false);

    const on = await service.save(actor, { version: 1, enabled: true }, client);
    expect(on).toMatchObject({ version: 2, enabled: true });
  });

  it('tests the connection on the home page', async () => {
    const r = await service.test();
    expect(r).toMatchObject({ url: `${SITE}/`, indexed: true });
    expect(google.asked).toEqual([`${SITE}/`]);
    const view = await service.view();
    expect(view.status.lastOkAt).not.toBeNull();
    expect(view.usedToday).toBe(1);

    // Google refusing access: a 400 naming the fix, and the sweep pauses.
    google.answers.set(
      `${SITE}/`,
      new SearchConsoleError(`Add ${EMAIL} as a user…`, 'setup', 403),
    );
    await expect(service.test()).rejects.toThrow(/Add checker@/);
    expect((await service.status()).problem).toMatch(/Add checker@/);
    await expect(service.sweep()).resolves.toMatchObject({ skipped: 'problem' });
    // A good test clears it.
    google.answers.delete(`${SITE}/`);
    await service.test();
    expect((await service.status()).problem).toBeNull();
    google.asked = [];
  });

  it('sweeps the right stories, newest first, within the limits', async () => {
    await story('new-1', { hoursAgo: 2 });
    await story('new-2', { hoursAgo: 3 });
    await story('old-1', { hoursAgo: 24 * 40 });
    await story('just-now', { hoursAgo: 0.5 }); // waits an hour first
    await story('short', { words: 120 }); // too short to index
    await story('draft', { status: NewsStatus.DRAFT });
    await story('retracted', { retracted: true });
    await story('noindex', { seo: { noIndex: true } });
    await story('elsewhere', {
      seo: { canonicalUrl: 'https://other.example/news/x' },
    });
    await story('self-canonical', {
      hoursAgo: 4,
      seo: { canonicalUrl: `${SITE}/news/sc-test-self-canonical` },
    });
    google.answers.set(url('new-2'), indexed(false));

    // 40 a day → 1 a sweep (40/144 rounded up).
    const first = await service.sweep();
    expect(first).toEqual({ checked: 1, indexed: 1, failed: 0 });
    expect(google.asked).toEqual([url('new-1')]);

    // A bigger limit: the rest that qualify, newest first.
    const v = await service.current();
    await service.save(actor, { version: v.version, dailyLimit: 2000 }, client);
    const second = await service.sweep();
    expect(second).toEqual({ checked: 3, indexed: 2, failed: 0 });
    expect(google.asked).toEqual([
      url('new-1'),
      url('new-2'),
      url('self-canonical'),
      url('old-1'),
    ]);

    // Set aside for a week: noindex, and canonical elsewhere.
    for (const k of ['noindex', 'elsewhere']) {
      const r = await row(k);
      expect(r).toMatchObject({ verdict: 'NOT_OFFERED', indexed: null });
      expect(r!.nextCheckAt.getTime() - Date.now()).toBeGreaterThan(6 * D);
    }
    for (const k of ['just-now', 'short', 'draft', 'retracted']) {
      expect(await row(k)).toBeNull();
    }

    // What Google said, and when to ask again.
    const yes = await row('new-1');
    expect(yes).toMatchObject({
      url: url('new-1'),
      indexed: true,
      verdict: 'PASS',
      coverageState: 'Submitted and indexed',
      error: null,
      failures: 0,
    });
    expect(yes!.nextCheckAt.getTime() - Date.now()).toBeGreaterThan(29 * D);
    const no = await row('new-2');
    expect(no).toMatchObject({ indexed: false, verdict: 'NEUTRAL' });
    const wait = no!.nextCheckAt.getTime() - Date.now();
    expect(wait).toBeGreaterThan(1.9 * H);
    expect(wait).toBeLessThan(2.1 * H);

    // Nothing due: a quiet sweep.
    google.asked = [];
    await expect(service.sweep()).resolves.toEqual({
      checked: 0,
      indexed: 0,
      failed: 0,
    });
    expect(google.asked).toEqual([]);

    const view = await service.view();
    expect(view.stories).toEqual({ indexed: 3, notIndexed: 1, unchecked: 1 });
  });

  it('re-checks due stories and backs off failed ones', async () => {
    // new-2 is due again; Google now has it.
    await prisma.newsIndexStatus.update({
      where: { articleId: ids['new-2'] },
      data: { nextCheckAt: new Date(Date.now() - MIN) },
    });
    google.answers.set(url('new-2'), indexed(true));
    // A page Google refuses: kept with the reason, tried again later.
    await story('odd', { hoursAgo: 5 });
    google.answers.set(
      url('odd'),
      new SearchConsoleError('Google couldn’t inspect this page: x', 'page', 400),
    );
    google.asked = [];
    const r = await service.sweep();
    expect(r).toEqual({ checked: 1, indexed: 1, failed: 1 });
    expect((await row('new-2'))!.indexed).toBe(true);
    const odd = await row('odd');
    expect(odd).toMatchObject({
      indexed: null,
      failures: 1,
      error: 'Google couldn’t inspect this page: x',
    });
    expect(odd!.nextCheckAt.getTime() - Date.now()).toBeGreaterThan(0.9 * H);

    // A later good answer clears the failure.
    google.answers.delete(url('odd'));
    const checked = await service.checkArticle(ids['odd']);
    expect(checked.status).toMatchObject({
      indexed: true,
      error: null,
      failures: 0,
    });
  });

  it('pauses on Google’s limit and on our own', async () => {
    await story('later-1', { hoursAgo: 6 });
    google.fallback = new SearchConsoleError('limit', 'quota', 429);
    await expect(service.sweep()).resolves.toMatchObject({ checked: 0 });
    const paused = await service.status();
    expect(Date.parse(paused.pausedUntil!)).toBeGreaterThan(Date.now() + 50 * MIN);
    await expect(service.sweep()).resolves.toMatchObject({ skipped: 'paused' });
    google.fallback = null;

    // Our own limit for the day: the sweep stops; "Check now" may go on to
    // Google's 2,000.
    await prisma.siteConfig.update({
      where: { key: 'search_console.status' },
      data: { value: {} },
    });
    const day = `sc:inspections:${quotaDay(new Date())}`;
    redis.store.set(day, 2000 - 1);
    const v = await service.current();
    await service.save(actor, { version: v.version, dailyLimit: 10 }, client);
    await expect(service.sweep()).resolves.toMatchObject({ skipped: 'limit' });
    expect(redis.store.get(day)).toBe(1999);
    await service.checkArticle(ids['later-1']);
    expect(redis.store.get(day)).toBe(2000);
    await expect(service.checkArticle(ids['later-1'])).rejects.toThrow(
      /limit of 2000 inspections a day is used up/,
    );
    expect(redis.store.get(day)).toBe(2000);
    redis.store.set(day, 0);
  });

  it('only checks published stories by hand, and shows a story’s card', async () => {
    await expect(service.checkArticle(ids['draft'])).rejects.toThrow(
      /Only published stories/,
    );
    await expect(
      service.checkArticle('00000000-0000-4000-8000-000000000000'),
    ).rejects.toThrow(/Story not found/);
    const card = await service.articleView(ids['new-1']);
    expect(card).toMatchObject({
      ready: true,
      published: true,
      url: url('new-1'),
      status: { indexed: true, inspectionLink: expect.any(String) },
    });
    expect(card.status).not.toHaveProperty('articleId');
    expect(await service.articleView(ids['draft'])).toMatchObject({
      published: false,
      status: null,
    });
  });

  it('filters the Articles list by what Google said', async () => {
    const list = async (google: 'indexed' | 'not_indexed' | 'unchecked') =>
      (
        await articles.list(actor, { q: 'Story', google, limit: 100 })
      ).items
        .filter((a) => a.slug.startsWith('sc-test-'))
        .map((a) => a.slug.slice('sc-test-'.length))
        .sort();
    await prisma.newsIndexStatus.update({
      where: { articleId: ids['old-1'] },
      data: { indexed: false },
    });
    expect(await list('indexed')).toEqual(
      ['later-1', 'new-1', 'new-2', 'odd', 'self-canonical'].sort(),
    );
    expect(await list('not_indexed')).toEqual(['old-1']);
    // Published, long enough, no answer yet: not set aside, not short, not
    // drafts, not retracted.
    expect(await list('unchecked')).toEqual(['just-now']);

    const page = await articles.list(actor, { q: 'Story new-1', limit: 5 });
    const item = page.items.find((a) => a.slug === 'sc-test-new-1')!;
    expect(item.google).toMatchObject({
      indexed: true,
      verdict: 'PASS',
      coverageState: 'Submitted and indexed',
      error: null,
    });
    expect(item).not.toHaveProperty('indexStatus');
    const draft = (
      await articles.list(actor, { q: 'Story draft', limit: 5 })
    ).items.find((a) => a.slug === 'sc-test-draft')!;
    expect(draft.google).toBeNull();
  });

  it('saves the Publisher details', async () => {
    const base = {
      editorialPolicy: '/editorial-policy',
      correctionsPolicy: '/corrections',
      ethicsPolicy: '',
      factCheckingPolicy: '',
      ownershipPage: 'https://stockvirtue.test/ownership',
      teamPage: '/team',
      feedbackPage: '',
      foundingDate: '2024',
      otherProfiles:
        'https://t.me/stockvirtue\n\nhttps://T.me/StockVirtue\n https://www.threads.net/@stockvirtue ',
    };
    const saved = await site.updateConfig(actor, 'publisher', base, client);
    expect(saved.config.publisher).toEqual({
      ...base,
      otherProfiles:
        'https://t.me/stockvirtue\nhttps://www.threads.net/@stockvirtue',
    });
    const audit = await prisma.auditLog.findFirst({
      where: { action: 'site.config.publisher' },
    });
    expect(audit).not.toBeNull();
    await expect(
      site.updateConfig(actor, 'publisher', { ...base, foundingDate: '2099' }, client),
    ).rejects.toThrow(/future/);
    await expect(
      site.updateConfig(
        actor,
        'publisher',
        { ...base, otherProfiles: 'ftp://x.com' },
        client,
      ),
    ).rejects.toThrow(/full https:\/\/ address/);
    // The public settings carry it (the website builds the structured data).
    const pub = await site.get();
    expect(pub.config.publisher.editorialPolicy).toBe('/editorial-policy');
    // Other groups are untouched.
    expect(pub.config.search.noindex).toBe(false);
  });
});
