import type { QuizQuestion } from './academy-content';
import {
  type GradedTry,
  QUIZ_DEFAULTS,
  type Scoring,
  compareStanding,
  gradeTry,
  ordinal,
  passMark,
  prizeFor,
  quizStatus,
  rankRows,
  standingOf,
  tryDeadline,
} from './bonus-quiz-rules';

const T0 = new Date('2026-12-10T12:30:00Z');
const at = (sec: number) => new Date(T0.getTime() + sec * 1000);

const SCORING: Scoring = {
  pointsRight: QUIZ_DEFAULTS.pointsRight, // 100
  penaltyWrong: QUIZ_DEFAULTS.penaltyWrong, // 25
  penaltyRetry: QUIZ_DEFAULTS.penaltyRetry, // 100
  speedBonus: QUIZ_DEFAULTS.speedBonus, // 100
};

function tried(
  right: number,
  sec: number,
  at: Date,
  submitted = true,
  total = 10,
): GradedTry {
  return { right, wrong: total - right, durationMs: sec * 1000, at, submitted };
}

function standing(tries: GradedTry[], started = tries.length) {
  return standingOf({
    tries,
    started,
    total: 10,
    timeLimitSec: 300,
    passPercent: 60,
    scoring: SCORING,
    now: at(9999),
  });
}

describe('pass mark', () => {
  it.each([
    [10, 60, 6],
    [3, 60, 2],
    [7, 50, 4],
    [5, 100, 5],
    [5, 0, 0],
    [1, 1, 1],
  ])('%i questions at %i%% → %i right', (total, pct, mark) => {
    expect(passMark(total, pct)).toBe(mark);
  });
});

describe('status', () => {
  const quiz = {
    published: true,
    startsAt: at(0),
    endsAt: at(3600),
    finalizedAt: null as Date | null,
  };
  it('runs draft → upcoming → live → ended → finished', () => {
    expect(quizStatus({ ...quiz, published: false }, at(10))).toBe('draft');
    expect(quizStatus(quiz, at(-1))).toBe('upcoming');
    expect(quizStatus(quiz, at(0))).toBe('live');
    expect(quizStatus(quiz, at(3600))).toBe('ended');
    expect(quizStatus({ ...quiz, finalizedAt: at(3700) }, at(3700))).toBe(
      'finished',
    );
  });
});

describe('a try', () => {
  it('runs for its time, but no later than the quiz', () => {
    expect(tryDeadline(at(0), 300, at(3600))).toEqual(at(300));
    expect(tryDeadline(at(3500), 300, at(3600))).toEqual(at(3600));
  });

  it('counts a skipped answer as wrong', () => {
    const qs: QuizQuestion[] = [
      { question: 'a', options: ['x', 'y'], answer: 0, why: '' },
      { question: 'b', options: ['x', 'y'], answer: 1, why: '' },
      { question: 'c', options: ['x', 'y'], answer: 1, why: '' },
    ];
    expect(gradeTry(qs, [0, -1, 0])).toEqual({
      right: 1,
      wrong: 2,
      marks: [true, false, false],
    });
  });
});

describe('the score', () => {
  it('rewards right answers and speed, takes off wrong answers and retries', () => {
    const s = standing([tried(6, 200, at(200)), tried(9, 120, at(500))]);
    // Best try: 9 right in 2 of 5 minutes.
    //   9 × 100 − (4 + 1) wrong × 25 − 1 retry × 100 + 100 × 0.9 × 0.6
    expect(s).toEqual({
      attempts: 2,
      bestRight: 9,
      bestDurationMs: 120_000,
      bestAt: at(500),
      totalWrong: 5,
      passed: true,
      score: 900 - 125 - 100 + 54,
    });
  });

  it('a perfect, instant first try earns the most', () => {
    expect(standing([tried(10, 0, at(1))]).score).toBe(1000 + 100);
  });

  it('a try not handed in counts as all wrong, and as a try', () => {
    const s = standing([tried(0, 300, at(300), false), tried(7, 150, at(600))]);
    expect(s.attempts).toBe(2);
    expect(s.totalWrong).toBe(10 + 3);
    expect(s.score).toBe(700 - 13 * 25 - 100 + Math.round(100 * 0.7 * 0.5));
  });

  it('counts a try still running towards the retries', () => {
    expect(standing([tried(6, 100, at(100))], 2).attempts).toBe(2);
  });

  it('passes on one try reaching the mark, not on the total', () => {
    const s = standing([tried(5, 100, at(100)), tried(5, 100, at(300))]);
    expect(s.passed).toBe(false);
  });

  it('never goes below 0', () => {
    const s = standing([
      tried(0, 300, at(300)),
      tried(0, 300, at(700)),
      tried(1, 300, at(1100)),
    ]);
    expect(s.score).toBe(0);
  });

  it('keeps the earlier of two equally good tries', () => {
    const s = standing([tried(8, 250, at(250)), tried(8, 10, at(400))]);
    expect(s.bestAt).toEqual(at(250));
    expect(s.bestDurationMs).toBe(250_000);
  });

  it('is 0 with nothing handed in yet', () => {
    expect(standing([], 1)).toMatchObject({
      attempts: 1,
      score: 0,
      passed: false,
    });
  });
});

describe('ranking', () => {
  const row = (userId: string, score: number, sec: number, attempts = 1) => ({
    userId,
    score,
    bestAt: at(sec),
    attempts,
  });

  it('puts the higher score first, then the earlier best try, then fewer tries', () => {
    const ranked = rankRows([
      row('d', 900, 50, 2),
      row('a', 800, 10),
      row('b', 900, 60),
      row('c', 900, 50, 1),
      row('e', 900, 50, 1),
    ]);
    expect(ranked.map((r) => r.userId)).toEqual(['c', 'e', 'd', 'b', 'a']);
    expect(compareStanding(row('x', 1, 1), row('x', 1, 1))).toBe(0);
  });

  it('pays the top three only', () => {
    const prizes: [bigint, bigint, bigint] = [300n, 200n, 100n];
    expect([0, 1, 2, 3, 4].map((r) => prizeFor(r, prizes))).toEqual([
      0n,
      300n,
      200n,
      100n,
      0n,
    ]);
  });

  it.each([
    [1, '1st'],
    [2, '2nd'],
    [3, '3rd'],
    [4, '4th'],
    [11, '11th'],
    [12, '12th'],
    [13, '13th'],
    [21, '21st'],
    [102, '102nd'],
  ])('%i → %s', (n, s) => {
    expect(ordinal(n)).toBe(s);
  });
});
