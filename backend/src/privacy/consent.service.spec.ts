import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { analyticsDecision, ConsentService } from './consent.service';
import { NoticeAcceptanceDto } from './privacy.dto';
import { PrivacyNoticeService } from './privacy-notice.service';
import { PrivacyService } from './privacy.service';
import { FakeRedisBus, MemoryDb, type Row } from './w7-fakes.testspec';

// The website's consent log is rate limited per IP; not what these cases test.
jest.mock('../common/rate-limit', () => ({ enforceRateLimit: async () => undefined }));

// W7 addendum §5.4, §5.7, §5.12, §10.1 (consent.service.spec.ts).
Logger.overrideLogger(false);
async function setup(versions: [string, boolean][] = [['2026-11', false]]) {
  const db = new MemoryDb();
  for (const [id, affectsAnalytics] of versions) db.addVersion(id, { affectsAnalytics, summaryEn: `en ${id}`, summaryHi: `hi ${id}` });
  const bus = new FakeRedisBus();
  const notice = new PrivacyNoticeService(db as never, { client: bus.client() } as never);
  await notice.onModuleInit();
  const consent = new ConsentService(db as never, notice);
  return { db, notice, consent, bus };
}

const lastRecord = (db: MemoryDb, userId: string): Row => db.consents.filter((c) => c.userId === userId).at(-1)!;

describe('ConsentService (§5.4, §5.12)', () => {
  const open: PrivacyNoticeService[] = [];
  afterEach(async () => {
    while (open.length) await open.pop()!.onModuleDestroy();
  });
  const make = async (versions?: [string, boolean][]) => {
    const s = await setup(versions);
    open.push(s.notice);
    return s;
  };

  it('needsNotice compares with the cached current id (and the 18+ confirmation)', async () => {
    const { consent, db, notice } = await make();
    const u = db.addUser({ noticeVersion: '2026-11' });
    expect(consent.needsNotice(u as never)).toBe(false);
    expect(consent.needsNotice({ ...u, adultConfirmedAt: null } as never)).toBe(true);
    db.addVersion('2027-03');
    expect(consent.needsNotice(u as never)).toBe(false); // not reloaded yet
    await notice.reload('publish');
    expect(consent.needsNotice(u as never)).toBe(true);
  });

  it('view() has the new fields (§5.7), with no summary for the seed', async () => {
    const { consent, db, notice } = await make();
    const u = db.addUser({ noticeVersion: '2026-11', analyticsConsent: true });
    const before = consent.view(u as never);
    expect(before).toMatchObject({
      noticeVersion: '2026-11',
      currentNoticeVersion: '2026-11',
      needsNotice: false,
      adultConfirmed: true,
      analytics: true,
      noticeChangeSummary: null,
      analyticsReask: false,
    });
    expect(Object.prototype.toString.call(before.noticeUpdatedAt)).toBe('[object Date]');
    db.addVersion('2027-03', { summaryEn: 'We now share X.', summaryHi: 'हम अब X…', affectsAnalytics: true });
    await notice.reload('publish');
    expect(consent.view(u as never)).toMatchObject({
      currentNoticeVersion: '2027-03',
      needsNotice: true,
      noticeChangeSummary: { en: 'We now share X.', hi: 'हम अब X…' },
      analyticsReask: true,
    });
    expect(consent.view({ ...u, noticeVersion: null } as never).analyticsReask).toBe(true);
  });

  it('accept() re-checks inside its transaction: a publish between check and accept → 409, no record', async () => {
    const { consent, db } = await make();
    const u = db.addUser({ noticeVersion: null, adultConfirmedAt: null });
    db.addVersion('2027-03'); // committed by another process; this one hasn't reloaded
    await expect(consent.accept(u.id, { noticeVersion: '2026-11', adult: true }, 'app.notice')).rejects.toMatchObject({
      status: 409,
      response: { code: 'notice_outdated', currentNoticeVersion: '2027-03' },
    });
    expect(db.consents).toHaveLength(0);
    expect(db.raw.some((r) => r.includes('pg_advisory_xact_lock_shared'))).toBe(true);
  });

  it('records the id it checked, on the record and on the account', async () => {
    const { consent, db } = await make([['2026-11', false], ['2027-03', false]]);
    const u = db.addUser({ noticeVersion: '2026-11' });
    const after = await consent.accept(u.id, { noticeVersion: '2027-03', adult: true, analytics: true }, 'app.notice');
    expect(after.noticeVersion).toBe('2027-03');
    expect(lastRecord(db, u.id)).toMatchObject({ noticeVersion: '2027-03', source: 'app.notice', adultDeclared: true });
  });

  it('an acceptance of the version before the current one (a screen left open) → 409, no record', async () => {
    const { consent, db } = await make([['2026-11', false], ['2027-03', false]]);
    const u = db.addUser({ noticeVersion: '2026-11' });
    await expect(consent.accept(u.id, { noticeVersion: '2026-11', adult: true }, 'app.notice')).rejects.toMatchObject({ status: 409 });
    expect(db.consents).toHaveLength(0);
  });

  it('setAnalytics records the version the person accepted', async () => {
    const { consent, db } = await make([['2026-11', false], ['2027-03', false]]);
    const u = db.addUser({ noticeVersion: '2026-11' });
    await consent.setAnalytics(u.id, false, 'app.settings');
    expect(lastRecord(db, u.id)).toMatchObject({ noticeVersion: '2026-11', granted: [], refused: ['analytics'] });
    const never = db.addUser({ noticeVersion: null });
    await consent.setAnalytics(never.id, true, 'staff');
    expect(lastRecord(db, never.id)).toMatchObject({ noticeVersion: '2027-03', granted: ['analytics'] });
  });

  describe('the §5.12 table, row by row', () => {
    // [case, versions, user flag, body, flag after, granted, refused]
    type Body = { analytics?: boolean; analyticsPrefilled?: boolean };
    const unaffected: [string, boolean][] = [['2026-11', false], ['2027-03', false]];
    const affected: [string, boolean][] = [['2026-11', false], ['2027-03', true]];
    const rows: [string, [string, boolean][], string | null, boolean, Body, boolean, string[], string[]][] = [
      ['1 first acceptance, ticked', unaffected, null, false, { analytics: true }, true, ['account', 'analytics'], []],
      ['1 first acceptance, unticked', unaffected, null, true, { analytics: false }, false, ['account'], ['analytics']],
      ['1 first acceptance, absent counts as no and is written', unaffected, null, true, {}, false, ['account'], ['analytics']],
      ['1 affected version, 1.4.0 true', affected, '2026-11', false, { analytics: true }, true, ['account', 'analytics'], []],
      ['1 affected version, 1.4.0 false refuses it', affected, '2026-11', true, { analytics: false }, false, ['account'], ['analytics']],
      ['2 1.4.1 left as shown (on)', unaffected, '2026-11', true, { analytics: true, analyticsPrefilled: true }, true, ['account'], []],
      ['2 1.4.1 left as shown (off)', unaffected, '2026-11', false, { analytics: false, analyticsPrefilled: false }, false, ['account'], []],
      ['2 1.4.1 ticked', unaffected, '2026-11', false, { analytics: true, analyticsPrefilled: false }, true, ['account', 'analytics'], []],
      ['2 1.4.1 unticked: a withdrawal', unaffected, '2026-11', true, { analytics: false, analyticsPrefilled: true }, false, ['account'], ['analytics']],
      ['3 1.4.0 true grants', unaffected, '2026-11', false, { analytics: true }, true, ['account', 'analytics'], []],
      ['3 1.4.0 false decides nothing', unaffected, '2026-11', true, { analytics: false }, true, ['account'], []],
    ];
    it.each(rows)('%s', async (_name, versions, accepted, flag, body, flagAfter, granted, refused) => {
      const { consent, db } = await make(versions);
      const u = db.addUser({ noticeVersion: accepted, analyticsConsent: flag, adultConfirmedAt: accepted ? new Date() : null });
      const after = await consent.accept(u.id, { noticeVersion: '2027-03', adult: true, ...body }, 'app.notice');
      expect(after.analyticsConsent).toBe(flagAfter);
      expect(lastRecord(db, u.id)).toMatchObject({ granted, refused, noticeVersion: '2027-03', source: 'app.notice' });
    });

    it('1.4.1 box left as shown keeps the flag even when it changed after the screen opened (shown on, stored off → stays off, no grant)', async () => {
      const { consent, db } = await make(unaffected);
      const u = db.addUser({ noticeVersion: '2026-11', analyticsConsent: false });
      const after = await consent.accept(u.id, { noticeVersion: '2027-03', adult: true, analytics: true, analyticsPrefilled: true }, 'app.notice');
      expect(after.analyticsConsent).toBe(false);
      expect(lastRecord(db, u.id)).toMatchObject({ granted: ['account'], refused: [] });
    });

    it('analyticsPrefilled on an asked-afresh acceptance → 409 notice_outdated and no record', async () => {
      const { consent, db } = await make(affected);
      const u = db.addUser({ noticeVersion: '2026-11', analyticsConsent: true });
      await expect(
        consent.accept(u.id, { noticeVersion: '2027-03', adult: true, analytics: true, analyticsPrefilled: true }, 'app.notice'),
      ).rejects.toMatchObject({ status: 409, response: { code: 'notice_outdated' } });
      expect(db.consents).toHaveLength(0);
      expect(db.users[0].analyticsConsent).toBe(true);
    });

    it('sign-up: no analytics → false (written), granted account, refused analytics', async () => {
      const { consent, db } = await make([['2026-11', false]]);
      const u = db.addUser({ noticeVersion: null, adultConfirmedAt: null, analyticsConsent: true });
      const after = await consent.accept(u.id, { noticeVersion: '2026-11', adult: true }, 'app.signup');
      expect(after.analyticsConsent).toBe(false);
      expect(lastRecord(db, u.id)).toMatchObject({ granted: ['account'], refused: ['analytics'], source: 'app.signup' });
    });
  });

  it('analyticsDecision is pure and matches the rule', () => {
    expect(analyticsDecision(true, { analyticsPrefilled: false })).toBe('stale');
    expect(analyticsDecision(false, {})).toEqual({ granted: ['account'], refused: [] });
  });

  it('the DTO accepts analyticsPrefilled and still refuses unknown fields', () => {
    const ok = plainToInstance(NoticeAcceptanceDto, { noticeVersion: '2027-03', adult: true, analytics: false, analyticsPrefilled: true });
    expect(validateSync(ok, { whitelist: true, forbidNonWhitelisted: true })).toHaveLength(0);
    const bad = plainToInstance(NoticeAcceptanceDto, { noticeVersion: '2027-03', adult: true, analyticsPrefiled: true });
    const errors = validateSync(bad, { whitelist: true, forbidNonWhitelisted: true });
    expect(errors.map((e) => e.property)).toEqual(['analyticsPrefiled']);
    const notBool = plainToInstance(NoticeAcceptanceDto, { noticeVersion: '2027-03', adult: true, analyticsPrefilled: 'yes' });
    expect(validateSync(notBool, { whitelist: true, forbidNonWhitelisted: true }).map((e) => e.property)).toEqual(['analyticsPrefilled']);
  });
});

describe('PrivacyService with the database version (§5.4 rows 7–8, §5.13)', () => {
  const open: PrivacyNoticeService[] = [];
  afterEach(async () => {
    while (open.length) await open.pop()!.onModuleDestroy();
  });
  async function svc(versions: [string, Row][] = [['2026-11', {}]], cookieVersions = [1]) {
    const db = new MemoryDb();
    for (const [id, extra] of versions) db.addVersion(id, extra);
    db.cookieVersions = cookieVersions.map((version) => ({ version }));
    const bus = new FakeRedisBus();
    const notice = new PrivacyNoticeService(db as never, { client: bus.client() } as never);
    await notice.onModuleInit();
    open.push(notice);
    const consent = new ConsentService(db as never, notice);
    const redis = { client: bus.client() };
    const privacy = new PrivacyService(db as never, redis as never, consent, notice);
    jest.spyOn(privacy, 'contact').mockResolvedValue({
      officerName: '',
      officerEmail: 'support@stockvirtue.com',
      officerPhone: '',
      legalName: 'Vamigo',
      postalAddress: '',
      responseDays: 30,
    } as never);
    return { db, notice, privacy };
  }

  it('publicInfo: the seed version with no summary; a material version with both', async () => {
    const a = await svc();
    expect(await a.privacy.publicInfo()).toMatchObject({ noticeVersion: '2026-11', noticeChangeSummary: null });
    const b = await svc([
      ['2026-11', {}],
      ['2027-09', { summaryEn: 'We changed X.', summaryHi: 'हमने X बदला।', materialAt: new Date('2027-09-14T04:30:00.000Z') }],
    ]);
    const info = await b.privacy.publicInfo();
    expect(info).toMatchObject({ noticeVersion: '2027-09', noticeChangeSummary: { en: 'We changed X.', hi: 'हमने X बदला।' } });
    expect(info.noticeUpdatedAt.toISOString()).toBe('2027-09-14T04:30:00.000Z');
  });

  it('logWebConsent refuses current + 1 with cookie_version_unknown and keeps current − 1', async () => {
    const { privacy, db } = await svc([['2026-11', {}]], [1, 2]);
    await expect(
      privacy.logWebConsent({ id: 'abcdefgh12', version: 3, analytics: true, advertising: false, source: 'web.banner' }, '1.2.3.4'),
    ).rejects.toMatchObject({ status: 400, response: { code: 'cookie_version_unknown' } });
    await privacy.logWebConsent({ id: 'abcdefgh12', version: 1, analytics: true, advertising: false, source: 'web.banner' }, '1.2.3.4');
    await privacy.logWebConsent({ id: 'abcdefgh12', version: 2, analytics: false, advertising: false, source: 'web.banner' }, '1.2.3.4');
    expect(db.consents.map((c) => c.noticeVersion)).toEqual(['cookies-1', 'cookies-2']);
    // A version started by another process, not yet reloaded here: read from the database first.
    db.cookieVersions.push({ version: 3 });
    await privacy.logWebConsent({ id: 'abcdefgh12', version: 3, analytics: false, advertising: true, source: 'web.settings' }, '1.2.3.4');
    expect(db.consents.at(-1)).toMatchObject({ noticeVersion: 'cookies-3', granted: ['advertising'], refused: ['analytics'] });
  });
});
