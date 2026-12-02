import type {
  CalendarEvent,
  MarketSegment,
  MarketStatusData,
  SegmentDay,
} from './types';

/**
 * The market calendar's pure helpers, shared by the website and the
 * portal's Market calendar page: IST dates ("YYYY-MM-DD"), times ("HH:MM",
 * IST; the API stores minutes after midnight) and the one quiet line
 * /news/markets shows about a special session or the next holiday. Type
 * imports only, so a plain node check can load it.
 */

export const SEGMENTS: readonly MarketSegment[] = ['EQ', 'FO', 'CDS', 'MCX'];

/** Each segment's name (as the API names it). */
export const SEGMENT_NAME: Record<MarketSegment, string> = {
  EQ: 'NSE & BSE equity',
  FO: 'F&O',
  CDS: 'Currency',
  MCX: 'MCX commodities',
};

/** Short names, for chips and the website's line. */
export const SEGMENT_SHORT: Record<MarketSegment, string> = {
  EQ: 'NSE · BSE',
  FO: 'F&O',
  CDS: 'Currency',
  MCX: 'MCX',
};

// ── Dates (IST calendar days) ────────────────────────────────────────────

const IST_MS = 330 * 60_000;
const DAY_MS = 86_400_000;
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

/** The IST date of an instant: "2026-11-08". */
export function istDate(ms: number): string {
  return new Date(ms + IST_MS).toISOString().slice(0, 10);
}

/** Whether `v` is a real date written "YYYY-MM-DD". */
export function isValidYmd(v: unknown): v is string {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const t = Date.parse(`${v}T00:00:00Z`);
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === v;
}

export function addDays(ymd: string, days: number): string {
  return new Date(Date.parse(`${ymd}T00:00:00Z`) + days * DAY_MS)
    .toISOString()
    .slice(0, 10);
}

/** Whole days from `from` to `to` (negative when `to` is earlier). */
export function daysBetween(from: string, to: string): number {
  return Math.round(
    (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS,
  );
}

export function isWeekend(ymd: string): boolean {
  const day = new Date(`${ymd}T00:00:00Z`).getUTCDay();
  return day === 0 || day === 6;
}

/** "Tue 10 Nov", or "Tue 10 Nov 2026" with the year. */
export function dayLabel(ymd: string, withYear = false): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const weekday = WEEKDAYS[new Date(`${ymd}T00:00:00Z`).getUTCDay()];
  const text = `${weekday} ${d} ${MONTHS[m - 1].slice(0, 3)}`;
  return withYear ? `${text} ${y}` : text;
}

/** "November 2026". */
export function monthLabel(ymd: string): string {
  return `${MONTHS[Number(ymd.slice(5, 7)) - 1]} ${ymd.slice(0, 4)}`;
}

// ── Times ("HH:MM", IST) ─────────────────────────────────────────────────

/** Minutes after midnight → "HH:MM" (870 → "14:30"). */
export function hhmm(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/**
 * "14:30" (or "9:30") → minutes after midnight; null for anything that
 * isn't a 24-hour time.
 */
export function parseHhmm(raw: unknown): number | null {
  if (typeof raw !== 'string') return null;
  const m = /^(\d{1,2}):([0-5]\d)$/.exec(raw.trim());
  if (!m) return null;
  const h = Number(m[1]);
  return h <= 23 ? h * 60 + Number(m[2]) : null;
}

/** "14:20" → { time: "2:20", period: "pm" }, the website's clock. */
function clock(t: string): { time: string; period: 'am' | 'pm' } | null {
  const minutes = parseHhmm(t);
  if (minutes === null) return null;
  const h = Math.floor(minutes / 60);
  return {
    time: `${h % 12 || 12}:${String(minutes % 60).padStart(2, '0')}`,
    period: h < 12 ? 'am' : 'pm',
  };
}

/** "18:15", "19:15" → "6:15–7:15 pm"; "09:15", "15:30" → "9:15 am–3:30 pm". */
export function timeRange(start: string, end: string): string {
  const a = clock(start);
  const b = clock(end);
  if (!a || !b) return `${start}–${end}`;
  return a.period === b.period
    ? `${a.time}–${b.time} ${b.period}`
    : `${a.time} ${a.period}–${b.time} ${b.period}`;
}

/** A day's trading windows as the website writes them, joined by "and". */
export function sessionsText(
  sessions: readonly { start: string; end: string }[],
): string {
  return sessions.map((s) => timeRange(s.start, s.end)).join(' and ');
}

/** "A", "A and B", "A, B and C". */
export function joinAnd(items: readonly string[]): string {
  if (items.length <= 1) return items[0] ?? '';
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

// ── The website's line (/news/markets) ───────────────────────────────────

/** How far ahead the line looks, in days (today included). */
export const LINE_DAYS = 7;

function isEvent(v: unknown): v is CalendarEvent {
  if (!v || typeof v !== 'object') return false;
  const e = v as Partial<CalendarEvent>;
  return isValidYmd(e.date) && !!e.segments && typeof e.segments === 'object';
}

/** One segment's day, if the answer has a usable one. */
function dayOf(e: CalendarEvent, segment: MarketSegment): SegmentDay | null {
  const d = (e.segments as Partial<Record<MarketSegment, SegmentDay>>)[segment];
  return d && typeof d.status === 'string' && Array.isArray(d.sessions)
    ? d
    : null;
}

const nameOf = (e: CalendarEvent, d: SegmentDay | null): string =>
  d?.name?.trim() || e.name?.trim() || '';

/** "Muhurat trading, 6:15–7:15 pm", or "…, timings to be announced". */
function sessionPart(name: string, d: SegmentDay): string {
  const times =
    d.timingsTba || d.sessions.length === 0
      ? 'timings to be announced'
      : sessionsText(d.sessions);
  return name ? `${name}, ${times}` : times;
}

const titled = (subject: string, when: string, rest: string) =>
  rest ? `${subject} ${when}: ${rest}` : `${subject} ${when}`;

/**
 * What the line says about one day, and whether it concerns NSE and BSE;
 * null when there is nothing to say (a part day for no market, …).
 */
function eventLine(
  e: CalendarEvent,
  today: string,
): { text: string; equity: boolean } | null {
  const when = e.date === today ? 'today' : dayLabel(e.date);
  const weekend = isWeekend(e.date);
  const eq = dayOf(e, 'EQ');

  // NSE and BSE first: a special session, a holiday, a day opened.
  if (eq?.status === 'special') {
    return {
      text: titled('Special session', when, sessionPart(nameOf(e, eq), eq)),
      equity: true,
    };
  }
  if (eq?.status === 'closed' && !weekend) {
    const mcx = dayOf(e, 'MCX');
    const mcxTrades =
      mcx && mcx.status !== 'closed' && mcx.sessions.length > 0
        ? ` · MCX ${sessionsText(mcx.sessions)}`
        : '';
    return {
      text: titled('Markets closed', when, nameOf(e, eq)) + mcxTrades,
      equity: true,
    };
  }
  // A regular day with a name is one the owner made a trading day: a
  // weekend session, or an exchange holiday called off.
  if (eq?.status === 'open' && eq.name) {
    return weekend
      ? {
          text: titled('Markets open', when, sessionPart(eq.name, eq)),
          equity: true,
        }
      : { text: titled('Markets open as usual', when, eq.name), equity: true };
  }

  // Then the other markets.
  const others = SEGMENTS.filter((s) => s !== 'EQ');
  const special = others.find((s) => dayOf(e, s)?.status === 'special');
  if (special) {
    const d = dayOf(e, special)!;
    return {
      text: titled(
        `${SEGMENT_SHORT[special]} special session`,
        when,
        sessionPart(nameOf(e, d), d),
      ),
      equity: false,
    };
  }
  if (!weekend) {
    const closed = others.filter((s) => dayOf(e, s)?.status === 'closed');
    if (closed.length > 0) {
      return {
        text: titled(
          `${joinAnd(closed.map((s) => SEGMENT_SHORT[s]))} closed`,
          when,
          nameOf(e, dayOf(e, closed[0])),
        ),
        equity: false,
      };
    }
  }
  const part = others.find((s) => {
    const d = dayOf(e, s);
    return d?.status === 'partial' && d.sessions.length > 0;
  });
  if (part) {
    const d = dayOf(e, part)!;
    return {
      text: titled(
        `${SEGMENT_SHORT[part]} trades only ${sessionsText(d.sessions)}`,
        when,
        nameOf(e, d),
      ),
      equity: false,
    };
  }
  return null;
}

/**
 * The quiet line beside the market status on /news/markets:
 * - on a special session's day, "Special session today: Muhurat trading,
 *   6:15–7:15 pm" (the times from the data: NSE and BSE's when they trade);
 * - otherwise the next holiday or special session within `days` days,
 *   today included, NSE and BSE's before the other markets': "Markets
 *   closed Tue 10 Nov: Diwali-Balipratipada";
 * - otherwise null, as for no answer (an older API without the endpoint).
 * `now` decides what today is (IST), so an answer cached from before
 * midnight still reads right.
 */
export function calendarLine(
  status: MarketStatusData | null | undefined,
  now: number = Date.now(),
  days: number = LINE_DAYS,
): string | null {
  if (!status || typeof status !== 'object') return null;
  const today = istDate(now);
  const last = addDays(today, days);
  const upcoming = Array.isArray(status.upcoming) ? status.upcoming : [];
  const byDate = new Map<string, CalendarEvent>();
  for (const e of [status.today, ...upcoming]) {
    if (isEvent(e) && e.date >= today && e.date <= last && !byDate.has(e.date)) {
      byDate.set(e.date, e);
    }
  }
  const lines = [...byDate.values()]
    .sort((a, b) => a.date.localeCompare(b.date))
    .flatMap((e) => {
      const line = eventLine(e, today);
      return line ? [{ e, ...line }] : [];
    });
  // A special session today comes first, whichever market holds it.
  const specialToday = lines.find(
    (x) =>
      x.e.date === today &&
      SEGMENTS.some((s) => dayOf(x.e, s)?.status === 'special'),
  );
  return (specialToday ?? lines.find((x) => x.equity) ?? lines[0])?.text ?? null;
}
