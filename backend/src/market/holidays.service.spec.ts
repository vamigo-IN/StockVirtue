import { Logger } from '@nestjs/common';
import { MarketCalendarService } from '../market-display/market-calendar.service';
import {
  CURATED_HOLIDAY_MASTER,
  curatedHolidays,
  parseNseHolidayMaster,
} from './exchange-calendar';
import {
  ExchangeSnapshot,
  HolidaysService,
  missingYear,
  overBundled,
  readSnapshot,
  SAVED_LIST_KEY,
} from './holidays.service';

/// Local only (never pushed). The exchanges' holidays are saved in the
/// database and read by every process; only the API asks NSE, and only for a
/// year the saved list lacks. The portal can fetch or import at any time.

const mockGet = jest.fn();
jest.mock('axios', () => ({
  __esModule: true,
  default: {
    create: () => ({
      get: (url: string, config?: unknown) => mockGet(url, config),
    }),
  },
}));

/** "2026-12-07 09:00" IST → ms. */
const ist = (s: string) => Date.parse(`${s.replace(' ', 'T')}:00+05:30`);
const isoAt = (s: string) => new Date(ist(s)).toISOString();

const IN = 'https://www.nseindia.in';
const COM = 'https://www.nseindia.com';
const PAGE = '/resources/exchange-communication-holidays';
const API = '/api/holiday-master?type=trading';

type Row = { tradingDate: string; description: string };
const ofYear = (rows: Row[], y: string) =>
  rows.filter((r) => r.tradingDate.endsWith(y));
/** NSE's answer in December 2026: this year only (as served on 7 Dec). */
const NSE_2026 = {
  CM: ofYear(CURATED_HOLIDAY_MASTER.CM, '2026'),
  FO: ofYear(CURATED_HOLIDAY_MASTER.FO, '2026'),
  CD: CURATED_HOLIDAY_MASTER.CD,
  COM: CURATED_HOLIDAY_MASTER.COM,
};
/** A holiday NSE declared that the bundled list doesn't have (Tue 29 Dec). */
const DECLARED = { tradingDate: '29-Dec-2026', description: 'Declared holiday' };
const NSE_2026_DECLARED = {
  ...NSE_2026,
  CM: [...NSE_2026.CM, DECLARED],
  FO: [...NSE_2026.FO, DECLARED],
};
/** Once NSE has added next year. */
const REPUBLIC_2027 = { tradingDate: '26-Jan-2027', description: 'Republic Day' };
const NSE_2026_2027 = {
  ...NSE_2026,
  CM: [...NSE_2026.CM, REPUBLIC_2027],
  FO: [...NSE_2026.FO, REPUBLIC_2027],
};

type Answer = { status: number; data?: unknown; headers?: Record<string, unknown> };
let answers: Record<string, Answer>;
/** What NSE (at `origin`) answers: its page sets cookies; its API answers `api`. */
function serve(origin: string, api: Answer) {
  answers[`${origin}${PAGE}`] = {
    status: 200,
    data: '<html></html>',
    headers: { 'set-cookie': ['nsit=abc; Path=/; HttpOnly', 'nseappid=xyz; Path=/'] },
  };
  answers[`${origin}${API}`] = api;
}
/** The hosts asked for the list, in order. */
const listRequests = () =>
  mockGet.mock.calls
    .map(([url]) => String(url))
    .filter((url) => url.endsWith(API))
    .map((url) => new URL(url).hostname);

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
type SavedRow = { key: string; value: unknown; version: number };
/** site_config and the portal's entries; shared by the processes of a test. */
function fakeDb() {
  const db = {
    row: null as SavedRow | null,
    siteConfig: {
      findUnique: async ({ where }: { where: { key: string } }) =>
        db.row && db.row.key === where.key ? clone(db.row) : null,
      upsert: async (args: {
        create: { key: string; value: unknown };
        update: { value: unknown };
      }) => {
        db.row = db.row
          ? { ...db.row, value: clone(args.update.value), version: db.row.version + 1 }
          : { key: args.create.key, value: clone(args.create.value), version: 1 };
        return clone(db.row);
      },
    },
    marketCalendarEntry: { findMany: async () => [] },
  };
  return db;
}
const fakeRedis = (legacy: unknown) => ({
  client: { get: async () => (legacy ? JSON.stringify(legacy) : null) },
});

type Inside = {
  syncing: Promise<unknown> | null;
  autoSync(): Promise<void>;
  reload(): Promise<void>;
};
const inside = (s: HolidaysService) => s as unknown as Inside;
const started: HolidaysService[] = [];
/** One process starting: the API (auto-fetch) or the worker. */
async function start(
  db: ReturnType<typeof fakeDb>,
  opts: { api: boolean; legacy?: unknown },
): Promise<HolidaysService> {
  const svc = new HolidaysService(
    fakeRedis(opts.legacy) as never,
    db as never,
    opts.api,
  );
  started.push(svc);
  await svc.onModuleInit();
  await inside(svc).syncing; // its start-up fetch, if it made one
  return svc;
}
const at = (s: string) =>
  jest.useFakeTimers({
    now: ist(s),
    doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'],
  });

describe('missingYear', () => {
  const nse = (...nseYears: number[]) => ({ source: 'nse' as const, nseYears });

  it("wants this year until NSE's list has it", () => {
    const now = ist('2026-12-07 10:00');
    expect(missingYear({ source: 'curated', nseYears: [] }, now)).toBe(2026);
    expect(missingYear(nse(2025), now)).toBe(2026);
    expect(missingYear(nse(2026), now)).toBeNull();
    // Only a list from NSE counts, whatever years it names.
    expect(missingYear({ source: 'curated', nseYears: [2026] }, now)).toBe(2026);
  });

  it('wants next year from 15 December (IST), when NSE publishes it', () => {
    expect(missingYear(nse(2026), ist('2026-12-14 23:59'))).toBeNull();
    expect(missingYear(nse(2026), ist('2026-12-15 00:00'))).toBe(2027);
    expect(missingYear(nse(2026, 2027), ist('2026-12-31 12:00'))).toBeNull();
    expect(missingYear(nse(2026, 2027), ist('2027-06-01 12:00'))).toBeNull();
    expect(missingYear(nse(2026), ist('2027-01-01 00:00'))).toBe(2027);
  });
});

describe('readSnapshot and overBundled', () => {
  const nse2026 = parseNseHolidayMaster(NSE_2026)!;

  it('reads lists saved before nseYears, lastError and checkedAt existed', () => {
    const legacy = clone({ ...nse2026, source: 'nse', fetchedAt: '2026-11-06T04:00:00.000Z' });
    expect(readSnapshot(legacy)).toMatchObject({
      source: 'nse',
      fetchedAt: '2026-11-06T04:00:00.000Z',
      checkedAt: null,
      lastError: null,
      nseYears: [2026],
    });
    expect(readSnapshot({ ...legacy, source: 'curated' })!.nseYears).toEqual([]);
  });

  it("refuses what isn't a holiday list", () => {
    expect(readSnapshot(null)).toBeNull();
    expect(readSnapshot('list')).toBeNull();
    expect(readSnapshot({ holidays: [], specials: [], source: 'nse' })).toBeNull();
    expect(readSnapshot({ ...nse2026, source: 'bse' })).toBeNull();
  });

  it("a saved bundled list (a failed fetch's record) gives way to this build's", () => {
    const stale: ExchangeSnapshot = {
      holidays: [{ date: '2026-01-26', segment: 'EQ', name: 'Republic Day' }],
      specials: [],
      source: 'curated',
      fetchedAt: null,
      checkedAt: '2026-12-07T03:30:00.000Z',
      lastError: 'HTTP 403',
      nseYears: [],
    };
    const used = overBundled(stale);
    expect(used.holidays).toEqual(curatedHolidays().holidays);
    expect(used).toMatchObject({ checkedAt: stale.checkedAt, lastError: 'HTTP 403' });
  });

  it("NSE's saved years win; the bundled list fills the years they lack", () => {
    const only2027 = parseNseHolidayMaster({ CM: [REPUBLIC_2027] })!;
    const used = overBundled({
      ...only2027,
      source: 'nse',
      fetchedAt: 'x',
      checkedAt: 'x',
      lastError: null,
      nseYears: [2027],
    });
    const eq = used.holidays.filter((h) => h.segment === 'EQ');
    expect(eq.filter((h) => h.date.startsWith('2027'))).toHaveLength(1);
    expect(eq.some((h) => h.date === '2026-11-10')).toBe(true);
  });
});

describe('HolidaysService: saved once a year, read by every process', () => {
  beforeEach(() => {
    answers = {};
    mockGet.mockReset();
    mockGet.mockImplementation(async (url: string) => {
      const answer = answers[url];
      if (!answer) throw new Error('getaddrinfo ENOTFOUND');
      return { headers: {}, ...answer };
    });
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => {
    for (const s of started.splice(0)) s.onModuleDestroy();
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it("the API's first start reads NSE (nseindia.in, with the page's cookies) and saves it", async () => {
    at('2026-12-07 09:00');
    serve(IN, { status: 200, data: NSE_2026_DECLARED });
    const db = fakeDb();
    const api = await start(db, { api: true });

    expect(listRequests()).toEqual(['www.nseindia.in']);
    const [, config] = mockGet.mock.calls.find(([url]) => String(url).endsWith(API))!;
    expect((config as { headers: Record<string, string> }).headers).toMatchObject({
      Cookie: 'nsit=abc; nseappid=xyz',
      Referer: `${IN}${PAGE}`,
    });
    expect(db.row!.key).toBe(SAVED_LIST_KEY);
    expect(readSnapshot(db.row!.value)).toMatchObject({
      source: 'nse',
      fetchedAt: isoAt('2026-12-07 09:00'),
      checkedAt: isoAt('2026-12-07 09:00'),
      lastError: null,
      nseYears: [2026],
    });
    // NSE's list is what the calendar uses: its declared holiday is shut.
    expect(api.getCachedHolidayDates().has('2026-12-29')).toBe(true);
  });

  it('restarts and the worker read the saved list and never ask NSE', async () => {
    at('2026-12-07 09:00');
    serve(IN, { status: 200, data: NSE_2026_DECLARED });
    const db = fakeDb();
    await start(db, { api: true });
    mockGet.mockClear();

    jest.setSystemTime(ist('2026-12-07 14:00'));
    const restarted = await start(db, { api: true });
    const worker = await start(db, { api: false });
    expect(mockGet).not.toHaveBeenCalled();
    for (const s of [restarted, worker]) {
      expect(s.inputs().exchange).toMatchObject({ source: 'nse', nseYears: [2026] });
      expect(s.getCachedHolidayDates().has('2026-12-29')).toBe(true);
    }
  });

  it("the worker doesn't fetch even when the saved list lacks this year", async () => {
    at('2026-12-07 09:00');
    serve(IN, { status: 200, data: NSE_2026 });
    const db = fakeDb();
    const worker = await start(db, { api: false });
    expect(mockGet).not.toHaveBeenCalled();
    expect(db.row).toBeNull();
    expect(worker.inputs().exchange.source).toBe('curated');
    // ...and picks up the API's save on its next reload.
    await start(db, { api: true });
    await inside(worker).reload();
    expect(worker.inputs().exchange.source).toBe('nse');
  });

  it('asks nseindia.com when nseindia.in fails', async () => {
    at('2026-12-07 09:00');
    serve(IN, { status: 403, data: 'Access Denied' });
    serve(COM, { status: 200, data: NSE_2026 });
    const db = fakeDb();
    const api = await start(db, { api: true });
    expect(listRequests()).toEqual(['www.nseindia.in', 'www.nseindia.com']);
    expect(api.inputs().exchange).toMatchObject({ source: 'nse', lastError: null });
  });

  it('when NSE refuses: the bundled list stays, the reason is saved, and it retries daily, not per restart', async () => {
    at('2026-12-07 09:00');
    serve(IN, { status: 403, data: 'Access Denied' });
    serve(COM, { status: 200, data: '<!DOCTYPE html><html>Checking your browser</html>' });
    const db = fakeDb();
    const api = await start(db, { api: true });

    const why =
      'www.nseindia.in: HTTP 403: NSE refused the request (it blocks many cloud servers); ' +
      'www.nseindia.com: the answer was a web page, not the list (a bot check?)';
    expect(api.inputs().exchange).toMatchObject({
      source: 'curated',
      checkedAt: isoAt('2026-12-07 09:00'),
      lastError: why,
    });
    expect(api.getCachedHolidayDates().has('2026-11-10')).toBe(true);
    expect(readSnapshot(db.row!.value)).toMatchObject({ source: 'curated', lastError: why });

    // A restart the same day doesn't ask again.
    mockGet.mockClear();
    jest.setSystemTime(ist('2026-12-07 18:00'));
    await start(db, { api: true });
    expect(mockGet).not.toHaveBeenCalled();

    // The portal's button asks at any time, and says why it failed.
    const manual = await api.syncExchange();
    expect(manual).toMatchObject({ ok: false, source: 'curated' });
    expect(manual.message).toBe(`NSE's list couldn't be read (${why}). The bundled list stays.`);

    // A day after the last try, the API tries again by itself.
    mockGet.mockClear();
    serve(IN, { status: 200, data: NSE_2026 });
    jest.setSystemTime(ist('2026-12-08 18:05'));
    const next = await start(db, { api: true });
    expect(listRequests()).toEqual(['www.nseindia.in']);
    expect(next.inputs().exchange).toMatchObject({ source: 'nse', lastError: null });
  });

  it('from 15 December it looks for next year weekly, until NSE publishes it', async () => {
    at('2026-12-07 09:00');
    serve(IN, { status: 200, data: NSE_2026 });
    const db = fakeDb();
    const api = await start(db, { api: true });
    const tick = async (when: string) => {
      mockGet.mockClear();
      jest.setSystemTime(ist(when));
      await inside(api).autoSync();
      return listRequests().length;
    };

    expect(await tick('2026-12-14 09:00')).toBe(0); // nothing missing yet
    expect(await tick('2026-12-15 09:00')).toBe(1); // 2027 wanted; NSE has only 2026
    expect(api.inputs().exchange.nseYears).toEqual([2026]);
    expect(await tick('2026-12-20 09:00')).toBe(0); // less than a week since
    serve(IN, { status: 200, data: NSE_2026_2027 });
    expect(await tick('2026-12-22 09:00')).toBe(1);
    expect(api.inputs().exchange.nseYears).toEqual([2026, 2027]);
    expect((await api.getHolidays()).holidays).toContainEqual({
      date: '2027-01-26',
      name: 'Republic Day',
    });
    expect(await tick('2027-01-05 09:00')).toBe(0); // both years saved
    expect(await tick('2027-12-14 09:00')).toBe(0);
  });

  it("imports the file the owner saved from NSE's site, and refuses anything else", async () => {
    at('2026-12-07 09:00');
    serve(IN, { status: 403 });
    serve(COM, { status: 403 });
    const db = fakeDb();
    const api = await start(db, { api: true });
    const worker = await start(db, { api: false });

    const bad = await api.importNseList({ hello: 'world' });
    expect(bad.ok).toBe(false);
    expect(bad.message).toContain("That file isn't NSE's holiday list");
    expect(api.inputs().exchange.source).toBe('curated');

    const good = await api.importNseList(clone(NSE_2026_DECLARED));
    expect(good.ok).toBe(true);
    expect(good.message).toMatch(/^Imported \d+ holidays from NSE's list \(2026\)\.$/);
    expect(readSnapshot(db.row!.value)).toMatchObject({
      source: 'nse',
      nseYears: [2026],
      lastError: null,
    });
    await inside(worker).reload();
    expect(worker.getCachedHolidayDates().has('2026-12-29')).toBe(true);
  });

  it("carries the list Redis kept over to the database (the API writes it, the worker doesn't)", async () => {
    at('2026-12-07 09:00');
    const legacy = clone({
      ...parseNseHolidayMaster(NSE_2026_DECLARED)!,
      source: 'nse',
      fetchedAt: '2026-11-06T04:00:00.000Z',
    });
    const db = fakeDb();
    const worker = await start(db, { api: false, legacy });
    expect(worker.inputs().exchange.source).toBe('nse');
    expect(db.row).toBeNull();

    await start(db, { api: true, legacy });
    expect(mockGet).not.toHaveBeenCalled(); // it has this year: no fetch
    expect(readSnapshot(db.row!.value)).toMatchObject({
      source: 'nse',
      fetchedAt: '2026-11-06T04:00:00.000Z',
      nseYears: [2026],
    });
  });

  it("a failed fetch's saved record doesn't freeze the bundled list", async () => {
    at('2026-12-07 09:00');
    const db = fakeDb();
    db.row = {
      key: SAVED_LIST_KEY,
      version: 3,
      value: {
        holidays: [{ date: '2026-01-26', segment: 'EQ', name: 'Republic Day' }],
        specials: [],
        source: 'curated',
        fetchedAt: null,
        checkedAt: isoAt('2026-12-07 08:00'),
        lastError: 'HTTP 403',
      },
    };
    const worker = await start(db, { api: false });
    expect(worker.getCachedHolidayDates().has('2026-11-10')).toBe(true);
    expect(worker.inputs().exchange.lastError).toBe('HTTP 403');
  });

  it('one fetch at a time', async () => {
    at('2026-12-07 09:00');
    serve(IN, { status: 200, data: NSE_2026 });
    const db = fakeDb();
    const api = await start(db, { api: true });
    mockGet.mockClear();
    const [a, b] = await Promise.all([api.syncExchange(), api.syncExchange()]);
    expect(listRequests()).toEqual(['www.nseindia.in']);
    expect(a).toBe(b);
    expect(a.message).toMatch(/^Saved \d+ holidays from NSE's list \(2026\)\.$/);
  });

  it('the portal shows what was saved, why a fetch failed and where the file is; an import fixes it', async () => {
    at('2026-12-07 09:00');
    serve(IN, { status: 403 });
    serve(COM, { status: 403 });
    const db = fakeDb();
    const api = await start(db, { api: true });
    const audit = { record: jest.fn(async () => undefined) };
    const cache = { invalidate: jest.fn(async () => undefined) };
    const portal = new MarketCalendarService(
      db as never,
      audit as never,
      api,
      cache as never,
      { now: () => Date.now() } as never,
    );

    expect((await portal.overview()).synced).toMatchObject({
      source: 'curated',
      dataUrl: 'https://www.nseindia.in/api/holiday-master?type=trading',
      lastError: expect.stringContaining('HTTP 403: NSE refused the request'),
      years: [],
      missingYear: 2026,
    });

    const staff = { userId: 'staff-1', email: 'staff@example.test' };
    const result = await portal.importList(staff as never, clone(NSE_2026), {} as never);
    expect(result.ok).toBe(true);
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'market.calendar.import' }),
    );
    expect(cache.invalidate).toHaveBeenCalledTimes(1);
    expect((await portal.overview()).synced).toMatchObject({
      source: 'nse',
      lastError: null,
      years: [2026],
      missingYear: null,
    });
  });
});
