import { Logger } from '@nestjs/common';
import { ConsentService } from '../privacy/consent.service';
import { NoticeGateService } from '../privacy/notice-gate.service';
import { NOTICE_GATE_KEY, PrivacyNoticeService } from '../privacy/privacy-notice.service';
import { FakeRedisBus, fakeConfig, MemoryDb, type Row } from '../privacy/w7-fakes.testspec';
import { AuthService } from './auth.service';

// firebase-admin/auth pulls in an ESM-only package Jest can't load.
jest.mock('../firebase/firebase-admin.service', () => ({ FirebaseAdminService: class FirebaseAdminService {} }));
// The real scrypt costs 32 MB per call; not what these cases test.
jest.mock('../common/password', () => ({ hashPassword: async () => 'hash', verifyPassword: async () => true }));
jest.mock('../common/rate-limit', () => ({ enforceRateLimit: async () => undefined }));

Logger.overrideLogger(false);

// W7 decision 2, addendum §5.4 row 11, §5.11.7, §10.1 (auth.service.spec.ts, sign-up).
describe('AuthService sign-up and the app notice gate (§5.11.7)', () => {
  const open: PrivacyNoticeService[] = [];
  afterEach(async () => {
    while (open.length) await open.pop()!.onModuleDestroy();
  });

  async function setup(opts: { gateOn: boolean; strict?: boolean; versions?: string[] }) {
    const db = new MemoryDb();
    for (const v of opts.versions ?? ['2026-11']) db.addVersion(v);
    if (opts.gateOn) db.siteConfigs.push({ key: NOTICE_GATE_KEY, value: { enabled: true }, updatedById: null, updatedAt: new Date() });
    const bus = new FakeRedisBus();
    const notice = new PrivacyNoticeService(db as never, { client: bus.client() } as never);
    await notice.onModuleInit();
    open.push(notice);
    const consent = new ConsentService(db as never, notice);
    const config = fakeConfig({ privacy: { requireSignupConsent: !!opts.strict } });
    const gate = new NoticeGateService(notice, consent, db as never, { record: async () => undefined } as never, config as never);
    const users = {
      findByEmail: jest.fn(async (email: string) => db.users.find((u) => u.emailAlias === email) ?? null),
      releaseUnverifiedAlias: jest.fn(),
      setPassword: jest.fn(),
      createEmailUser: jest.fn(async ({ email }: Row) => db.addUser({ emailAlias: email, noticeVersion: null, adultConfirmedAt: null, emailVerified: false })),
      findFirebaseAccount: jest.fn(async ({ firebaseUid }: Row) => db.users.some((u) => u.firebaseUid === firebaseUid)),
      findOrCreateByFirebase: jest.fn(
        async ({ firebaseUid }: Row) =>
          db.users.find((u) => u.firebaseUid === firebaseUid) ?? db.addUser({ firebaseUid, noticeVersion: null, adultConfirmedAt: null }),
      ),
      markLoggedIn: jest.fn(),
      isProfileComplete: () => true,
    };
    let decoded: Row = {};
    const firebase = {
      configured: true,
      auth: () => ({ verifyIdToken: async () => decoded }),
    };
    const flags = { isEnabled: () => true };
    const svc = new AuthService(config as never, users as never, { client: bus.client() } as never, {} as never, firebase as never, {} as never, flags as never, consent, gate);
    const priv = svc as unknown as { issueTokens: () => Promise<Row>; sendEmailOtp: () => Promise<void> };
    jest.spyOn(priv, 'issueTokens').mockResolvedValue({ accessToken: 'a', refreshToken: 'r' });
    jest.spyOn(priv, 'sendEmailOtp').mockResolvedValue(undefined);
    const google = (uid: string) => {
      decoded = { uid, email: `${uid}@gmail.test`, email_verified: true, name: 'A Person', firebase: { sign_in_provider: 'google.com' } };
    };
    const phone = (uid: string) => {
      decoded = { uid, phone_number: '+919812345678', firebase: { sign_in_provider: 'phone' } };
    };
    return { db, svc, users, consent, gate, google, phone, notice };
  }
  const consentFor = (v: string) => ({ noticeVersion: v, adult: true });

  describe('with the gate on (sign-up is strict)', () => {
    it('email register without consent → 428 consent_required and no account', async () => {
      const { svc, users, db } = await setup({ gateOn: true });
      await expect(svc.registerEmail('1.1.1.1', 'new@sv.test', 'pw-123456789')).rejects.toMatchObject({
        status: 428,
        response: { code: 'consent_required' },
      });
      expect(users.createEmailUser).not.toHaveBeenCalled();
      expect(db.users).toHaveLength(0);
    });

    it('Google and phone sign-up without consent → 428 and no account', async () => {
      const { svc, users, google, phone, db } = await setup({ gateOn: true });
      google('g-new');
      await expect(svc.loginWithFirebaseIdToken('1.1.1.1', 'token')).rejects.toMatchObject({ status: 428 });
      phone('p-new');
      await expect(svc.loginWithFirebaseIdToken('1.1.1.1', 'token')).rejects.toMatchObject({ status: 428 });
      expect(users.findOrCreateByFirebase).not.toHaveBeenCalled();
      expect(db.users).toHaveLength(0);
    });

    it('with the current consent, each method makes an account that holds the current version (needsNotice false)', async () => {
      const { svc, google, phone, db, consent, gate } = await setup({ gateOn: true, versions: ['2026-11', '2027-03'] });
      await svc.registerEmail('1.1.1.1', 'new@sv.test', 'pw-123456789', consentFor('2027-03'));
      google('g-new');
      const g = await svc.loginWithFirebaseIdToken('1.1.1.1', 'token', consentFor('2027-03'));
      phone('p-new');
      const p = await svc.loginWithFirebaseIdToken('1.1.1.1', 'token', consentFor('2027-03'));
      expect(db.users).toHaveLength(3);
      for (const u of db.users) {
        expect(u.noticeVersion).toBe('2027-03');
        expect(consent.needsNotice(u as never)).toBe(false);
        expect(gate.blocks(u as never)).toBe(false);
      }
      expect((g.user as Row).privacy.needsNotice).toBe(false);
      expect((p.user as Row).privacy.needsNotice).toBe(false);
      expect(db.consents.map((c) => c.source)).toEqual(['app.signup', 'app.signup', 'app.signup']);
    });

    it('a new account with an old version → 409, no account', async () => {
      const { svc, google, db } = await setup({ gateOn: true, versions: ['2026-11', '2027-03'] });
      google('g-new');
      await expect(svc.loginWithFirebaseIdToken('1.1.1.1', 'token', consentFor('2026-11'))).rejects.toMatchObject({
        status: 409,
        response: { code: 'notice_outdated' },
      });
      expect(db.users).toHaveLength(0);
    });

    it('an existing account signs in without consent (it is not a sign-up)', async () => {
      const { svc, google, db } = await setup({ gateOn: true });
      db.addUser({ firebaseUid: 'g-old', noticeVersion: '2026-11' });
      google('g-old');
      await expect(svc.loginWithFirebaseIdToken('1.1.1.1', 'token')).resolves.toBeTruthy();
    });
  });

  describe('Firebase sign-in for an existing account (§5.4 row 11)', () => {
    it('an existing outdated account with consent is not accepted, needsNotice true, no 409', async () => {
      const { svc, google, db } = await setup({ gateOn: false, versions: ['2026-11', '2027-03'] });
      db.addUser({ firebaseUid: 'g-old', noticeVersion: '2026-11' });
      google('g-old');
      // A sign-in box ticked against the version the app had cached.
      const res = await svc.loginWithFirebaseIdToken('1.1.1.1', 'token', consentFor('2026-11'));
      expect((res.user as Row).privacy).toMatchObject({ needsNotice: true, noticeVersion: '2026-11', currentNoticeVersion: '2027-03' });
      expect(db.consents).toHaveLength(0);
      // …and with the current version: still the notice screen, not an app.signup record.
      const again = await svc.loginWithFirebaseIdToken('1.1.1.1', 'token', consentFor('2027-03'));
      expect((again.user as Row).privacy.needsNotice).toBe(true);
      expect(db.consents).toHaveLength(0);
    });

    it('a new account with the current version → accepted (app.signup)', async () => {
      const { svc, google, db } = await setup({ gateOn: false, versions: ['2026-11', '2027-03'] });
      google('g-new');
      const res = await svc.loginWithFirebaseIdToken('1.1.1.1', 'token', consentFor('2027-03'));
      expect((res.user as Row).privacy.needsNotice).toBe(false);
      expect(db.consents).toEqual([expect.objectContaining({ source: 'app.signup', noticeVersion: '2027-03' })]);
    });
  });

  describe('with the gate off and strict mode off: today’s behaviour', () => {
    it('a sign-up without consent creates the account, which then needs the notice', async () => {
      const { svc, google, db, users } = await setup({ gateOn: false });
      await expect(svc.registerEmail('1.1.1.1', 'new@sv.test', 'pw-123456789')).resolves.toMatchObject({ requiresVerification: true });
      google('g-new');
      const res = await svc.loginWithFirebaseIdToken('1.1.1.1', 'token');
      expect(users.createEmailUser).toHaveBeenCalledTimes(1);
      expect(db.users).toHaveLength(2);
      expect((res.user as Row).privacy.needsNotice).toBe(true);
      expect(db.consents).toHaveLength(0);
    });

    it('strict mode alone still refuses a sign-up without consent', async () => {
      const { svc } = await setup({ gateOn: false, strict: true });
      await expect(svc.registerEmail('1.1.1.1', 'new@sv.test', 'pw-123456789')).rejects.toMatchObject({ status: 428 });
    });

    it('strict sign-up follows the switch on each call', async () => {
      const { svc, notice } = await setup({ gateOn: false });
      await expect(svc.registerEmail('1.1.1.1', 'a@sv.test', 'pw-123456789')).resolves.toBeTruthy();
      notice.applyGate({ enabled: true, playConfirmedAt: null, updatedById: null, updatedAt: null });
      await expect(svc.registerEmail('1.1.1.1', 'b@sv.test', 'pw-123456789')).rejects.toMatchObject({ status: 428 });
      notice.applyGate({ enabled: false, playConfirmedAt: null, updatedById: null, updatedAt: null });
      await expect(svc.registerEmail('1.1.1.1', 'c@sv.test', 'pw-123456789')).resolves.toBeTruthy();
    });
  });
});
