import {
  addDays,
  dayLabel,
  hhmm,
  isValidYmd,
  isWeekend,
  joinAnd,
  parseHhmm,
  SEGMENT_NAME,
  SEGMENTS,
} from '@/market/calendar';
import type { CalendarEvent, MarketSegment, SegmentDay } from '@/market/types';
import type {
  CalendarEntryBody,
  CalendarEntryKind,
  CalendarEntryView,
  MarketCalendarOverview,
} from './types';

/**
 * The portal's Market calendar, without React: the entry form's checks (the
 * API's rules, in plain words), what an entry will do, and the upcoming days
 * grouped by date. Times are "HH:MM", IST; the API stores minutes.
 */

export const KIND_LABEL: Record<CalendarEntryKind, string> = {
  SPECIAL_SESSION: 'Special session',
  HOLIDAY: 'Holiday',
  TRADING_DAY: 'Trading day',
};

export interface EntryForm {
  date: string;
  kind: CalendarEntryKind;
  segments: MarketSegment[];
  opensAt: string;
  closesAt: string;
  name: string;
  note: string;
  source: string;
  sourceUrl: string;
}

export type EntryErrors = Partial<Record<keyof EntryForm, string>>;

/** The API's limits (MarketCalendarEntry's columns). */
export const LIMITS = { name: 80, note: 280, source: 200, sourceUrl: 500 };

export function blankEntry(): EntryForm {
  return {
    date: '',
    kind: 'SPECIAL_SESSION',
    segments: ['EQ'],
    opensAt: '',
    closesAt: '',
    name: '',
    note: '',
    source: '',
    sourceUrl: '',
  };
}

export function entryForm(e: CalendarEntryView): EntryForm {
  return {
    date: e.date,
    kind: e.kind,
    segments: SEGMENTS.filter((s) => e.segments.includes(s)),
    opensAt: e.opensAt ?? '',
    closesAt: e.closesAt ?? '',
    name: e.name,
    note: e.note ?? '',
    source: e.source ?? '',
    sourceUrl: e.sourceUrl ?? '',
  };
}

/** The dates an entry may have: a year back to two years ahead. */
export function dateBounds(today: string): { min: string; max: string } {
  return { min: addDays(today, -366), max: addDays(today, 731) };
}

const tidy = (v: string) => v.trim().replace(/\s+/g, ' ');

function isWebLink(v: string): boolean {
  try {
    const u = new URL(v);
    return (
      (u.protocol === 'https:' || u.protocol === 'http:') &&
      u.hostname.includes('.')
    );
  } catch {
    return false;
  }
}

/**
 * Checks an entry the way the API will. Times count only on a special
 * session: both or neither (neither = timings to be announced), the close
 * after the open; "9:15" is read as "09:15".
 */
export function checkEntry(
  form: EntryForm,
  today: string,
): { errors: EntryErrors; body: CalendarEntryBody | null } {
  const errors: EntryErrors = {};
  const date = form.date.trim();
  const { min, max } = dateBounds(today);
  if (!date) errors.date = 'Choose a date.';
  else if (!isValidYmd(date)) errors.date = 'That date doesn’t exist.';
  else if (date < min || date > max) {
    errors.date = 'Choose a date from a year back to two years ahead.';
  }

  const segments = SEGMENTS.filter((s) => form.segments.includes(s));
  if (segments.length === 0) errors.segments = 'Choose at least one market.';

  const name = tidy(form.name);
  if (!name) errors.name = 'Give the entry a name, such as “Muhurat trading”.';
  else if (name.length > LIMITS.name) {
    errors.name = `Keep the name to ${LIMITS.name} characters.`;
  }

  let opensAt: string | null = null;
  let closesAt: string | null = null;
  if (form.kind === 'SPECIAL_SESSION') {
    const open = form.opensAt.trim();
    const close = form.closesAt.trim();
    const o = open ? parseHhmm(open) : null;
    const c = close ? parseHhmm(close) : null;
    if (open && o === null) {
      errors.opensAt =
        'Write the opening time as HH:MM in 24-hour IST, such as 14:20.';
    }
    if (close && c === null) {
      errors.closesAt =
        'Write the closing time as HH:MM in 24-hour IST, such as 15:30.';
    }
    if (!errors.opensAt && !errors.closesAt) {
      if (open && !close) {
        errors.closesAt =
          'Give the closing time too, or leave both empty while the timings aren’t announced.';
      } else if (close && !open) {
        errors.opensAt =
          'Give the opening time too, or leave both empty while the timings aren’t announced.';
      } else if (o !== null && c !== null && c <= o) {
        errors.closesAt = 'The session has to close after it opens.';
      }
    }
    opensAt = o === null ? null : hhmm(o);
    closesAt = c === null ? null : hhmm(c);
  }

  const note = tidy(form.note) || null;
  if (note && note.length > LIMITS.note) {
    errors.note = `Keep the note to ${LIMITS.note} characters.`;
  }
  const source = tidy(form.source) || null;
  if (source && source.length > LIMITS.source) {
    errors.source = `Keep the source to ${LIMITS.source} characters.`;
  }
  const sourceUrl = form.sourceUrl.trim() || null;
  if (sourceUrl && sourceUrl.length > LIMITS.sourceUrl) {
    errors.sourceUrl = `Keep the link to ${LIMITS.sourceUrl} characters.`;
  } else if (sourceUrl && !isWebLink(sourceUrl)) {
    errors.sourceUrl = 'Give the whole link, starting with https://.';
  }

  if (Object.keys(errors).length > 0) return { errors, body: null };
  return {
    errors,
    body: {
      date,
      kind: form.kind,
      segments,
      name,
      note,
      opensAt,
      closesAt,
      source,
      sourceUrl,
    },
  };
}

/**
 * What an entry will do, in one sentence, with a caution when it changes
 * nothing; null until the date and the markets are chosen.
 */
export function entryEffect(
  form: EntryForm,
  holidays: readonly { date: string; segment: MarketSegment }[],
): { text: string; caution: string | null } | null {
  if (!isValidYmd(form.date)) return null;
  const segments = SEGMENTS.filter((s) => form.segments.includes(s));
  if (segments.length === 0) return null;
  const day = dayLabel(form.date, true);
  const markets = joinAnd(segments.map((s) => SEGMENT_NAME[s]));
  const weekend = isWeekend(form.date);
  switch (form.kind) {
    case 'SPECIAL_SESSION': {
      const open = form.opensAt.trim();
      const close = form.closesAt.trim();
      if (!open && !close) {
        return {
          text: `${day}: closed for ${markets} until you add the timings (the app and the website say “timings to be announced”).`,
          caution: null,
        };
      }
      const o = parseHhmm(open);
      const c = parseHhmm(close);
      if (o === null || c === null || c <= o) return null;
      return {
        text: `${day}: trading only ${hhmm(o)}–${hhmm(c)} IST for ${markets}.`,
        caution: null,
      };
    }
    case 'HOLIDAY':
      return {
        text: `${day}: closed all day for ${markets}.`,
        caution: weekend
          ? 'That’s a weekend, when the markets are closed anyway.'
          : null,
      };
    case 'TRADING_DAY': {
      const listed = holidays.some(
        (h) => h.date === form.date && segments.includes(h.segment),
      );
      return {
        text: `${day}: regular hours for ${markets}.`,
        caution:
          !weekend && !listed
            ? 'The exchanges list no holiday that day for these markets, so this entry changes nothing.'
            : null,
      };
    }
  }
}

// ── Upcoming days ────────────────────────────────────────────────────────

export interface DayGroup {
  date: string;
  /** What the calendar does that day (null when no market differs). */
  event: CalendarEvent | null;
  /** The owner's entries on that date. */
  entries: CalendarEntryView[];
}

/** Every day from `from` with an event or an owner's entry, in date order. */
export function groupDays(
  events: readonly CalendarEvent[],
  entries: readonly CalendarEntryView[],
  from: string,
): DayGroup[] {
  const days = new Map<string, DayGroup>();
  const at = (date: string) => {
    let g = days.get(date);
    if (!g) {
      g = { date, event: null, entries: [] };
      days.set(date, g);
    }
    return g;
  };
  for (const e of events) if (e.date >= from) at(e.date).event = e;
  for (const x of entries) if (x.date >= from) at(x.date).entries.push(x);
  return [...days.values()].sort((a, b) => a.date.localeCompare(b.date));
}

/** Markets with the same outcome from the exchanges' data, on one day. */
export interface ExchangeRow {
  segments: MarketSegment[];
  day: SegmentDay;
}

/**
 * What the exchanges' data decides on a day for the markets no owner entry
 * covers: closures, part days and special sessions, markets with the same
 * outcome together. A weekend's closure isn't listed: it is no news.
 */
export function exchangeRows(group: DayGroup): ExchangeRow[] {
  const e = group.event;
  if (!e) return [];
  const owned = new Set(group.entries.flatMap((x) => x.segments));
  const weekend = isWeekend(group.date);
  const rows: ExchangeRow[] = [];
  const keys: string[] = [];
  for (const s of SEGMENTS) {
    const d = e.segments[s];
    if (owned.has(s) || !d || d.status === 'open') continue;
    if (d.status === 'closed' && weekend) continue;
    const key = JSON.stringify([
      d.status,
      d.name,
      d.sessions,
      d.timingsTba,
      d.source,
      d.sourceUrl,
    ]);
    const i = keys.indexOf(key);
    if (i >= 0) rows[i].segments.push(s);
    else {
      keys.push(key);
      rows.push({ segments: [s], day: d });
    }
  }
  return rows;
}

/** The exchanges' listings an entry replaces for its day and markets. */
export function replacedListings(
  entry: Pick<CalendarEntryView, 'date' | 'segments'>,
  synced: Pick<MarketCalendarOverview['synced'], 'holidays' | 'specials'>,
): string[] {
  const names = new Set<string>();
  for (const h of synced.holidays) {
    if (h.date === entry.date && entry.segments.includes(h.segment)) {
      names.add(h.name);
    }
  }
  for (const s of synced.specials) {
    if (s.date === entry.date && s.segments.some((x) => entry.segments.includes(x))) {
      names.add(s.name);
    }
  }
  return [...names];
}
