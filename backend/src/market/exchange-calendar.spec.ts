import { existsSync, readFileSync } from 'fs';
import {
  CURATED_HOLIDAY_MASTER,
  curatedHolidays,
  marksMuhurat,
  mergeHolidaySets,
  nseDateToIso,
  parseNseHolidayMaster,
} from './exchange-calendar';

/// NSE's holiday master, as fetched on 6 Nov 2026 (a plain public GET of
/// https://www.nseindia.com/api/holiday-master?type=trading), kept in the
/// scratch folder as a fixture. Local only: the test skips without it.
const FIXTURE =
  'C:/Users/t20in/AppData/Local/Temp/claude/73a54db374b10e14/ad19e199-2259-45e9-a5ff-71dec2734645/scratchpad/n2/raw/nse-holiday-master-trading.json';
const fixture = existsSync(FIXTURE)
  ? (JSON.parse(readFileSync(FIXTURE, 'utf8')) as unknown)
  : null;
const withFixture = fixture ? it : it.skip;

describe('NSE holiday master', () => {
  withFixture('reads every segment the calendar uses', () => {
    const set = parseNseHolidayMaster(fixture)!;
    const count = (s: string) => set.holidays.filter((h) => h.segment === s).length;
    expect([count('EQ'), count('FO'), count('CDS'), count('MCX')]).toEqual([20, 20, 24, 21]);
    expect(set.holidays.find((h) => h.date === '2026-11-08' && h.segment === 'EQ')).toEqual({
      date: '2026-11-08',
      segment: 'EQ',
      name: 'Diwali Laxmi Pujan',
    });
  });

  withFixture('keeps MCX’s morning and evening sessions', () => {
    const set = parseNseHolidayMaster(fixture)!;
    const mcx = (date: string) => set.holidays.find((h) => h.date === date && h.segment === 'MCX');
    expect(mcx('2026-11-10')).toMatchObject({ morning: false, evening: true });
    expect(mcx('2026-01-01')).toMatchObject({ name: 'New year', morning: true, evening: false });
    expect(mcx('2026-12-25')).toMatchObject({ morning: false, evening: false });
    expect(mcx('2026-11-08')).toMatchObject({ morning: false, evening: false });
  });

  withFixture('turns "Diwali Laxmi Pujan*" into Muhurat trading, timings to be announced', () => {
    const set = parseNseHolidayMaster(fixture)!;
    expect(set.specials).toEqual([
      expect.objectContaining({
        date: '2026-11-08',
        kind: 'SPECIAL_SESSION',
        name: 'Muhurat trading',
        segments: ['EQ', 'FO', 'CDS', 'MCX'],
        opensAt: null,
        closesAt: null,
        origin: 'exchange',
      }),
    ]);
  });

  withFixture('the bundled list is NSE’s answer of 6 Nov 2026', () => {
    expect(curatedHolidays().holidays.filter((h) => h.date.startsWith('2026'))).toEqual(
      parseNseHolidayMaster(fixture)!.holidays,
    );
  });

  it('refuses answers that are not a holiday master', () => {
    expect(parseNseHolidayMaster(null)).toBeNull();
    expect(parseNseHolidayMaster('<html>Access denied</html>')).toBeNull();
    expect(parseNseHolidayMaster({})).toBeNull();
    expect(parseNseHolidayMaster({ CM: [] })).toBeNull();
    expect(parseNseHolidayMaster({ CM: [{ tradingDate: 'soon', description: 'x' }] })).toBeNull();
    expect(parseNseHolidayMaster({ FO: CURATED_HOLIDAY_MASTER.FO })).toBeNull();
  });

  it('reads dates and the Muhurat marker', () => {
    expect(nseDateToIso('04-Mar-2026')).toBe('2026-03-04');
    expect(nseDateToIso('4-mar-2026')).toBe('2026-03-04');
    expect(nseDateToIso('2026-03-04')).toBeNull();
    expect(marksMuhurat('Diwali Laxmi Pujan*')).toBe(true);
    expect(marksMuhurat('Diwali Laxmi Pujan')).toBe(false);
    expect(marksMuhurat('Holi*')).toBe(false);
  });

  it('uses fresh data for the years it covers and the bundled list for the rest', () => {
    const fresh = parseNseHolidayMaster({
      CM: [{ tradingDate: '26-Jan-2027', description: 'Republic Day' }],
    })!;
    const merged = mergeHolidaySets(fresh, curatedHolidays());
    expect(merged.holidays.filter((h) => h.segment === 'EQ' && h.date.startsWith('2027'))).toHaveLength(1);
    // 2026 still comes from the bundled list, for every segment.
    expect(merged.holidays.some((h) => h.segment === 'EQ' && h.date === '2026-11-10')).toBe(true);
    expect(merged.holidays.some((h) => h.segment === 'MCX' && h.date === '2026-11-10')).toBe(true);
    expect(merged.specials.map((s) => s.date)).toEqual(['2026-11-08']);
  });
});
