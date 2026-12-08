import { Logger } from '@nestjs/common';
import { ConsentService } from './consent.service';
import { NOTICE_REQUIRED_MESSAGE, NoticeGateService, PLAY_CONFIRMATION } from './notice-gate.service';
import { NOTICE_GATE_KEY, PrivacyNoticeService } from './privacy-notice.service';
import { ADMIN, CHIEF, CLIENT, FakeRedisBus, fakeConfig, flush, MemoryDb, type Row, VIEWER } from './w7-fakes.testspec';

// W7 decision 2, addendum §5.11, §10.1 (notice-gate.service.spec.ts).
Logger.overrideLogger(false);

/** mobile/lib/core/error_mapper.dart:113-126 (_looksTechnical), copied. */
function looksTechnical(s: string): boolean {
  const t = s.trim();
  if (!t) return true;
  if (t.startsWith('{') || t.startsWith('[')) return true;
  if (t.includes('Exception') || t.includes('\n')) return true;
  if (/^[A-Z][A-Z0-9_]{3,}$/.test(t)) return true;
  if (/^(bad request|unauthorized|forbidden|not found|conflict|internal server error|service unavailable)$/i.test(t)) return true;
  return false;
}

describe('NoticeGateService (§5.11)', () => {
  const open: PrivacyNoticeService[] = [];
  afterEach(async () => {
    while (open.length) await open.pop()!.onModuleDestroy();
  });

  async function instance(db: MemoryDb, bus: FakeRedisBus, disabled = false) {
    const notice = new PrivacyNoticeService(db as never, { client: bus.client() } as never);
    await notice.onModuleInit();
    open.push(notice);
    const consent = new ConsentService(db as never, notice);
    const audits: Row[] = [];
    const audit = { record: async (e: Row) => void audits.push(e) };
    const gate = new NoticeGateService(notice, consent, db as never, audit as never, fakeConfig({ privacy: { noticeGateDisabled: disabled } }) as never);
    return { gate, notice, audits };
  }
  async function setup(opts: { row?: boolean; disabled?: boolean } = {}) {
    const db = new MemoryDb();
    db.addVersion('2026-11');
    db.addVersion('2027-03');
    if (opts.row) db.siteConfigs.push({ key: NOTICE_GATE_KEY, value: { enabled: true, playConfirmedAt: 'x' }, updatedById: null, updatedAt: new Date() });
    const bus = new FakeRedisBus();
    const a = await instance(db, bus, opts.disabled);
    return { db, bus, ...a };
  }
  const outdated = { noticeVersion: '2026-11', adultConfirmedAt: new Date() };
  const current = { noticeVersion: '2027-03', adultConfirmedAt: new Date() };
  const noAdult = { noticeVersion: '2027-03', adultConfirmedAt: null };

  it('is off by default: no site_config row', async () => {
    const { gate, db } = await setup();
    expect(db.siteConfigs).toHaveLength(0);
    expect(gate.on()).toBe(false);
    expect(gate.blocks(outdated as never)).toBe(false);
    expect(() => gate.assertOpen(outdated as never)).not.toThrow();
    expect((await gate.view(VIEWER)).enabled).toBe(false);
  });

  it('PRIVACY_NOTICE_GATE_DISABLED wins over an "on" row', async () => {
    const { gate } = await setup({ row: true, disabled: true });
    expect(gate.forcedOff()).toBe(true);
    expect(gate.on()).toBe(false);
    expect(gate.blocks(outdated as never)).toBe(false);
    const v = await gate.view(VIEWER);
    expect(v).toMatchObject({ enabled: true, forcedOff: true, on: false });
    await expect(gate.set(CHIEF, { enabled: true, playConfirmed: true }, CLIENT)).rejects.toMatchObject({ status: 409, response: { code: 'gate_forced_off' } });
    await expect(gate.set(CHIEF, { enabled: false }, CLIENT)).resolves.toBeTruthy();
  });

  it('blocks() truth table: switch × needsNotice × no 18+', async () => {
    const off = await setup();
    const on = await setup({ row: true });
    for (const [user, needs] of [[outdated, true], [current, false], [noAdult, true]] as const) {
      expect(off.gate.blocks(user as never)).toBe(false);
      expect(on.gate.blocks(user as never)).toBe(needs);
    }
  });

  it('the 403 body: status, code, currentNoticeVersion, minAppVersion and a message the app shows as written', async () => {
    const { gate } = await setup({ row: true });
    let err: { getStatus(): number; getResponse(): Row } | null = null;
    try {
      gate.assertOpen(outdated as never);
    } catch (e) {
      err = e as never;
    }
    expect(err).not.toBeNull();
    expect(err!.getStatus()).toBe(403);
    expect(err!.getResponse()).toEqual({
      message: NOTICE_REQUIRED_MESSAGE,
      code: 'notice_required',
      currentNoticeVersion: '2027-03',
      minAppVersion: '1.4.0',
    });
    expect(looksTechnical(NOTICE_REQUIRED_MESSAGE)).toBe(false);
    expect(NOTICE_REQUIRED_MESSAGE).toContain('stockvirtue.com/privacy/requests');
    expect(NOTICE_REQUIRED_MESSAGE).not.toMatch(/updated/i);
  });

  it('PUT on without playConfirmed → 400 gate_confirmation_required; only Super Admins may switch', async () => {
    const { gate, audits } = await setup();
    await expect(gate.set(CHIEF, { enabled: true }, CLIENT)).rejects.toMatchObject({ status: 400, response: { code: 'gate_confirmation_required' } });
    await expect(gate.set(CHIEF, { enabled: true, playConfirmed: false }, CLIENT)).rejects.toMatchObject({ status: 400 });
    await expect(gate.set(ADMIN, { enabled: true, playConfirmed: true }, CLIENT)).rejects.toMatchObject({ status: 403 });
    await expect(gate.set(VIEWER, { enabled: false }, CLIENT)).rejects.toMatchObject({ status: 403 });
    expect(audits).toHaveLength(0);
    await expect(gate.view(VIEWER)).resolves.toBeTruthy();
    await expect(gate.view(ADMIN)).resolves.toBeTruthy();
  });

  it('on and off write one audit row each, with the counts and the Play words', async () => {
    const { gate, audits, db } = await setup();
    db.addUser({ noticeVersion: '2026-11' });
    db.addUser({ noticeVersion: null, adultConfirmedAt: null, lastLoginAt: new Date('2026-01-01') });
    db.addUser({ noticeVersion: '2027-03' });
    db.addUser({ noticeVersion: '2026-11', status: 'DELETED' });
    const on = await gate.set(CHIEF, { enabled: true, playConfirmed: true }, CLIENT);
    expect(on.gate).toMatchObject({ enabled: true, on: true, version: '2027-03', wouldBlock: { active: 2, recent: 1 } });
    expect(on.gate.playConfirmedAt).toEqual(expect.any(String));
    const off = await gate.set(CHIEF, { enabled: false }, CLIENT);
    expect(off.gate).toMatchObject({ enabled: false, on: false, playConfirmedAt: null });
    expect(audits.map((a) => a.action)).toEqual(['privacy.gate.on', 'privacy.gate.off']);
    expect(audits[0]).toMatchObject({
      entityType: 'SiteConfig',
      entityId: 'privacy.notice-gate',
      meta: { version: '2027-03', wouldBlock: { active: 2, recent: 1 }, playConfirmed: PLAY_CONFIRMATION },
    });
    expect(audits[1].meta.playConfirmed).toBeUndefined();
    expect(db.siteConfigs[0]).toMatchObject({ key: 'privacy.notice-gate', value: { enabled: false, playConfirmedAt: null }, updatedById: 'staff-chief' });
  });

  it('off in this process opens the very next assertOpen; another instance follows on the Redis message', async () => {
    const s = await setup();
    const other = await instance(s.db, s.bus);
    await s.gate.set(CHIEF, { enabled: true, playConfirmed: true }, CLIENT);
    await flush();
    expect(() => s.gate.assertOpen(outdated as never)).toThrow();
    expect(() => other.gate.assertOpen(outdated as never)).toThrow();
    await s.gate.set(CHIEF, { enabled: false }, CLIENT);
    expect(() => s.gate.assertOpen(outdated as never)).not.toThrow(); // no await in between
    await flush();
    expect(() => other.gate.assertOpen(outdated as never)).not.toThrow();
  });

  it('with Redis messages dropped, another instance follows on its next generation poll', async () => {
    const s = await setup();
    const other = await instance(s.db, s.bus);
    s.bus.dropMessages = true;
    await s.gate.set(CHIEF, { enabled: true, playConfirmed: true }, CLIENT);
    await flush();
    expect(other.gate.on()).toBe(false);
    await other.notice.tick();
    expect(other.gate.on()).toBe(true);
  });

  it('the news-push audience clause is empty while off and names the current version while on', async () => {
    const off = await setup();
    expect(off.gate.audienceClause().sql).toBe('');
    const on = await setup({ row: true });
    const clause = on.gate.audienceClause();
    expect(clause.sql).toBe('AND u."noticeVersion" = ? AND u."adultConfirmedAt" IS NOT NULL');
    expect(clause.values).toEqual(['2027-03']);
  });
});
