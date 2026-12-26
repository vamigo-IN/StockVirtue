import {
  Inject,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import type { MarketCalendarEntry, Prisma } from '@prisma/client';
import axios from 'axios';
import {
  addDays,
  CalendarEntry,
  istDate,
  isMarketSegment,
  MarketCalendar,
} from '../common/market-calendar';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import {
  combineNseHolidayMasters,
  curatedHolidays,
  ExchangeHolidaySet,
  mergeHolidaySets,
  NSE_HOLIDAY_MASTER_PATH,
  NSE_HOLIDAYS_PAGE_PATH,
  NSE_ORIGINS,
  nseHolidayMasterPath,
  parseNseHolidayMaster,
} from './exchange-calendar';

export interface MarketHoliday {
  date: string; // "YYYY-MM-DD"
  name: string;
}

/** The answer of GET /market/holidays, which installed apps read. */
export interface HolidaysPayload {
  source: 'nse' | 'curated';
  fetchedAt: string;
  holidays: MarketHoliday[];
}

/** The exchanges' holidays as last read from NSE, saved in the database. */
export interface ExchangeSnapshot extends ExchangeHolidaySet {
  source: 'nse' | 'curated';
  /** When NSE's list was last read or imported; null while the bundled list is in use. */
  fetchedAt: string | null;
  /** When a fetch was last tried. */
  checkedAt: string | null;
  /** Why the last try failed; null after a good one. */
  lastError: string | null;
  /** The years NSE's list has given equity holidays for. */
  nseYears: number[];
}

export interface SyncResult {
  ok: boolean;
  source: 'nse' | 'curated';
  fetchedAt: string | null;
  checkedAt: string | null;
  holidays: number;
  message: string;
}

/**
 * Provided (true) by the API's MarketModule: that process fetches NSE's list
 * when a year is missing from the saved one. Other processes (the worker)
 * only read the saved list.
 */
export const HOLIDAYS_AUTO_FETCH = Symbol('HOLIDAYS_AUTO_FETCH');

/** The saved list's row in site_config. */
export const SAVED_LIST_KEY = 'market.exchange-holidays';
/** Where the list was kept before the database; read once to carry it over. */
const LEGACY_REDIS_KEY = 'market:calendar:exchange:v2';
/** NSE publishes the next year's list in mid-December (MM-DD). */
const NEXT_YEAR_FROM = '12-15';
/**
 * While a year is missing (this year, or next year from mid-December), an
 * automatic try at most this often. NSE publishes on no fixed day (2027's
 * list was up by 24 Dec 2026), so a weekly try could miss it for days.
 */
const RETRY_MS = 24 * 60 * 60 * 1000;
/** How often the API looks for a missing year. No request unless one is. */
const AUTO_CHECK_MS = 6 * 60 * 60 * 1000;
/** Other processes pick up a new list and portal changes within this. */
const RELOAD_MS = 5 * 60 * 1000;
/** Portal entries this far back stay loaded (look-backs, this year's list). */
const ENTRIES_FROM_DAYS = 400;
const FETCH_TIMEOUT_MS = 15_000;
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/126.0 Safari/537.36';

/**
 * The market calendar (common/market-calendar.ts) for this process: the
 * exchanges' holidays per segment, the special sessions their data
 * announces, and the entries the owner keeps in the portal.
 *
 * The exchanges' holidays come from NSE's holiday master, saved in the
 * database (site_config) so every process and restart uses the same list,
 * else the bundled list. NSE publishes a year's list once, in December, so
 * it isn't fetched again and again: the API fetches it (this year's and next
 * year's) only when the saved list has nothing for this year or, from 15
 * December, for next year, daily while that lasts. The portal can fetch it
 * any time, or import the file from NSE's site when NSE refuses the server.
 * A holiday NSE declares mid-year is entered in the portal (or fetched).
 *
 * Hot paths stay synchronous: `getCachedHolidayDates()` hands out the
 * in-memory calendar, which the order engine and the tick watcher consult on
 * every order and tick. It is never empty of holidays: the bundled list is
 * there from the first instant, before the database or NSE answer.
 */
@Injectable()
export class HolidaysService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(HolidaysService.name);
  private exchange: ExchangeSnapshot = bundledSnapshot();
  private savedVersion: number | null = null;
  private entries: CalendarEntry[] = [];
  private current: MarketCalendar = this.build();
  private readonly timers: NodeJS.Timeout[] = [];
  private syncing: Promise<SyncResult> | null = null;

  constructor(
    private readonly redis: RedisService,
    private readonly prisma: PrismaService,
    @Optional()
    @Inject(HOLIDAYS_AUTO_FETCH)
    private readonly autoFetch: boolean = false,
  ) {}

  async onModuleInit(): Promise<void> {
    await Promise.all([this.loadSaved(), this.reloadEntries()]);
    this.timers.push(setInterval(() => void this.reload(), RELOAD_MS));
    if (this.autoFetch) {
      this.timers.push(setInterval(() => void this.autoSync(), AUTO_CHECK_MS));
      // Start-up never waits on NSE.
      void this.autoSync();
    }
    for (const t of this.timers) t.unref?.();
  }

  onModuleDestroy(): void {
    for (const t of this.timers) clearInterval(t);
  }

  /// The calendar, synchronously. It is also a Set of the dates NSE and BSE
  /// equity is shut for a holiday, so `marketSession(at, set, exchange)`,
  /// `isMarketOpen(...)` and older `.has(date)` callers all keep working, now
  /// with holidays per segment and special sessions.
  getCachedHolidayDates(): MarketCalendar {
    return this.current;
  }

  calendar(): MarketCalendar {
    return this.current;
  }

  /** What the calendar is built from, for the portal. */
  inputs(): { exchange: ExchangeSnapshot; entries: readonly CalendarEntry[] } {
    return { exchange: this.exchange, entries: this.entries };
  }

  /// NSE and BSE equity holidays for this year and next, the shape installed
  /// apps read from GET /market/holidays: the exchanges' list as they publish
  /// it (weekend dates included), plus holidays the owner added and minus
  /// the ones the owner called off. Special sessions are not listed: older
  /// apps would read them as holidays.
  async getHolidays(): Promise<HolidaysPayload> {
    const year = Number(istDate(Date.now()).slice(0, 4));
    const inRange = (date: string) => {
      const y = Number(date.slice(0, 4));
      return y === year || y === year + 1;
    };
    const byDate = new Map<string, string>();
    for (const h of this.exchange.holidays) {
      if (h.segment === 'EQ' && inRange(h.date)) byDate.set(h.date, h.name);
    }
    for (const e of this.entries) {
      if (!e.segments.includes('EQ') || !inRange(e.date)) continue;
      if (e.kind === 'HOLIDAY') byDate.set(e.date, e.name);
      if (e.kind === 'TRADING_DAY') byDate.delete(e.date);
    }
    return {
      source: this.exchange.source,
      fetchedAt:
        this.exchange.fetchedAt ??
        this.exchange.checkedAt ??
        new Date().toISOString(),
      holidays: [...byDate.entries()]
        .map(([date, name]) => ({ date, name }))
        .sort((a, b) => a.date.localeCompare(b.date)),
    };
  }

  /// Re-pulls NSE's list now, then answers like GET /market/holidays.
  async refresh(): Promise<HolidaysPayload> {
    await this.syncExchange();
    return this.getHolidays();
  }

  /// Fetches NSE's holiday master and, when it reads as one, saves it and
  /// uses it. On any failure the current list stays. One fetch at a time.
  syncExchange(): Promise<SyncResult> {
    if (!this.syncing) {
      this.syncing = this.runSync().finally(() => {
        this.syncing = null;
      });
    }
    return this.syncing;
  }

  /// A holiday master the owner saved from NSE's site and imported in the
  /// portal (for when NSE refuses the server). Checked like a fetched one.
  async importNseList(raw: unknown): Promise<SyncResult> {
    const at = new Date().toISOString();
    const parsed = parseNseHolidayMaster(raw);
    if (!parsed) {
      return this.result(
        false,
        "That file isn't NSE's holiday list: it has no equity holidays. Save the page NSE's holiday link opens, as it is, and import that.",
      );
    }
    return this.adopt(parsed, at, 'Imported');
  }

  private async runSync(): Promise<SyncResult> {
    const now = Date.now();
    const checkedAt = new Date(now).toISOString();
    const year = Number(istDate(now).slice(0, 4));
    try {
      const parsed = await fetchNseHolidayMaster([year, year + 1]);
      const result = await this.adopt(parsed, checkedAt, 'Saved');
      const missing = missingYear(this.exchange, now);
      if (missing === null) return result;
      return {
        ...result,
        message: `${result.message} NSE's list has nothing for ${missing} yet; the server asks again daily until it does.`,
      };
    } catch (err) {
      const message = (err as Error).message;
      const kept = this.exchange.source === 'nse' ? 'saved' : 'bundled';
      this.logger.warn(
        `NSE holiday fetch failed, keeping the ${kept} list: ${message}`,
      );
      this.exchange = { ...this.exchange, checkedAt, lastError: message };
      // Saved too, so a restart doesn't try again at once.
      await this.save(this.exchange);
      return this.result(
        false,
        `NSE's list couldn't be read (${message}). The ${kept} list stays.`,
      );
    }
  }

  /** Uses and saves NSE's list, over the saved one and the bundled one. */
  private async adopt(
    parsed: ExchangeHolidaySet,
    at: string,
    verb: 'Saved' | 'Imported',
  ): Promise<SyncResult> {
    const fresh = equityYears(parsed);
    const previous = this.exchange;
    const merged = mergeHolidaySets(
      parsed,
      mergeHolidaySets(previous, curatedHolidays()),
    );
    const keepFrom = `${Number(istDate(Date.now()).slice(0, 4)) - 1}-01-01`;
    this.exchange = {
      holidays: merged.holidays.filter((h) => h.date >= keepFrom),
      specials: merged.specials.filter((s) => s.date >= keepFrom),
      source: 'nse',
      fetchedAt: at,
      checkedAt: at,
      lastError: null,
      nseYears: [
        ...new Set([
          ...fresh,
          ...(previous.source === 'nse' ? previous.nseYears : []),
        ]),
      ]
        .filter((y) => `${y}-12-31` >= keepFrom)
        .sort(),
    };
    this.rebuild();
    const saved = await this.save(this.exchange);
    const count = parsed.holidays.length;
    return this.result(
      true,
      `${verb} ${count} holidays from NSE's list (${fresh.join(', ')}).` +
        (saved ? '' : " It couldn't be saved, so it's used until a restart."),
    );
  }

  /** The API's automatic fetch: only for a missing year, and not often. */
  private async autoSync(now = Date.now()): Promise<void> {
    const year = missingYear(this.exchange, now);
    if (year === null) return;
    const last = this.exchange.checkedAt
      ? Date.parse(this.exchange.checkedAt)
      : 0;
    if (now - last < RETRY_MS) return;
    this.logger.log(
      `The saved holiday list has nothing from NSE for ${year}; fetching NSE's list.`,
    );
    await this.syncExchange();
  }

  private result(ok: boolean, message: string): SyncResult {
    return {
      ok,
      source: this.exchange.source,
      fetchedAt: this.exchange.fetchedAt,
      checkedAt: this.exchange.checkedAt,
      holidays: this.exchange.holidays.length,
      message,
    };
  }

  /** The saved list and the portal's entries, again (other processes' changes). */
  private async reload(): Promise<void> {
    await Promise.all([this.loadSaved(), this.reloadEntries()]);
  }

  /// Re-reads the portal's entries: after a change in this process, and
  /// every few minutes so other processes follow.
  async reloadEntries(): Promise<void> {
    try {
      const from = addDays(istDate(Date.now()), -ENTRIES_FROM_DAYS);
      const rows = await this.prisma.marketCalendarEntry.findMany({
        where: { date: { gte: new Date(`${from}T00:00:00Z`) } },
        orderBy: [{ date: 'asc' }, { createdAt: 'asc' }],
      });
      this.entries = rows.map(toCalendarEntry);
      this.rebuild();
    } catch (err) {
      this.logger.warn(
        `Couldn't load the market calendar entries, keeping the previous ones: ${(err as Error).message}`,
      );
    }
  }

  /** Reads the saved list; on the first start with it, carries Redis's copy over. */
  private async loadSaved(): Promise<void> {
    try {
      const row = await this.prisma.siteConfig.findUnique({
        where: { key: SAVED_LIST_KEY },
      });
      if (row) {
        if (row.version === this.savedVersion) return;
        const saved = readSnapshot(row.value);
        if (!saved) return;
        this.savedVersion = row.version;
        this.exchange = overBundled(saved);
        this.rebuild();
        return;
      }
      const carried = await this.carryOver();
      if (carried) {
        this.exchange = overBundled(carried);
        this.rebuild();
      }
    } catch (err) {
      this.logger.warn(
        `Couldn't read the saved holiday list, keeping the current one: ${(err as Error).message}`,
      );
    }
  }

  /** The list Redis kept before the database did, if it came from NSE. */
  private async carryOver(): Promise<ExchangeSnapshot | null> {
    let legacy: ExchangeSnapshot | null;
    try {
      const raw = await this.redis.client.get(LEGACY_REDIS_KEY);
      legacy = raw ? readSnapshot(JSON.parse(raw)) : null;
    } catch {
      return null;
    }
    if (!legacy || legacy.source !== 'nse') return null;
    // Only the API writes; another process uses it until the API has saved.
    if (this.autoFetch) await this.save(legacy);
    return legacy;
  }

  private async save(snapshot: ExchangeSnapshot): Promise<boolean> {
    const value = snapshot as unknown as Prisma.InputJsonValue;
    try {
      const row = await this.prisma.siteConfig.upsert({
        where: { key: SAVED_LIST_KEY },
        create: { key: SAVED_LIST_KEY, value },
        update: { value, version: { increment: 1 } },
      });
      this.savedVersion = row.version;
      return true;
    } catch (err) {
      this.logger.warn(
        `Couldn't save the holiday list: ${(err as Error).message}`,
      );
      return false;
    }
  }

  private build(): MarketCalendar {
    return new MarketCalendar({
      holidays: this.exchange.holidays,
      entries: [...this.exchange.specials, ...this.entries],
      holidaySource: this.exchange.source,
      fetchedAt: this.exchange.fetchedAt,
    });
  }

  private rebuild(): void {
    this.current = this.build();
  }
}

export function toCalendarEntry(row: MarketCalendarEntry): CalendarEntry {
  return {
    id: row.id,
    date: row.date.toISOString().slice(0, 10),
    kind: row.kind,
    segments: row.segments.filter(isMarketSegment),
    name: row.name,
    note: row.note,
    opensAt: row.opensAt,
    closesAt: row.closesAt,
    origin: 'owner',
    source: row.source,
    sourceUrl: row.sourceUrl,
  };
}

/** The bundled list, before NSE's is read. */
function bundledSnapshot(): ExchangeSnapshot {
  return {
    ...curatedHolidays(),
    source: 'curated',
    fetchedAt: null,
    checkedAt: null,
    lastError: null,
    nseYears: [],
  };
}

/**
 * A saved list as used: NSE's years over this build's bundled list, which
 * fills the years NSE's list lacks. A saved bundled list only records a failed
 * fetch, so this build's bundled list replaces it (it gains next year's
 * holidays each December).
 */
export function overBundled(saved: ExchangeSnapshot): ExchangeSnapshot {
  const set =
    saved.source === 'nse'
      ? mergeHolidaySets(saved, curatedHolidays())
      : curatedHolidays();
  return { ...saved, holidays: set.holidays, specials: set.specials };
}

/** The years a holiday set has equity holidays for, sorted. */
function equityYears(set: ExchangeHolidaySet): number[] {
  const years = new Set<number>();
  for (const h of set.holidays) {
    if (h.segment === 'EQ') years.add(Number(h.date.slice(0, 4)));
  }
  return [...years].sort();
}

/**
 * The year a saved list should have from NSE but doesn't, or null: this year
 * (IST), or from 15 December next year, when NSE publishes it.
 */
export function missingYear(
  saved: Pick<ExchangeSnapshot, 'source' | 'nseYears'>,
  now: number,
): number | null {
  const today = istDate(now);
  const year = Number(today.slice(0, 4));
  const has = (y: number) => saved.source === 'nse' && saved.nseYears.includes(y);
  if (!has(year)) return year;
  if (today.slice(5) >= NEXT_YEAR_FROM && !has(year + 1)) return year + 1;
  return null;
}

/** A saved list read back (the database, or Redis before it), or null. */
export function readSnapshot(value: unknown): ExchangeSnapshot | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Partial<ExchangeSnapshot>;
  if (!Array.isArray(v.holidays) || !Array.isArray(v.specials)) return null;
  if (v.source !== 'nse' && v.source !== 'curated') return null;
  if (!v.holidays.some((h) => h?.segment === 'EQ')) return null;
  const set = { holidays: v.holidays, specials: v.specials };
  return {
    ...set,
    source: v.source,
    fetchedAt: typeof v.fetchedAt === 'string' ? v.fetchedAt : null,
    checkedAt: typeof v.checkedAt === 'string' ? v.checkedAt : null,
    lastError: typeof v.lastError === 'string' ? v.lastError : null,
    // Lists saved before this field: the years NSE's rows cover.
    nseYears: Array.isArray(v.nseYears)
      ? v.nseYears.filter((y): y is number => Number.isInteger(y))
      : v.source === 'nse'
        ? equityYears(set)
        : [],
  };
}

/** NSE turned the server away: asking for another year won't help. */
class NseRefused extends Error {}

/// NSE's public holiday master for the given years (this year's and next
/// year's), from its current address and then its old one. NSE has gated its
/// JSON behind a session cookie at times, so this first asks the holidays
/// page and sends back the cookies it sets.
async function fetchNseHolidayMaster(
  years: number[],
): Promise<ExchangeHolidaySet> {
  const failures: string[] = [];
  for (const origin of NSE_ORIGINS) {
    try {
      return await fetchFrom(origin, years);
    } catch (err) {
      failures.push(`${new URL(origin).hostname}: ${(err as Error).message}`);
    }
  }
  throw new Error(failures.join('; '));
}

async function fetchFrom(
  origin: string,
  years: number[],
): Promise<ExchangeHolidaySet> {
  const http = axios.create({
    timeout: FETCH_TIMEOUT_MS,
    maxRedirects: 3,
    validateStatus: () => true,
    headers: {
      'User-Agent': UA,
      'Accept-Language': 'en-IN,en;q=0.9',
    },
  });
  const pageUrl = `${origin}${NSE_HOLIDAYS_PAGE_PATH}`;
  const page = await http
    .get(pageUrl, { headers: { Accept: 'text/html,application/xhtml+xml' } })
    .catch(() => null);
  const setCookie = page?.headers['set-cookie'];
  const cookie = (Array.isArray(setCookie) ? setCookie : [])
    .map((c) => c.split(';')[0])
    .filter(Boolean)
    .join('; ');
  const read = async (path: string): Promise<unknown> => {
    const res = await http.get<unknown>(`${origin}${path}`, {
      headers: {
        Accept: 'application/json, text/plain, */*',
        Referer: pageUrl,
        ...(cookie ? { Cookie: cookie } : {}),
      },
    });
    if (res.status === 401 || res.status === 403) {
      throw new NseRefused(
        `HTTP ${res.status}: NSE refused the request (it blocks many cloud servers)`,
      );
    }
    if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
    if (typeof res.data !== 'string') return res.data;
    try {
      return JSON.parse(res.data) as unknown;
    } catch {
      throw new Error('the answer was a web page, not the list (a bot check?)');
    }
  };
  // One year a request: without `year` NSE answers this year's list only,
  // and a year it hasn't published answers {}.
  const answers: unknown[] = [];
  const problems: string[] = [];
  for (const year of years) {
    try {
      answers.push(await read(nseHolidayMasterPath(year)));
    } catch (err) {
      if (err instanceof NseRefused) throw err;
      problems.push(`${year}: ${(err as Error).message}`);
    }
  }
  let parsed = parseNseHolidayMaster(combineNseHolidayMasters(answers));
  if (!parsed) {
    // Nothing from the yearly lists: this year's from the plain address.
    try {
      parsed = parseNseHolidayMaster(await read(NSE_HOLIDAY_MASTER_PATH));
    } catch (err) {
      if (err instanceof NseRefused) throw err;
      problems.push((err as Error).message);
    }
  }
  if (!parsed) {
    throw new Error(problems.join('; ') || 'the answer had no equity holidays');
  }
  return parsed;
}
