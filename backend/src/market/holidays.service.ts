import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import type { MarketCalendarEntry } from '@prisma/client';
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
  curatedHolidays,
  ExchangeHolidaySet,
  mergeHolidaySets,
  NSE_HOLIDAY_MASTER_URL,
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

/** The exchanges' holidays as last synced, kept in Redis between restarts. */
export interface ExchangeSnapshot extends ExchangeHolidaySet {
  source: 'nse' | 'curated';
  /** When NSE last answered; null while the bundled list is in use. */
  fetchedAt: string | null;
  /** When a sync was last tried. */
  checkedAt: string | null;
}

export interface SyncResult {
  ok: boolean;
  source: 'nse' | 'curated';
  fetchedAt: string | null;
  checkedAt: string | null;
  holidays: number;
  message: string;
}

const SNAPSHOT_KEY = 'market:calendar:exchange:v2';
/** A good sync is kept this long, so a long NSE outage never empties it. */
const SNAPSHOT_TTL_SECONDS = 45 * 24 * 60 * 60;
const SYNC_EVERY_MS = 24 * 60 * 60 * 1000;
/** On boot, a snapshot older than this is refreshed in the background. */
const STALE_AFTER_MS = 20 * 60 * 60 * 1000;
/** Other API processes pick up portal changes within this. */
const ENTRIES_RELOAD_MS = 5 * 60 * 1000;
/** Portal entries this far back stay loaded (look-backs, this year's list). */
const ENTRIES_FROM_DAYS = 400;
const NSE_PAGE = 'https://www.nseindia.com/resources/exchange-communication-holidays';
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/126.0 Safari/537.36';

/**
 * The market calendar (common/market-calendar.ts) for this process: the
 * exchanges' holidays per segment (NSE's holiday master, synced daily and
 * kept in Redis, else the bundled list), the special sessions their data
 * announces, and the entries the owner keeps in the portal.
 *
 * Hot paths stay synchronous: `getCachedHolidayDates()` hands out the
 * in-memory calendar, which the order engine and the tick watcher consult on
 * every order and tick. It is never empty of holidays: the bundled list is
 * there from the first instant, before Redis, NSE or the database answer.
 */
@Injectable()
export class HolidaysService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(HolidaysService.name);
  private exchange: ExchangeSnapshot = {
    ...curatedHolidays(),
    source: 'curated',
    fetchedAt: null,
    checkedAt: null,
  };
  private entries: CalendarEntry[] = [];
  private current: MarketCalendar = this.build();
  private readonly timers: NodeJS.Timeout[] = [];
  private syncing: Promise<SyncResult> | null = null;

  constructor(
    private readonly redis: RedisService,
    private readonly prisma: PrismaService,
  ) {}

  async onModuleInit(): Promise<void> {
    await Promise.all([this.loadExchange(), this.reloadEntries()]);
    this.timers.push(
      setInterval(() => void this.syncExchange(), SYNC_EVERY_MS),
      setInterval(() => void this.reloadEntries(), ENTRIES_RELOAD_MS),
    );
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

  /// Fetches NSE's holiday master and, when it reads as one, replaces the
  /// synced holidays (memory and Redis). On any failure the current list
  /// stays. One sync at a time.
  syncExchange(): Promise<SyncResult> {
    if (!this.syncing) {
      this.syncing = this.runSync().finally(() => {
        this.syncing = null;
      });
    }
    return this.syncing;
  }

  private async runSync(): Promise<SyncResult> {
    const checkedAt = new Date().toISOString();
    try {
      const parsed = parseNseHolidayMaster(await fetchNseHolidayMaster());
      if (!parsed) throw new Error('the answer had no equity holidays');
      this.exchange = {
        ...mergeHolidaySets(parsed, curatedHolidays()),
        source: 'nse',
        fetchedAt: checkedAt,
        checkedAt,
      };
      this.rebuild();
      await this.redis.client
        .set(SNAPSHOT_KEY, JSON.stringify(this.exchange), 'EX', SNAPSHOT_TTL_SECONDS)
        .catch((err: Error) =>
          this.logger.warn(`Couldn't keep the holiday list in Redis: ${err.message}`),
        );
      return this.result(true, `Synced ${parsed.holidays.length} holidays from NSE.`);
    } catch (err) {
      const message = (err as Error).message;
      this.logger.warn(
        `NSE holiday sync failed, keeping the ${this.exchange.source === 'nse' ? 'last synced' : 'bundled'} list: ${message}`,
      );
      this.exchange = { ...this.exchange, checkedAt };
      return this.result(false, `NSE couldn't be reached (${message}). The current list stays.`);
    }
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

  private async loadExchange(): Promise<void> {
    let cached: ExchangeSnapshot | null = null;
    try {
      const raw = await this.redis.client.get(SNAPSHOT_KEY);
      cached = raw ? readSnapshot(JSON.parse(raw)) : null;
    } catch {
      cached = null;
    }
    if (cached) {
      this.exchange = cached;
      this.rebuild();
    }
    const fresh =
      cached?.fetchedAt != null &&
      Date.now() - Date.parse(cached.fetchedAt) < STALE_AFTER_MS;
    if (fresh) return;
    // With a usable list in hand, don't hold up start-up for NSE.
    if (cached) void this.syncExchange();
    else await this.syncExchange();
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

/** A snapshot read back from Redis, or null if it isn't one. */
function readSnapshot(value: unknown): ExchangeSnapshot | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Partial<ExchangeSnapshot>;
  if (!Array.isArray(v.holidays) || !Array.isArray(v.specials)) return null;
  if (v.source !== 'nse' && v.source !== 'curated') return null;
  if (!v.holidays.some((h) => h?.segment === 'EQ')) return null;
  return {
    holidays: v.holidays,
    specials: v.specials,
    source: v.source,
    fetchedAt: typeof v.fetchedAt === 'string' ? v.fetchedAt : null,
    checkedAt: typeof v.checkedAt === 'string' ? v.checkedAt : null,
  };
}

/// NSE's public holiday master. NSE gates its JSON behind a session cookie,
/// so this first asks the holidays page (one plain GET) and sends back the
/// cookies it sets. Two requests a day per API process.
async function fetchNseHolidayMaster(): Promise<unknown> {
  const http = axios.create({
    timeout: 8000,
    maxRedirects: 3,
    validateStatus: () => true,
    headers: {
      'User-Agent': UA,
      'Accept-Language': 'en-IN,en;q=0.9',
    },
  });
  const page = await http
    .get(NSE_PAGE, { headers: { Accept: 'text/html,application/xhtml+xml' } })
    .catch(() => null);
  const setCookie = page?.headers['set-cookie'];
  const cookie = (Array.isArray(setCookie) ? setCookie : [])
    .map((c) => c.split(';')[0])
    .filter(Boolean)
    .join('; ');
  const res = await http.get(NSE_HOLIDAY_MASTER_URL, {
    headers: {
      Accept: 'application/json, text/plain, */*',
      Referer: NSE_PAGE,
      ...(cookie ? { Cookie: cookie } : {}),
    },
  });
  if (res.status !== 200) throw new Error(`NSE answered HTTP ${res.status}`);
  return typeof res.data === 'string' ? JSON.parse(res.data) : res.data;
}
