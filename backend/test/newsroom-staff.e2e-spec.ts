/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument, @typescript-eslint/require-await */
// ^ supertest response bodies are untyped JSON; FakeMail mirrors async APIs.
import {
  Controller,
  Get,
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
import { grantStaffRole } from '../src/cli/grant-staff-role';
import { AllExceptionsFilter } from '../src/common/all-exceptions.filter';
import { hashPassword } from '../src/common/password';
import configuration from '../src/config/configuration';
import { AuditModule } from '../src/audit/audit.module';
import { MailService } from '../src/mail/mail.service';
import { PrismaModule } from '../src/prisma/prisma.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { RbacModule } from '../src/rbac/rbac.module';
import { RedisModule } from '../src/redis/redis.module';
import { RedisService } from '../src/redis/redis.service';
import { StaffOnly } from '../src/staff/staff-auth.guard';
import { StaffModule } from '../src/staff/staff.module';
import {
  ConsoleActor,
  SuperAdminsService,
} from '../src/staff/super-admins.service';
import { StorageModule } from '../src/storage/storage.module';
import { PrivacyRetentionService } from '../src/privacy/privacy-retention.service';
import { MaintenanceProcessor } from '../src/worker/maintenance.processor';

// firebase-admin/auth pulls in an ESM-only package Jest can't load; these
// tests never sign anyone in through Firebase.
jest.mock('../src/firebase/firebase-admin.service', () => ({
  FirebaseAdminService: class FirebaseAdminService {},
}));

/**
 * Newsroom staff sign-in, sessions and permissions against a REAL Postgres and
 * Redis. It wipes users and newsroom tables, so it only runs when explicitly
 * allowed against a local throwaway database:
 *
 *   E2E_ALLOW_DB_RESET=1 DATABASE_URL=postgresql://sv:svtest@localhost:55432/sv \
 *   REDIS_PORT=56379 npm run test:e2e -- newsroom-staff
 */
const allowed =
  process.env.E2E_ALLOW_DB_RESET === '1' &&
  /@(localhost|127\.0\.0\.1):\d+\//.test(process.env.DATABASE_URL ?? '');
const describeDb = allowed ? describe : describe.skip;

const PW = 'correct-horse-battery';

class FakeMail {
  codes: { to: string; code: string }[] = [];
  resets: { to: string; code: string }[] = [];
  invites: { to: string; acceptUrl: string; roleNames: string[] }[] = [];
  async sendStaffLoginCode(to: string, code: string) {
    this.codes.push({ to, code });
  }
  async sendStaffPasswordReset(to: string, code: string) {
    this.resets.push({ to, code });
  }
  async sendStaffInvitation(
    to: string,
    opts: { acceptUrl: string; roleNames: string[] },
  ) {
    this.invites.push({
      to,
      acceptUrl: opts.acceptUrl,
      roleNames: opts.roleNames,
    });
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

@Controller({ path: 'probe', version: '1' })
class ProbeController {
  @StaffOnly('news.publish')
  @Get('publish')
  publish() {
    return { ok: true };
  }
}

/** An existing-style route with no version: must stay at /api/probe-legacy. */
@Controller('probe-legacy')
class LegacyController {
  @Get()
  get() {
    return { ok: true };
  }
}

@Module({
  imports: [StaffModule],
  controllers: [ProbeController, LegacyController],
})
class ProbeModule {}

describeDb('newsroom staff access (real Postgres + Redis)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let redis: RedisService;
  let http: () => ReturnType<typeof request>;

  async function makeUser(email: string, opts: { verified?: boolean } = {}) {
    return prisma.user.create({
      data: {
        emailAlias: email,
        passwordHash: await hashPassword(PW),
        emailVerified: opts.verified ?? true,
        displayName: email.split('@')[0],
      },
    });
  }

  async function makeStaff(email: string, role: string) {
    await makeUser(email);
    await grantStaffRole(prisma, { email, roleKey: role });
  }

  async function signIn(email: string, password = PW): Promise<string> {
    const login = await http()
      .post('/api/v1/staff/auth/login')
      .send({ email, password })
      .expect(200);
    const verified = await http()
      .post('/api/v1/staff/auth/verify')
      .send({ challengeId: login.body.challengeId, code: mail.lastCode(email) })
      .expect(200);
    return verified.body.token as string;
  }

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
        FakeMailModule,
        RbacModule,
        AuditModule,
        StaffModule,
        ProbeModule,
        // The maintenance job also clears abandoned uploads.
        StorageModule,
      ],
      providers: [
        MaintenanceProcessor,
        // The daily privacy sweep isn't part of these tests.
        { provide: PrivacyRetentionService, useValue: {} },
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
      'TRUNCATE "audit_logs", "staff_invitations", "user_roles", "staff_profiles", "users" CASCADE',
    );
    await app.init(); // runs the RBAC catalogue sync
    http = () => request(app.getHttpServer());
  });

  beforeEach(async () => {
    await redis.client.flushdb(); // throwaway Redis: clear rate-limit counters
  });

  afterAll(async () => {
    await app?.close();
  });

  it('keeps existing routes unversioned while newsroom routes live under /api/v1', async () => {
    await http().get('/api/probe-legacy').expect(200);
    await http().get('/api/v1/probe-legacy').expect(404);
    await http().get('/api/v1/staff/auth/me').expect(401);
  });

  it('signs a Super Admin in with password plus an emailed one-time code', async () => {
    await makeStaff('chief@sv.test', 'SUPER_ADMIN');
    const login = await http()
      .post('/api/v1/staff/auth/login')
      .send({ email: 'Chief@SV.test ', password: PW })
      .expect(400); // DTO rejects the stray space before anything else
    expect(login.body.message).toBeDefined();

    const ok = await http()
      .post('/api/v1/staff/auth/login')
      .send({ email: 'Chief@SV.test', password: PW })
      .expect(200);
    expect(ok.body.sentTo).toBe('c••••f@sv.test');

    const wrong = await http()
      .post('/api/v1/staff/auth/verify')
      .send({
        challengeId: ok.body.challengeId,
        code: '000000' === mail.lastCode('chief@sv.test') ? '111111' : '000000',
      })
      .expect(400);
    expect(wrong.body.message.message ?? wrong.body.message).toMatch(
      /4 attempts left/,
    );

    const verified = await http()
      .post('/api/v1/staff/auth/verify')
      .send({
        challengeId: ok.body.challengeId,
        code: mail.lastCode('chief@sv.test'),
      })
      .expect(200);
    expect(verified.body.token).toHaveLength(43);
    expect(verified.body.staff.isSuperAdmin).toBe(true);

    const me = await http()
      .get('/api/v1/staff/auth/me')
      .set('x-staff-session', verified.body.token)
      .expect(200);
    expect(me.body.roles).toEqual(['SUPER_ADMIN']);
    expect(me.body.permissions).toContain('settings.code_injection');

    // A code opens one session only.
    await http()
      .post('/api/v1/staff/auth/verify')
      .send({
        challengeId: ok.body.challengeId,
        code: mail.lastCode('chief@sv.test'),
      })
      .expect(400);
  });

  it('gives the same answer for a wrong password and an unknown email, and refuses non-staff', async () => {
    const wrong = await http()
      .post('/api/v1/staff/auth/login')
      .send({ email: 'chief@sv.test', password: 'not-the-password' })
      .expect(401);
    const unknown = await http()
      .post('/api/v1/staff/auth/login')
      .send({ email: 'nobody@sv.test', password: 'not-the-password' })
      .expect(401);
    expect(wrong.body.message).toEqual(unknown.body.message);

    await makeUser('trader@sv.test');
    const notStaff = await http()
      .post('/api/v1/staff/auth/login')
      .send({ email: 'trader@sv.test', password: PW })
      .expect(403);
    expect(JSON.stringify(notStaff.body)).toMatch(/doesn't have access/);
  });

  it('locks a sign-in after five wrong codes', async () => {
    const login = await http()
      .post('/api/v1/staff/auth/login')
      .send({ email: 'chief@sv.test', password: PW })
      .expect(200);
    const right = mail.lastCode('chief@sv.test');
    const bad = right === '123456' ? '654321' : '123456';
    for (let i = 0; i < 4; i++) {
      await http()
        .post('/api/v1/staff/auth/verify')
        .send({ challengeId: login.body.challengeId, code: bad })
        .expect(400);
    }
    const fifth = await http()
      .post('/api/v1/staff/auth/verify')
      .send({ challengeId: login.body.challengeId, code: bad })
      .expect(400);
    expect(JSON.stringify(fifth.body)).toMatch(/Too many wrong codes/);
    // Even the right code is useless now.
    await http()
      .post('/api/v1/staff/auth/verify')
      .send({ challengeId: login.body.challengeId, code: right })
      .expect(400);
  });

  it('enforces permissions on the server, not just in the portal', async () => {
    await makeStaff('writer@sv.test', 'CONTENT_WRITER');
    const writer = await signIn('writer@sv.test');
    const chief = await signIn('chief@sv.test');

    const denied = await http()
      .get('/api/v1/probe/publish')
      .set('x-staff-session', writer)
      .expect(403);
    expect(JSON.stringify(denied.body)).toMatch(/news\.publish/);
    await http()
      .get('/api/v1/staff/members')
      .set('x-staff-session', writer)
      .expect(403);
    await http()
      .get('/api/v1/staff/audit')
      .set('x-staff-session', writer)
      .expect(403);

    await http()
      .get('/api/v1/probe/publish')
      .set('x-staff-session', chief)
      .expect(200);
    const members = await http()
      .get('/api/v1/staff/members')
      .set('x-staff-session', chief)
      .expect(200);
    expect(members.body.map((m: { email: string }) => m.email).sort()).toEqual([
      'chief@sv.test',
      'writer@sv.test',
    ]);
  });

  it('ends every session the moment a staff member is suspended', async () => {
    const writer = await signIn('writer@sv.test');
    const chief = await signIn('chief@sv.test');
    const writerId = (
      await prisma.staffProfile.findFirstOrThrow({
        where: { user: { emailAlias: 'writer@sv.test' } },
      })
    ).id;

    await http()
      .post(`/api/v1/staff/members/${writerId}/suspend`)
      .set('x-staff-session', chief)
      .send({ reason: 'Leaving the desk' })
      .expect(200);
    const ended = await http()
      .get('/api/v1/staff/auth/me')
      .set('x-staff-session', writer)
      .expect(401); // session revoked with the suspension...
    expect(ended.body.message.code).toBe('staff_suspended'); // ...and says why
    const relogin = await http()
      .post('/api/v1/staff/auth/login')
      .send({ email: 'writer@sv.test', password: PW })
      .expect(403);
    expect(JSON.stringify(relogin.body)).toMatch(/suspended/);

    await http()
      .post(`/api/v1/staff/members/${writerId}/reactivate`)
      .set('x-staff-session', chief)
      .expect(200);
    await signIn('writer@sv.test');
  });

  it('blocks privilege escalation; Super Admins belong to the admin console', async () => {
    await makeStaff('admin@sv.test', 'ADMIN');
    const admin = await signIn('admin@sv.test');
    const chief = await signIn('chief@sv.test');
    const ids = Object.fromEntries(
      (await prisma.staffProfile.findMany({ include: { user: true } })).map(
        (s) => [s.user.emailAlias, s.id],
      ),
    );

    // Not even a Super Admin grants, invites, suspends or restores one here.
    for (const who of [admin, chief]) {
      const grantSuper = await http()
        .put(`/api/v1/staff/members/${ids['writer@sv.test']}/roles`)
        .set('x-staff-session', who)
        .send({ roleKeys: ['SUPER_ADMIN'] })
        .expect(403);
      expect(JSON.stringify(grantSuper.body)).toMatch(/admin console/);
    }
    const inviteSuper = await http()
      .post('/api/v1/staff/invitations')
      .set('x-staff-session', chief)
      .send({ email: 'another.boss@sv.test', roleKeys: ['SUPER_ADMIN'] })
      .expect(403);
    expect(JSON.stringify(inviteSuper.body)).toMatch(/admin console/);

    await http()
      .put(`/api/v1/staff/members/${ids['admin@sv.test']}/roles`)
      .set('x-staff-session', admin)
      .send({ roleKeys: ['EDITOR'] })
      .expect(400); // own roles

    await http()
      .post(`/api/v1/staff/members/${ids['chief@sv.test']}/suspend`)
      .set('x-staff-session', admin)
      .send({})
      .expect(403); // admin can't suspend a Super Admin

    await http()
      .post(`/api/v1/staff/members/${ids['chief@sv.test']}/suspend`)
      .set('x-staff-session', chief)
      .send({})
      .expect(400); // can't suspend yourself

    // An admin may promote a writer to editor (permissions they hold).
    const promoted = await http()
      .put(`/api/v1/staff/members/${ids['writer@sv.test']}/roles`)
      .set('x-staff-session', admin)
      .send({ roleKeys: ['EDITOR'] })
      .expect(200);
    expect(promoted.body.roles.map((r: { key: string }) => r.key)).toEqual([
      'EDITOR',
    ]);
    // …and the change applies to the writer's next request.
    const writer = await signIn('writer@sv.test');
    await http()
      .get('/api/v1/probe/publish')
      .set('x-staff-session', writer)
      .expect(200);
  });

  it('invites a new person, who sets a password and can then sign in', async () => {
    const chief = await signIn('chief@sv.test');
    await http()
      .post('/api/v1/staff/invitations')
      .set('x-staff-session', chief)
      .send({ email: 'new.writer@sv.test', roleKeys: ['CONTENT_WRITER'] })
      .expect(201);
    const invite = mail.invites.at(-1)!;
    expect(invite.acceptUrl).toMatch(/\/invite#token=/); // fragment, never logged
    const token = invite.acceptUrl.split('#token=')[1];

    const preview = await http()
      .post('/api/v1/staff/invitations/preview')
      .send({ token })
      .expect(200);
    expect(preview.body).toMatchObject({
      email: 'new.writer@sv.test',
      roles: ['Content Writer'],
      hasAccount: false,
      needsNewPassword: true,
    });

    await http()
      .post('/api/v1/staff/invitations/accept')
      .send({ token, password: 'short' })
      .expect(400);
    await http()
      .post('/api/v1/staff/invitations/accept')
      .send({
        token,
        password: 'a-long-new-password',
        displayName: 'New Writer',
      })
      .expect(200);
    await http()
      .post('/api/v1/staff/invitations/accept')
      .send({ token, password: 'a-long-new-password' })
      .expect(400); // single use

    const session = await signIn('new.writer@sv.test', 'a-long-new-password');
    const me = await http()
      .get('/api/v1/staff/auth/me')
      .set('x-staff-session', session)
      .expect(200);
    expect(me.body).toMatchObject({
      displayName: 'New Writer',
      roles: ['CONTENT_WRITER'],
    });
    // The new app account carries that name too, not a random Trader-XXXX.
    const account = await prisma.user.findUniqueOrThrow({
      where: { emailAlias: 'new.writer@sv.test' },
    });
    expect(account.displayName).toBe('New Writer');
  });

  it('asks an existing app user for their current password when accepting', async () => {
    const chief = await signIn('chief@sv.test');
    await makeUser('app.user@sv.test');
    await http()
      .post('/api/v1/staff/invitations')
      .set('x-staff-session', chief)
      .send({ email: 'app.user@sv.test', roleKeys: ['VIEWER'] })
      .expect(201);
    const token = mail.invites.at(-1)!.acceptUrl.split('#token=')[1];
    const wrong = await http()
      .post('/api/v1/staff/invitations/accept')
      .send({ token, password: 'not-my-password-at-all' })
      .expect(400);
    expect(JSON.stringify(wrong.body)).toMatch(/existing StockVirtue password/);
    await http()
      .post('/api/v1/staff/invitations/accept')
      .send({ token, password: PW })
      .expect(200);
    await signIn('app.user@sv.test');
  });

  it('signs a session out after the idle timeout', async () => {
    const token = await signIn('chief@sv.test');
    await prisma.staffSession.updateMany({
      where: { revokedAt: null },
      data: { lastSeenAt: new Date(Date.now() - 2 * 3_600_000) },
    });
    const res = await http()
      .get('/api/v1/staff/auth/me')
      .set('x-staff-session', token)
      .expect(401);
    expect(JSON.stringify(res.body)).toMatch(/inactivity/);
  });

  it('trusts forwarded client IPs only from the website server', async () => {
    await http()
      .post('/api/v1/staff/auth/login')
      .set('x-client-ip', '203.0.113.9')
      .send({ email: 'chief@sv.test', password: PW })
      .expect(200);
    await http()
      .post('/api/v1/staff/auth/login')
      .set('x-site-admin-key', 'e2e-site-key')
      .set('x-client-ip', '198.51.100.7')
      .send({ email: 'chief@sv.test', password: PW })
      .expect(200);
    const challenges = await prisma.staffLoginChallenge.findMany({
      orderBy: { createdAt: 'desc' },
      take: 2,
    });
    expect(challenges[0].ip).toBe('198.51.100.7');
    expect(challenges[1].ip).not.toBe('203.0.113.9');
  });

  it('records privileged actions in the audit log', async () => {
    const chief = await signIn('chief@sv.test');
    const log = await http()
      .get('/api/v1/staff/audit?limit=200')
      .set('x-staff-session', chief)
      .expect(200);
    const actions = new Set(
      log.body.items.map((i: { action: string }) => i.action),
    );
    for (const a of [
      'staff.login',
      'staff.login.failed',
      'staff.login.code_failed',
      'staff.suspend',
      'staff.reactivate',
      'staff.roles.set',
      'staff.invite',
      'staff.invite.accept',
      'staff.roles.grant_cli',
    ]) {
      expect(actions.has(a)).toBe(true);
    }
  });

  it('manages Super Admins from the admin console only', async () => {
    const console = app.get(SuperAdminsService);
    const by: ConsoleActor = {
      adminEmail: 'ops@sv.test',
      ip: '203.0.113.9',
      userAgent: 'console-test',
    };
    const idOf = async (email: string) =>
      (
        await prisma.staffProfile.findFirstOrThrow({
          where: { user: { emailAlias: email } },
        })
      ).id;

    // A newsroom member becomes a Super Admin at once…
    expect(await console.add('ADMIN@sv.test', by)).toBe('granted');
    expect(await console.add('admin@sv.test', by)).toBe('already');
    // …anyone else is invited by email and accepts like any invitation.
    expect(await console.add('new.boss@sv.test', by)).toBe('invited');
    const invite = mail.invites.at(-1)!;
    expect(invite).toMatchObject({
      to: 'new.boss@sv.test',
      roleNames: ['Super Admin'],
    });
    await expect(console.add('not-an-email', by)).rejects.toThrow(
      /valid email/,
    );
    let view = await console.overview();
    expect(view.invitations.map((i) => i.email)).toEqual(['new.boss@sv.test']);
    await http()
      .post('/api/v1/staff/invitations/accept')
      .send({
        token: invite.acceptUrl.split('#token=')[1],
        password: 'boss-password-123',
        displayName: 'New Boss',
      })
      .expect(200);
    const boss = await signIn('new.boss@sv.test', 'boss-password-123');
    const me = await http()
      .get('/api/v1/staff/auth/me')
      .set('x-staff-session', boss)
      .expect(200);
    expect(me.body.roles).toEqual(['SUPER_ADMIN']);
    view = await console.overview();
    expect(view.invitations).toEqual([]);
    expect(view.admins.map((a) => a.email).sort()).toEqual([
      'admin@sv.test',
      'chief@sv.test',
      'new.boss@sv.test',
    ]);

    // Suspended from the console: their sessions end at once.
    const bossId = await idOf('new.boss@sv.test');
    await console.suspend(bossId, by);
    await http()
      .get('/api/v1/staff/auth/me')
      .set('x-staff-session', boss)
      .expect(401);
    await http()
      .post('/api/v1/staff/auth/login')
      .send({ email: 'new.boss@sv.test', password: 'boss-password-123' })
      .expect(403);
    await console.reactivate(bossId, by);
    await signIn('new.boss@sv.test', 'boss-password-123');

    // Removing the role keeps the account and any other roles.
    const adminId = await idOf('admin@sv.test');
    await console.remove(adminId, by);
    const admin = await signIn('admin@sv.test');
    const adminMe = await http()
      .get('/api/v1/staff/auth/me')
      .set('x-staff-session', admin)
      .expect(200);
    expect(adminMe.body.roles).toEqual(['ADMIN']);
    await expect(console.remove(adminId, by)).rejects.toThrow(/No Super Admin/);
    await expect(console.suspend('not-a-uuid', by)).rejects.toThrow(
      /No Super Admin/,
    );

    // An invitation can be cancelled before it's accepted.
    expect(await console.add('later.boss@sv.test', by)).toBe('invited');
    const pending = (await console.overview()).invitations[0];
    await console.revokeInvitation(pending.id, by);
    expect((await console.overview()).invitations).toEqual([]);
    await http()
      .post('/api/v1/staff/invitations/preview')
      .send({ token: mail.invites.at(-1)!.acceptUrl.split('#token=')[1] })
      .expect(400);

    // The portal's audit log names the console admin.
    const logged = await prisma.auditLog.findMany({
      where: { actorEmail: 'admin console (ops@sv.test)' },
    });
    expect(logged.map((l) => l.action)).toEqual(
      expect.arrayContaining([
        'staff.superadmin.grant',
        'staff.invite',
        'staff.suspend',
        'staff.reactivate',
        'staff.superadmin.revoke',
        'staff.invite.revoke',
      ]),
    );
    expect(logged.every((l) => l.ip === '203.0.113.9')).toBe(true);
  });

  it('resets a forgotten password from the portal', async () => {
    const before = await signIn('writer@sv.test');
    const writer = await prisma.user.findUniqueOrThrow({
      where: { emailAlias: 'writer@sv.test' },
    });
    // An app session for the same account (the app shares the password).
    await redis.client.set(`refresh:${writer.id}:e2e`, '1');

    // Same answer whether or not the email has newsroom access.
    await makeUser('only.app@sv.test');
    const replies: unknown[] = [];
    for (const email of [
      'writer@sv.test',
      'nobody@sv.test',
      'only.app@sv.test',
    ]) {
      const res = await http()
        .post('/api/v1/staff/auth/password/forgot')
        .send({ email })
        .expect(200);
      replies.push(res.body);
    }
    expect(new Set(replies.map((r) => JSON.stringify(r))).size).toBe(1);
    expect(mail.resets.map((r) => r.to)).toEqual(['writer@sv.test']);
    const code = mail.resets.at(-1)!.code;

    const wrong = await http()
      .post('/api/v1/staff/auth/password/reset')
      .send({
        email: 'writer@sv.test',
        code: code === '000000' ? '111111' : '000000',
        password: 'a-brand-new-password',
      })
      .expect(400);
    expect(JSON.stringify(wrong.body)).toMatch(/isn't right/);
    await http()
      .post('/api/v1/staff/auth/password/reset')
      .send({ email: 'writer@sv.test', code, password: 'short' })
      .expect(400);
    await http()
      .post('/api/v1/staff/auth/password/reset')
      .send({ email: 'writer@sv.test', code, password: 'a-brand-new-password' })
      .expect(200);
    // One use only.
    await http()
      .post('/api/v1/staff/auth/password/reset')
      .send({ email: 'writer@sv.test', code, password: 'another-password-1' })
      .expect(400);

    // Every session ended: the portal's and the app's.
    await http()
      .get('/api/v1/staff/auth/me')
      .set('x-staff-session', before)
      .expect(401);
    expect(await redis.client.exists(`refresh:${writer.id}:e2e`)).toBe(0);
    await http()
      .post('/api/v1/staff/auth/login')
      .send({ email: 'writer@sv.test', password: PW })
      .expect(401);
    await signIn('writer@sv.test', 'a-brand-new-password');

    // Five wrong codes and the code is gone.
    await http()
      .post('/api/v1/staff/auth/password/forgot')
      .send({ email: 'writer@sv.test' })
      .expect(200);
    const fresh = mail.resets.at(-1)!.code;
    const bad = fresh === '000000' ? '111111' : '000000';
    for (let i = 0; i < 5; i++) {
      await http()
        .post('/api/v1/staff/auth/password/reset')
        .send({
          email: 'writer@sv.test',
          code: bad,
          password: 'x-long-password',
        })
        .expect(400);
    }
    const locked = await http()
      .post('/api/v1/staff/auth/password/reset')
      .send({
        email: 'writer@sv.test',
        code: fresh,
        password: 'x-long-password',
      })
      .expect(400);
    expect(JSON.stringify(locked.body)).toMatch(/Ask for a new one/);
  });

  it('cleans up old sign-in codes and ended sessions (worker job)', async () => {
    // Logs of access are kept a year (DPDP Rules 2025, rule 6(1)(e)).
    const recent = new Date(Date.now() - 40 * 86_400_000);
    const old = new Date(Date.now() - 400 * 86_400_000);
    const staff = await prisma.staffProfile.findFirstOrThrow();
    await prisma.staffSession.create({
      data: {
        staffId: staff.id,
        tokenHash: 'recent-session-hash',
        expiresAt: recent,
        revokedAt: recent,
      },
    });
    await prisma.staffLoginChallenge.create({
      data: {
        staffId: staff.id,
        codeHash: 'x',
        expiresAt: old,
        createdAt: old,
      },
    });
    await prisma.staffSession.create({
      data: {
        staffId: staff.id,
        tokenHash: 'old-session-hash',
        expiresAt: old,
        revokedAt: old,
      },
    });
    const result = await app
      .get(MaintenanceProcessor)
      .cleanupStaffAuth(new Date());
    expect(result.challengesDeleted).toBeGreaterThanOrEqual(1);
    expect(result.sessionsDeleted).toBeGreaterThanOrEqual(1);
    expect(
      await prisma.staffSession.count({
        where: { tokenHash: 'old-session-hash' },
      }),
    ).toBe(0);
    expect(
      await prisma.staffSession.count({
        where: { tokenHash: 'recent-session-hash' },
      }),
    ).toBe(1);
  });
});
