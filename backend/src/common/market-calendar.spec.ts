import {
  CalendarEntry,
  calendarOf,
  calendarView,
  istInstant,
  MarketCalendar,
  marketStatus,
  segmentOf,
} from './market-calendar';
import { isMarketOpen, marketSession } from './market-hours';
import { curatedHolidays } from '../market/exchange-calendar';

/// The market calendar: regular hours per segment, the exchanges' holidays,
/// MCX half days, special sessions (Muhurat trading on Sunday 8 Nov 2026) and
/// the owner's overrides. Times are IST; `at('2026-11-08 14:30')`.

const at = (ist: string) => new Date(`${ist.replace(' ', 'T')}:00+05:30`);

/** The four rows the migration seeds for Muhurat trading 2026. */
const MUHURAT: CalendarEntry[] = [
  { segs: ['EQ'], o: 860, c: 930 },
  { segs: ['FO'], o: 860, c: 940 },
  { segs: ['CDS'], o: 860, c: 930 },
  { segs: ['MCX'], o: null, c: null },
].map(({ segs, o, c }) => ({
  id: null,
  date: '2026-11-08',
  kind: 'SPECIAL_SESSION',
  segments: segs as CalendarEntry['segments'],
  name: 'Muhurat trading',
  note: null,
  opensAt: o,
  closesAt: c,
  origin: 'owner',
  source: 'NSE circular',
  sourceUrl: null,
}));

function calendar(entries: CalendarEntry[] = MUHURAT) {
  const set = curatedHolidays();
  return new MarketCalendar({
    holidays: set.holidays,
    entries: [...set.specials, ...entries],
    holidaySource: 'curated',
    fetchedAt: null,
  });
}

const owner = (e: Partial<CalendarEntry>): CalendarEntry => ({
  id: 'x',
  date: '2026-11-11',
  kind: 'HOLIDAY',
  segments: ['EQ'],
  name: 'Test',
  note: null,
  opensAt: null,
  closesAt: null,
  origin: 'owner',
  source: null,
  sourceUrl: null,
  ...e,
});

describe('segments', () => {
  it('maps exchange codes to segments', () => {
    expect(['NSE', 'BSE', undefined, 'XYZ'].map(segmentOf)).toEqual(['EQ', 'EQ', 'EQ', 'EQ']);
    expect(['NFO', 'BFO'].map(segmentOf)).toEqual(['FO', 'FO']);
    expect(['CDS', 'BCD'].map(segmentOf)).toEqual(['CDS', 'CDS']);
    expect(['MCX', 'NCO'].map(segmentOf)).toEqual(['MCX', 'MCX']);
  });
});

describe('regular hours (Thu 5 Nov 2026)', () => {
  const cal = calendar();
  it('NSE and BSE: pre-open 09:00–09:15, open 09:15–15:30', () => {
    expect(cal.session(at('2026-11-05 09:05'), 'NSE').kind).toBe('preOpen');
    expect(cal.isOpen(at('2026-11-05 09:15'), 'NSE')).toBe(true);
    expect(cal.isOpen(at('2026-11-05 15:29'), 'BSE')).toBe(true);
    expect(cal.session(at('2026-11-05 15:30'), 'NSE').kind).toBe('closed');
  });
  it('F&O trades to 15:40 since 3 Aug 2026 (NSE/FAOP/74467), 15:30 before', () => {
    expect(cal.isOpen(at('2026-11-05 15:35'), 'NFO')).toBe(true);
    expect(cal.isOpen(at('2026-11-05 15:40'), 'NFO')).toBe(false);
    expect(cal.isOpen(at('2026-07-30 15:35'), 'NFO')).toBe(false);
  });
  it('currency 09:00–17:00, MCX 09:00 to 23:30 (23:55 in US summer time)', () => {
    expect(cal.isOpen(at('2026-11-05 09:00'), 'CDS')).toBe(true);
    expect(cal.isOpen(at('2026-11-05 16:59'), 'CDS')).toBe(true);
    expect(cal.isOpen(at('2026-11-05 17:00'), 'CDS')).toBe(false);
    expect(cal.isOpen(at('2026-11-05 23:29'), 'MCX')).toBe(true);
    expect(cal.isOpen(at('2026-11-05 23:30'), 'MCX')).toBe(false);
    expect(cal.isOpen(at('2026-10-29 23:50'), 'MCX')).toBe(true);
  });
  it('weekends are closed', () => {
    expect(cal.session(at('2026-11-07 11:00'), 'NSE')).toMatchObject({ kind: 'closed' });
    expect(cal.isOpen(at('2026-11-07 11:00'), 'MCX')).toBe(false);
  });
});

describe('exchange holidays per segment', () => {
  const cal = calendar();
  it('Diwali Balipratipada (Tue 10 Nov): equity, F&O and currency shut; MCX trades the evening', () => {
    expect(cal.session(at('2026-11-10 11:00'), 'NSE')).toMatchObject({ kind: 'holiday' });
    expect(cal.session(at('2026-11-10 11:00'), 'NSE').reason).toContain('Diwali-Balipratipada');
    expect(cal.isOpen(at('2026-11-10 11:00'), 'NFO')).toBe(false);
    expect(cal.isOpen(at('2026-11-10 11:00'), 'CDS')).toBe(false);
    expect(cal.session(at('2026-11-10 11:00'), 'MCX').kind).toBe('holiday');
    expect(cal.isOpen(at('2026-11-10 17:00'), 'MCX')).toBe(true);
    expect(cal.isOpen(at('2026-11-10 23:29'), 'MCX')).toBe(true);
    expect(cal.session(at('2026-11-10 23:45'), 'MCX').kind).toBe('closed');
  });
  it('a currency-only holiday leaves equity open (Shivaji Jayanti, 19 Feb 2026)', () => {
    expect(cal.isOpen(at('2026-02-19 11:00'), 'NSE')).toBe(true);
    expect(cal.isOpen(at('2026-02-19 11:00'), 'CDS')).toBe(false);
  });
  it('MCX keeps only the morning on 1 Jan 2026', () => {
    expect(cal.isOpen(at('2026-01-01 10:00'), 'MCX')).toBe(true);
    expect(cal.isOpen(at('2026-01-01 18:00'), 'MCX')).toBe(false);
    expect(cal.isOpen(at('2026-01-01 10:00'), 'NSE')).toBe(true);
  });
  it('is the Set of equity holiday dates older callers read', () => {
    expect(cal.has('2026-11-10')).toBe(true);
    expect(cal.has('2026-11-24')).toBe(true);
    // Muhurat trading: not a closed day any more.
    expect(cal.has('2026-11-08')).toBe(false);
    expect(cal.has('2026-11-09')).toBe(false);
    cal.add('2026-11-09');
    expect(cal.has('2026-11-09')).toBe(false);
  });
});

describe('special sessions: Muhurat trading, Sunday 8 Nov 2026', () => {
  const cal = calendar();
  it('opens equity 14:20–15:30 and F&O to 15:40 on a Sunday', () => {
    expect(cal.isOpen(at('2026-11-08 14:00'), 'NSE')).toBe(false);
    expect(cal.isOpen(at('2026-11-08 14:20'), 'NSE')).toBe(true);
    expect(cal.isOpen(at('2026-11-08 15:29'), 'BSE')).toBe(true);
    expect(cal.isOpen(at('2026-11-08 15:31'), 'NSE')).toBe(false);
    expect(cal.isOpen(at('2026-11-08 15:35'), 'NFO')).toBe(true);
    expect(cal.isOpen(at('2026-11-08 15:00'), 'CDS')).toBe(true);
    expect(cal.session(at('2026-11-08 16:00'), 'NSE').reason).toContain(
      'Muhurat trading: NSE · BSE trades 14:20–15:30 IST today',
    );
  });
  it('keeps MCX closed while its timings are to be announced', () => {
    expect(cal.isOpen(at('2026-11-08 14:30'), 'MCX')).toBe(false);
    expect(cal.plan('2026-11-08', 'MCX')).toMatchObject({ kind: 'special', timingsTba: true });
    expect(cal.session(at('2026-11-08 14:30'), 'MCX').reason).toContain('hasn’t announced its timings');
  });
  it('without the owner rows, NSE’s asterisk still marks the day (timings to be announced)', () => {
    const tba = calendar([]);
    expect(tba.plan('2026-11-08', 'EQ')).toMatchObject({
      kind: 'special',
      name: 'Muhurat trading',
      timingsTba: true,
      origin: 'exchange',
    });
    expect(tba.isOpen(at('2026-11-08 14:30'), 'NSE')).toBe(false);
  });
  it('knows the next open and the last close around it', () => {
    const sat = at('2026-11-07 12:00').getTime();
    expect(new Date(cal.nextWindow(sat, 'EQ')!.start).toISOString()).toBe('2026-11-08T08:50:00.000Z');
    expect(cal.lastClose(at('2026-11-08 16:00'), 'EQ')).toBe(istInstant('2026-11-08', 930));
    expect(cal.lastClose(at('2026-11-09 08:00'), 'EQ')).toBe(istInstant('2026-11-08', 930));
    // After the 10 Nov holiday, Monday's close is the last one.
    expect(cal.lastClose(at('2026-11-11 08:00'), 'EQ')).toBe(istInstant('2026-11-09', 930));
  });
});

describe('owner overrides', () => {
  it('adds a holiday, calls one off, and runs a full Saturday session', () => {
    const cal = calendar([
      ...MUHURAT,
      owner({ date: '2026-11-11', kind: 'HOLIDAY', segments: ['EQ', 'FO'], name: 'Extra holiday' }),
      owner({ date: '2026-11-24', kind: 'TRADING_DAY', segments: ['EQ'], name: 'Holiday called off' }),
      owner({ date: '2026-11-14', kind: 'TRADING_DAY', segments: ['EQ'], name: 'Budget day' }),
    ]);
    expect(cal.isOpen(at('2026-11-11 11:00'), 'NSE')).toBe(false);
    expect(cal.isOpen(at('2026-11-11 11:00'), 'CDS')).toBe(true);
    expect(cal.isOpen(at('2026-11-24 11:00'), 'NSE')).toBe(true);
    expect(cal.isOpen(at('2026-11-24 11:00'), 'NFO')).toBe(false);
    expect(cal.isOpen(at('2026-11-14 11:00'), 'NSE')).toBe(true);
    expect(cal.has('2026-11-11')).toBe(true);
    expect(cal.has('2026-11-24')).toBe(false);
    expect(cal.eventOn('2026-11-14')).toMatchObject({ kind: 'tradingDay', name: 'Budget day' });
  });
  it('an owner holiday beats a special session on the same day', () => {
    const cal = calendar([...MUHURAT, owner({ date: '2026-11-08', segments: ['EQ'], name: 'Called off' })]);
    expect(cal.isOpen(at('2026-11-08 14:30'), 'NSE')).toBe(false);
    expect(cal.isOpen(at('2026-11-08 14:30'), 'NFO')).toBe(true);
  });
  it('merges two windows on one day', () => {
    const cal = calendar([
      owner({ date: '2026-11-21', kind: 'SPECIAL_SESSION', name: 'DR drill', opensAt: 555, closesAt: 600 }),
      owner({ date: '2026-11-21', kind: 'SPECIAL_SESSION', name: 'DR drill', opensAt: 690, closesAt: 750 }),
    ]);
    expect(cal.plan('2026-11-21', 'EQ').windows).toEqual([
      { open: 555, close: 600 },
      { open: 690, close: 750 },
    ]);
    expect(cal.isOpen(at('2026-11-21 10:30'), 'NSE')).toBe(false);
    expect(cal.isOpen(at('2026-11-21 11:45'), 'NSE')).toBe(true);
  });
});

describe('events, status and the calendar view', () => {
  const cal = calendar();
  it('lists weekday holidays, half days and special sessions, not weekend holidays', () => {
    const events = cal.events('2026-08-01', '2026-12-31');
    expect(events.map((e) => [e.date, e.kind])).toEqual([
      ['2026-08-26', 'holiday'], // currency only (Id-E-Milad)
      ['2026-09-14', 'holiday'],
      ['2026-10-02', 'holiday'],
      ['2026-10-20', 'holiday'],
      ['2026-11-08', 'special'],
      ['2026-11-10', 'holiday'],
      ['2026-11-24', 'holiday'],
      ['2026-12-25', 'holiday'],
    ]);
    const diwali = events.find((e) => e.date === '2026-11-10')!;
    expect(diwali.segments.EQ).toMatchObject({ status: 'closed', sessions: [] });
    expect(diwali.segments.MCX).toMatchObject({
      status: 'partial',
      sessions: [{ start: '17:00', end: '23:30' }],
    });
    const muhurat = events.find((e) => e.date === '2026-11-08')!;
    expect(muhurat).toMatchObject({ name: 'Muhurat trading', weekday: 'Sun' });
    expect(muhurat.segments.FO.sessions).toEqual([{ start: '14:20', end: '15:40' }]);
    expect(muhurat.segments.MCX).toMatchObject({ status: 'special', timingsTba: true, sessions: [] });
  });

  it('status during Muhurat trading', () => {
    const s = marketStatus(cal, at('2026-11-08 14:30').getTime());
    expect(s.date).toBe('2026-11-08');
    expect(s.segments.EQ).toMatchObject({
      state: 'open',
      reason: 'special',
      session: { kind: 'special', name: 'Muhurat trading', end: '2026-11-08T10:00:00.000Z' },
      closesAt: '2026-11-08T10:00:00.000Z',
    });
    expect(s.segments.MCX).toMatchObject({ state: 'closed', reason: 'specialTba' });
    expect(s.today).toMatchObject({ kind: 'special', name: 'Muhurat trading' });
  });

  it('status on the Friday before: closed, opens on Sunday, Muhurat trading next', () => {
    const s = marketStatus(cal, at('2026-11-06 16:00').getTime());
    expect(s.segments.EQ).toMatchObject({
      state: 'closed',
      reason: 'afterClose',
      opensAt: '2026-11-08T08:50:00.000Z',
      session: null,
    });
    expect(s.segments.MCX).toMatchObject({ state: 'open', closesAt: '2026-11-06T18:00:00.000Z' });
    expect(s.today).toBeNull();
    expect(s.upcoming.map((e) => e.date)).toEqual(['2026-11-08', '2026-11-10', '2026-11-24', '2026-12-25']);
  });

  it('status on a holiday morning', () => {
    const s = marketStatus(cal, at('2026-11-10 10:00').getTime());
    expect(s.segments.EQ).toMatchObject({ state: 'closed', reason: 'holiday', today: { kind: 'holiday' } });
    expect(s.segments.MCX).toMatchObject({
      state: 'closed',
      reason: 'holiday',
      session: { kind: 'partial', start: '2026-11-10T11:30:00.000Z' },
    });
  });

  it('the calendar view has the regular hours and the events', () => {
    const v = calendarView(cal, at('2026-11-06 12:00').getTime(), 3);
    expect(v.from).toBe('2026-11-06');
    expect(v.to).toBe('2027-02-06');
    expect(v.segments.map((s) => [s.id, s.sessions.map((x) => `${x.start}-${x.end}`)])).toEqual([
      ['EQ', ['09:15-15:30']],
      ['FO', ['09:15-15:40']],
      ['CDS', ['09:00-17:00']],
      ['MCX', ['09:00-17:00', '17:00-23:30']],
    ]);
    expect(v.events[0].date).toBe('2026-11-08');
  });
});

describe('market-hours.ts, the older entry points', () => {
  it('a bare Set of dates still shuts every segment on those dates', () => {
    const set = new Set(['2026-11-05']);
    expect(marketSession(at('2026-11-05 11:00'), set)).toMatchObject({ kind: 'holiday' });
    expect(isMarketOpen(at('2026-11-05 18:00'), set, 'MCX')).toBe(false);
    expect(isMarketOpen(at('2026-11-06 11:00'), set)).toBe(true);
    expect(calendarOf(set)).toBeInstanceOf(MarketCalendar);
  });
  it('no calendar: weekends and regular hours only', () => {
    expect(isMarketOpen(at('2026-11-10 11:00'))).toBe(true);
    expect(isMarketOpen(at('2026-11-08 14:30'))).toBe(false);
    expect(marketSession(at('2026-11-07 11:00'), null).reason).toContain('weekends');
    expect(marketSession(at('2026-11-05 09:05')).kind).toBe('preOpen');
  });
  it('the calendar passes straight through', () => {
    const cal = calendar();
    expect(isMarketOpen(at('2026-11-08 14:30'), cal, 'NSE')).toBe(true);
    expect(isMarketOpen(at('2026-11-10 11:00'), cal, 'NSE')).toBe(false);
  });
});
