/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/require-await */
// ^ supertest response bodies are untyped JSON; FakeMail mirrors async APIs.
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
import { AppUsersModule } from '../src/app-users/app-users.module';
import { AuditModule } from '../src/audit/audit.module';
import { grantStaffRole } from '../src/cli/grant-staff-role';
import { AllExceptionsFilter } from '../src/common/all-exceptions.filter';
import { hashPassword } from '../src/common/password';
import configuration from '../src/config/configuration';
import { FeatureFlagsService } from '../src/feature-flags/feature-flags.service';
import { FirebaseAdminService } from '../src/firebase/firebase-admin.service';
import { MailService } from '../src/mail/mail.service';
import { PrismaModule } from '../src/prisma/prisma.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { RbacModule } from '../src/rbac/rbac.module';
import { RedisModule } from '../src/redis/redis.module';
import { RedisService } from '../src/redis/redis.service';
import { SiteModule } from '../src/site/site.module';
import { StaffModule } from '../src/staff/staff.module';
import { StorageModule } from '../src/storage/storage.module';

// firebase-admin pulls in an ESM-only dependency Jest can't load; nothing here
// signs in through Firebase, so a bare class stands in for the service.
jest.mock('../src/firebase/firebase-admin.service', () => ({
  FirebaseAdminService: class FirebaseAdminService {},
}));

/**
 * Phase 3 portal APIs (dashboard, custom roles, app-user moderation, session
 * oversight, website settings) against a REAL Postgres and Redis. Wipes users
 * and newsroom tables, so it only runs against a local throwaway database:
 *
 *   E2E_ALLOW_DB_RESET=1 DATABASE_URL=postgresql://sv:svtest@localhost:55432/sv \
 *   REDIS_PORT=56379 npx jest --config ./test/jest-e2e.json newsroom-portal
 */
const allowed =
  process.env.E2E_ALLOW_DB_RESET === '1' &&
  /@(localhost|127\.0\.0\.1):\d+\//.test(process.env.DATABASE_URL ?? '');
const describeDb = allowed ? describe : describe.skip;

const PW = 'correct-horse-battery';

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

/** AuthService's other collaborators; nothing here touches them. */
@Global()
@Module({
  providers: [
    { provide: MailService, useValue: mail },
    { provide: FirebaseAdminService, useValue: {} },
    { provide: FeatureFlagsService, useValue: {} },
  ],
  exports: [MailService, FirebaseAdminService, FeatureFlagsService],
})
class FakesModule {}

describeDb('newsroom portal APIs (real Postgres + Redis)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let redis: RedisService;
  let http: () => ReturnType<typeof request>;

  async function makeUser(email: string, extra: { phone?: string } = {}) {
    return prisma.user.create({
      data: {
        emailAlias: email,
        passwordHash: await hashPassword(PW),
        emailVerified: true,
        displayName: email.split('@')[0],
        phone: extra.phone,
      },
    });
  }

  async function makeStaff(email: string, role: string) {
    await makeUser(email);
    await grantStaffRole(prisma, { email, roleKey: role });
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

  const as = (token: string) => ({
    get: (url: string) => http().get(url).set('x-staff-session', token),
    post: (url: string) => http().post(url).set('x-staff-session', token),
    put: (url: string) => http().put(url).set('x-staff-session', token),
    patch: (url: string) => http().patch(url).set('x-staff-session', token),
    del: (url: string) => http().delete(url).set('x-staff-session', token),
  });

  const staffId = async (email: string) =>
    (
      await prisma.staffProfile.findFirstOrThrow({
        where: { user: { emailAlias: email } },
      })
    ).id;

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    process.env.REDIS_HOST ??= 'localhost';
    process.env.JWT_ACCESS_SECRET ??= 'e2e-access-secret-0123456789-abcdefghij';
    process.env.SITE_ADMIN_KEY = 'e2e-site-key';
    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          load: [configuration],
          ignoreEnvFile: true,
        }),
        PrismaModule,
        RedisModule,
        FakesModule,
        RbacModule,
        AuditModule,
        StaffModule,
        AppUsersModule,
        // Site settings resolve branding images to their /media links.
        StorageModule,
        SiteModule,
      ],
    }).compile();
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
    await prisma.$executeRawUnsafe(
      'TRUNCATE "audit_logs", "staff_invitations", "user_roles", "staff_profiles", "users", "site_settings", "media_assets" CASCADE',
    );
    await prisma.role.deleteMany({ where: { isSystem: false } });
    await app.init(); // runs the RBAC catalogue sync
    http = () => request(app.getHttpServer());

    await makeStaff('chief@sv.test', 'SUPER_ADMIN');
    await makeStaff('admin@sv.test', 'ADMIN');
    await makeStaff('writer@sv.test', 'CONTENT_WRITER');
    await makeStaff('mod@sv.test', 'MODERATOR');
    await makeStaff('viewer@sv.test', 'VIEWER');
    await makeStaff('seo@sv.test', 'SEO_MANAGER');
  });

  beforeEach(async () => {
    await redis.client.flushdb(); // throwaway Redis: clear rate-limit counters
  });

  afterAll(async () => {
    await app?.close();
  });

  it('tags session failures with a code the portal can act on', async () => {
    const none = await http().get('/api/v1/staff/auth/me').expect(401);
    expect(none.body.message.code).toBe('staff_session_required');

    const writer = await signIn('writer@sv.test');
    // Missing permission: a plain 403 that must NOT sign the person out.
    const denied = await as(writer).get('/api/v1/staff/members').expect(403);
    expect(denied.body.message.code).toBeUndefined();

    await prisma.staffSession.updateMany({
      where: { staff: { user: { emailAlias: 'writer@sv.test' } } },
      data: { lastSeenAt: new Date(Date.now() - 2 * 3_600_000) },
    });
    const idle = await as(writer).get('/api/v1/staff/auth/me').expect(401);
    expect(idle.body.message.code).toBe('staff_session_idle');
  });

  it('lets anyone edit their own portal name and title, with an audit row', async () => {
    const writer = await signIn('writer@sv.test');
    const me = await as(writer)
      .patch('/api/v1/staff/auth/me')
      .send({ displayName: '  Riya Sharma ', title: 'Markets reporter' })
      .expect(200);
    expect(me.body).toMatchObject({
      displayName: 'Riya Sharma',
      title: 'Markets reporter',
    });
    await as(writer)
      .patch('/api/v1/staff/auth/me')
      .send({ displayName: ' x ' })
      .expect(400);
    const row = await prisma.auditLog.findFirstOrThrow({
      where: { action: 'staff.profile.update' },
    });
    expect(row.after).toMatchObject({ displayName: 'Riya Sharma' });
  });

  it('shows each role only the dashboard sections it may see', async () => {
    const chief = await signIn('chief@sv.test');
    const full = await as(chief).get('/api/v1/staff/dashboard').expect(200);
    expect(full.body.people.active).toBeGreaterThanOrEqual(5);
    expect(full.body.users.total).toBeGreaterThanOrEqual(5);
    expect(Array.isArray(full.body.activity)).toBe(true);
    expect(full.body.security.activeSessions).toBeGreaterThanOrEqual(1);
    expect(full.body.mySessions).toBeGreaterThanOrEqual(1);

    const writer = await signIn('writer@sv.test');
    const mine = await as(writer).get('/api/v1/staff/dashboard').expect(200);
    expect(mine.body).toMatchObject({
      people: null,
      users: null,
      activity: null,
      security: null,
    });

    const mod = await signIn('mod@sv.test');
    const modView = await as(mod).get('/api/v1/staff/dashboard').expect(200);
    expect(modView.body.users).not.toBeNull();
    expect(modView.body.people).toBeNull();
    expect(modView.body.security).toBeNull();
  });

  it('manages custom roles without letting anyone hand out what they lack', async () => {
    const chief = await signIn('chief@sv.test');
    const created = await as(chief)
      .post('/api/v1/staff/roles')
      .send({
        name: 'Sports Desk',
        description: 'Writes sports stories',
        permissions: ['news.create', 'news.read', 'news.read'],
      })
      .expect(201);
    expect(created.body).toMatchObject({
      key: 'CUSTOM_SPORTS_DESK',
      isSystem: false,
      memberCount: 0,
      permissions: ['news.create', 'news.read'],
    });
    await as(chief)
      .post('/api/v1/staff/roles')
      .send({ name: 'sports desk', permissions: ['news.read'] })
      .expect(409);
    await as(chief)
      .post('/api/v1/staff/roles')
      .send({ name: 'Bad', permissions: ['news.fly'] })
      .expect(400);
    await as(chief)
      .put('/api/v1/staff/roles/EDITOR')
      .send({ name: 'Editor', permissions: ['news.read'] })
      .expect(400);

    // ADMIN lacks roles.manage altogether.
    const admin = await signIn('admin@sv.test');
    await as(admin)
      .post('/api/v1/staff/roles')
      .send({ name: 'Sneaky', permissions: ['news.read'] })
      .expect(403);

    // A role manager who isn't a Super Admin can only bundle what they hold.
    await as(chief)
      .post('/api/v1/staff/roles')
      .send({
        name: 'Role Manager',
        permissions: ['roles.manage', 'news.read'],
      })
      .expect(201);
    await as(chief)
      .put(`/api/v1/staff/members/${await staffId('writer@sv.test')}/roles`)
      .send({ roleKeys: ['CONTENT_WRITER', 'CUSTOM_ROLE_MANAGER'] })
      .expect(200);
    const writer = await signIn('writer@sv.test');
    const beyond = await as(writer)
      .post('/api/v1/staff/roles')
      .send({ name: 'Keys', permissions: ['security.manage'] })
      .expect(403);
    expect(beyond.body.message.message).toMatch(/security\.manage/);
    await as(writer)
      .post('/api/v1/staff/roles')
      .send({ name: 'Readers Club', permissions: ['news.read'] })
      .expect(201);

    // Editing a role changes its holders' access on their next request.
    await as(chief)
      .put(`/api/v1/staff/members/${await staffId('viewer@sv.test')}/roles`)
      .send({ roleKeys: ['VIEWER', 'CUSTOM_SPORTS_DESK'] })
      .expect(200);
    const viewer = await signIn('viewer@sv.test');
    await as(chief)
      .put('/api/v1/staff/roles/CUSTOM_SPORTS_DESK')
      .send({
        name: 'Sports Desk',
        permissions: ['news.create', 'media.upload'],
      })
      .expect(200);
    const me = await as(viewer).get('/api/v1/staff/auth/me').expect(200);
    expect(me.body.permissions).toContain('media.upload');

    // A role still held can't be deleted.
    const inUse = await as(chief)
      .del('/api/v1/staff/roles/CUSTOM_SPORTS_DESK')
      .expect(409);
    expect(inUse.body.message.message).toMatch(/1 person still has/);
    await as(chief)
      .put(`/api/v1/staff/members/${await staffId('viewer@sv.test')}/roles`)
      .send({ roleKeys: ['VIEWER'] })
      .expect(200);
    await as(chief).del('/api/v1/staff/roles/CUSTOM_SPORTS_DESK').expect(200);
    expect(
      await prisma.auditLog.count({ where: { action: 'staff.role.delete' } }),
    ).toBe(1);
  });

  it('lets moderators find, rename and block app users, with hard cut-off', async () => {
    const reader = await makeUser('trader.joe@app.test', {
      phone: '+919876543210',
    });
    await redis.client.set(`refresh:${reader.id}:abc`, '1');
    const mod = await signIn('mod@sv.test');

    const found = await as(mod)
      .get('/api/v1/staff/users?q=TRADER.JOE')
      .expect(200);
    expect(found.body.items).toHaveLength(1);
    expect(found.body.items[0]).toMatchObject({
      email: 'trader.joe@app.test',
      phone: '••••••••3210',
      isStaff: false,
      signIn: ['password'],
    });
    expect(found.body.items[0].passwordHash).toBeUndefined();
    const byPhone = await as(mod)
      .get('/api/v1/staff/users?q=98765')
      .expect(200);
    expect(byPhone.body.items.map((u: { id: string }) => u.id)).toEqual([
      reader.id,
    ]);

    const renamed = await as(mod)
      .patch(`/api/v1/staff/users/${reader.id}`)
      .send({ displayName: 'Trader 42' })
      .expect(200);
    expect(renamed.body.displayName).toBe('Trader 42');

    const blocked = await as(mod)
      .post(`/api/v1/staff/users/${reader.id}/block`)
      .send({ reason: 'Abusive name' })
      .expect(200);
    expect(blocked.body.status).toBe('BLOCKED');
    expect(await redis.client.exists(`refresh:${reader.id}:abc`)).toBe(0);
    expect(
      blocked.body.moderation.map((m: { action: string }) => m.action),
    ).toEqual(['user.block', 'user.rename']);
    await as(mod).post(`/api/v1/staff/users/${reader.id}/unblock`).expect(200);
    await as(mod).post(`/api/v1/staff/users/${reader.id}/unblock`).expect(400);

    // Staff accounts are off-limits to non-Super-Admins; self-blocking never.
    const writerUser = await prisma.user.findUniqueOrThrow({
      where: { emailAlias: 'writer@sv.test' },
    });
    await as(mod)
      .post(`/api/v1/staff/users/${writerUser.id}/block`)
      .send({})
      .expect(403);
    const modUser = await prisma.user.findUniqueOrThrow({
      where: { emailAlias: 'mod@sv.test' },
    });
    await as(mod)
      .post(`/api/v1/staff/users/${modUser.id}/block`)
      .send({})
      .expect(400);

    // A Super Admin blocking a staff account also ends their portal session.
    const writer = await signIn('writer@sv.test');
    const chief = await signIn('chief@sv.test');
    await as(chief)
      .post(`/api/v1/staff/users/${writerUser.id}/block`)
      .send({})
      .expect(200);
    const gone = await as(writer).get('/api/v1/staff/auth/me').expect(401);
    expect(gone.body.message.code).toBe('staff_blocked');
    await as(chief)
      .post(`/api/v1/staff/users/${writerUser.id}/unblock`)
      .expect(200);

    // No users.read, no access.
    await as(await signIn('writer@sv.test'))
      .get('/api/v1/staff/users')
      .expect(403);
  });

  it('lets security managers see and end any staff session', async () => {
    // Start from nobody signed in, so session counts are exact.
    await prisma.staffSession.updateMany({
      where: { revokedAt: null },
      data: { revokedAt: new Date(), revokedReason: 'test_reset' },
    });
    const writer = await signIn('writer@sv.test');
    const chief = await signIn('chief@sv.test');
    const list = await as(chief)
      .get('/api/v1/staff/security/sessions')
      .expect(200);
    const writerSession = list.body.find(
      (s: { email: string }) => s.email === 'writer@sv.test',
    );
    expect(writerSession).toBeDefined();
    expect(list.body.some((s: { current: boolean }) => s.current)).toBe(true);

    await as(chief)
      .del(`/api/v1/staff/security/sessions/${writerSession.id}`)
      .expect(200);
    const ended = await as(writer).get('/api/v1/staff/auth/me').expect(401);
    expect(ended.body.message.code).toBe('staff_session_revoked');
    await as(chief)
      .del(`/api/v1/staff/security/sessions/${writerSession.id}`)
      .expect(404);

    await signIn('writer@sv.test');
    await signIn('writer@sv.test');
    const out = await as(chief)
      .post(`/api/v1/staff/members/${await staffId('writer@sv.test')}/sign-out`)
      .expect(200);
    expect(out.body.signedOut).toBe(2);
    await as(chief)
      .post(`/api/v1/staff/members/${await staffId('chief@sv.test')}/sign-out`)
      .expect(400);

    // ADMIN lacks security.manage.
    const admin = await signIn('admin@sv.test');
    await as(admin).get('/api/v1/staff/security/sessions').expect(403);

    // Signing yourself out elsewhere keeps the current session.
    const other = await signIn('admin@sv.test');
    const mine = await as(admin)
      .post('/api/v1/staff/auth/sessions/revoke-others')
      .expect(200);
    expect(mine.body.signedOut).toBeGreaterThanOrEqual(1);
    await as(admin).get('/api/v1/staff/auth/me').expect(200);
    await as(other).get('/api/v1/staff/auth/me').expect(401);
  });

  it('guards website settings and keeps code injection Super-Admin-only', async () => {
    const admin = await signIn('admin@sv.test');
    const viewer = await signIn('viewer@sv.test');
    const chief = await signIn('chief@sv.test');

    await http().put('/api/site/settings').send({ siteTitle: 'x' }).expect(404);
    const read = await as(viewer)
      .get('/api/v1/staff/site/settings')
      .expect(200);
    expect(read.body.settings.headCode).toBe('');
    await as(viewer)
      .put('/api/v1/staff/site/settings')
      .send({ siteTitle: 'Nope' })
      .expect(403);

    const saved = await as(admin)
      .put('/api/v1/staff/site/settings')
      .send({ siteTitle: ' StockVirtue News ', social: { twitter: ' @sv ' } })
      .expect(200);
    expect(saved.body.changed).toEqual(['siteTitle', 'social']);
    expect(saved.body.settings.social).toEqual({ twitter: '@sv' });

    const injected = await as(admin)
      .put('/api/v1/staff/site/settings')
      .send({
        siteTitle: 'Changed again',
        social: { twitter: '@sv' },
        headCode: '<script>x()</script>',
      })
      .expect(403);
    expect(injected.body.message.message).toMatch(/settings\.code_injection/);
    const pub = await http().get('/api/site/settings').expect(200);
    expect(pub.body).toMatchObject({
      siteTitle: 'StockVirtue News',
      headCode: '',
    });

    await as(chief)
      .put('/api/v1/staff/site/settings')
      .send({
        siteTitle: 'StockVirtue News',
        social: { twitter: '@sv' },
        headCode: '<meta name="google-site-verification" content="abc">',
      })
      .expect(200);
    const row = await prisma.auditLog.findFirstOrThrow({
      where: { action: 'site.settings.code_injection' },
    });
    expect(row.before).toEqual({ headCode: '' });
    expect(row.after).toEqual({
      headCode: '<meta name="google-site-verification" content="abc">',
    });

    // Saving the same values again changes nothing and writes no audit row.
    const before = await prisma.auditLog.count();
    const same = await as(admin)
      .put('/api/v1/staff/site/settings')
      .send({
        siteTitle: 'StockVirtue News',
        social: { twitter: '@sv' },
        headCode: '<meta name="google-site-verification" content="abc">',
      })
      .expect(200);
    expect(same.body.changed).toEqual([]);
    expect(await prisma.auditLog.count()).toBe(before);
  });

  it('edits branding, search, analytics and ads, each with its own permission', async () => {
    const admin = await signIn('admin@sv.test');
    const viewer = await signIn('viewer@sv.test');
    const seo = await signIn('seo@sv.test');
    const writer = await signIn('writer@sv.test');
    const search = {
      titleTemplate: '%s | StockVirtue',
      keywords: ' nifty ,sensex,, stock news ',
      twitterHandle: 'stockvirtue',
      googleVerification: 'abc123-XYZ_9',
      bingVerification: '',
      yandexVerification: '',
      noindex: false,
      blockAiCrawlers: true,
      robotsExtra: '  User-agent: BadBot \n\n Disallow: / ',
      sitemapCategories: true,
      sitemapTags: false,
      sitemapAuthors: true,
      googleNewsSitemap: true,
      llmsEnabled: true,
      llmsSummary: 'Indian market news.',
      llmsArticles: 20,
    };

    // Who may read and change which area.
    await as(writer).get('/api/v1/staff/site/config').expect(403);
    const seoView = await as(seo).get('/api/v1/staff/site/config').expect(200);
    expect(seoView.body.config.search.llmsEnabled).toBe(true);
    await as(seo)
      .put('/api/v1/staff/site/config/analytics')
      .send({
        ga4Id: 'G-ABC1234',
        gtmId: '',
        metaPixelId: '',
        clarityId: '',
      })
      .expect(403);
    await as(viewer)
      .put('/api/v1/staff/site/config/search')
      .send(search)
      .expect(403);
    const saved = await as(seo)
      .put('/api/v1/staff/site/config/search')
      .send(search)
      .expect(200);
    expect(saved.body.config.search).toMatchObject({
      keywords: 'nifty, sensex, stock news',
      twitterHandle: '@stockvirtue',
      robotsExtra: 'User-agent: BadBot\nDisallow: /',
    });

    // Formats are checked: nothing script-like gets through an id field.
    const bad: [string, Record<string, unknown>, RegExp][] = [
      [
        'search',
        { ...search, robotsExtra: '<script>alert(1)</script>' },
        /robots\.txt only takes/,
      ],
      ['search', { ...search, titleTemplate: 'No placeholder' }, /%s/],
      [
        'analytics',
        {
          ga4Id: "G-1');alert(1)//",
          gtmId: '',
          metaPixelId: '',
          clarityId: '',
        },
        /G-XXXXXXXXXX/,
      ],
      [
        'ads',
        { adsenseClient: 'pub-123', autoAds: true, adsTxt: '' },
        /ca-pub-/,
      ],
      [
        'ads',
        { adsenseClient: '', autoAds: false, adsTxt: 'not a record' },
        /isn't a valid record/,
      ],
      ['branding', { themeColor: 'green' }, /colour/],
    ];
    for (const [group, body, error] of bad) {
      const res = await as(admin)
        .put(`/api/v1/staff/site/config/${group}`)
        .send(body)
        .expect(400);
      expect(JSON.stringify(res.body)).toMatch(error);
    }

    await as(admin)
      .put('/api/v1/staff/site/config/analytics')
      .send({
        ga4Id: 'G-ABC1234XYZ',
        gtmId: 'GTM-AB12CD',
        metaPixelId: '',
        clarityId: 'abcd1234ef',
      })
      .expect(200);
    await as(admin)
      .put('/api/v1/staff/site/config/ads')
      .send({
        adsenseClient: 'ca-pub-1234567890123456',
        autoAds: true,
        adsTxt: ' example.com, 999, RESELLER \n\n# partner',
      })
      .expect(200);

    // Branding takes ready media library images only, and keeps them safe.
    const logo = await prisma.mediaAsset.create({
      data: {
        storageKey: 'media/2026/11/0b6f2c1e-4d5a-4f3b-9c8d-7e6f5a4b3c2d.png',
        mimeType: 'image/png',
        bytes: 1000,
        width: 300,
        height: 64,
        status: 'READY',
      },
    });
    await as(admin)
      .put('/api/v1/staff/site/config/branding')
      .send({
        logoMediaId: '6f1d2c3b-0000-4000-8000-000000000000',
        themeColor: '',
      })
      .expect(400);
    const branded = await as(admin)
      .put('/api/v1/staff/site/config/branding')
      .send({
        logoMediaId: logo.id,
        faviconMediaId: null,
        themeColor: '#0F5132',
      })
      .expect(200);
    expect(branded.body.config.branding).toEqual({
      logoMediaId: logo.id,
      faviconMediaId: null,
      shareImageMediaId: null,
      themeColor: '#0f5132',
    });
    expect(branded.body.images[logo.id].url).toMatch(
      /\/media\/2026\/11\/0b6f2c1e-4d5a-4f3b-9c8d-7e6f5a4b3c2d\.png$/,
    );

    // The website reads it all, images as links.
    const pub = await http().get('/api/site/settings').expect(200);
    expect(pub.body.config.branding.logo).toMatchObject({
      id: logo.id,
      width: 300,
    });
    expect(pub.body.config.analytics).toMatchObject({
      ga4Id: 'G-ABC1234XYZ',
      gtmId: 'GTM-AB12CD',
    });
    expect(pub.body.config.ads).toMatchObject({
      adsenseClient: 'ca-pub-1234567890123456',
      autoAds: true,
      adsTxt: 'example.com, 999, RESELLER\n# partner',
    });
    expect(pub.body.config.search.sitemapTags).toBe(false);

    const audit = await prisma.auditLog.findMany({
      where: { action: { startsWith: 'site.config.' } },
    });
    expect(audit.map((a) => a.action).sort()).toEqual([
      'site.config.ads',
      'site.config.analytics',
      'site.config.branding',
      'site.config.search',
    ]);
  });
});
