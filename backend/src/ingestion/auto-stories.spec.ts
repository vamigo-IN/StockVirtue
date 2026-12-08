import { NewsSourceUsage } from '@prisma/client';
import { istDayStart, storyBody } from './auto-stories.service';
import { parseSourceDate, textSimilarity, textTokens } from './text';

describe('automatic stories', () => {
  it('say only what the licence allows', () => {
    const full = storyBody({
      usage: NewsSourceUsage.FULL_TEXT,
      summary: 'Short summary.',
      content: 'First paragraph.\n\nSecond paragraph.',
    });
    expect(full).toEqual({
      paragraphs: ['First paragraph.', 'Second paragraph.'],
      summary: 'Short summary.',
      publishable: true,
    });
    // A summary-only licence never prints the full text.
    const summary = storyBody({
      usage: NewsSourceUsage.SUMMARY,
      summary: 'The summary.',
      content: 'The full text.',
    });
    expect(summary.paragraphs).toEqual(['The summary.']);
    expect(
      storyBody({
        usage: NewsSourceUsage.HEADLINE_ONLY,
        summary: 'Kept anyway?',
        content: null,
      }),
    ).toEqual({ paragraphs: [], summary: '', publishable: false });
    expect(
      storyBody({
        usage: NewsSourceUsage.FULL_TEXT,
        summary: null,
        content: '',
      }).publishable,
    ).toBe(false);
  });

  it('count the daily limit from midnight in India', () => {
    expect(istDayStart(new Date('2026-11-02T20:00:00Z')).toISOString()).toBe(
      '2026-11-02T18:30:00.000Z',
    );
    expect(istDayStart(new Date('2026-11-02T10:00:00Z')).toISOString()).toBe(
      '2026-11-01T18:30:00.000Z',
    );
  });
});

describe('duplicate signals', () => {
  it('spot one story told in other words', () => {
    const a = textTokens(
      'The central bank kept the policy rate unchanged at its meeting and said inflation remained within the target band while growth held up',
    );
    const b = new Set(
      textTokens(
        'Policy rate unchanged: the central bank said at its meeting that inflation remained within the target band and growth held up',
      ),
    );
    expect(textSimilarity(a, b)).toBeGreaterThan(0.75);
    const other = new Set(
      textTokens(
        'Gold prices climbed to a record as investors bought the metal in Asian trade',
      ),
    );
    expect(textSimilarity(a, other)).toBe(0);
  });

  it('read exchange dates as India time', () => {
    expect(parseSourceDate('02-Nov-2026 19:54:29')?.toISOString()).toBe(
      '2026-11-02T14:24:29.000Z',
    );
    expect(parseSourceDate('02-11-2026 19:54')?.toISOString()).toBe(
      '2026-11-02T14:24:00.000Z',
    );
    expect(parseSourceDate('02-Xyz-2026 19:54')).toBeNull();
  });
});
