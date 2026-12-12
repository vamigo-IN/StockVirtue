/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument, @typescript-eslint/require-await */
// Local only (PGlite on :15433, all migrations applied): connecting
// accounts, the automatic posts for new stories, "Share now", retries,
// failures and sign-in renewal, against a fake network and website.
process.env.DATABASE_URL =
  'postgresql://postgres:postgres@127.0.0.1:15433/postgres?sslmode=disable';
process.env.DATABASE_POOL_MAX = '4';

import { Logger } from '@nestjs/common';
import {
  NewsStatus,
  SocialAccountStatus,
  SocialNetwork,
  SocialPostStatus,
} from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { SecretBox } from '../common/secret-box';
import { PrismaService } from '../prisma/prisma.service';
import { SocialClients } from './networks/clients';
import type { FetchFn } from './networks/http';
import { SocialAccountsService } from './social-accounts.service';
import { SocialConnectService } from './social-connect.service';
import { SocialPostsService } from './social-posts.service';
import { SocialSetupService } from './social-setup.service';

const SITE = 'https://stockvirtue.test';
const MIN = 60_000;

/** Enough of ioredis for the services: SET (EX/PX, NX), GET, DEL, EXISTS, GETDEL. */
function fakeRedis() {
  const m = new Map<string, { v: string; until: number }>();
  const live = (k: string) => {
    const e = m.get(k);
    if (e && e.until < Date.now()) m.delete(k);
    return m.get(k);
  };
  return {
    store: m,
    async set(k: string, v: string, ...args: (string | number)[]) {
      let ttl = Infinity;
      for (let i = 0; i < args.length; i++) {
        if (args[i] === 'EX') ttl = Number(args[++i]) * 1000;
        else if (args[i] === 'PX') ttl = Number(args[++i]);
      }
      if (args.includes('NX') && live(k)) return null;
      m.set(k, { v, until: Date.now() + ttl });
      return 'OK';
    },
    async get(k: string) {
      return live(k)?.v ?? null;
    },
    async del(k: string) {
      return m.delete(k) ? 1 : 0;
    },
    async exists(k: string) {
      return live(k) ? 1 : 0;
    },
    async getdel(k: string) {
      const v = live(k)?.v ?? null;
      m.delete(k);
      return v;
    },
  };
}

type Reply = {
  status?: number;
  json?: unknown;
  body?: string;
  headers?: Record<string, string>;
};
interface Seen {
  method: string;
  url: string;
  body: string;
}

/** The fake internet: routes can be swapped per test. */
function fakeInternet() {
  const seen: Seen[] = [];
  let routes: [string, RegExp, (s: Seen) => Reply][] = [];
  const fetchFn: FetchFn = (input, init) => {
    const s = {
      method: init?.method ?? 'GET',
      url:
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.href
            : input.url,
      body: typeof init?.body === 'string' ? init.body : '',
    };
    seen.push(s);
    const r = routes.find(([m, re]) => m === s.method && re.test(s.url));
    if (!r) return Promise.resolve(new Response('no route', { status: 404 }));
    const reply = r[2](s);
    return Promise.resolve(
      new Response(reply.body ?? JSON.stringify(reply.json ?? {}), {
        status: reply.status ?? 200,
        headers: reply.headers,
      }),
    );
  };
  return {
    fetchFn,
    seen,
    set(next: [string, RegExp, (s: Seen) => Reply][]) {
      routes = next;
    },
  };
}

/** The website and every network answering normally. */
const HAPPY: [string, RegExp, (s: Seen) => Reply][] = [
  [
    'GET',
    /^https:\/\/stockvirtue\.test\/news\/[^/?]+$/,
    () => ({ body: '<html>story</html>' }),
  ],
  ['GET', /\/image\/og\.jpg$/, () => ({ body: 'jpeg' })],
  [
    'POST',
    /api\.x\.com\/2\/tweets$/,
    () => ({ status: 201, json: { data: { id: `x${Math.random()}` } } }),
  ],
  [
    'POST',
    /graph\.facebook\.com\/v[\d.]+\/page1\/feed$/,
    () => ({ json: { id: 'page1_1' } }),
  ],
  [
    'POST',
    /graph\.facebook\.com\/v[\d.]+\/ig1\/media$/,
    () => ({ json: { id: 'cont1' } }),
  ],
  [
    'GET',
    /graph\.facebook\.com\/v[\d.]+\/cont1\?/,
    () => ({ json: { status_code: 'FINISHED' } }),
  ],
  [
    'POST',
    /graph\.facebook\.com\/v[\d.]+\/ig1\/media_publish$/,
    () => ({ json: { id: 'igpost1' } }),
  ],
  [
    'GET',
    /graph\.facebook\.com\/v[\d.]+\/igpost1\?/,
    () => ({ json: { permalink: 'https://www.instagram.com/p/1/' } }),
  ],
  [
    'POST',
    /graph\.threads\.net\/v1\.0\/th1\/threads$/,
    () => ({ json: { id: 'tc1' } }),
  ],
  [
    'GET',
    /graph\.threads\.net\/v1\.0\/tc1\?/,
    () => ({ json: { status: 'FINISHED' } }),
  ],
  [
    'POST',
    /graph\.threads\.net\/v1\.0\/th1\/threads_publish$/,
    () => ({ json: { id: 'tp1' } }),
  ],
  [
    'GET',
    /graph\.threads\.net\/v1\.0\/tp1\?/,
    () => ({ json: { permalink: 'https://www.threads.net/@sv/post/1' } }),
  ],
  [
    'POST',
    /api\.telegram\.org\/bot[^/]+\/sendMessage$/,
    () => ({ json: { ok: true, result: { message_id: 77 } } }),
  ],
];

describe('social media posting (PGlite)', () => {
  let prisma: PrismaService;
  let setup: SocialSetupService;
  let accounts: SocialAccountsService;
  let posts: SocialPostsService;
  let connector: SocialConnectService;
  const net = fakeInternet();
  const redis = fakeRedis();
  const box = new SecretBox('k'.repeat(40));
  const client = { ip: '127.0.0.1', userAgent: 'jest' };
  let actor: any;
  let other: any;
  let staffId: string;
  const ids: Record<string, string> = {};
  const T0 = new Date(Date.now() - 30 * MIN);

  beforeAll(async () => {
    Logger.overrideLogger(['error']);
    prisma = new PrismaService();
    // Leftovers from an earlier run on the same in-memory database.
    await prisma.socialPost.deleteMany({});
    await prisma.socialAccount.deleteMany({});
    await prisma.siteConfig.deleteMany({ where: { key: 'social.setup' } });
    await prisma.newsArticle.deleteMany({
      where: { slug: { startsWith: 'social-test-' } },
    });
    await prisma.newsTag.deleteMany({
      where: { slug: { startsWith: 'social-test-' } },
    });
    await prisma.staffProfile.deleteMany({
      where: { displayName: 'social-test' },
    });
    await prisma.user.deleteMany({ where: { displayName: 'social-test' } });

    const user = await prisma.user.create({
      data: { displayName: 'social-test' },
    });
    const staff = await prisma.staffProfile.create({
      data: { userId: user.id, displayName: 'social-test' },
    });
    staffId = staff.id;
    actor = {
      sessionId: 's',
      staffId,
      userId: user.id,
      email: 'editor@sv.test',
      displayName: 'Editor',
      roles: ['SUPER_ADMIN'],
      permissions: new Set<string>(),
      ip: null,
      userAgent: null,
    };
    other = { ...actor, staffId: '00000000-0000-4000-8000-000000000000' };

    const config = {
      get: (k: string) =>
        k === 'site' ? { publicUrl: `${SITE}/`, adminKey: '' } : undefined,
    } as any;
    const audit = new AuditService(prisma);
    const clients = SocialClients.with(net.fetchFn, async () => undefined);
    setup = new SocialSetupService(prisma, box, config, audit);
    accounts = new SocialAccountsService(
      prisma,
      box,
      { client: redis } as any,
      setup,
      clients,
      audit,
    );
    posts = new SocialPostsService(prisma, accounts, setup, clients, audit);
    connector = new SocialConnectService(
      prisma,
      { client: redis } as any,
      box,
      setup,
      accounts,
      clients,
    );
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  // ── Developer apps ───────────────────────────────────────────────────

  it('saves developer apps with sealed secrets and refuses stale saves', async () => {
    const empty = await setup.view();
    expect(empty.apps.x.ready).toBe(false);
    expect(empty.apps.x.redirectUris).toEqual([`${SITE}/admin/connect/x`]);
    await expect(setup.app('x')).rejects.toThrow(/developer app first/);

    const saved = await setup.save(
      actor,
      {
        version: 0,
        x: { id: 'xid', secret: 'xsecret' },
        meta: { id: 'metaid', secret: 'metasecret', instagram: true },
        threads: { id: 'thid', secret: 'thsecret' },
        linkedin: { id: 'liid', secret: 'lisecret', organizations: true },
      },
      client,
    );
    expect(saved.version).toBe(1);
    expect(saved.apps.x).toMatchObject({
      ready: true,
      id: 'xid',
      hasSecret: true,
    });
    expect(saved.apps.linkedin.organizations).toBe(true);
    const row = await prisma.siteConfig.findUnique({
      where: { key: 'social.setup' },
    });
    expect(JSON.stringify(row!.value)).not.toContain('xsecret');
    expect(await setup.app('x')).toEqual({
      clientId: 'xid',
      clientSecret: 'xsecret',
    });

    // A blank secret keeps the saved one; a stale version is refused.
    await setup.save(
      actor,
      { version: 1, x: { id: 'xid2', secret: '' }, utm: true },
      client,
    );
    expect((await setup.app('x')).clientSecret).toBe('xsecret');
    expect((await setup.app('x')).clientId).toBe('xid2');
    await expect(
      setup.save(actor, { version: 1, utm: false }, client),
    ).rejects.toThrow(/Someone else changed/);
    const audit = await prisma.auditLog.findFirst({
      where: { action: 'social.setup.update' },
      orderBy: { createdAt: 'desc' },
    });
    expect(JSON.stringify(audit)).not.toContain('xsecret');
  });

  // ── Connecting ───────────────────────────────────────────────────────

  it('connects Facebook Pages and Instagram through a sign-in and a pick', async () => {
    net.set([
      [
        'GET',
        /oauth\/access_token\?.*code=/,
        () => ({ json: { access_token: 'short' } }),
      ],
      [
        'GET',
        /oauth\/access_token\?.*fb_exchange_token/,
        () => ({ json: { access_token: 'long', expires_in: 5184000 } }),
      ],
      [
        'GET',
        /me\/accounts/,
        () => ({
          json: {
            data: [
              {
                id: 'page1',
                name: 'StockVirtue',
                access_token: 'pagetoken',
                tasks: ['CREATE_CONTENT'],
                instagram_business_account: {
                  id: 'ig1',
                  username: 'stockvirtue',
                },
              },
              {
                id: 'page2',
                name: 'Read only',
                access_token: 'pt2',
                tasks: ['ANALYZE'],
              },
            ],
          },
        }),
      ],
      [
        'GET',
        /debug_token\?/,
        () => ({
          json: {
            data: {
              is_valid: true,
              scopes: [
                'pages_show_list',
                'pages_read_engagement',
                'pages_manage_posts',
                'business_management',
                'instagram_basic',
                'instagram_content_publish',
              ],
            },
          },
        }),
      ],
    ]);
    const { url } = await connector.start(actor, 'facebook');
    const state = new URL(url).searchParams.get('state')!;
    expect(new URL(url).searchParams.get('redirect_uri')).toBe(
      `${SITE}/admin/connect/facebook`,
    );

    // Someone else can't finish this sign-in.
    const stolen = await connector.start(actor, 'facebook');
    await expect(
      connector.callback(
        other,
        'facebook',
        { code: 'c', state: new URL(stolen.url).searchParams.get('state')! },
        client,
      ),
    ).rejects.toThrow(/started by someone else/);

    const r = await connector.callback(
      actor,
      'facebook',
      { code: 'c', state },
      client,
    );
    expect(r.kind).toBe('choose');
    if (r.kind !== 'choose') return;
    expect(r.choices.map((c) => [c.key, !!c.blocked])).toEqual([
      ['FACEBOOK:page1', false],
      ['INSTAGRAM:ig1', false],
      ['FACEBOOK:page2', true],
    ]);
    // Grants are sealed in Redis, and a state works once.
    expect(
      [...redis.store.values()].some((e) => e.v.includes('pagetoken')),
    ).toBe(false);
    await expect(
      connector.callback(actor, 'facebook', { code: 'c', state }, client),
    ).rejects.toThrow(/expired or was already used/);

    const done = await connector.finish(
      actor,
      r.grant,
      ['FACEBOOK:page1', 'INSTAGRAM:ig1', 'FACEBOOK:page2'],
      client,
    );
    expect(done.accounts.map((a) => a.network)).toEqual([
      'FACEBOOK',
      'INSTAGRAM',
    ]);
    for (const a of done.accounts) ids[a.network] = a.id;
    const ig = await prisma.socialAccount.findUniqueOrThrow({
      where: { id: ids.INSTAGRAM },
    });
    expect(ig.credentials).not.toContain('pagetoken');
    expect(accounts.open(ig).accessToken).toBe('pagetoken');
  });

  it('won’t connect a Facebook sign-in without the posting permissions', async () => {
    net.set([
      [
        'GET',
        /oauth\/access_token\?.*code=/,
        () => ({ json: { access_token: 'short' } }),
      ],
      [
        'GET',
        /oauth\/access_token\?.*fb_exchange_token/,
        () => ({ json: { access_token: 'long' } }),
      ],
      [
        'GET',
        /me\/accounts/,
        () => ({
          json: {
            data: [
              {
                id: 'page1',
                name: 'StockVirtue',
                access_token: 'newpagetoken',
                tasks: ['CREATE_CONTENT'],
                instagram_business_account: {
                  id: 'ig1',
                  username: 'stockvirtue',
                },
              },
            ],
          },
        }),
      ],
      [
        // A configuration without the posting permissions.
        'GET',
        /debug_token\?/,
        () => ({
          json: {
            data: {
              is_valid: true,
              scopes: ['pages_show_list', 'instagram_basic'],
            },
          },
        }),
      ],
    ]);
    const { url } = await connector.start(actor, 'facebook');
    const state = new URL(url).searchParams.get('state')!;
    const r = await connector.callback(
      actor,
      'facebook',
      { code: 'c', state },
      client,
    );
    expect(r.kind).toBe('choose');
    if (r.kind !== 'choose') return;
    expect(r.choices.map((c) => [c.key, c.blocked])).toEqual([
      [
        'FACEBOOK:page1',
        'The sign-in didn’t include pages_manage_posts and pages_read_engagement, which posting needs. Add them to the Meta app’s Facebook Login configuration, then connect again and leave every permission on.',
      ],
      [
        'INSTAGRAM:ig1',
        'The sign-in didn’t include instagram_content_publish, which posting needs. Add it to the Meta app’s Facebook Login configuration, then connect again and leave every permission on.',
      ],
    ]);
    await expect(
      connector.finish(
        actor,
        r.grant,
        ['FACEBOOK:page1', 'INSTAGRAM:ig1'],
        client,
      ),
    ).rejects.toThrow(/Pick at least one/);
    // The working sign-in stays as it was.
    const page = await prisma.socialAccount.findUniqueOrThrow({
      where: { id: ids.FACEBOOK },
    });
    expect(accounts.open(page).accessToken).toBe('pagetoken');
  });

  it('connects X straight away (one account)', async () => {
    net.set([
      [
        'POST',
        /oauth2\/token$/,
        () => ({
          json: { access_token: 'xat', refresh_token: 'xrt', expires_in: 7200 },
        }),
      ],
      [
        'GET',
        /users\/me/,
        () => ({
          json: {
            data: { id: 'x42', name: 'StockVirtue', username: 'stockvirtue' },
          },
        }),
      ],
    ]);
    const { url } = await connector.start(actor, 'x');
    const state = new URL(url).searchParams.get('state')!;
    const r = await connector.callback(
      actor,
      'x',
      { code: 'c', state },
      client,
    );
    expect(r.kind).toBe('connected');
    if (r.kind !== 'connected') return;
    ids.X = r.accounts[0].id;
    expect(r.accounts[0]).toMatchObject({
      name: 'StockVirtue',
      username: 'stockvirtue',
      renews: true,
    });
    // The verifier went with the code.
    const tokenCall = net.seen
      .filter((s) => s.url.endsWith('oauth2/token'))
      .pop()!;
    expect(
      new URLSearchParams(tokenCall.body).get('code_verifier'),
    ).toBeTruthy();
  });

  it('connects a Telegram channel after checking the bot can post', async () => {
    net.set([
      [
        'POST',
        /getMe$/,
        () => ({ json: { ok: true, result: { id: 7, username: 'sv_bot' } } }),
      ],
      [
        'POST',
        /getChat$/,
        () => ({
          json: {
            ok: true,
            result: {
              id: -100123,
              title: 'SV News',
              username: 'svnews',
              type: 'channel',
            },
          },
        }),
      ],
      [
        'POST',
        /getChatMember$/,
        () => ({
          json: {
            ok: true,
            result: { status: 'administrator', can_post_messages: true },
          },
        }),
      ],
    ]);
    await expect(
      connector.telegram(
        actor,
        { botToken: 'nope', channel: '@svnews' },
        client,
      ),
    ).rejects.toThrow(/isn’t a bot token/);
    const tg = await connector.telegram(
      actor,
      {
        botToken: '123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsawQ',
        channel: 'https://t.me/svnews',
      },
      client,
    );
    expect(tg).toMatchObject({
      network: 'TELEGRAM',
      externalId: '-100123',
      name: 'SV News',
    });
    ids.TELEGRAM = tg.id;
    // Only newsroom stories on Telegram.
    await accounts.update(
      actor,
      tg.id,
      { settings: { stories: 'NEWSROOM' } },
      client,
    );
  });

  it('connects Threads with a long-lived token', async () => {
    const th = await accounts.connect(
      actor,
      {
        network: SocialNetwork.THREADS,
        externalId: 'th1',
        name: 'StockVirtue',
        username: 'stockvirtue',
        pictureUrl: null,
        profileUrl: null,
        credentials: {
          accessToken: 'thtoken',
          issuedAt: new Date(Date.now() - 2 * 86_400_000).toISOString(),
        },
        // Far from running out: not renewed while posting.
        tokenExpiresAt: new Date(Date.now() + 50 * 86_400_000),
      },
      client,
    );
    ids.THREADS = th.id;
    // Every account posts stories first published from 30 minutes ago.
    await prisma.socialAccount.updateMany({ data: { autoPostSince: T0 } });
  });

  // ── Automatic posts ──────────────────────────────────────────────────

  const story = async (
    key: string,
    o: {
      minutesAgo: number;
      firstMinutesAgo?: number;
      byStaff?: boolean;
      picture?: boolean;
      share?: boolean;
      status?: NewsStatus;
    },
  ) => {
    const published = new Date(Date.now() - o.minutesAgo * MIN);
    const a = await prisma.newsArticle.create({
      data: {
        slug: `social-test-${key}`,
        title: `Story ${key}`,
        summary: `Summary of story ${key}, with enough words to read well.`,
        seo: {
          description: `Meta description of ${key}.`,
          ...(o.picture
            ? { ogImageId: '11111111-1111-4111-8111-111111111111' }
            : {}),
        },
        status: o.status ?? NewsStatus.PUBLISHED,
        publishedAt: published,
        firstPublishedAt: new Date(
          Date.now() - (o.firstMinutesAgo ?? o.minutesAgo) * MIN,
        ),
        createdById: o.byStaff ? staffId : null,
        shareOnPublish: o.share ?? true,
      },
    });
    const tag = await prisma.newsTag.upsert({
      where: { slug: 'social-test-markets' },
      create: { slug: 'social-test-markets', name: 'stock markets' },
      update: {},
    });
    await prisma.newsArticleTag.create({
      data: { articleId: a.id, tagId: tag.id },
    });
    ids[key] = a.id;
    return a;
  };

  it('plans one automatic post per new story and account', async () => {
    await story('a', { minutesAgo: 5, byStaff: true, picture: true });
    await story('b', { minutesAgo: 5 }); // the News Desk's, no picture
    await story('off', { minutesAgo: 5, byStaff: true, share: false });
    await story('fresh', { minutesAgo: 0.2, byStaff: true }); // not a minute live yet
    await story('old', { minutesAgo: 5, firstMinutesAgo: 45, byStaff: true }); // before autoPostSince
    await story('draft', {
      minutesAgo: 5,
      byStaff: true,
      status: NewsStatus.DRAFT,
    });

    const planned = await posts.plan();
    // a: 5 accounts; b: 4 (Telegram takes newsroom stories only).
    expect(planned).toBe(9);
    expect(await posts.plan()).toBe(0);
    const rows = await prisma.socialPost.findMany({
      include: { account: true },
    });
    expect(new Set(rows.map((r) => r.articleId))).toEqual(
      new Set([ids.a, ids.b]),
    );
    expect(
      rows.every((r) => r.dedupeKey === `auto:${r.articleId}:${r.accountId}`),
    ).toBe(true);
    // Its minute is up while later tests run; it has shown what it had to.
    await prisma.newsArticle.delete({ where: { id: ids.fresh } });
  });

  it('posts them: captions, links and the picture rule', async () => {
    net.set(HAPPY);
    net.seen.length = 0;
    const r = await posts.sweep();
    expect(r.posted).toBe(8);
    const rows = await prisma.socialPost.findMany({
      include: { account: true },
    });
    const of = (k: string, n: SocialNetwork) =>
      rows.find((p) => p.articleId === ids[k] && p.account.network === n)!;
    expect(of('a', 'X').status).toBe('POSTED');
    expect(of('a', 'X').text).toBe(
      `Meta description of a.\n\n#StockMarkets\n\n${SITE}/news/social-test-a?utm_source=x&utm_medium=social`,
    );
    expect(of('a', 'INSTAGRAM')).toMatchObject({
      status: 'POSTED',
      url: 'https://www.instagram.com/p/1/',
    });
    expect(of('b', 'INSTAGRAM')).toMatchObject({
      status: 'SKIPPED',
      note: 'Instagram posts need a picture, and this story has none.',
    });
    expect(of('a', 'FACEBOOK').url).toBe('https://www.facebook.com/page1_1');
    expect(of('a', 'TELEGRAM').url).toBe('https://t.me/svnews/77');
    expect(of('a', 'THREADS').url).toBe('https://www.threads.net/@sv/post/1');

    // The website was asked for the page before posting.
    expect(net.seen.some((s) => s.url === `${SITE}/news/social-test-a`)).toBe(
      true,
    );
    // Instagram got the square JPEG crop.
    const media = net.seen.find((s) => /ig1\/media$/.test(s.url))!;
    expect(new URLSearchParams(media.body).get('image_url')).toBe(
      `${SITE}/news/social-test-a/image/instagram.jpg`,
    );
    // Facebook got the link as the card, not in the message.
    const feed = net.seen.find((s) => /page1\/feed$/.test(s.url))!;
    const fb = new URLSearchParams(feed.body);
    expect(fb.get('link')).toBe(
      `${SITE}/news/social-test-a?utm_source=facebook&utm_medium=social`,
    );
    expect(fb.get('message')).toBe('Meta description of a.\n\n#StockMarkets');
    // Threads: the tag as its one topic.
    const thread = net.seen.find((s) => /th1\/threads$/.test(s.url))!;
    expect(new URLSearchParams(thread.body).get('topic_tag')).toBe(
      'StockMarkets',
    );

    const fbAccount = await prisma.socialAccount.findUniqueOrThrow({
      where: { id: ids.FACEBOOK },
    });
    expect(fbAccount.lastPostedAt).not.toBeNull();
    const views = await accounts.list();
    expect(views.find((v) => v.id === ids.X)!.postedToday).toBe(2);
  });

  it('tries again later when the website or network is having trouble', async () => {
    await story('c', { minutesAgo: 3, byStaff: true });
    await prisma.socialAccount.updateMany({
      where: { id: { not: ids.X } },
      data: { autoPost: false },
    });
    expect(await posts.plan()).toBe(1);
    net.set([
      ['GET', /\/news\/social-test-c$/, () => ({ body: 'ok' })],
      [
        'POST',
        /2\/tweets$/,
        () => ({ status: 503, json: { title: 'Service Unavailable' } }),
      ],
    ]);
    const before = Date.now();
    await posts.sweep();
    const p = await prisma.socialPost.findFirstOrThrow({
      where: { articleId: ids.c },
    });
    expect(p.status).toBe('QUEUED');
    expect(p.attempts).toBe(1);
    expect(p.dueAt.getTime()).toBeGreaterThanOrEqual(before + MIN - 1000);
    expect(p.note).toMatch(/Service Unavailable.*Trying again in 1 min/);

    // A page that isn't on the website yet waits too.
    net.set([
      ['GET', /\/news\/social-test-c$/, () => ({ status: 404, body: 'nope' })],
    ]);
    await prisma.socialPost.update({
      where: { id: p.id },
      data: { dueAt: new Date() },
    });
    await posts.sweep();
    const q = await prisma.socialPost.findUniqueOrThrow({
      where: { id: p.id },
    });
    expect(q).toMatchObject({ status: 'QUEUED', attempts: 2 });
    expect(q.note).toMatch(/isn’t on the website yet/);

    // Then it goes out.
    net.set(HAPPY);
    await prisma.socialPost.update({
      where: { id: p.id },
      data: { dueAt: new Date() },
    });
    await posts.sweep();
    expect(
      (await prisma.socialPost.findUniqueOrThrow({ where: { id: p.id } }))
        .status,
    ).toBe('POSTED');
  });

  it('stops at the daily limit, and skips stories taken down', async () => {
    await accounts.update(
      actor,
      ids.X,
      { settings: { dailyLimit: 3 } },
      client,
    );
    await story('d', { minutesAgo: 2, byStaff: true });
    await story('e', { minutesAgo: 2, byStaff: true });
    expect(await posts.plan()).toBe(2);
    await prisma.newsArticle.update({
      where: { id: ids.e },
      data: { status: NewsStatus.ARCHIVED },
    });
    net.set(HAPPY);
    await posts.sweep();
    const d = await prisma.socialPost.findFirstOrThrow({
      where: { articleId: ids.d },
    });
    const e = await prisma.socialPost.findFirstOrThrow({
      where: { articleId: ids.e },
    });
    expect(d).toMatchObject({
      status: 'SKIPPED',
      note: 'This account’s limit of 3 automatic posts a day was reached.',
    });
    expect(e).toMatchObject({
      status: 'SKIPPED',
      note: 'The story isn’t on the website any more.',
    });
  });

  /** A sweep's clock two minutes on: stories made just now are past their minute. */
  const later = () => new Date(Date.now() + 2 * MIN);

  it('starts afresh when automatic posting is switched back on', async () => {
    await accounts.update(actor, ids.X, { autoPost: false }, client);
    const fb = await accounts.update(
      actor,
      ids.FACEBOOK,
      { autoPost: true },
      client,
    );
    expect(fb.autoPostSince.getTime()).toBeGreaterThan(Date.now() - 10_000);
    // Stories c and d went live while it was off: they don't go out now.
    expect(await posts.plan()).toBe(0);
  });

  it('marks the account for reconnecting when the network refuses its sign-in', async () => {
    await story('f', { minutesAgo: 0, byStaff: true });
    expect(await posts.plan(later())).toBe(1); // Facebook
    net.set([
      ['GET', /\/news\/social-test-f$/, () => ({ body: 'ok' })],
      [
        'POST',
        /page1\/feed$/,
        () => ({
          status: 400,
          json: {
            error: {
              message: 'Error validating access token: Session has expired',
              code: 190,
            },
          },
        }),
      ],
    ]);
    await posts.sweep(later());
    const p = await prisma.socialPost.findFirstOrThrow({
      where: { articleId: ids.f },
    });
    expect(p.status).toBe('FAILED');
    expect(p.note).toMatch(/Session has expired.*Connect the account again/);
    const acc = await prisma.socialAccount.findUniqueOrThrow({
      where: { id: ids.FACEBOOK },
    });
    expect(acc.status).toBe(SocialAccountStatus.NEEDS_RECONNECT);
    expect(acc.problem).toMatch(/Session has expired/);
    // No more automatic posts for it until it is connected again.
    await story('g', { minutesAgo: 0, byStaff: true });
    expect(await posts.plan(later())).toBe(0);
  });

  it('marks posts cut off by a restart as failed, never sending them again by itself', async () => {
    const p = await prisma.socialPost.findFirstOrThrow({
      where: { articleId: ids.d },
    });
    await prisma.socialPost.update({
      where: { id: p.id },
      data: {
        status: SocialPostStatus.POSTING,
        startedAt: new Date(Date.now() - 20 * MIN),
      },
    });
    expect(await posts.resumeStuck()).toBe(1);
    expect(
      (await prisma.socialPost.findUniqueOrThrow({ where: { id: p.id } }))
        .status,
    ).toBe('FAILED');
  });

  // ── The story editor ─────────────────────────────────────────────────

  it('shows the story card, shares now and retries', async () => {
    const view = await posts.storyView(actor, ids.a);
    expect(view.live).toBe(true);
    expect(view.can.share).toBe(true);
    const x = view.accounts.find((v) => v.account.network === 'X')!;
    expect(x.posts[0]).toMatchObject({ status: 'POSTED', manual: false });

    // Share story d again on X by hand: no daily limit for people.
    const shared = await posts.shareNow(actor, ids.d, [ids.X], client);
    expect(
      shared.accounts.find((v) => v.account.id === ids.X)!.posts[0].status,
    ).toBe('QUEUED');
    await expect(posts.shareNow(actor, ids.d, [ids.X], client)).rejects.toThrow(
      /already on its way/,
    );
    await expect(posts.shareNow(actor, ids.e, [ids.X], client)).rejects.toThrow(
      /Publish the story first/,
    );
    await expect(
      posts.shareNow(actor, ids.d, [ids.FACEBOOK], client),
    ).rejects.toThrow(/aren’t connected/);
    net.set(HAPPY);
    await posts.sweep();
    const manual = await prisma.socialPost.findFirstOrThrow({
      where: { articleId: ids.d, manual: true },
    });
    expect(manual.status).toBe('POSTED');
    expect(manual.requestedById).toBe(staffId);

    // Retry the failed Facebook post once the account is connected again.
    const failed = await prisma.socialPost.findFirstOrThrow({
      where: { articleId: ids.f },
    });
    await expect(posts.retry(actor, failed.id, client)).rejects.toThrow(
      /Connect the account again/,
    );
    const back = await accounts.connect(
      actor,
      {
        network: SocialNetwork.FACEBOOK,
        externalId: 'page1',
        name: 'StockVirtue',
        username: null,
        pictureUrl: null,
        profileUrl: null,
        credentials: { accessToken: 'pagetoken2' },
        tokenExpiresAt: null,
      },
      client,
    );
    expect(back).toMatchObject({
      id: ids.FACEBOOK,
      status: 'ACTIVE',
      problem: null,
      autoPost: true,
    });
    expect(
      await prisma.auditLog.count({
        where: { action: 'social.account.reconnect', entityId: ids.FACEBOOK },
      }),
    ).toBe(1);
    await posts.retry(actor, failed.id, client);
    const retried = await prisma.socialPost.findUniqueOrThrow({
      where: { id: failed.id },
    });
    expect(retried).toMatchObject({
      status: 'QUEUED',
      manual: true,
      attempts: 0,
      note: null,
    });
    await posts.sweep();
    expect(
      (await prisma.socialPost.findUniqueOrThrow({ where: { id: failed.id } }))
        .status,
    ).toBe('POSTED');
  });

  it('switching sharing off for a story drops its waiting automatic posts', async () => {
    const h = await story('h', { minutesAgo: 0, byStaff: true });
    expect(await posts.plan(later())).toBe(1); // Facebook
    const v = await posts.setShareOnPublish(actor, ids.h, false, client);
    expect(v.shareOnPublish).toBe(false);
    expect(v.accounts.every((x) => !x.autoPosts)).toBe(true);
    const rows = await prisma.socialPost.findMany({
      where: { articleId: ids.h },
    });
    expect(rows.map((r) => r.status)).toEqual(['SKIPPED']);
    const a = await prisma.newsArticle.findUniqueOrThrow({
      where: { id: ids.h },
    });
    expect(a.shareOnPublish).toBe(false);
    // Not an edit readers would see.
    expect(a.updatedAt.getTime()).toBe(h.updatedAt.getTime());
    expect(
      await prisma.auditLog.count({
        where: { action: 'news.article.share_on_publish', entityId: ids.h },
      }),
    ).toBe(1);
  });

  // ── Sign-ins ─────────────────────────────────────────────────────────

  it('renews an X token about to run out before posting', async () => {
    await prisma.socialAccount.update({
      where: { id: ids.X },
      data: { tokenExpiresAt: new Date(Date.now() + MIN) },
    });
    net.set([
      ...HAPPY,
      [
        'POST',
        /oauth2\/token$/,
        () => ({
          json: {
            access_token: 'xat2',
            refresh_token: 'xrt2',
            expires_in: 7200,
          },
        }),
      ],
    ]);
    const row = await prisma.socialAccount.findUniqueOrThrow({
      where: { id: ids.X },
    });
    const { credentials } = await accounts.usable(row);
    expect(credentials).toMatchObject({
      accessToken: 'xat2',
      refreshToken: 'xrt2',
    });
    const refresh = net.seen
      .filter((s) => s.url.endsWith('oauth2/token'))
      .pop()!;
    expect(new URLSearchParams(refresh.body).get('refresh_token')).toBe('xrt');
    const saved = await prisma.socialAccount.findUniqueOrThrow({
      where: { id: ids.X },
    });
    expect(saved.tokenExpiresAt!.getTime()).toBeGreaterThan(
      Date.now() + 100 * MIN,
    );
    expect(accounts.open(saved).refreshToken).toBe('xrt2');
    expect(redis.store.has(`social:refresh:${ids.X}`)).toBe(false);
  });

  it('keeps Threads alive and marks a refused renewal for reconnecting', async () => {
    // Five days left on a two-day-old token: renewed by the twice-a-day pass.
    await prisma.socialAccount.update({
      where: { id: ids.THREADS },
      data: { tokenExpiresAt: new Date(Date.now() + 5 * 86_400_000) },
    });
    net.set([
      [
        'GET',
        /refresh_access_token\?.*th_refresh_token/,
        () => ({ json: { access_token: 'thtoken2', expires_in: 5184000 } }),
      ],
    ]);
    const r = await accounts.keepAlive();
    expect(r.renewed).toBeGreaterThanOrEqual(1);
    const th = await prisma.socialAccount.findUniqueOrThrow({
      where: { id: ids.THREADS },
    });
    expect(accounts.open(th).accessToken).toBe('thtoken2');
    expect(th.tokenExpiresAt!.getTime()).toBeGreaterThan(
      Date.now() + 50 * 86_400_000,
    );

    // An X refresh token that no longer works.
    await prisma.socialAccount.update({
      where: { id: ids.X },
      data: { tokenExpiresAt: new Date(Date.now() + MIN) },
    });
    net.set([
      [
        'POST',
        /oauth2\/token$/,
        () => ({
          status: 400,
          json: {
            error: 'invalid_grant',
            error_description: 'Value passed for the token was invalid.',
          },
        }),
      ],
    ]);
    await accounts.keepAlive();
    const x = await prisma.socialAccount.findUniqueOrThrow({
      where: { id: ids.X },
    });
    expect(x.status).toBe('NEEDS_RECONNECT');
    expect(x.problem).toMatch(/token was invalid/);
  });

  it('disconnects: tokens gone, waiting posts dropped, history kept', async () => {
    await story('i', { minutesAgo: 0, byStaff: true });
    expect(await posts.plan(later())).toBe(1); // Facebook only now
    await accounts.disconnect(actor, ids.FACEBOOK, client);
    const fb = await prisma.socialAccount.findUniqueOrThrow({
      where: { id: ids.FACEBOOK },
    });
    expect(fb).toMatchObject({
      status: 'DISCONNECTED',
      credentials: '',
      autoPost: false,
    });
    const waiting = await prisma.socialPost.findFirstOrThrow({
      where: { articleId: ids.i, accountId: ids.FACEBOOK },
    });
    expect(waiting).toMatchObject({
      status: 'SKIPPED',
      note: 'The account was disconnected.',
    });
    expect(
      await prisma.socialPost.count({
        where: { accountId: ids.FACEBOOK, status: 'POSTED' },
      }),
    ).toBeGreaterThan(0);
    expect((await accounts.list()).some((a) => a.id === ids.FACEBOOK)).toBe(
      false,
    );
  });

  it('says why LinkedIn refused a sign-in, in plain text, and what to do', async () => {
    const { url } = await connector.start(actor, 'linkedin');
    await expect(
      connector.callback(
        actor,
        'linkedin',
        {
          state: new URL(url).searchParams.get('state')!,
          error: 'unauthorized_scope_error',
          errorDescription:
            'Scope &quot;w_organization_social&quot; is not authorized for your application',
        },
        client,
      ),
    ).rejects.toThrow(
      'LinkedIn didn’t sign you in: Scope "w_organization_social" is not authorized for your application. Company pages need an app that LinkedIn has approved for its Community Management API. Until then, switch off Company pages under Developer apps › LinkedIn to post as your own profile.',
    );
    // Other networks' refusals: named, unescaped, no LinkedIn advice.
    const x = await connector.start(actor, 'x');
    await expect(
      connector.callback(
        actor,
        'x',
        {
          state: new URL(x.url).searchParams.get('state')!,
          error: 'invalid_request',
          errorDescription: 'Value &lt;redirect_uri&gt; &amp; more',
        },
        client,
      ),
    ).rejects.toThrow('X didn’t sign you in: Value <redirect_uri> & more.');
  });

  it('connects LinkedIn (a member and a company page) and posts with the picture', async () => {
    net.set([
      ...HAPPY,
      [
        'POST',
        /linkedin\.com\/oauth\/v2\/accessToken$/,
        () => ({
          json: {
            access_token: 'liat',
            expires_in: 5184000,
            refresh_token: 'lirt',
            refresh_token_expires_in: 31536000,
          },
        }),
      ],
      [
        'GET',
        /api\.linkedin\.com\/v2\/userinfo$/,
        () => ({ json: { sub: 'abc', name: 'Editor Name' } }),
      ],
      [
        'GET',
        /rest\/organizationAcls\?/,
        () => ({
          json: {
            elements: [
              {
                organization: 'urn:li:organization:42',
                role: 'ADMINISTRATOR',
                state: 'APPROVED',
              },
              {
                organization: 'urn:li:organization:43',
                role: 'ANALYST',
                state: 'APPROVED',
              },
            ],
          },
        }),
      ],
      [
        'GET',
        /rest\/organizations\/42$/,
        () => ({
          json: { localizedName: 'StockVirtue', vanityName: 'stockvirtue' },
        }),
      ],
      [
        'POST',
        /rest\/images\?action=initializeUpload$/,
        () => ({
          json: {
            value: {
              uploadUrl: 'https://www.linkedin.com/dms-uploads/up1',
              image: 'urn:li:image:1',
            },
          },
        }),
      ],
      ['PUT', /dms-uploads\/up1$/, () => ({ status: 201, body: '' })],
      [
        'POST',
        /api\.linkedin\.com\/rest\/posts$/,
        () => ({
          status: 201,
          body: '',
          headers: { 'x-restli-id': 'urn:li:share:1' },
        }),
      ],
    ]);
    const { url } = await connector.start(actor, 'linkedin');
    const u = new URL(url);
    expect(u.searchParams.get('scope')).toContain('w_organization_social');
    const r = await connector.callback(
      actor,
      'linkedin',
      { code: 'c', state: u.searchParams.get('state')! },
      client,
    );
    expect(r.kind).toBe('choose');
    if (r.kind !== 'choose') return;
    // The analyst role can't post for company 43, so it isn't offered.
    expect(r.choices.map((c) => c.key)).toEqual([
      'LINKEDIN:urn:li:person:abc',
      'LINKEDIN:urn:li:organization:42',
    ]);
    const done = await connector.finish(
      actor,
      r.grant,
      r.choices.map((c) => c.key),
      client,
    );
    expect(done.accounts.map((a) => [a.name, a.renews])).toEqual([
      ['Editor Name', true],
      ['StockVirtue', true],
    ]);

    await story('j', { minutesAgo: 0, byStaff: true, picture: true });
    expect(await posts.plan(later())).toBe(2);
    net.seen.length = 0;
    await posts.sweep(later());
    const rows = await prisma.socialPost.findMany({
      where: { articleId: ids.j },
    });
    expect(rows.map((p) => p.status)).toEqual(['POSTED', 'POSTED']);
    expect(rows[0].url).toBe(
      'https://www.linkedin.com/feed/update/urn%3Ali%3Ashare%3A1/',
    );
    const sent = net.seen
      .filter((s) => /rest\/posts$/.test(s.url))
      .map((s) => JSON.parse(s.body));
    expect(sent.map((b) => b.author).sort()).toEqual([
      'urn:li:organization:42',
      'urn:li:person:abc',
    ]);
    expect(sent[0].content.article).toEqual({
      source: `${SITE}/news/social-test-j?utm_source=linkedin&utm_medium=social`,
      title: 'Story j',
      description: 'Meta description of j.',
      thumbnail: 'urn:li:image:1',
    });
    expect(sent[0].commentary).toBe(
      'Meta description of j.\n\n{hashtag|\\#|StockMarkets}',
    );
    // The picture was uploaded for each author.
    const uploads = net.seen.filter((s) => /initializeUpload$/.test(s.url));
    expect(
      uploads
        .map((s) => JSON.parse(s.body).initializeUploadRequest.owner)
        .sort(),
    ).toEqual(['urn:li:organization:42', 'urn:li:person:abc']);
  });

  it('lists the post log newest first, a page at a time', async () => {
    const first = await posts.log({ limit: 5 });
    expect(first.items).toHaveLength(5);
    expect(first.next).toBe(first.items[4].id);
    const second = await posts.log({ limit: 5, before: first.next! });
    expect(second.items[0].id).not.toBe(first.items[4].id);
    const failed = await posts.log({ status: 'FAILED' });
    expect(failed.items.every((p) => p.status === 'FAILED')).toBe(true);
    const ig = await posts.log({ network: 'INSTAGRAM' });
    expect(ig.items.every((p) => p.account.network === 'INSTAGRAM')).toBe(true);
    expect(ig.items[0].account.networkLabel).toBe('Instagram');
  });
});
