import {
  KEPT,
  type QuizKeep,
  type SavedQuiz,
  bonusQuizFromForm,
  istLocalValue,
  lessonFromForm,
  moduleFromForm,
  parseIstLocal,
} from './academy-forms';

const Q = { question: 'Q?', options: ['a', 'b', 'c'], answer: 2, why: 'W.' };

/** A quiz form as the admin console posts it. */
function quizForm(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    title: ' Weekend challenge ',
    description: 'Ten questions.',
    published: 'on',
    startsAt: '2026-12-12T18:00',
    endsAt: '2026-12-13T18:00',
    minutes: '5',
    maxAttempts: '3',
    passPercent: '60',
    reward: '10,000',
    prize1: '100000',
    prize2: '50000',
    prize3: '25000',
    pointsRight: '100',
    penaltyWrong: '25',
    penaltyRetry: '100',
    speedBonus: '100',
    questions: JSON.stringify([Q]),
    ...over,
  };
}

describe('India time', () => {
  it('reads a datetime-local value as IST', () => {
    expect(parseIstLocal('2026-12-12T18:00')).toEqual(
      new Date('2026-12-12T12:30:00Z'),
    );
    expect(istLocalValue(new Date('2026-12-12T12:30:45Z'))).toBe(
      '2026-12-12T18:00',
    );
  });

  it.each(['', '2026-02-31T10:00', '2026-12-12T25:00', '12/12/2026 18:00', 7])(
    'refuses %p',
    (v) => {
      expect(parseIstLocal(v)).toBeNull();
    },
  );
});

describe('module and lesson forms', () => {
  it('checks a new module’s id, but never an existing one’s', () => {
    expect(
      moduleFromForm(
        { id: 'Bad Id', title: 'T', blurb: 'B' },
        { creating: true },
      ).problems.map((p) => p.field),
    ).toEqual(['id']);
    expect(
      moduleFromForm(
        { id: 'Bad Id', title: 'T', blurb: 'B' },
        { creating: false },
      ).problems,
    ).toEqual([]);
  });

  it('reads a lesson, with its cards and quiz', () => {
    const { input, problems } = lessonFromForm(
      {
        id: 'Stop_Losses',
        moduleId: 'orders',
        title: 'Stop-losses',
        blurb: 'Limit the damage.',
        icon: 'shield_outlined',
        tint: '#06b6d4',
        published: 'on',
        cards: JSON.stringify([{ kind: 'note', heading: 'H', body: 'B' }]),
        quiz: '[]',
      },
      { creating: true },
    );
    expect(problems).toEqual([]);
    expect(input).toEqual({
      id: 'stop_losses',
      moduleId: 'orders',
      title: 'Stop-losses',
      blurb: 'Limit the damage.',
      icon: 'shield_outlined',
      tint: '#06B6D4',
      published: true,
      cards: [{ kind: 'note', heading: 'H', body: 'B' }],
      quiz: [],
    });
  });

  it('lists every problem with a lesson', () => {
    const { problems } = lessonFromForm(
      { id: 'x', icon: 'nope', tint: 'blue', cards: '[]', quiz: 'oops' },
      { creating: true },
    );
    expect(problems.map((p) => p.field)).toEqual([
      'id',
      'moduleId',
      'title',
      'blurb',
      'icon',
      'tint',
      'cards',
      'questions',
    ]);
  });
});

describe('a new bonus quiz', () => {
  it('reads the form: rupees to paise, minutes to seconds', () => {
    const { input, problems, ignored } = bonusQuizFromForm(quizForm());
    expect(problems).toEqual([]);
    expect(ignored).toEqual([]);
    expect(input).toEqual({
      title: 'Weekend challenge',
      description: 'Ten questions.',
      published: true,
      startsAt: new Date('2026-12-12T12:30:00Z'),
      endsAt: new Date('2026-12-13T12:30:00Z'),
      timeLimitSec: 300,
      maxAttempts: 3,
      passPercent: 60,
      rewardP: 1_000_000n,
      prizesP: [10_000_000n, 5_000_000n, 2_500_000n],
      scoring: {
        pointsRight: 100,
        penaltyWrong: 25,
        penaltyRetry: 100,
        speedBonus: 100,
      },
      questions: [Q],
    });
  });

  it('refuses closing before opening, prizes that go up, and numbers out of range', () => {
    const { problems } = bonusQuizFromForm(
      quizForm({
        endsAt: '2026-12-12T17:59',
        prize3: '60000',
        minutes: '0',
        maxAttempts: 'two',
        reward: '200000',
        published: undefined,
      }),
    );
    expect(problems.map((p) => p.field).sort()).toEqual(
      ['endsAt', 'maxAttempts', 'minutes', 'prize2', 'reward'].sort(),
    );
  });

  it('needs dates, a title and a question', () => {
    const { input, problems } = bonusQuizFromForm(
      quizForm({ title: ' ', startsAt: '', endsAt: 'soon', questions: '[]' }),
    );
    expect(input.startsAt).toBeNull();
    expect(problems.map((p) => p.field).sort()).toEqual(
      ['endsAt', 'questions', 'startsAt', 'title'].sort(),
    );
  });
});

describe('editing a saved bonus quiz', () => {
  const saved: SavedQuiz = {
    title: 'Weekend challenge',
    description: 'Ten questions.',
    published: true,
    // Opened and closed to the second (End now), not on a minute.
    startsAt: new Date('2026-12-12T12:30:00Z'),
    endsAt: new Date('2026-12-12T13:45:27.123Z'),
    timeLimitSec: 300,
    maxAttempts: 3,
    passPercent: 60,
    rewardP: 1_000_000n,
    prizesP: [10_000_000n, 5_000_000n, 2_500_000n],
    scoring: {
      pointsRight: 100,
      penaltyWrong: 25,
      penaltyRetry: 100,
      speedBonus: 100,
    },
    questions: [Q],
  };
  const keep = (state: Partial<QuizKeep>): QuizKeep => ({
    saved,
    started: false,
    settled: false,
    ...state,
  });
  /** What a form drawn as saved sends back. */
  const asDrawn = (over: Record<string, unknown> = {}) =>
    quizForm({
      startsAt: istLocalValue(saved.startsAt),
      endsAt: istLocalValue(saved.endsAt),
      ...over,
    });
  /** What a form drawn after people started sends (locked fields are disabled). */
  const lockedForm = (over: Record<string, unknown> = {}) => {
    const form = asDrawn(over);
    for (const f of [
      'startsAt',
      'minutes',
      'maxAttempts',
      'passPercent',
      'pointsRight',
      'penaltyWrong',
      'penaltyRetry',
      'speedBonus',
      'questions',
    ]) {
      if (!(f in over)) delete form[f];
    }
    return form;
  };

  it('keeps an unchanged time to the second', () => {
    const { input, problems } = bonusQuizFromForm(asDrawn(), keep({}));
    expect(problems).toEqual([]);
    expect(input.endsAt).toEqual(saved.endsAt);
  });

  it('once started, keeps the opening time and rules the form no longer sends', () => {
    const { input, problems, ignored } = bonusQuizFromForm(
      lockedForm({
        endsAt: '2026-12-14T18:00',
        prize1: '200000',
        title: 'New',
      }),
      keep({ started: true }),
    );
    expect(problems).toEqual([]);
    expect(ignored).toEqual([]);
    expect(input).toMatchObject({
      title: 'New',
      startsAt: saved.startsAt,
      endsAt: new Date('2026-12-14T12:30:00Z'),
      prizesP: [20_000_000n, 5_000_000n, 2_500_000n],
      timeLimitSec: 300,
      questions: [Q],
    });
  });

  it('says what a form drawn before the first try tried to change', () => {
    const { input, problems, ignored } = bonusQuizFromForm(
      asDrawn({ minutes: '10', startsAt: '2026-12-12T19:00' }),
      keep({ started: true }),
    );
    expect(problems).toEqual([]);
    expect(ignored).toEqual([KEPT.rules, KEPT.opening]);
    expect(input.timeLimitSec).toBe(300);
    expect(input.startsAt).toEqual(saved.startsAt);
  });

  it('once settled, only the title, description and published change', () => {
    const { input, problems, ignored } = bonusQuizFromForm(
      { title: 'Renamed', description: '', version: 'x' },
      keep({ started: true, settled: true }),
    );
    expect(problems).toEqual([]);
    expect(ignored).toEqual([]);
    expect(input).toEqual({
      ...saved,
      title: 'Renamed',
      description: '',
      published: false,
      prizesP: [...saved.prizesP],
      scoring: { ...saved.scoring },
    });
  });

  it('accepts a settled quiz that opened and closed at once', () => {
    const same: SavedQuiz = { ...saved, endsAt: saved.startsAt };
    const { problems } = bonusQuizFromForm(
      { title: 'T' },
      { saved: same, started: true, settled: true },
    );
    expect(problems).toEqual([]);
  });

  it('a settled quiz ignores a changed prize from an old form', () => {
    const { input, ignored } = bonusQuizFromForm(
      asDrawn({ prize1: '1' }),
      keep({ started: true, settled: true }),
    );
    expect(ignored).toEqual([KEPT.money]);
    expect(input.prizesP).toEqual(saved.prizesP);
  });
});
