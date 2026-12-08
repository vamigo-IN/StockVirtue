import { istMonth, nextNoticeIdFrom } from './privacy-notice.service';

// W7 addendum §5.2, §10.1 (notice-id.spec.ts).
describe('nextNoticeIdFrom (§5.2)', () => {
  const at = (iso: string) => new Date(iso);

  it('2027-03 → 2027-03-14 → 2027-03-14.2 → .3', () => {
    const now = at('2027-03-14T10:00:00+05:30');
    const used: string[] = ['2026-11'];
    const ids: string[] = [];
    for (let i = 0; i < 4; i++) {
      const id = nextNoticeIdFrom(now, used);
      ids.push(id);
      used.push(id);
    }
    expect(ids).toEqual(['2027-03', '2027-03-14', '2027-03-14.2', '2027-03-14.3']);
  });

  it('never reuses an id, keeps to 20 characters and never starts with cookies-', () => {
    const now = at('2027-12-31T12:00:00+05:30');
    const used = new Set<string>();
    for (let i = 0; i < 150; i++) {
      const id = nextNoticeIdFrom(now, used);
      expect(used.has(id)).toBe(false);
      expect(id.length).toBeLessThanOrEqual(20);
      expect(id.startsWith('cookies-')).toBe(false);
      expect(id).toMatch(/^\d{4}-\d{2}(-\d{2}(\.\d+)?)?$/);
      used.add(id);
    }
    // The 99th same-day id is still the documented 13 characters.
    expect([...used].filter((x) => x.length <= 13).length).toBeGreaterThanOrEqual(100);
  });

  it('uses India’s calendar at the month boundary', () => {
    // 31 Mar 19:00 UTC is already 1 Apr 00:30 in India.
    expect(nextNoticeIdFrom(at('2027-03-31T19:00:00Z'), ['2026-11'])).toBe('2027-04');
    expect(istMonth(at('2027-03-31T19:00:00Z'))).toBe('2027-04');
    // 31 Mar 18:00 UTC is still 31 Mar 23:30 in India.
    expect(nextNoticeIdFrom(at('2027-03-31T18:00:00Z'), ['2026-11'])).toBe('2027-03');
    expect(nextNoticeIdFrom(at('2027-03-31T18:00:00Z'), ['2027-03'])).toBe('2027-03-31');
    expect(nextNoticeIdFrom(at('2027-03-31T19:00:00Z'), ['2027-04'])).toBe('2027-04-01');
  });

  it('the seed month is taken', () => {
    expect(nextNoticeIdFrom(at('2026-11-20T10:00:00+05:30'), ['2026-11'])).toBe('2026-11-20');
  });
});
