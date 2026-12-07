/**
 * The market calendar: when each market segment trades, day by day, in IST.
 *
 * Pure and synchronous, so the order engine can ask on every tick. The
 * calendar is built from three layers, highest first, per (date, segment):
 *
 *   1. entries the owner keeps in the portal (special sessions such as
 *      Muhurat trading, extra holidays, and "trading day as normal"
 *      overrides that cancel an exchange holiday);
 *   2. special sessions filled in from the exchange's own data (NSE marks the
 *      Diwali Laxmi Pujan holiday with "*" for Muhurat trading; the timings
 *      follow in a circular, so such a session starts as "timings to be
 *      announced");
 *   3. the exchanges' trading holidays per segment (NSE's holiday master,
 *      fetched once a year and saved, else the bundled list), then weekends
 *      and the regular weekly sessions below.
 *
 * Regular sessions (IST, Monday to Friday):
 *   - EQ, NSE and BSE equity: pre-open 09:00–09:15, normal market 09:15–15:30.
 *     (From 3 Aug 2026 F&O stocks ended continuous trading at 15:15 and closed
 *     in an auction to 15:35, NSE/CMTR/74466; from 7 Dec 2026 every stock
 *     trades to 15:30 and the closing auction runs 15:30–15:40. The simulator
 *     keeps 15:30.)
 *   - FO, equity derivatives (NFO, BFO): pre-open 09:00–09:15, normal market
 *     09:15–15:45 from 7 Dec 2026 (SEBI circular of 15 Oct 2026, NSE's and
 *     BSE's of Nov 2026), 15:40 from 3 Aug 2026 (NSE/FAOP/74467), 15:30
 *     before. From 7 Dec 2026 an expiring index future or option stops at
 *     15:30 on its expiry day (orders/contract-hours.ts).
 *   - CDS, currency derivatives: 09:00–17:00.
 *   - MCX, commodities: morning session 09:00–17:00 and evening session
 *     17:00–23:30, or 23:55 while the US is on daylight saving time. On many
 *     exchange holidays MCX keeps one of the two (usually the evening).
 *
 * A special session replaces the day's regular hours for its segments: the
 * segment trades only in its window (or windows). One announced without
 * times is closed until the owner enters them.
 */

export type MarketSegment = 'EQ' | 'FO' | 'CDS' | 'MCX';

export const MARKET_SEGMENTS: readonly MarketSegment[] = [
  'EQ',
  'FO',
  'CDS',
  'MCX',
];

export function isMarketSegment(value: unknown): value is MarketSegment {
  return (MARKET_SEGMENTS as readonly unknown[]).includes(value);
}

export const SEGMENT_INFO: Record<
  MarketSegment,
  { name: string; short: string; exchanges: readonly string[] }
> = {
  EQ: { name: 'NSE & BSE equity', short: 'NSE · BSE', exchanges: ['NSE', 'BSE'] },
  FO: { name: 'F&O', short: 'F&O', exchanges: ['NFO', 'BFO'] },
  CDS: { name: 'Currency', short: 'Currency', exchanges: ['CDS'] },
  MCX: { name: 'MCX commodities', short: 'MCX', exchanges: ['MCX', 'NCO'] },
};

/** The segment an exchange code trades in (NSE and BSE cash by default). */
export function segmentOf(exchange?: string | null): MarketSegment {
  switch ((exchange ?? '').toUpperCase()) {
    case 'NFO':
    case 'BFO':
      return 'FO';
    case 'CDS':
    case 'BCD':
      return 'CDS';
    case 'MCX':
    case 'NCO':
      return 'MCX';
    default:
      return 'EQ';
  }
}

// ─── Time helpers ─────────────────────────────────────────────────────────

const IST_MS = 330 * 60_000;
const DAY_MS = 86_400_000;

/** "2026-11-08": the IST calendar date of an instant. */
export function istDate(at: Date | number): string {
  const ms = typeof at === 'number' ? at : at.getTime();
  return new Date(ms + IST_MS).toISOString().slice(0, 10);
}

/** Minutes after IST midnight of an instant. */
export function istMinutes(at: Date | number): number {
  const ms = typeof at === 'number' ? at : at.getTime();
  const d = new Date(ms + IST_MS);
  return d.getUTCHours() * 60 + d.getUTCMinutes();
}

/** The instant (ms) of `minutes` after IST midnight on `ymd`. */
export function istInstant(ymd: string, minutes: number): number {
  return Date.parse(`${ymd}T00:00:00Z`) - IST_MS + minutes * 60_000;
}

export function addDays(ymd: string, days: number): string {
  return new Date(Date.parse(`${ymd}T00:00:00Z`) + days * DAY_MS)
    .toISOString()
    .slice(0, 10);
}

/** 0 = Sunday … 6 = Saturday. */
export function weekdayOf(ymd: string): number {
  return new Date(`${ymd}T00:00:00Z`).getUTCDay();
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
export function weekdayName(ymd: string): (typeof WEEKDAYS)[number] {
  return WEEKDAYS[weekdayOf(ymd)];
}

export function isValidYmd(ymd: unknown): ymd is string {
  if (typeof ymd !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return false;
  const t = Date.parse(`${ymd}T00:00:00Z`);
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === ymd;
}

/** 870 → "14:30". */
export function hhmm(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/** "14:30" → 870; null for anything that isn't a valid 24-hour time. */
export function parseHhmm(raw: unknown): number | null {
  if (typeof raw !== 'string') return null;
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(raw.trim());
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

/** Day-of-month of the nth Sunday (1-based) of a month. */
function nthSunday(year: number, monthIndex: number, n: number): number {
  const firstDow = new Date(Date.UTC(year, monthIndex, 1)).getUTCDay();
  return 1 + ((7 - firstDow) % 7) + (n - 1) * 7;
}

/**
 * True when the US is on daylight saving time on this IST date (second
 * Sunday of March to the first Sunday of November): MCX then closes at 23:55.
 */
export function usDaylightSavingOn(ymd: string): boolean {
  const y = Number(ymd.slice(0, 4));
  const m = Number(ymd.slice(5, 7)) - 1;
  const d = Number(ymd.slice(8, 10));
  if (m < 2 || m > 10) return false;
  if (m > 2 && m < 10) return true;
  if (m === 2) return d >= nthSunday(y, 2, 2);
  return d < nthSunday(y, 10, 1);
}

/** Minutes after IST midnight when MCX's evening session closes on `ymd`. */
export function mcxCloseMinutes(ymd: string): number {
  return usDaylightSavingOn(ymd) ? 23 * 60 + 55 : 23 * 60 + 30;
}

// ─── Regular sessions ─────────────────────────────────────────────────────

/** A trading window, in minutes after IST midnight: [open, close). */
export interface SessionWindow {
  open: number;
  close: number;
}

const PRE_OPEN = 9 * 60;
const EQ_OPEN = 9 * 60 + 15;
const EQ_CLOSE = 15 * 60 + 30;
/**
 * When equity derivatives (NSE and BSE) close, latest change first:
 * - 15:45 from 7 Dec 2026: SEBI's circular of 15 Oct 2026 on market timings,
 *   carried out by NSE's and BSE's circulars of Nov 2026;
 * - 15:40 from 3 Aug 2026: NSE/FAOP/74467 (29 May 2026).
 * Before both, 15:30 (EQ_CLOSE).
 */
const FO_CLOSES: readonly { from: string; close: number }[] = [
  { from: '2026-12-07', close: 15 * 60 + 45 },
  { from: '2026-08-03', close: 15 * 60 + 40 },
];
const MCX_OPEN = 9 * 60;
const MCX_EVENING = 17 * 60;
const CDS_OPEN = 9 * 60;
const CDS_CLOSE = 17 * 60;

/** Minutes after IST midnight when equity derivatives close on `ymd`. */
export function foCloseMinutes(ymd: string): number {
  return FO_CLOSES.find((c) => ymd >= c.from)?.close ?? EQ_CLOSE;
}

export interface RegularHours {
  preOpen: SessionWindow | null;
  windows: SessionWindow[];
}

/** A segment's regular weekday hours on `ymd` (MCX: morning plus evening). */
export function regularHours(segment: MarketSegment, ymd: string): RegularHours {
  switch (segment) {
    case 'EQ':
      return {
        preOpen: { open: PRE_OPEN, close: EQ_OPEN },
        windows: [{ open: EQ_OPEN, close: EQ_CLOSE }],
      };
    case 'FO':
      return {
        preOpen: { open: PRE_OPEN, close: EQ_OPEN },
        windows: [{ open: EQ_OPEN, close: foCloseMinutes(ymd) }],
      };
    case 'CDS':
      return { preOpen: null, windows: [{ open: CDS_OPEN, close: CDS_CLOSE }] };
    case 'MCX':
      return {
        preOpen: null,
        windows: [{ open: MCX_OPEN, close: mcxCloseMinutes(ymd) }],
      };
  }
}

// ─── Calendar data ────────────────────────────────────────────────────────

/** One exchange trading holiday for one segment. */
export interface ExchangeHoliday {
  date: string;
  segment: MarketSegment;
  name: string;
  /**
   * MCX only: whether its morning (09:00–17:00) and evening (17:00–close)
   * sessions still trade on this holiday. Unset means closed.
   */
  morning?: boolean;
  evening?: boolean;
}

export type CalendarEntryKind = 'SPECIAL_SESSION' | 'HOLIDAY' | 'TRADING_DAY';

/** A special session or an override, for one date and one or more segments. */
export interface CalendarEntry {
  id: string | null;
  date: string;
  kind: CalendarEntryKind;
  segments: MarketSegment[];
  name: string;
  note: string | null;
  /** Minutes after IST midnight; both null = timings to be announced. */
  opensAt: number | null;
  closesAt: number | null;
  /** owner: kept in the portal. exchange: filled in from the exchange's data. */
  origin: 'owner' | 'exchange';
  source: string | null;
  sourceUrl: string | null;
}

export interface CalendarData {
  holidays: readonly ExchangeHoliday[];
  entries: readonly CalendarEntry[];
  /** Where the holidays came from: NSE's holiday master or the bundled list. */
  holidaySource: 'nse' | 'curated' | 'none';
  /** When the exchange data was last fetched (ISO), if it was. */
  fetchedAt: string | null;
}

// ─── Day plans ────────────────────────────────────────────────────────────

export type DayKind = 'regular' | 'weekend' | 'holiday' | 'partial' | 'special';

/** What one segment does on one IST date. */
export interface DayPlan {
  date: string;
  segment: MarketSegment;
  kind: DayKind;
  /** Trading windows, sorted and merged; empty when closed all day. */
  windows: SessionWindow[];
  /** The regular pre-open auction (EQ and FO on trading days). */
  preOpen: SessionWindow | null;
  /** The holiday's or the special session's name. */
  name: string | null;
  note: string | null;
  /** A special session whose times the exchange hasn't announced yet. */
  timingsTba: boolean;
  /** owner, exchange (the synced data or the bundled list) or null. */
  origin: 'owner' | 'exchange' | null;
  source: string | null;
  sourceUrl: string | null;
}

function merge(windows: SessionWindow[]): SessionWindow[] {
  const sorted = [...windows]
    .filter((w) => w.close > w.open)
    .sort((a, b) => a.open - b.open);
  const out: SessionWindow[] = [];
  for (const w of sorted) {
    const last = out[out.length - 1];
    if (last && w.open <= last.close) last.close = Math.max(last.close, w.close);
    else out.push({ ...w });
  }
  return out;
}

const hasTimes = (e: CalendarEntry) =>
  e.opensAt !== null && e.closesAt !== null && e.closesAt > e.opensAt;

/** How a market session decision reads; the reason is shown verbatim. */
export type MarketSessionKind = 'open' | 'preOpen' | 'closed' | 'holiday';
export interface MarketSession {
  kind: MarketSessionKind;
  reason: string;
}

const PRE_OPEN_REASON =
  'Pre-open auction is live (09:00–09:15 IST). Only LIMIT-style orders are accepted; market orders resume at 09:15.';
const QUEUE_HINT = 'Place a LIMIT order to queue at your target price.';

function windowsText(windows: SessionWindow[]): string {
  return windows.map((w) => `${hhmm(w.open)}–${hhmm(w.close)}`).join(' and ');
}

/** The closed-market reason for a regular weekday, as before the calendar. */
function regularClosedReason(segment: MarketSegment, ymd: string): string {
  switch (segment) {
    case 'MCX':
      return `MCX is closed. Commodities trade 09:00–${hhmm(mcxCloseMinutes(ymd))} IST, Monday–Friday. ${QUEUE_HINT}`;
    case 'FO':
      return `F&O is closed. Equity derivatives trade 09:15–${hhmm(foCloseMinutes(ymd))} IST, Monday–Friday. ${QUEUE_HINT}`;
    case 'CDS':
      return `Currency derivatives are closed. They trade 09:00–17:00 IST, Monday–Friday. ${QUEUE_HINT}`;
    default:
      return `Market is closed. NSE & BSE trade 09:15–15:30 IST, Monday–Friday. ${QUEUE_HINT}`;
  }
}

/**
 * The calendar. Also a Set of the dates NSE and BSE equity is shut all day
 * for a holiday (IST YYYY-MM-DD), which is what HolidaysService handed out
 * before the calendar existed, so older code that asks `.has(date)` keeps
 * working. Immutable: a change builds a new calendar.
 */
export class MarketCalendar extends Set<string> {
  private readonly holidayIndex = new Map<string, ExchangeHoliday>();
  private readonly entryIndex = new Map<string, CalendarEntry[]>();
  private readonly plans = new Map<string, DayPlan>();

  constructor(readonly data: CalendarData) {
    super();
    for (const h of data.holidays) {
      this.holidayIndex.set(`${h.date}|${h.segment}`, h);
    }
    for (const e of data.entries) {
      const list = this.entryIndex.get(e.date) ?? [];
      list.push(e);
      this.entryIndex.set(e.date, list);
    }
    const dates = new Set<string>([
      ...data.holidays.filter((h) => h.segment === 'EQ').map((h) => h.date),
      ...data.entries.map((e) => e.date),
    ]);
    for (const d of dates) {
      if (this.plan(d, 'EQ').kind === 'holiday') super.add(d);
    }
  }

  /** A calendar with no holidays and no special sessions. */
  static empty(): MarketCalendar {
    return new MarketCalendar({
      holidays: [],
      entries: [],
      holidaySource: 'none',
      fetchedAt: null,
    });
  }

  /**
   * A calendar from a bare set of holiday dates, the shape callers passed
   * before: every segment is shut all day on each date.
   */
  static fromDates(dates: Iterable<string>): MarketCalendar {
    const holidays: ExchangeHoliday[] = [];
    for (const date of dates) {
      for (const segment of MARKET_SEGMENTS) {
        holidays.push({ date, segment, name: '' });
      }
    }
    return new MarketCalendar({
      holidays,
      entries: [],
      holidaySource: 'none',
      fetchedAt: null,
    });
  }

  // The calendar is immutable: the Set's members are fixed when it is built.
  override add(_value: string): this {
    return this;
  }
  override delete(_value: string): boolean {
    return false;
  }
  override clear(): void {}

  /** The exchange holiday for a segment on a date, if there is one. */
  holidayOn(ymd: string, segment: MarketSegment): ExchangeHoliday | null {
    return this.holidayIndex.get(`${ymd}|${segment}`) ?? null;
  }

  /** Entries on a date that cover a segment (owner and exchange). */
  entriesOn(ymd: string, segment?: MarketSegment): CalendarEntry[] {
    const list = this.entryIndex.get(ymd) ?? [];
    return segment ? list.filter((e) => e.segments.includes(segment)) : list;
  }

  /** What a segment does on an IST date. */
  plan(ymd: string, segment: MarketSegment): DayPlan {
    const key = `${ymd}|${segment}`;
    const known = this.plans.get(key);
    if (known) return known;
    const plan = this.computePlan(ymd, segment);
    this.plans.set(key, plan);
    return plan;
  }

  private computePlan(ymd: string, segment: MarketSegment): DayPlan {
    const base = {
      date: ymd,
      segment,
      note: null,
      timingsTba: false,
      sourceUrl: null,
    };
    const covering = this.entriesOn(ymd, segment);
    const owner = covering.filter((e) => e.origin === 'owner');
    const pick = owner.length > 0 ? owner : covering;
    if (pick.length > 0) {
      const from = (e: CalendarEntry) => ({
        name: e.name,
        note: e.note,
        origin: e.origin,
        source: e.source,
        sourceUrl: e.sourceUrl,
      });
      // A closure wins over everything else entered for the same day.
      const holiday = pick.find((e) => e.kind === 'HOLIDAY');
      if (holiday) {
        return { ...base, ...from(holiday), kind: 'holiday', windows: [], preOpen: null };
      }
      const tradingDay = pick.find((e) => e.kind === 'TRADING_DAY');
      if (tradingDay) {
        return { ...base, ...from(tradingDay), kind: 'regular', ...regularHours(segment, ymd) };
      }
      const specials = pick.filter((e) => e.kind === 'SPECIAL_SESSION');
      const windows = merge(
        specials.filter(hasTimes).map((e) => ({ open: e.opensAt!, close: e.closesAt! })),
      );
      return {
        ...base,
        ...from(specials[0]),
        kind: 'special',
        windows,
        preOpen: null,
        timingsTba: windows.length === 0,
      };
    }
    const holiday = this.holidayOn(ymd, segment);
    if (holiday) {
      const exchange = {
        name: holiday.name,
        origin: 'exchange' as const,
        source: this.data.holidaySource === 'none' ? null : this.data.holidaySource,
      };
      if (segment === 'MCX' && (holiday.morning || holiday.evening)) {
        const windows: SessionWindow[] = [];
        if (holiday.morning) windows.push({ open: MCX_OPEN, close: MCX_EVENING });
        if (holiday.evening) windows.push({ open: MCX_EVENING, close: mcxCloseMinutes(ymd) });
        return { ...base, ...exchange, kind: 'partial', windows: merge(windows), preOpen: null };
      }
      return { ...base, ...exchange, kind: 'holiday', windows: [], preOpen: null };
    }
    const dow = weekdayOf(ymd);
    if (dow === 0 || dow === 6) {
      return {
        ...base,
        kind: 'weekend',
        windows: [],
        preOpen: null,
        name: null,
        origin: null,
        source: null,
      };
    }
    return {
      ...base,
      kind: 'regular',
      ...regularHours(segment, ymd),
      name: null,
      origin: null,
      source: null,
    };
  }

  /** The trading session for an exchange at an instant. */
  session(at: Date, exchange?: string | null): MarketSession {
    const segment = segmentOf(exchange);
    const ymd = istDate(at);
    const mins = istMinutes(at);
    const p = this.plan(ymd, segment);
    if (p.windows.some((w) => mins >= w.open && mins < w.close)) {
      return { kind: 'open', reason: '' };
    }
    if (p.preOpen && mins >= p.preOpen.open && mins < p.preOpen.close) {
      return { kind: 'preOpen', reason: PRE_OPEN_REASON };
    }
    const name = SEGMENT_INFO[segment].short;
    switch (p.kind) {
      case 'holiday':
        return {
          kind: 'holiday',
          reason: `Market is closed for a trading holiday${p.name ? ` (${p.name})` : ''}. ${QUEUE_HINT}`,
        };
      case 'weekend':
        return { kind: 'closed', reason: `Market is closed on weekends. ${QUEUE_HINT}` };
      case 'partial': {
        const before = mins < p.windows[0].open;
        return {
          kind: before ? 'holiday' : 'closed',
          reason: `${name} trades only ${windowsText(p.windows)} IST today${p.name ? ` (${p.name})` : ''}. ${QUEUE_HINT}`,
        };
      }
      case 'special':
        return {
          kind: 'closed',
          reason: p.timingsTba
            ? `${p.name ?? 'A special session'} is on today; the exchange hasn’t announced its timings yet. ${QUEUE_HINT}`
            : `${p.name ?? 'A special session'}: ${name} trades ${windowsText(p.windows)} IST today. ${QUEUE_HINT}`,
        };
      default:
        return { kind: 'closed', reason: regularClosedReason(segment, ymd) };
    }
  }

  isOpen(at: Date, exchange?: string | null): boolean {
    return this.session(at, exchange).kind === 'open';
  }

  /** The window open at `at`, as instants (ms), or null when closed. */
  currentWindow(
    at: Date | number,
    segment: MarketSegment,
  ): { start: number; end: number; plan: DayPlan } | null {
    const ms = typeof at === 'number' ? at : at.getTime();
    const ymd = istDate(ms);
    const mins = istMinutes(ms);
    const p = this.plan(ymd, segment);
    const w = p.windows.find((x) => mins >= x.open && mins < x.close);
    return w
      ? { start: istInstant(ymd, w.open), end: istInstant(ymd, w.close), plan: p }
      : null;
  }

  /** The next window that starts after `at` (within `maxDays`), or null. */
  nextWindow(
    at: Date | number,
    segment: MarketSegment,
    maxDays = 30,
  ): { start: number; end: number; plan: DayPlan } | null {
    const ms = typeof at === 'number' ? at : at.getTime();
    const today = istDate(ms);
    for (let i = 0; i <= maxDays; i++) {
      const ymd = addDays(today, i);
      const p = this.plan(ymd, segment);
      for (const w of p.windows) {
        const start = istInstant(ymd, w.open);
        if (start > ms) return { start, end: istInstant(ymd, w.close), plan: p };
      }
    }
    return null;
  }

  /**
   * When the most recent completed window closed (ms): today's close once it
   * has passed, else the last trading day's. `at` itself when none is found.
   */
  lastClose(at: Date | number, segment: MarketSegment, maxDays = 15): number {
    const ms = typeof at === 'number' ? at : at.getTime();
    const today = istDate(ms);
    for (let i = 0; i <= maxDays; i++) {
      const ymd = addDays(today, -i);
      const windows = this.plan(ymd, segment).windows;
      for (let j = windows.length - 1; j >= 0; j--) {
        const end = istInstant(ymd, windows[j].close);
        if (end <= ms) return end;
      }
    }
    return ms;
  }

  /**
   * Days in [from, to] that differ from a plain week for any segment:
   * weekday holidays, partial days, special sessions and trading days the
   * owner added (a weekend session, or an exchange holiday called off).
   */
  events(from: string, to: string): CalendarEvent[] {
    const out: CalendarEvent[] = [];
    for (let ymd = from; ymd <= to; ymd = addDays(ymd, 1)) {
      const event = this.eventOn(ymd);
      if (event) out.push(event);
    }
    return out;
  }

  /** The day's event, or null for an ordinary trading day or weekend. */
  eventOn(ymd: string): CalendarEvent | null {
    const weekend = weekdayOf(ymd) === 0 || weekdayOf(ymd) === 6;
    const plans = MARKET_SEGMENTS.map((s) => this.plan(ymd, s));
    const notable = plans.filter(
      (p) =>
        p.kind === 'special' ||
        p.kind === 'partial' ||
        (p.kind === 'holiday' && !weekend) ||
        // An owner's "trading day" that changes something: a weekend
        // session, or an exchange holiday called off.
        (p.kind === 'regular' &&
          p.origin === 'owner' &&
          (weekend || this.holidayOn(ymd, p.segment) !== null)),
    );
    if (notable.length === 0) return null;
    const kind: CalendarEvent['kind'] = notable.some((p) => p.kind === 'special')
      ? 'special'
      : notable.some((p) => p.kind === 'holiday')
        ? 'holiday'
        : notable.some((p) => p.kind === 'partial')
          ? 'partial'
          : 'tradingDay';
    const lead =
      notable.find((p) => p.kind === (kind === 'tradingDay' ? 'regular' : kind)) ??
      notable[0];
    const segments = {} as Record<MarketSegment, SegmentDay>;
    for (const p of plans) segments[p.segment] = segmentDay(p);
    return {
      date: ymd,
      weekday: weekdayName(ymd),
      kind,
      name: lead.name || (kind === 'holiday' ? 'Trading holiday' : 'Special session'),
      note: lead.note,
      segments,
    };
  }
}

/** One segment on an event's day, for the API (times as "HH:MM", IST). */
export interface SegmentDay {
  status: 'open' | 'closed' | 'partial' | 'special';
  /** The day's trading windows; empty when closed or timings are pending. */
  sessions: { start: string; end: string }[];
  timingsTba: boolean;
  name: string | null;
  note: string | null;
  source: string | null;
  sourceUrl: string | null;
}

export interface CalendarEvent {
  date: string;
  weekday: string;
  kind: 'holiday' | 'special' | 'partial' | 'tradingDay';
  name: string;
  note: string | null;
  segments: Record<MarketSegment, SegmentDay>;
}

function segmentDay(p: DayPlan): SegmentDay {
  const status: SegmentDay['status'] =
    p.kind === 'special'
      ? 'special'
      : p.kind === 'partial'
        ? 'partial'
        : p.kind === 'regular'
          ? 'open'
          : 'closed';
  return {
    status,
    sessions: p.windows.map((w) => ({ start: hhmm(w.open), end: hhmm(w.close) })),
    timingsTba: p.timingsTba,
    // A regular day on someone else's event day carries no name of its own,
    // unless the owner made it a trading day.
    name: p.kind === 'regular' && p.origin !== 'owner' ? null : p.name,
    note: p.note,
    source: p.source,
    sourceUrl: p.sourceUrl,
  };
}

/**
 * The calendar behind a holiday set: the set itself when it is a calendar,
 * a calendar of those dates (every segment shut) for a bare set, and an
 * empty calendar for none.
 */
export function calendarOf(dates?: Set<string> | null): MarketCalendar {
  if (dates instanceof MarketCalendar) return dates;
  if (dates instanceof Set) return MarketCalendar.fromDates(dates);
  return MarketCalendar.empty();
}

// ─── API views ────────────────────────────────────────────────────────────

const iso = (ms: number) => new Date(ms).toISOString();

export interface SegmentStatus {
  segment: MarketSegment;
  name: string;
  state: 'open' | 'preOpen' | 'closed';
  /** Why: a regular session, a special one, a holiday, a weekend, … */
  reason:
    | 'regular'
    | 'special'
    | 'partial'
    | 'preOpen'
    | 'holiday'
    | 'weekend'
    | 'beforeOpen'
    | 'afterClose'
    | 'specialTba';
  message: string;
  /** The session under way, or else today's next one (ISO instants). */
  session: {
    kind: 'regular' | 'special' | 'partial';
    name: string | null;
    start: string;
    end: string;
  } | null;
  /** When it next opens (closed or pre-open), and when it closes (open). */
  opensAt: string | null;
  closesAt: string | null;
  /** Today's holiday or special session name for this segment, if any. */
  today: { kind: DayKind; name: string | null; timingsTba: boolean };
}

function segmentStatus(cal: MarketCalendar, at: number, segment: MarketSegment): SegmentStatus {
  const ymd = istDate(at);
  const mins = istMinutes(at);
  const plan = cal.plan(ymd, segment);
  const s = cal.session(new Date(at), SEGMENT_INFO[segment].exchanges[0]);
  const current = cal.currentWindow(at, segment);
  const next = current ? null : cal.nextWindow(at, segment);
  const sessionKind = (p: DayPlan): 'regular' | 'special' | 'partial' =>
    p.kind === 'special' ? 'special' : p.kind === 'partial' ? 'partial' : 'regular';
  const win = current ?? (next && next.plan.date === ymd ? next : null);
  let reason: SegmentStatus['reason'];
  if (current) reason = sessionKind(plan) === 'regular' ? 'regular' : sessionKind(plan);
  else if (s.kind === 'preOpen') reason = 'preOpen';
  else if (plan.kind === 'holiday' || (plan.kind === 'partial' && s.kind === 'holiday')) reason = 'holiday';
  else if (plan.kind === 'weekend') reason = 'weekend';
  else if (plan.kind === 'special' && plan.timingsTba) reason = 'specialTba';
  else if (plan.windows.length > 0 && mins < plan.windows[0].open) reason = 'beforeOpen';
  else reason = 'afterClose';
  return {
    segment,
    name: SEGMENT_INFO[segment].name,
    state: current ? 'open' : s.kind === 'preOpen' ? 'preOpen' : 'closed',
    reason,
    message: s.reason,
    session: win
      ? {
          kind: sessionKind(win.plan),
          name: win.plan.kind === 'regular' ? null : win.plan.name,
          start: iso(win.start),
          end: iso(win.end),
        }
      : null,
    opensAt: next ? iso(next.start) : null,
    closesAt: current ? iso(current.end) : null,
    today: { kind: plan.kind, name: plan.name, timingsTba: plan.timingsTba },
  };
}

export interface MarketStatusView {
  now: string;
  date: string;
  segments: Record<MarketSegment, SegmentStatus>;
  /** Today's holiday or special session, if any segment has one. */
  today: CalendarEvent | null;
  /** The next few days that differ from a plain week, after today. */
  upcoming: CalendarEvent[];
  source: { holidays: CalendarData['holidaySource']; fetchedAt: string | null };
}

/** Open or closed per segment now, today's event and what comes next. */
export function marketStatus(cal: MarketCalendar, at: number, upcomingDays = 60): MarketStatusView {
  const ymd = istDate(at);
  const segments = {} as Record<MarketSegment, SegmentStatus>;
  for (const s of MARKET_SEGMENTS) segments[s] = segmentStatus(cal, at, s);
  return {
    now: iso(at),
    date: ymd,
    segments,
    today: cal.eventOn(ymd),
    upcoming: cal.events(addDays(ymd, 1), addDays(ymd, upcomingDays)).slice(0, 5),
    source: { holidays: cal.data.holidaySource, fetchedAt: cal.data.fetchedAt },
  };
}

export interface CalendarView {
  generatedAt: string;
  timezone: 'Asia/Kolkata';
  from: string;
  to: string;
  source: {
    holidays: CalendarData['holidaySource'];
    fetchedAt: string | null;
    name: string;
    url: string | null;
  };
  segments: {
    id: MarketSegment;
    name: string;
    exchanges: readonly string[];
    days: string;
    preOpen: { start: string; end: string } | null;
    sessions: { start: string; end: string; label: string | null }[];
    note: string | null;
  }[];
  events: CalendarEvent[];
}

export const NSE_HOLIDAYS_PAGE =
  'https://www.nseindia.in/resources/exchange-communication-holidays';

/** The calendar for the next `months` months: regular hours plus every event. */
export function calendarView(cal: MarketCalendar, at: number, months: number): CalendarView {
  const from = istDate(at);
  const end = new Date(`${from}T00:00:00Z`);
  end.setUTCMonth(end.getUTCMonth() + months);
  const to = end.toISOString().slice(0, 10);
  const segments = MARKET_SEGMENTS.map((id) => {
    const r = regularHours(id, from);
    const sessions =
      id === 'MCX'
        ? [
            { start: hhmm(MCX_OPEN), end: hhmm(MCX_EVENING), label: 'Morning' },
            { start: hhmm(MCX_EVENING), end: hhmm(mcxCloseMinutes(from)), label: 'Evening' },
          ]
        : r.windows.map((w) => ({ start: hhmm(w.open), end: hhmm(w.close), label: null }));
    return {
      id,
      name: SEGMENT_INFO[id].name,
      exchanges: SEGMENT_INFO[id].exchanges,
      days: 'Monday to Friday',
      preOpen: r.preOpen ? { start: hhmm(r.preOpen.open), end: hhmm(r.preOpen.close) } : null,
      sessions,
      note:
        id === 'MCX'
          ? 'The evening session ends at 23:55 while the US is on daylight saving time (March to early November), and at 23:30 otherwise.'
          : id === 'EQ'
            ? 'Stocks with F&O contracts end continuous trading at 15:15 and close in an auction to 15:35.'
            : null,
    };
  });
  return {
    generatedAt: iso(at),
    timezone: 'Asia/Kolkata',
    from,
    to,
    source: {
      holidays: cal.data.holidaySource,
      fetchedAt: cal.data.fetchedAt,
      name:
        cal.data.holidaySource === 'nse'
          ? 'NSE trading holidays'
          : 'StockVirtue’s copy of the exchanges’ holiday lists',
      url: NSE_HOLIDAYS_PAGE,
    },
    segments,
    events: cal.events(from, to),
  };
}
