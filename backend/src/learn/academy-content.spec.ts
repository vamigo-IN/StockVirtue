import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  ACADEMY_ICONS,
  CONTENT_LIMITS,
  parseCards,
  parseQuestions,
  slugProblem,
  storedCards,
  storedQuestions,
  withoutAnswers,
} from './academy-content';

const MIGRATION = join(
  __dirname,
  '../../prisma/migrations/20261208160000_academy_content_bonus_quizzes/migration.sql',
);

/** The seed's lesson rows: [id, cards JSON, quiz JSON]. */
function seededLessons(): { id: string; cards: unknown; quiz: unknown }[] {
  const sql = readFileSync(MIGRATION, 'utf8');
  const insert = sql.slice(sql.indexOf('INSERT INTO "academy_lessons"'));
  const rows = [
    ...insert.matchAll(
      /^ {2}\('([a-z_]+)', .*?'((?:[^']|'')*)'::jsonb, '((?:[^']|'')*)'::jsonb/gm,
    ),
  ];
  const unquote = (s: string) => JSON.parse(s.replace(/''/g, "'")) as unknown;
  return rows.map((m) => ({
    id: m[1],
    cards: unquote(m[2]),
    quiz: unquote(m[3]),
  }));
}

describe('the seeded Academy', () => {
  const lessons = seededLessons();

  it('carries all 17 lessons the app had', () => {
    expect(lessons.map((l) => l.id)).toEqual([
      'what_is_stock',
      'exchanges_indices',
      'market_cap',
      'sector_it',
      'sector_banking',
      'sector_fmcg',
      'sector_auto',
      'sector_energy',
      'candles',
      'sr',
      'rsi',
      'macd',
      'order_types',
      'product_types',
      'futures_basics',
      'options_basics',
      'mindset',
    ]);
  });

  it('passes every check an admin console save goes through', () => {
    for (const l of lessons) {
      const cards = parseCards(l.cards);
      const quiz = parseQuestions(l.quiz, CONTENT_LIMITS.lessonQuestions);
      expect({
        id: l.id,
        problems: [...cards.problems, ...quiz.problems],
      }).toEqual({ id: l.id, problems: [] });
      // Read back unchanged: nothing is trimmed or dropped.
      expect(cards.cards).toEqual(l.cards);
      expect(quiz.questions).toEqual(l.quiz);
      expect(quiz.questions.length).toBeGreaterThan(0);
    }
  });
});

describe('icons', () => {
  it('match the app’s list (mobile/lib/features/academy/academy_icons.dart)', () => {
    const dart = readFileSync(
      join(
        __dirname,
        '../../../mobile/lib/features/academy/academy_icons.dart',
      ),
      'utf8',
    );
    const names = [...dart.matchAll(/^ {2}'([a-z_]+)': Icons\.\1,$/gm)].map(
      (m) => m[1],
    );
    expect(names).toEqual([...ACADEMY_ICONS]);
  });
});

describe('ids', () => {
  it.each(['candles', 'options_basics', 'm2'])('accepts %s', (id) => {
    expect(slugProblem(id)).toBeNull();
  });
  it.each(['', 'a', 'Candles', '2fast', 'has-dash', 'x'.repeat(41)])(
    'refuses %p',
    (id) => {
      expect(slugProblem(id)).not.toBeNull();
    },
  );
});

describe('cards', () => {
  it('reads a note and an example, trimming the text', () => {
    const r = parseCards(
      JSON.stringify([
        { kind: 'note', heading: ' Hi ', body: ' Text ', icon: 'bolt' },
        {
          kind: 'example',
          heading: 'Eg',
          body: 'Body',
          icon: 'bolt',
          tint: '#22c55e',
        },
      ]),
    );
    expect(r.problems).toEqual([]);
    expect(r.cards).toEqual([
      // A note carries no icon.
      { kind: 'note', heading: 'Hi', body: 'Text' },
      {
        kind: 'example',
        heading: 'Eg',
        body: 'Body',
        icon: 'bolt',
        tint: '#22C55E',
      },
    ]);
  });

  it('reports each problem without dropping the card', () => {
    const r = parseCards([
      {
        kind: 'example',
        heading: '',
        body: 'x'.repeat(1501),
        icon: 'nope',
        tint: 'red',
      },
    ]);
    expect(r.cards).toHaveLength(1);
    expect(r.problems.map((p) => p.field)).toEqual([
      'cards.0.heading',
      'cards.0.body',
      'cards.0.icon',
      'cards.0.tint',
    ]);
  });

  it('needs 1 to 20 cards, and JSON it can read', () => {
    expect(parseCards('[]').problems.map((p) => p.field)).toEqual(['cards']);
    expect(parseCards('{oops').problems.map((p) => p.field)).toEqual([
      'cards',
      'cards',
    ]);
    const many = Array.from({ length: 21 }, () => ({
      kind: 'note',
      heading: 'h',
      body: 'b',
    }));
    expect(parseCards(many).problems.map((p) => p.field)).toEqual(['cards']);
  });
});

describe('questions', () => {
  const good = {
    question: 'Q?',
    options: ['a', 'b'],
    answer: 1,
    why: 'Because.',
  };

  it('reads good questions', () => {
    expect(parseQuestions([good], CONTENT_LIMITS.bonusQuestions)).toEqual({
      questions: [good],
      problems: [],
    });
  });

  it('a lesson may have none; a bonus quiz needs one', () => {
    expect(parseQuestions('', CONTENT_LIMITS.lessonQuestions).problems).toEqual(
      [],
    );
    expect(
      parseQuestions('', CONTENT_LIMITS.bonusQuestions).problems.map(
        (p) => p.field,
      ),
    ).toEqual(['questions']);
  });

  it('wants a marked answer, distinct options and an explanation', () => {
    const r = parseQuestions(
      [{ question: 'Q?', options: ['Same', 'same'], answer: -1, why: '' }],
      CONTENT_LIMITS.bonusQuestions,
    );
    expect(r.problems.map((p) => p.field)).toEqual([
      'questions.0.why',
      'questions.0.options',
      'questions.0.answer',
    ]);
    expect(
      parseQuestions(
        [{ ...good, options: ['only one'], answer: 0 }],
        CONTENT_LIMITS.bonusQuestions,
      ).problems.map((p) => p.field),
    ).toEqual(['questions.0.options']);
  });

  it('serves no answers to the app', () => {
    expect(withoutAnswers([good])).toEqual([
      { question: 'Q?', options: ['a', 'b'] },
    ]);
  });

  it('leaves out a hand-edited row it can’t use', () => {
    expect(
      storedQuestions([
        good,
        { question: 'Q', options: ['a', 'b'], answer: 5 },
        { options: ['a', 'b'], answer: 0 },
        'junk',
      ]),
    ).toEqual([good]);
    expect(storedQuestions(null)).toEqual([]);
    expect(
      storedCards([
        { kind: 'example', heading: 'h', body: 'b', tint: 'bad' },
        7,
      ]),
    ).toEqual([
      {
        kind: 'example',
        heading: 'h',
        body: 'b',
        icon: 'insights',
        tint: '#22C55E',
      },
    ]);
  });
});
