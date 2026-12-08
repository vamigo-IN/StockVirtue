/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument, @typescript-eslint/require-await, @typescript-eslint/no-unsafe-return */
// ^ supertest bodies are untyped.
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
import { AuthModule } from '../src/auth/auth.module';
import { grantStaffRole } from '../src/cli/grant-staff-role';
import { AllExceptionsFilter } from '../src/common/all-exceptions.filter';
import { hashPassword } from '../src/common/password';
import configuration from '../src/config/configuration';
import { FeatureFlagsModule } from '../src/feature-flags/feature-flags.module';
import { FirebaseModule } from '../src/firebase/firebase.module';
import { MailService } from '../src/mail/mail.service';
import { PrismaModule } from '../src/prisma/prisma.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { AccountErasureService } from '../src/privacy/account-erasure.service';
import { PRIVACY_NOTICE_VERSION } from '../src/privacy/privacy.constants';
import { PrivacyModule } from '../src/privacy/privacy.module';
import { PrivacyRetentionService } from '../src/privacy/privacy-retention.service';
import { RbacModule } from '../src/rbac/rbac.module';
import { RedisModule } from '../src/redis/redis.module';
import { RedisService } from '../src/redis/redis.service';
import { SiteModule } from '../src/site/site.module';
import { StorageModule } from '../src/storage/storage.module';
import { StaffModule } from '../src/staff/staff.module';
import { UsersModule } from '../src/users/users.module';

/** Firebase stand-in: Google sign-ins by token, and deleted users. */
const mockFirebase = {
  deleted: [] as string[],
  tokens: {
    'google:asha': {
      uid: 'fb-asha',
      email: 'asha@sv.test',
      email_verified: true,
      name: 'Asha Patel',
      firebase: { sign_in_provider: 'google.com' },
    },
  } as Record<string, unknown>,
};
jest.mock('../src/firebase/firebase-admin.service', () => ({
  FirebaseAdminService: class FirebaseAdminService {
    configured = true;
    auth() {
      return {
        verifyIdToken: async (t: string) => {
          const hit = mockFirebase.tokens[t];
          if (!hit) throw new Error('bad token');
          return hit;
        },
        deleteUser: async (uid: string) => {
          mockFirebase.deleted.push(uid);
        },
      };
    }
    messaging() {
      return {
        sendEachForMulticast: async () => ({
          successCount: 0,
          failureCount: 0,
          responses: [],
        }),
      };
    }
  },
}));

/**
 * Privacy under the DPDP Act against REAL Postgres and Redis: consent at
 * sign-up, the notice and analytics choices, the data download, nominees,
 * requests from the app and the website, the portal's register, account
 * deletion and the year-later erasure, inactive accounts and the retention
 * sweep. Wipes user tables, so it only runs locally:
 *
 *   E2E_ALLOW_DB_RESET=1 DATABASE_URL=postgresql://sv:sv@localhost:55432/sv \
 *   REDIS_PORT=56379 npx jest --config ./test/jest-e2e.json privacy --runInBand
 */
const allowed =
  process.env.E2E_ALLOW_DB_RESET === '1' &&
  /@(localhost|127\.0\.0\.1):\d+\//.test(process.env.DATABASE_URL ?? '');
const describeDb = allowed ? describe : describe.skip;
jest.setTimeout(60_000);

const PW = 'correct-horse-battery';
const SITE_KEY = 'privacy-e2e-site-key';
const DAY = 86_400_000;

class FakeMail {
  codes: { to: string; code: string; kind: string }[] = [];
  notes: { to: string; subject: string; text: string }[] = [];
  async sendOtpEmail(to: string, code: string) {
    this.codes.push({ to, code, kind: 'otp' });
  }
  async sendPasswordResetEmail(to: string, code: string) {
    this.codes.push({ to, code, kind: 'reset' });
  }
  async sendPrivacyCode(to: string, code: string) {
    this.codes.push({ to, code, kind: 'privacy' });
  }
  async sendStaffLoginCode(to: string, code: string) {
    this.codes.push({ to, code, kind: 'staff' });
  }
  async sendStaffInvitation() {}
  async notify(
    to: string,
    subject: string,
    _h: string,
    _html: string,
    text: string,
  ) {
    this.notes.push({ to, subject, text });
  }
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
  detailTable(rows: { label: string; value: string }[]) {
    return rows.map((r) => `${r.label}: ${r.value}`).join('\n');
  }
  last(to: string, kind: string): string {
    const hit = [...this.codes]
      .reverse()
      .find((c) => c.to === to && c.kind === kind);
    if (!hit) throw new Error(`no ${kind} code mailed to ${to}`);
    return hit.code;
  }
  sentTo(to: string, subject: RegExp) {
    return this.notes.filter((n) => n.to === to && subject.test(n.subject));
  }
}
const mail = new FakeMail();

@Global()
@Module({
  providers: [{ provide: MailService, useValue: mail }],
  exports: [MailService],
})
class FakeMailModule {}

describeDb('privacy: consent, rights, deletion and retention', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let redis: RedisService;
  let erasure: AccountErasureService;
  let retention: PrivacyRetentionService;
  let http: () => ReturnType<typeof request>;
  const tokens: Record<string, string> = {};
  const refresh: Record<string, string> = {};
  const consent = (over: Record<string, unknown> = {}) => ({
    noticeVersion: PRIVACY_NOTICE_VERSION,
    adult: true,
    ...over,
  });
  const app$ = (who: string) => ({
    get: (url: string) =>
      http().get(url).set('authorization', `Bearer ${tokens[who]}`),
    post: (url: string) =>
      http().post(url).set('authorization', `Bearer ${tokens[who]}`),
    put: (url: string) =>
      http().put(url).set('authorization', `Bearer ${tokens[who]}`),
    del: (url: string) =>
      http().delete(url).set('authorization', `Bearer ${tokens[who]}`),
  });
  const staff$ = (t: string) => ({
    get: (url: string) => http().get(url).set('x-staff-session', t),
    post: (url: string) => http().post(url).set('x-staff-session', t),
    patch: (url: string) => http().patch(url).set('x-staff-session', t),
  });
  const site = (url: string) =>
    http().post(url).set('x-site-admin-key', SITE_KEY);
  const msg = (res: request.Response) =>
    (res.body.message?.message ?? res.body.message) as string;
  const P = '/api/v1/privacy';
  const S = '/api/v1/staff/privacy';
  let chief = '';
  let writer = '';

  /** Email sign-up through to tokens. */
  async function signUp(email: string, body: Record<string, unknown> = {}) {
    await http()
      .post('/api/auth/email/register')
      .send({ email, password: PW, ...body })
      .expect(200);
    const res = await http()
      .post('/api/auth/email/verify')
      .send({ email, code: mail.last(email, 'otp') })
      .expect(200);
    return res.body as { accessToken: string; refreshToken: string; user: any };
  }

  async function staffSignIn(email: string, role: string, name: string) {
    await prisma.user.create({
      data: {
        emailAlias: email,
        passwordHash: await hashPassword(PW),
        emailVerified: true,
        displayName: name,
      },
    });
    await grantStaffRole(prisma, { email, roleKey: role, displayName: name });
    const login = await http()
      .post('/api/v1/staff/auth/login')
      .send({ email, password: PW })
      .expect(200);
    const verified = await http()
      .post('/api/v1/staff/auth/verify')
      .send({
        challengeId: login.body.challengeId,
        code: mail.last(email, 'staff'),
      })
      .expect(200);
    return verified.body.token as string;
  }

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    process.env.REDIS_HOST ??= 'localhost';
    process.env.JWT_ACCESS_SECRET =
      'privacy-e2e-access-secret-0123456789abcdef';
    process.env.JWT_REFRESH_SECRET =
      'privacy-e2e-refresh-secret-0123456789abcdef';
    process.env.SITE_ADMIN_KEY = SITE_KEY;
    process.env.SMARTAPI_PIN = '';
    process.env.PRIVACY_INACTIVE_YEARS = '3';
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
        FirebaseModule,
        FeatureFlagsModule,
        RbacModule,
        AuditModule,
        UsersModule,
        AuthModule,
        StaffModule,
        StorageModule,
        SiteModule,
        PrivacyModule,
      ],
      // The worker's daily sweep, run directly.
      providers: [PrivacyRetentionService],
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
    erasure = app.get(AccountErasureService);
    retention = app.get(PrivacyRetentionService);
    await prisma.$executeRawUnsafe(
      'TRUNCATE "audit_logs", "staff_invitations", "user_roles", "staff_profiles", "users", "consent_records", "privacy_requests", "contact_messages", "site_settings" CASCADE',
    );
    await prisma.role.deleteMany({ where: { isSystem: false } });
    await redis.client.flushdb();
    await app.init();
    http = () => request(app.getHttpServer());
    chief = await staffSignIn('chief@sv.test', 'SUPER_ADMIN', 'Aditi Rao');
    writer = await staffSignIn(
      'writer@sv.test',
      'CONTENT_WRITER',
      'Neha Kapoor',
    );
  });

  beforeEach(async () => {
    const keys = [
      ...(await redis.client.keys('ip:*')),
      ...(await redis.client.keys('*throttle*')),
      ...(await redis.client.keys('privacy:*')),
      ...(await redis.client.keys('rl:*')),
    ];
    if (keys.length) await redis.client.del(...keys);
  });

  afterAll(async () => {
    await app?.close();
  });

  it('publishes who answers for personal data', async () => {
    const info = await http().get(P).expect(200);
    expect(info.body).toMatchObject({
      noticeVersion: PRIVACY_NOTICE_VERSION,
      legalName: 'Vamigo Media (OPC) Pvt. Ltd.',
      responseDays: 30,
      grievanceOfficer: { email: 'support@stockvirtue.com' },
    });
    // A Super Admin names the grievance officer; writers can't.
    const body = {
      legalName: 'Vamigo Media (OPC) Pvt. Ltd.',
      postalAddress: 'Pune, Maharashtra',
      officerName: 'Ravi Menon',
      officerEmail: 'grievance@stockvirtue.test',
      officerPhone: '+91 98765 43210',
      responseDays: 30,
    };
    await http()
      .put('/api/v1/staff/site/config/privacy')
      .set('x-staff-session', writer)
      .send(body)
      .expect(403);
    const tooLong = await http()
      .put('/api/v1/staff/site/config/privacy')
      .set('x-staff-session', chief)
      .send({ ...body, responseDays: 120 })
      .expect(400);
    expect(JSON.stringify(tooLong.body)).toMatch(/responseDays/);
    await http()
      .put('/api/v1/staff/site/config/privacy')
      .set('x-staff-session', chief)
      .send(body)
      .expect(200);
    const after = await http().get(P).expect(200);
    expect(after.body.grievanceOfficer).toEqual({
      name: 'Ravi Menon',
      email: 'grievance@stockvirtue.test',
      phone: '+91 98765 43210',
    });
  });

  it('records the notice and the 18+ confirmation at sign-up, and keeps codes hashed', async () => {
    const child = await http()
      .post('/api/auth/email/register')
      .send({
        email: 'kid@sv.test',
        password: PW,
        consent: consent({ adult: false }),
      })
      .expect(400);
    expect(msg(child)).toMatch(/18 or older/);
    expect(
      await prisma.user.count({ where: { emailAlias: 'kid@sv.test' } }),
    ).toBe(0);
    const stale = await http()
      .post('/api/auth/email/register')
      .send({
        email: 'old@sv.test',
        password: PW,
        consent: consent({ noticeVersion: '2020-01' }),
      })
      .expect(409);
    expect(msg(stale)).toMatch(/privacy notice has just changed/);

    const priya = await signUp('priya@sv.test', {
      consent: consent({ analytics: false }),
    });
    tokens.priya = priya.accessToken;
    refresh.priya = priya.refreshToken;
    expect(priya.user.privacy).toMatchObject({
      noticeVersion: PRIVACY_NOTICE_VERSION,
      needsNotice: false,
      adultConfirmed: true,
      analytics: false,
    });
    const record = await prisma.consentRecord.findFirstOrThrow({
      where: { user: { emailAlias: 'priya@sv.test' } },
    });
    expect(record).toMatchObject({
      source: 'app.signup',
      granted: ['account'],
      refused: ['analytics'],
      adultDeclared: true,
    });
    // Redis holds a digest of the emailed code, never the code.
    await http()
      .post('/api/auth/email/register')
      .send({ email: 'rohan@sv.test', password: PW })
      .expect(200);
    const stored = await redis.client.get('email:otp:rohan@sv.test');
    expect(stored).toMatch(/^[0-9a-f]{64}$/);
    expect(stored).not.toBe(mail.last('rohan@sv.test', 'otp'));
  });

  it('asks accounts from before notices to accept the current one', async () => {
    // An app older than 1.4 sends no consent: the account is made, flagged.
    const rohan = await http()
      .post('/api/auth/email/verify')
      .send({ email: 'rohan@sv.test', code: mail.last('rohan@sv.test', 'otp') })
      .expect(200);
    tokens.rohan = rohan.body.accessToken;
    const me = await app$('rohan').get('/api/auth/me').expect(200);
    expect(me.body.privacy).toMatchObject({
      needsNotice: true,
      adultConfirmed: false,
    });
    const accepted = await app$('rohan')
      .post(`${P}/me/consent`)
      .send(consent({ analytics: true }))
      .expect(200);
    expect(accepted.body).toMatchObject({
      needsNotice: false,
      analytics: true,
    });
    // Analytics can be withdrawn as easily as it was given.
    const off = await app$('rohan')
      .put(`${P}/me/analytics`)
      .send({ enabled: false })
      .expect(200);
    expect(off.body.analytics).toBe(false);
    const history = await prisma.consentRecord.findMany({
      where: { user: { emailAlias: 'rohan@sv.test' } },
      orderBy: { createdAt: 'asc' },
    });
    expect(history.map((h) => [h.source, h.granted, h.refused])).toEqual([
      ['app.notice', ['account', 'analytics'], []],
      ['app.settings', [], ['analytics']],
    ]);
  });

  it('records a Google sign-up with its consent, and lets the person download their data', async () => {
    const res = await http()
      .post('/api/auth/firebase/login')
      .send({ idToken: 'google:asha', consent: consent() })
      .expect(200);
    tokens.asha = res.body.accessToken;
    refresh.asha = res.body.refreshToken;
    expect(res.body.user.privacy.needsNotice).toBe(false);
    const data = await app$('asha').get(`${P}/me/export`).expect(200);
    expect(data.body.account).toMatchObject({
      email: 'asha@sv.test',
      displayName: 'Asha Patel',
    });
    expect(data.body.privacy.consentHistory).toHaveLength(1);
    expect(data.body.sharedWith.length).toBeGreaterThan(3);
    // Secrets never leave: no password hash, no Firebase uid.
    const raw = JSON.stringify(data.body);
    expect(raw).not.toContain('fb-asha');
    expect(raw).not.toContain('passwordHash');
    for (let i = 0; i < 4; i++) {
      await app$('asha').get(`${P}/me/export`).expect(200);
    }
    const capped = await app$('asha').get(`${P}/me/export`).expect(429);
    expect(msg(capped)).toMatch(/5 times an hour/);
  });

  it('keeps a nominee', async () => {
    const bad = await app$('priya')
      .put(`${P}/me/nominee`)
      .send({ name: 'A', phone: 'abc' })
      .expect(400);
    expect(JSON.stringify(bad.body)).toMatch(/phone|name/);
    await app$('priya')
      .put(`${P}/me/nominee`)
      .send({
        name: 'Meera Shah',
        email: 'MEERA@sv.test',
        relationship: 'Sister',
      })
      .expect(200);
    const n = await app$('priya').get(`${P}/me/nominee`).expect(200);
    expect(n.body.nominee).toMatchObject({
      name: 'Meera Shah',
      email: 'meera@sv.test',
    });
    const status = await app$('priya').get(`${P}/me`).expect(200);
    expect(status.body.nominee.name).toBe('Meera Shah');
    await app$('priya').del(`${P}/me/nominee`).expect(200);
    expect(
      (await app$('priya').get(`${P}/me/nominee`)).body.nominee,
    ).toBeNull();
  });

  it('takes requests from the app and, with an emailed code, from the website', async () => {
    const r = await app$('priya')
      .post(`${P}/me/requests`)
      .send({
        type: 'GRIEVANCE',
        details: 'My display name shows on the leaderboard.',
      })
      .expect(201);
    expect(r.body.reference).toMatch(/^PR-[A-Z2-9]{6}$/);
    const due = new Date(r.body.dueAt).getTime() - Date.now();
    expect(Math.round(due / DAY)).toBe(30);
    expect(
      mail.sentTo('priya@sv.test', /We received your privacy request/),
    ).toHaveLength(1);
    expect(
      mail.sentTo('grievance@stockvirtue.test', /Privacy request PR-/),
    ).toHaveLength(1);
    const mine = await app$('priya').get(`${P}/me/requests`).expect(200);
    expect(mine.body[0]).toMatchObject({ type: 'GRIEVANCE', status: 'OPEN' });

    // The website's routes only take calls from the website's server.
    await http()
      .post(`${P}/requests/code`)
      .send({ email: 'rohan@sv.test' })
      .expect(403);
    await site(`${P}/requests/code`)
      .send({ email: 'ROHAN@sv.test' })
      .expect(200);
    const wrong = await site(`${P}/requests`)
      .send({
        email: 'rohan@sv.test',
        code: '000000',
        type: 'ACCESS',
        details: 'Send me my data please.',
      })
      .expect(401);
    expect(msg(wrong)).toMatch(/wrong or has expired/);
    const web = await site(`${P}/requests`)
      .send({
        email: 'rohan@sv.test',
        code: mail.last('rohan@sv.test', 'privacy'),
        type: 'ACCESS',
        details: 'Send me my data please.',
      })
      .expect(201);
    const row = await prisma.privacyRequest.findUniqueOrThrow({
      where: { reference: web.body.reference },
      include: { user: true },
    });
    expect(row).toMatchObject({ channel: 'web', email: 'rohan@sv.test' });
    expect(row.user?.emailAlias).toBe('rohan@sv.test');
    // A code works once.
    await site(`${P}/requests`)
      .send({
        email: 'rohan@sv.test',
        code: mail.last('rohan@sv.test', 'privacy'),
        type: 'OTHER',
        details: 'Again with the same code.',
      })
      .expect(401);
  });

  it('runs the register in the portal: answer, export, and only with privacy.manage', async () => {
    await staff$(writer).get(`${S}/requests`).expect(403);
    const list = await staff$(chief).get(`${S}/requests`).expect(200);
    expect(list.body.counts).toEqual({ open: 2, overdue: 0 });
    const access = list.body.items.find((i: any) => i.type === 'ACCESS');
    const data = await staff$(chief)
      .get(`${S}/requests/${access.id}/export`)
      .expect(200);
    expect(data.body.account.email).toBe('rohan@sv.test');
    const noAnswer = await staff$(chief)
      .patch(`${S}/requests/${access.id}`)
      .send({ status: 'RESOLVED' })
      .expect(400);
    expect(msg(noAnswer)).toMatch(/Write the answer/);
    await staff$(chief)
      .patch(`${S}/requests/${access.id}`)
      .send({
        status: 'RESOLVED',
        response: 'Attached is a summary of your data.',
      })
      .expect(200);
    const answer = mail.sentTo('rohan@sv.test', /PR-.*: done/);
    expect(answer).toHaveLength(1);
    expect(answer[0].text).toMatch(/Ravi Menon, Grievance Officer/);
    expect(answer[0].text).toMatch(/Data Protection Board of India/);
    const audit = await prisma.auditLog.findFirst({
      where: { action: 'privacy.request.update', entityId: access.id },
    });
    expect(audit?.actorEmail).toBe('chief@sv.test');
  });

  it('deletes an account at once, keeps a locked copy, and frees the email', async () => {
    await prisma.deviceToken.create({
      data: {
        user: { connect: { emailAlias: 'asha@sv.test' } },
        token: 'device-asha',
        platform: 'android',
      },
    });
    const ashaId = (
      await prisma.user.findUniqueOrThrow({
        where: { emailAlias: 'asha@sv.test' },
      })
    ).id;
    await app$('asha')
      .post(`${P}/me/delete`)
      .send({ confirm: 'yes' })
      .expect(400);
    const done = await app$('asha')
      .post(`${P}/me/delete`)
      .send({ confirm: 'DELETE', reason: 'Not using it any more.' })
      .expect(200);
    const left = Math.round(
      (new Date(done.body.eraseAfter).getTime() - Date.now()) / DAY,
    );
    expect(left).toBe(365);
    const gone = await prisma.user.findUniqueOrThrow({ where: { id: ashaId } });
    expect(gone).toMatchObject({
      status: 'DELETED',
      emailAlias: null,
      phone: null,
      firebaseUid: null,
      displayName: 'Deleted account',
      avatarUrl: null,
    });
    expect(gone.retainedIdentity).toMatchObject({
      email: 'asha@sv.test',
      firebaseUid: 'fb-asha',
    });
    expect(mockFirebase.deleted).toContain('fb-asha');
    expect(await prisma.deviceToken.count({ where: { userId: ashaId } })).toBe(
      0,
    );
    expect(mail.sentTo('asha@sv.test', /has been deleted/)).toHaveLength(1);
    const register = await prisma.privacyRequest.findFirstOrThrow({
      where: { userId: ashaId, type: 'ERASURE' },
    });
    expect(register).toMatchObject({ status: 'RESOLVED', channel: 'app' });
    // Signed out everywhere: the access token and the refresh token stop.
    const me = await app$('asha').get('/api/auth/me').expect(401);
    expect(msg(me)).toMatch(/deleted/);
    await http()
      .post('/api/auth/refresh')
      .send({ refreshToken: refresh.asha })
      .expect(401);
    // The same Google account can start afresh.
    const again = await http()
      .post('/api/auth/firebase/login')
      .send({ idToken: 'google:asha', consent: consent() })
      .expect(200);
    expect(again.body.user.id).not.toBe(ashaId);
  });

  it('lets the privacy team delete an account on request, but never a staff account', async () => {
    await site(`${P}/requests/code`)
      .send({ email: 'priya@sv.test' })
      .expect(200);
    const web = await site(`${P}/requests`)
      .send({
        email: 'priya@sv.test',
        code: mail.last('priya@sv.test', 'privacy'),
        type: 'ERASURE',
        details: 'Please delete my account, I lost my phone.',
      })
      .expect(201);
    const row = await prisma.privacyRequest.findUniqueOrThrow({
      where: { reference: web.body.reference },
    });
    await staff$(chief).post(`${S}/requests/${row.id}/erase`).expect(201);
    const closed = await prisma.privacyRequest.findUniqueOrThrow({
      where: { id: row.id },
    });
    expect(closed.status).toBe('RESOLVED');
    const priya = await prisma.user.findUniqueOrThrow({
      where: { id: row.userId! },
    });
    expect(priya.status).toBe('DELETED');
    // A second go has nothing to delete.
    await staff$(chief).post(`${S}/requests/${row.id}/erase`).expect(400);
    const chiefUser = await prisma.user.findUniqueOrThrow({
      where: { emailAlias: 'chief@sv.test' },
    });
    await expect(
      erasure.deleteAccount(chiefUser.id, { source: 'staff' }),
    ).rejects.toThrow(/newsroom staff/);
  });

  it('erases deleted accounts for good a year later', async () => {
    const deleted = await prisma.user.findMany({
      where: { status: 'DELETED' },
      select: { id: true },
    });
    expect(deleted).toHaveLength(2);
    expect(await erasure.eraseDue(new Date())).toBe(0);
    const later = new Date(Date.now() + 366 * DAY);
    expect(await erasure.eraseDue(later)).toBe(2);
    expect(
      await prisma.user.count({
        where: { id: { in: deleted.map((d) => d.id) } },
      }),
    ).toBe(0);
    expect(
      await prisma.consentRecord.count({
        where: { userId: { in: deleted.map((d) => d.id) } },
      }),
    ).toBe(0);
    // The request register keeps the answered requests (no account link).
    expect(
      await prisma.privacyRequest.count({
        where: { type: 'ERASURE', userId: null },
      }),
    ).toBe(2);
  });

  it('warns long-unused accounts 48 hours ahead, and signing in keeps them', async () => {
    const old = new Date(Date.now() - 4 * 365 * DAY);
    const sleepy = await prisma.user.create({
      data: {
        emailAlias: 'sleepy@sv.test',
        displayName: 'Sleepy',
        createdAt: old,
        lastLoginAt: old,
      },
    });
    const back = await prisma.user.create({
      data: {
        emailAlias: 'back@sv.test',
        displayName: 'Back',
        createdAt: old,
        lastLoginAt: old,
      },
    });
    const now = new Date();
    expect(await erasure.sweepInactive(now)).toEqual({
      noticed: 2,
      deleted: 0,
    });
    expect(mail.sentTo('sleepy@sv.test', /deleted in 48 hours/)).toHaveLength(
      1,
    );
    // A day later nothing happens yet; "back" signs in.
    expect(await erasure.sweepInactive(new Date(now.getTime() + DAY))).toEqual({
      noticed: 0,
      deleted: 0,
    });
    await prisma.user.update({
      where: { id: back.id },
      data: { lastLoginAt: new Date(), inactivityNoticeAt: null },
    });
    const after = await erasure.sweepInactive(
      new Date(now.getTime() + 49 * 3_600_000),
    );
    expect(after).toEqual({ noticed: 0, deleted: 1 });
    expect(
      (await prisma.user.findUniqueOrThrow({ where: { id: sleepy.id } }))
        .status,
    ).toBe('DELETED');
    expect(
      (await prisma.user.findUniqueOrThrow({ where: { id: back.id } })).status,
    ).toBe('ACTIVE');
  });

  it('keeps each kind of record only for its retention period', async () => {
    const rohan = await prisma.user.findUniqueOrThrow({
      where: { emailAlias: 'rohan@sv.test' },
    });
    const years = (n: number) => new Date(Date.now() - n * 365 * DAY);
    await prisma.contactMessage.createMany({
      data: [
        { name: 'Old', email: 'o@sv.test', message: 'Hi', createdAt: years(2) },
        { name: 'New', email: 'n@sv.test', message: 'Hi' },
      ],
    });
    await prisma.notification.createMany({
      data: [
        {
          userId: rohan.id,
          kind: 'admin',
          title: 'Old',
          body: 'x',
          createdAt: years(2),
        },
        { userId: rohan.id, kind: 'admin', title: 'New', body: 'x' },
      ],
    });
    await prisma.deviceToken.createMany({
      data: [
        {
          userId: rohan.id,
          token: 'stale',
          platform: 'android',
          lastSeenAt: years(1),
        },
        { userId: rohan.id, token: 'fresh', platform: 'android' },
      ],
    });
    await prisma.auditLog.createMany({
      data: [
        { action: 'test.old', entityType: 'X', createdAt: years(4) },
        { action: 'test.new', entityType: 'X' },
      ],
    });
    await site(`${P}/consents`)
      .send({
        id: 'abcdef0123456789',
        version: 1,
        analytics: true,
        advertising: false,
        source: 'web.banner',
      })
      .expect(200);
    await http()
      .post(`${P}/consents`)
      .send({
        id: 'abcdef0123456789',
        version: 1,
        analytics: true,
        advertising: false,
        source: 'web.banner',
      })
      .expect(403);
    const visitor = await prisma.consentRecord.findFirstOrThrow({
      where: { visitorId: 'abcdef0123456789' },
    });
    expect(visitor).toMatchObject({
      granted: ['analytics'],
      refused: ['advertising'],
    });
    await prisma.consentRecord.create({
      data: {
        visitorId: 'old0123456789',
        noticeVersion: 'cookies-1',
        source: 'web.banner',
        createdAt: years(3),
      },
    });

    const result = await retention.sweep(new Date());
    expect(result).toMatchObject({
      contactMessages: 1,
      notifications: 1,
      deviceTokens: 1,
      auditLog: 1,
      visitorConsents: 1,
    });
    expect(await prisma.contactMessage.count()).toBe(1);
    expect(
      await prisma.deviceToken.findMany({ where: { userId: rohan.id } }),
    ).toEqual([expect.objectContaining({ token: 'fresh' })]);
    expect(await prisma.auditLog.count({ where: { action: 'test.new' } })).toBe(
      1,
    );
  });
});
