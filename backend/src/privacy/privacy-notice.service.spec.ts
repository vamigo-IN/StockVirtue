import { Logger } from '@nestjs/common';
import {
  analyticsChangedIn,
  NOTICE_BACKSTOP_MS,
  NOTICE_CHANNEL,
  NOTICE_GATE_KEY,
  NOTICE_GEN_KEY,
  parseGate,
  PrivacyNoticeService,
} from './privacy-notice.service';
import { SEED_NOTICE_VERSION } from './privacy.constants';
import { FakeRedisBus, flush, MemoryDb } from './w7-fakes.testspec';

// W7 addendum §5.4, §10.1 (privacy-notice.service.spec.ts).
Logger.overrideLogger(false);
function make(db = new MemoryDb(), bus = new FakeRedisBus()) {
  const svc = new PrivacyNoticeService(db as never, { client: bus.client() } as never);
  return { db, bus, svc };
}

describe('PrivacyNoticeService (§5.4)', () => {
  const services: PrivacyNoticeService[] = [];
  afterEach(async () => {
    while (services.length) await services.pop()!.onModuleDestroy();
    jest.useRealTimers();
  });
  const boot = async (db?: MemoryDb, bus?: FakeRedisBus) => {
    const m = make(db, bus);
    await m.svc.onModuleInit();
    services.push(m.svc);
    return m;
  };

  it('loads the newest version, the cookie version and the gate at boot', async () => {
    const db = new MemoryDb();
    db.addVersion('2026-11', { announce: false });
    db.addVersion('2027-03', { summaryEn: 'We added a recipient.', summaryHi: 'हमने…', materialAt: new Date('2027-03-14T05:00:00Z') });
    db.cookieVersions.push({ version: 1 }, { version: 2 });
    db.siteConfigs.push({ key: NOTICE_GATE_KEY, value: { enabled: true, playConfirmedAt: '2027-03-20T00:00:00.000Z' }, updatedById: 's1', updatedAt: new Date() });
    const { svc } = await boot(db);
    expect(svc.current()).toMatchObject({ version: '2027-03', summaryEn: 'We added a recipient.', announce: true });
    expect(svc.all().map((v) => v.version)).toEqual(['2026-11', '2027-03']);
    expect(svc.cookieVersion()).toBe(2);
    expect(svc.gateSwitch()).toMatchObject({ enabled: true, playConfirmedAt: '2027-03-20T00:00:00.000Z', updatedById: 's1' });
  });

  it('an empty table falls back to the seed version, and boot continues', async () => {
    const { svc } = await boot(new MemoryDb());
    expect(svc.current().version).toBe(SEED_NOTICE_VERSION);
    expect(svc.current().announce).toBe(false);
    expect(svc.cookieVersion()).toBe(1);
    expect(svc.gateSwitch().enabled).toBe(false);
  });

  it('a missing table (P2021) logs once, uses SEED_NOTICE_VERSION, and boot continues', async () => {
    const db = new MemoryDb();
    db.tablesMissing = true;
    const m = make(db);
    const errors = jest.spyOn((m.svc as unknown as { logger: { error: (s: string) => void } }).logger, 'error').mockImplementation(() => undefined);
    await m.svc.onModuleInit();
    services.push(m.svc);
    await m.svc.reload('again');
    expect(m.svc.current().version).toBe('2026-11');
    expect(m.svc.cookieVersion()).toBe(1);
    expect(errors).toHaveBeenCalledTimes(1);
    expect(errors.mock.calls[0][0]).toMatch(/site_cms migration not applied/);
    // Inside a transaction it doesn't query a missing table (that would abort it).
    const tx = new MemoryDb();
    tx.tablesMissing = true;
    await expect(m.svc.currentFromDb(tx as never)).resolves.toMatchObject({ version: '2026-11' });
  });

  it('reloads when privacy:notice:gen changes (the 5 s poll) and fires onChange once', async () => {
    const db = new MemoryDb();
    db.addVersion('2026-11');
    const { svc, bus } = await boot(db);
    const changes: string[] = [];
    svc.onChange((c) => changes.push(`${c.version}/${c.cookieVersion}/${c.gateEnabled}/${c.reason}`));
    db.addVersion('2027-03');
    await svc.tick(); // same generation: nothing
    expect(svc.current().version).toBe('2026-11');
    bus.keys.set(NOTICE_GEN_KEY, '1');
    await svc.tick();
    expect(svc.current().version).toBe('2027-03');
    await svc.tick(); // no new generation: no reload, no event
    bus.keys.set(NOTICE_GEN_KEY, '2'); // a generation with nothing new: no event
    await svc.tick();
    expect(changes).toEqual(['2027-03/1/false/generation']);
  });

  it('reloads at once on the privacy:notice:changed message', async () => {
    const db = new MemoryDb();
    db.addVersion('2026-11');
    const bus = new FakeRedisBus();
    const a = await boot(db, bus);
    const b = await boot(db, bus);
    const seen: string[] = [];
    b.svc.onChange((c) => seen.push(c.version));
    db.addVersion('2027-03');
    await a.svc.reload('publish');
    await a.svc.broadcast();
    await flush();
    expect(b.svc.current().version).toBe('2027-03');
    expect(seen).toEqual(['2027-03']);
    expect(bus.keys.get(NOTICE_GEN_KEY)).toBe('1');
  });

  it('falls back to the database every 5 minutes when Redis is down', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
    const db = new MemoryDb();
    db.addVersion('2026-11');
    const { svc, bus } = await boot(db);
    bus.down = true;
    db.addVersion('2027-03');
    await svc.tick();
    expect(svc.current().version).toBe('2026-11');
    jest.setSystemTime(Date.now() + NOTICE_BACKSTOP_MS + 1);
    await svc.tick();
    expect(svc.current().version).toBe('2027-03');
  });

  it('applyGate changes this process at once and fires onChange', async () => {
    const { svc } = await boot();
    const seen: boolean[] = [];
    svc.onChange((c) => seen.push(c.gateEnabled));
    svc.applyGate({ enabled: true, playConfirmedAt: null, updatedById: null, updatedAt: null });
    svc.applyGate({ enabled: true, playConfirmedAt: null, updatedById: null, updatedAt: null });
    svc.applyGate({ enabled: false, playConfirmedAt: null, updatedById: null, updatedAt: null });
    expect(seen).toEqual([true, false]);
  });

  it('cookieVersion() is the newest row, 1 when empty or missing', async () => {
    const db = new MemoryDb();
    const { svc } = await boot(db);
    expect(svc.cookieVersion()).toBe(1);
    db.cookieVersions.push({ version: 1 }, { version: 3 }, { version: 2 });
    await svc.reload('x');
    expect(svc.cookieVersion()).toBe(3);
    await expect(svc.cookieVersionFromDb()).resolves.toBe(3);
    db.tablesMissing = true;
    await expect(svc.cookieVersionFromDb()).resolves.toBe(1);
  });

  it('subscribes to the channel and stops on destroy', async () => {
    const bus = new FakeRedisBus();
    const { svc } = make(new MemoryDb(), bus);
    await svc.onModuleInit();
    expect(await bus.client().publish(NOTICE_CHANNEL, 'x')).toBe(1);
    await svc.onModuleDestroy();
    expect(await bus.client().publish(NOTICE_CHANNEL, 'x')).toBe(0);
  });
});

describe('analyticsChangedSince (W7 decision 3, §5.12)', () => {
  const v = (version: string, seq: number, affectsAnalytics = false) => ({ version, seq, affectsAnalytics });
  it('null or unknown accepted version → true', () => {
    expect(analyticsChangedIn([v('2026-11', 1)], null)).toBe(true);
    expect(analyticsChangedIn([v('2026-11', 1)], undefined)).toBe(true);
    expect(analyticsChangedIn([v('2026-11', 1)], '2025-01')).toBe(true);
  });
  it('two later versions, one affecting analytics → true; none → false', () => {
    const list = [v('2026-11', 1), v('2027-03', 2, false), v('2027-09', 3, true)];
    expect(analyticsChangedIn(list, '2026-11')).toBe(true);
    expect(analyticsChangedIn(list, '2027-03')).toBe(true);
    expect(analyticsChangedIn(list, '2027-09')).toBe(false);
    expect(analyticsChangedIn([v('2026-11', 1), v('2027-03', 2), v('2027-09', 3)], '2026-11')).toBe(false);
  });
  it('an earlier version that affected analytics does not count', () => {
    expect(analyticsChangedIn([v('2026-11', 1, true), v('2027-03', 2)], '2026-11')).toBe(false);
  });
});

describe('parseGate (§5.11.6)', () => {
  it('no row, or anything odd, is off', () => {
    expect(parseGate(null).enabled).toBe(false);
    expect(parseGate({ value: 'on', updatedById: null, updatedAt: new Date() }).enabled).toBe(false);
    expect(parseGate({ value: { enabled: 'true' }, updatedById: null, updatedAt: new Date() }).enabled).toBe(false);
    expect(parseGate({ value: { enabled: true }, updatedById: null, updatedAt: new Date() }).enabled).toBe(true);
  });
});
