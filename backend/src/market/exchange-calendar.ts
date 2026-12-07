import {
  CalendarEntry,
  ExchangeHoliday,
  MarketSegment,
  NSE_HOLIDAYS_PAGE,
} from '../common/market-calendar';

/**
 * The exchanges' published trading holidays, per market segment.
 *
 * Source: NSE's public holiday master (the JSON behind
 * nseindia.in/resources/exchange-communication-holidays):
 *   GET https://www.nseindia.in/api/holiday-master?type=trading
 * (nseindia.com answers 301 to nseindia.in since late 2026; seen 7 Dec 2026.)
 * It lists each NSE segment's holidays for the year: NSE publishes the next
 * year's list in mid-December. The segments used here:
 *   CM  → EQ  (NSE and BSE equity: the exchanges share the calendar)
 *   FO  → FO  (equity derivatives)
 *   CD  → CDS (currency derivatives, which also close for bank holidays)
 *   COM → MCX (commodities), with `morning_session` / `evening_session`
 *         flags ("Open" / "Closed") for the 09:00–17:00 and 17:00–close
 *         sessions.
 *
 * MCX: mcxindia.com refuses automated requests (HTTP 403 to plain clients on
 * 6 Nov 2026), so it can't be synced. NSE's commodity segment list matches
 * MCX's own 2026 calendar (MCX circulars MCX/TRD/636/2025 of 15 Dec 2025 and
 * MCX/TRD/017/2026), date for date and session for session, so the commodity
 * holidays come from it; the owner can override any day in the portal.
 *
 * Muhurat trading: NSE marks the Diwali Laxmi Pujan holiday with "*" ("Muhurat
 * trading will be conducted…; timings shall be notified subsequently"), so
 * that day becomes a special session with its timings to be announced, until
 * the owner enters them from the exchange's circular.
 */

/** NSE's site, current address first; the old one still redirects. */
export const NSE_ORIGINS = [
  'https://www.nseindia.in',
  'https://www.nseindia.com',
] as const;
export const NSE_HOLIDAY_MASTER_PATH = '/api/holiday-master?type=trading';
export const NSE_HOLIDAYS_PAGE_PATH =
  '/resources/exchange-communication-holidays';
export const NSE_HOLIDAY_MASTER_URL = `${NSE_ORIGINS[0]}${NSE_HOLIDAY_MASTER_PATH}`;

export const MUHURAT_NAME = 'Muhurat trading';

/** NSE holiday-master segment key → the calendar's segment. */
const NSE_SEGMENTS: Record<string, MarketSegment> = {
  CM: 'EQ',
  FO: 'FO',
  CD: 'CDS',
  COM: 'MCX',
};

export interface ExchangeHolidaySet {
  holidays: ExchangeHoliday[];
  /** Special sessions the data announces (Muhurat trading). */
  specials: CalendarEntry[];
}

const MONTHS: Record<string, string> = {
  jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06',
  jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12',
};

/** "04-Mar-2026" → "2026-03-04"; null for anything else. */
export function nseDateToIso(raw: string): string | null {
  const m = /^(\d{1,2})-([A-Za-z]{3})-(\d{4})$/.exec(raw.trim());
  if (!m) return null;
  const month = MONTHS[m[2].toLowerCase()];
  if (!month) return null;
  return `${m[3]}-${month}-${m[1].padStart(2, '0')}`;
}

/** NSE's "Diwali Laxmi Pujan*": the asterisk announces Muhurat trading. */
export function marksMuhurat(description: string): boolean {
  return /\*\s*$/.test(description) && /la(k)?xmi|lakshmi/i.test(description);
}

/** "Diwali Laxmi Pujan*" → "Diwali Laxmi Pujan". */
function cleanName(description: string): string {
  return description.replace(/\*+\s*$/, '').replace(/\s+/g, ' ').trim();
}

const open = (flag: unknown) => typeof flag === 'string' && /^open$/i.test(flag.trim());

/**
 * Reads NSE's holiday master. Null when the answer doesn't look like one (no
 * equity rows), so a bad answer never replaces a good calendar.
 */
export function parseNseHolidayMaster(raw: unknown): ExchangeHolidaySet | null {
  if (!raw || typeof raw !== 'object') return null;
  const data = raw as Record<string, unknown>;
  const holidays: ExchangeHoliday[] = [];
  const muhurat = new Map<string, MarketSegment[]>();
  for (const [key, segment] of Object.entries(NSE_SEGMENTS)) {
    const rows = data[key];
    if (!Array.isArray(rows)) continue;
    const seen = new Set<string>();
    for (const row of rows) {
      if (!row || typeof row !== 'object') continue;
      const r = row as Record<string, unknown>;
      const rawDate = r.tradingDate ?? r.holidayDate;
      const description = r.description ?? r.holiday;
      if (typeof rawDate !== 'string' || typeof description !== 'string') continue;
      const date = nseDateToIso(rawDate);
      if (!date || seen.has(date)) continue;
      seen.add(date);
      const name = cleanName(description) || 'Trading holiday';
      const holiday: ExchangeHoliday = { date, segment, name };
      if (segment === 'MCX') {
        holiday.morning = open(r.morning_session);
        holiday.evening = open(r.evening_session);
      }
      holidays.push(holiday);
      if (marksMuhurat(description)) {
        muhurat.set(date, [...(muhurat.get(date) ?? []), segment]);
      }
    }
  }
  if (!holidays.some((h) => h.segment === 'EQ')) return null;
  holidays.sort((a, b) => a.date.localeCompare(b.date) || a.segment.localeCompare(b.segment));
  const specials: CalendarEntry[] = [...muhurat.entries()].map(([date, segments]) => ({
    id: null,
    date,
    kind: 'SPECIAL_SESSION',
    segments,
    name: MUHURAT_NAME,
    note: 'The exchange announces the timings in a circular before Diwali.',
    opensAt: null,
    closesAt: null,
    origin: 'exchange',
    source: 'NSE trading holidays',
    sourceUrl: NSE_HOLIDAYS_PAGE,
  }));
  return { holidays, specials };
}

/**
 * NSE's data for the years it covers, the bundled list for the rest, per
 * segment: so a calendar fetched in January still knows December's days,
 * and a segment missing from an answer falls back instead of opening.
 */
export function mergeHolidaySets(
  fresh: ExchangeHolidaySet,
  fallback: ExchangeHolidaySet,
): ExchangeHolidaySet {
  const covered = new Set(fresh.holidays.map((h) => `${h.segment}|${h.date.slice(0, 4)}`));
  const keep = (date: string, segments: MarketSegment[]) =>
    segments.some((s) => !covered.has(`${s}|${date.slice(0, 4)}`));
  const holidays = [
    ...fresh.holidays,
    ...fallback.holidays.filter((h) => !covered.has(`${h.segment}|${h.date.slice(0, 4)}`)),
  ].sort((a, b) => a.date.localeCompare(b.date) || a.segment.localeCompare(b.segment));
  const freshDates = new Set(fresh.specials.map((s) => s.date));
  const specials = [
    ...fresh.specials,
    ...fallback.specials.filter((s) => !freshDates.has(s.date) && keep(s.date, s.segments)),
  ];
  return { holidays, specials };
}

// ─── The bundled list ─────────────────────────────────────────────────────
//
// NSE's holiday master as fetched on 6 Nov 2026 (2026), plus the 2025 equity
// holidays the app shipped with. Used until the first sync lands and when NSE
// can't be reached. Refresh it once a year, after the exchanges publish the
// next year's list (mid December): paste NSE's CM, FO, CD and COM rows.

type Row = [date: string, description: string];
type ComRow = [date: string, description: string, morning: string | null, evening: string | null];

// prettier-ignore
const EQUITY_2026: Row[] = [
  ['15-Jan-2026', 'Municipal Corporation Election - Maharashtra'],
  ['26-Jan-2026', 'Republic Day'],
  ['15-Feb-2026', 'Mahashivratri'],
  ['03-Mar-2026', 'Holi'],
  ['21-Mar-2026', 'Id-Ul-Fitr (Ramadan Eid)'],
  ['26-Mar-2026', 'Shri Ram Navami'],
  ['31-Mar-2026', 'Shri Mahavir Jayanti'],
  ['03-Apr-2026', 'Good Friday'],
  ['14-Apr-2026', 'Dr. Baba Saheb Ambedkar Jayanti'],
  ['01-May-2026', 'Maharashtra Day'],
  ['28-May-2026', 'Bakri Id'],
  ['26-Jun-2026', 'Muharram'],
  ['15-Aug-2026', 'Independence Day'],
  ['14-Sep-2026', 'Ganesh Chaturthi'],
  ['02-Oct-2026', 'Mahatma Gandhi Jayanti'],
  ['20-Oct-2026', 'Dussehra'],
  ['08-Nov-2026', 'Diwali Laxmi Pujan*'],
  ['10-Nov-2026', 'Diwali-Balipratipada'],
  ['24-Nov-2026', 'Prakash Gurpurb Sri Guru Nanak Dev'],
  ['25-Dec-2026', 'Christmas'],
];

// prettier-ignore
const EQUITY_2025: Row[] = [
  ['26-Feb-2025', 'Maha Shivaratri'],
  ['14-Mar-2025', 'Holi'],
  ['31-Mar-2025', 'Eid-ul-Fitr'],
  ['10-Apr-2025', 'Mahavir Jayanti'],
  ['14-Apr-2025', 'Ambedkar Jayanti'],
  ['18-Apr-2025', 'Good Friday'],
  ['01-May-2025', 'Maharashtra Day'],
  ['15-Aug-2025', 'Independence Day'],
  ['27-Aug-2025', 'Ganesh Chaturthi'],
  ['02-Oct-2025', 'Mahatma Gandhi Jayanti'],
  ['21-Oct-2025', 'Diwali (Laxmi Pujan)'],
  ['22-Oct-2025', 'Balipratipada'],
  ['05-Nov-2025', 'Guru Nanak Jayanti'],
  ['25-Dec-2025', 'Christmas'],
];

// prettier-ignore
const CURRENCY_2026: Row[] = [
  ['15-Jan-2026', 'Municipal Corporation Election - Maharashtra'],
  ['26-Jan-2026', 'Republic Day'],
  ['15-Feb-2026', 'Mahashivratri'],
  ['19-Feb-2026', 'Chatrapati Shivaji Maharaj Jayanti'],
  ['03-Mar-2026', 'Holi'],
  ['19-Mar-2026', 'Gudi Padwa'],
  ['21-Mar-2026', 'Id-Ul-Fitr (Ramadan Eid)'],
  ['26-Mar-2026', 'Shri Ram Navami'],
  ['31-Mar-2026', 'Shri Mahavir Jayanti'],
  ['01-Apr-2026', 'Annual Bank Closing'],
  ['03-Apr-2026', 'Good Friday'],
  ['14-Apr-2026', 'Dr. Baba Saheb Ambedkar Jayanti'],
  ['01-May-2026', 'Maharashtra Day / Buddha Pournima'],
  ['28-May-2026', 'Bakri Id'],
  ['26-Jun-2026', 'Muharram'],
  ['15-Aug-2026', 'Independence Day / Parsi New Year'],
  ['26-Aug-2026', 'Id-E-Milad'],
  ['14-Sep-2026', 'Ganesh Chaturthi'],
  ['02-Oct-2026', 'Mahatma Gandhi Jayanti'],
  ['20-Oct-2026', 'Dussehra'],
  ['08-Nov-2026', 'Diwali Laxmi Pujan*'],
  ['10-Nov-2026', 'Diwali-Balipratipada'],
  ['24-Nov-2026', 'Prakash Gurpurb Sri Guru Nanak Dev'],
  ['25-Dec-2026', 'Christmas'],
];

// prettier-ignore
const COMMODITY_2026: ComRow[] = [
  ['01-Jan-2026', 'New year', 'Open', 'Closed'],
  ['15-Jan-2026', 'Municipal Corporation Election - Maharashtra', 'Closed', 'Open'],
  ['26-Jan-2026', 'Republic Day', 'Closed', 'Closed'],
  ['15-Feb-2026', 'Mahashivratri', 'Closed', 'Closed'],
  ['03-Mar-2026', 'Holi', 'Closed', 'Open'],
  ['21-Mar-2026', 'Id-Ul-Fitr (Ramadan Eid)', 'Closed', 'Closed'],
  ['26-Mar-2026', 'Shri Ram Navami', 'Closed', 'Open'],
  ['31-Mar-2026', 'Shri Mahavir Jayanti', 'Closed', 'Open'],
  ['03-Apr-2026', 'Good Friday', 'Closed', 'Closed'],
  ['14-Apr-2026', 'Dr. Baba Saheb Ambedkar Jayanti', 'Closed', 'Open'],
  ['01-May-2026', 'Maharashtra Day', 'Closed', 'Open'],
  ['28-May-2026', 'Bakri Id', 'Closed', 'Open'],
  ['26-Jun-2026', 'Muharram', 'Closed', 'Open'],
  ['15-Aug-2026', 'Independence Day', 'Closed', 'Closed'],
  ['14-Sep-2026', 'Ganesh Chaturthi', 'Closed', 'Open'],
  ['02-Oct-2026', 'Mahatma Gandhi Jayanti', 'Closed', 'Closed'],
  ['20-Oct-2026', 'Dussehra', 'Closed', 'Open'],
  ['08-Nov-2026', 'Diwali Laxmi Pujan*', null, null],
  ['10-Nov-2026', 'Diwali-Balipratipada', 'Closed', 'Open'],
  ['24-Nov-2026', 'Prakash Gurpurb Sri Guru Nanak Dev', 'Closed', 'Open'],
  ['25-Dec-2026', 'Christmas', 'Closed', 'Closed'],
];

const rows = (list: Row[]) =>
  list.map(([tradingDate, description]) => ({ tradingDate, description }));

/** The bundled list, in NSE's own shape, read by the same parser. */
export const CURATED_HOLIDAY_MASTER = {
  CM: rows([...EQUITY_2025, ...EQUITY_2026]),
  FO: rows([...EQUITY_2025, ...EQUITY_2026]),
  CD: rows(CURRENCY_2026),
  COM: COMMODITY_2026.map(([tradingDate, description, morning, evening]) => ({
    tradingDate,
    description,
    morning_session: morning,
    evening_session: evening,
  })),
};

export function curatedHolidays(): ExchangeHolidaySet {
  // The bundled list always parses: it has equity rows.
  return parseNseHolidayMaster(CURATED_HOLIDAY_MASTER)!;
}
