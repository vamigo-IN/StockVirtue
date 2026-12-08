import { AiTask, NewsSourceUsage } from '@prisma/client';
import { draftBlocked, materialFromItem } from './ai-inputs';
import { AiOutputError, TASKS } from './ai-tasks';
import { draftDoc } from './draft-doc';
import {
  AllowedFacts,
  cleanParagraphs,
  CopyCheck,
  emptyReport,
  sentences,
} from './fact-guard';
import { parseJsonAnswer } from './providers';

const now = '2026-11-02T06:00:00.000Z';
const source = {
  name: 'Reserve Bank of India',
  publishedAt: '2026-11-02T05:30:00.000Z',
  url: 'https://rbi.org.in/x',
  usage: NewsSourceUsage.SUMMARY,
  headline: 'RBI keeps repo rate at 5.5%',
  summary:
    'The Monetary Policy Committee voted 4-2 to keep the repo rate at 5.5 per cent. Inflation was 2.1% in September. GDP growth is projected at 6.8% for 2025-26.',
  content: null,
};

describe('fact guard', () => {
  const facts = new AllowedFacts(
    [source.headline, source.summary],
    [new Date(now)],
  );

  it('accepts figures from the material, rounded or reformatted', () => {
    expect(facts.unverified('The repo rate stays at 5.5%.')).toEqual([]);
    expect(facts.unverified('Inflation eased to 2.1 per cent.')).toEqual([]);
    expect(facts.unverified('The vote was 4-2.')).toEqual([]);
    // Rounding is fine (6.8% → "nearly 7%"); a different figure is not.
    expect(
      facts.unverified('Growth of nearly 7% is forecast for FY26.'),
    ).toEqual([]);
    expect(facts.unverified('Growth of 8% is forecast for FY26.')).toEqual([
      '8',
    ]);
    expect(facts.unverified('Growth of 6.8% is forecast for FY26.')).toEqual(
      [],
    );
    expect(facts.unverified('The decision came on 2 November 2026.')).toEqual(
      [],
    );
  });

  it('flags figures the AI made up', () => {
    expect(facts.unverified('The Sensex fell 450 points.')).toEqual(['450']);
    expect(facts.unverified('Bank shares lost ₹12,000 crore.')).toEqual([
      '12,000',
    ]);
    expect(
      new AllowedFacts(['Sales rose to 1,23,456 units']).unverified(
        'Sales of 123456 units',
      ),
    ).toEqual([]);
  });

  it('removes only the sentences that fail', () => {
    const report = emptyReport();
    const out = cleanParagraphs(
      [
        'The RBI held the repo rate at 5.5%. Markets rose 1.4% on the news. Governor spoke at noon.',
      ],
      facts,
      null,
      report,
    );
    expect(out).toEqual([
      'The RBI held the repo rate at 5.5%. Governor spoke at noon.',
    ]);
    expect(report.removed).toEqual([
      {
        text: 'Markets rose 1.4% on the news.',
        reason: 'figures',
        figures: ['1.4'],
      },
    ]);
  });

  it('splits sentences but not after Rs. or Dr.', () => {
    expect(
      sentences('Shares hit Rs. 500 today. Dr. Reddy’s rose. Next.'),
    ).toEqual(['Shares hit Rs. 500 today.', 'Dr. Reddy’s rose.', 'Next.']);
  });

  it('catches copied runs but not attributed quotes', () => {
    const src =
      'The committee decided by a majority to keep the policy repo rate unchanged and remain focused on withdrawal of accommodation';
    const copy = new CopyCheck(src);
    expect(
      copy.copied(
        'It said the committee decided by a majority to keep the policy repo rate unchanged and remain focused.',
      ),
    ).toBe(true);
    expect(
      copy.copied(
        'The governor said “the committee decided by a majority to keep the policy repo rate unchanged and remain focused”.',
      ),
    ).toBe(false);
    expect(copy.copied('The RBI left its key rate where it was.')).toBe(false);
  });
});

describe('AI tasks', () => {
  const input = { now, source, companies: [] };

  it('withholds headlines with invented figures', () => {
    const def = TASKS[AiTask.HEADLINES];
    const article = {
      title: 'RBI holds repo rate at 5.5%',
      subtitle: '',
      summary: '',
      text: 'The RBI kept its repo rate at 5.5% on Monday.',
    };
    const report = emptyReport();
    const out = def.finish(
      {
        headlines: [
          'RBI holds rate at 5.5%',
          'Sensex jumps 600 points after RBI',
          'RBI holds rate at 5.5%',
        ],
      },
      { now, article, sources: [] },
      report,
    );
    expect(out.headlines).toEqual(['RBI holds rate at 5.5%']);
    expect(report.withheld).toHaveLength(1);
    expect(() =>
      def.finish(
        { headlines: ['Up 9%'] },
        { now, article, sources: [] },
        emptyReport(),
      ),
    ).toThrow(AiOutputError);
  });

  it('checks drafts against the source and builds a document', () => {
    const def = TASKS[AiTask.DRAFT_FROM_SOURCE];
    const report = emptyReport();
    const out = def.finish(
      {
        headline: 'RBI holds repo rate at 5.5%',
        standfirst: 'Policy unchanged',
        summary: 'The RBI kept rates on hold.',
        keyPoints: [
          'Repo rate stays at 5.5%',
          'Banks gained 3%',
          'Inflation at 2.1%',
        ],
        sections: [
          {
            heading: '',
            paragraphs: [
              'The RBI kept the repo rate at 5.5%. Bank shares rose 3% on the news.',
            ],
          },
        ],
      },
      input,
      report,
    );
    expect(out.keyPoints).toEqual([
      'Repo rate stays at 5.5%',
      'Inflation at 2.1%',
    ]);
    expect(out.sections[0].paragraphs).toEqual([
      'The RBI kept the repo rate at 5.5%.',
    ]);
    expect(report.removed[0].text).toBe('Bank shares rose 3% on the news.');
    const doc = draftDoc(out) as {
      content: { type: string; attrs?: { widget?: string } }[];
    };
    expect(doc.content[0]).toMatchObject({
      type: 'marketWidget',
      attrs: { widget: 'key_takeaways' },
    });
    expect(doc.content[1].type).toBe('paragraph');
    expect(() =>
      def.finish(
        {
          headline: '',
          standfirst: '',
          summary: '',
          keyPoints: [],
          sections: [{ heading: '', paragraphs: ['It fell 9%.'] }],
        },
        input,
        emptyReport(),
      ),
    ).toThrow(/Nothing usable/);
  });

  it('keeps only review findings that quote the draft', () => {
    const def = TASKS[AiTask.REVIEW];
    const article = {
      title: 'T',
      subtitle: '',
      summary: '',
      text: 'The stock will surely double next year, analysts say.',
    };
    const out = def.finish(
      {
        findings: [
          {
            kind: 'misleading',
            quote: 'will surely double next year',
            explanation: 'Certainty about prices.',
            suggestion: 'Remove.',
          },
          {
            kind: 'citation',
            quote: 'words that are not there',
            explanation: 'x',
            suggestion: 'y',
          },
        ],
      },
      { now, article, sources: [] },
      emptyReport(),
    );
    expect(out.findings).toHaveLength(1);
    expect(out.findings[0].kind).toBe('misleading');
  });

  it('accepts taxonomy only from the lists it was given', () => {
    const def = TASKS[AiTask.TAXONOMY];
    const article = { title: 'T', subtitle: '', summary: '', text: 'x' };
    const out = def.finish(
      {
        categoryId: 'made-up',
        tags: [
          { name: 'Banks', existingId: 't1' },
          { name: 'New tag', existingId: 'nope' },
        ],
        sectors: ['Banking'],
      },
      {
        now,
        article,
        sources: [],
        categories: [{ id: 'c1', name: 'Markets' }],
        tags: [{ id: 't1', name: 'Banking' }],
      },
      emptyReport(),
    );
    expect(out.categoryId).toBeNull();
    expect(out.tags).toEqual([
      { name: 'Banking', existingId: 't1' },
      { name: 'New tag', existingId: null },
    ]);
  });
});

describe('licence limits on AI input', () => {
  const item = {
    title: 'Headline',
    summary: 'Summary',
    content: 'Full text',
    publishedAt: null,
    url: null,
    allowAiDrafts: true,
    attribution: 'Wire',
    stocks: [],
    source: { name: 'Wire' },
  };
  it('passes only what the licence allows', () => {
    expect(
      materialFromItem({ ...item, usage: NewsSourceUsage.HEADLINE_ONLY }),
    ).toMatchObject({ summary: null, content: null });
    expect(
      materialFromItem({ ...item, usage: NewsSourceUsage.SUMMARY }),
    ).toMatchObject({ summary: 'Summary', content: null });
    expect(
      materialFromItem({ ...item, usage: NewsSourceUsage.FULL_TEXT }),
    ).toMatchObject({ summary: 'Summary', content: 'Full text' });
  });
  it('refuses drafts the source does not permit', () => {
    expect(
      draftBlocked({
        ...item,
        usage: NewsSourceUsage.SUMMARY,
        allowAiDrafts: false,
      }),
    ).toMatch(/don’t allow AI drafts/);
    expect(
      draftBlocked({ ...item, usage: NewsSourceUsage.HEADLINE_ONLY }),
    ).toMatch(/Only the headline/);
    expect(
      draftBlocked({ ...item, usage: NewsSourceUsage.SUMMARY }),
    ).toBeNull();
  });
});

describe('provider answers', () => {
  it('parses fenced or padded JSON', () => {
    expect(parseJsonAnswer('```json\n{"a":1}\n```')).toEqual({ a: 1 });
    expect(parseJsonAnswer('Sure: {"a":2} hope it helps')).toEqual({ a: 2 });
    expect(() => parseJsonAnswer('no json')).toThrow(/expected format/);
  });
});
