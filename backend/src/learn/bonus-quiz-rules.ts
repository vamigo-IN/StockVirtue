/**
 * Bonus quizzes (owner, 8 Dec 2026): the admin console sets one up with a
 * start and an end, a time limit for each try, a number of tries, a pass
 * mark, a reward for passing and prizes for the top three. Pure rules: how
 * a try is graded, how a person's score is worked out, and who ranks where.
 *
 * The score (all four weights are set per quiz):
 *   + pointsRight  for each right answer, in the best try
 *   − penaltyWrong for each wrong or skipped answer, over every try
 *   − penaltyRetry for each try after the first
 *   + up to speedBonus for speed: the best try's share of the time left,
 *     scaled by its share of right answers (a fast blank try earns nothing)
 * never below 0. Ties go to whoever handed in their best try first, then to
 * fewer tries. Only those who passed are ranked; the top three win prizes.
 */

import type { QuizQuestion } from './academy-content';

/** The four weights behind a quiz's score. */
export interface Scoring {
  pointsRight: number;
  penaltyWrong: number;
  penaltyRetry: number;
  speedBonus: number;
}

/** A try once graded. */
export interface GradedTry {
  right: number;
  wrong: number;
  /** Time taken (a try that ran out: its whole time). */
  durationMs: number;
  /** When it was handed in, or ran out. */
  at: Date;
  /** Handed in (false: it ran out with nothing sent). */
  submitted: boolean;
}

/** One person's standing in a quiz. */
export interface Standing {
  attempts: number;
  bestRight: number;
  bestDurationMs: number;
  bestAt: Date;
  totalWrong: number;
  passed: boolean;
  score: number;
}

export const QUIZ_LIMITS = {
  title: 100,
  description: 1000,
  /** Minutes for one try. */
  minutes: { min: 1, max: 60 },
  attempts: { min: 1, max: 10 },
  passPercent: { min: 0, max: 100 },
  /** Rupees. */
  reward: { min: 0, max: 100_000 },
  /** Rupees, each. */
  prize: { min: 0, max: 1_000_000 },
  pointsRight: { min: 1, max: 1000 },
  points: { min: 0, max: 1000 },
} as const;

export const QUIZ_DEFAULTS = {
  timeLimitSec: 5 * 60,
  maxAttempts: 3,
  passPercent: 60,
  /** Rupees. */
  reward: 10_000,
  /** Rupees: 1st, 2nd, 3rd. */
  prizes: [100_000, 50_000, 25_000] as const,
  pointsRight: 100,
  penaltyWrong: 25,
  penaltyRetry: 100,
  speedBonus: 100,
} as const;

/** Answers that arrive this long after a try's deadline still count (network lag). */
export const SUBMIT_GRACE_MS = 15_000;
/** A quiz's results are settled this long after it ends (after the grace). */
export const FINALIZE_AFTER_MS = 30_000;

export type QuizStatus =
  /** Not published: only the admin console sees it. */
  | 'draft'
  | 'upcoming'
  | 'live'
  /** Over; the results are being settled. */
  | 'ended'
  /** Over, ranked and the prizes paid. */
  | 'finished';

export function quizStatus(
  q: {
    published: boolean;
    startsAt: Date;
    endsAt: Date;
    finalizedAt: Date | null;
  },
  now: Date,
): QuizStatus {
  if (q.finalizedAt) return 'finished';
  if (!q.published) return 'draft';
  if (now < q.startsAt) return 'upcoming';
  if (now < q.endsAt) return 'live';
  return 'ended';
}

/** Right answers needed to pass: at least [passPercent] of [total]. */
export function passMark(total: number, passPercent: number): number {
  return Math.max(0, Math.ceil((total * passPercent) / 100 - 1e-9));
}

/** When a try started at [startedAt] runs out: its time, or the quiz's end. */
export function tryDeadline(
  startedAt: Date,
  timeLimitSec: number,
  endsAt: Date,
): Date {
  return new Date(
    Math.min(startedAt.getTime() + timeLimitSec * 1000, endsAt.getTime()),
  );
}

/** Marks [answers] (one per question; -1: skipped). */
export function gradeTry(
  questions: readonly QuizQuestion[],
  answers: readonly number[],
): { right: number; wrong: number; marks: boolean[] } {
  const marks = questions.map((q, i) => answers[i] === q.answer);
  const right = marks.filter(Boolean).length;
  return { right, wrong: questions.length - right, marks };
}

/**
 * A person's standing from their graded tries. [started] counts every try
 * begun, including one still open; [total] is the number of questions.
 */
export function standingOf(input: {
  tries: readonly GradedTry[];
  started: number;
  total: number;
  timeLimitSec: number;
  passPercent: number;
  scoring: Scoring;
  now: Date;
}): Standing {
  const { tries, total, scoring } = input;
  let best: GradedTry | null = null;
  for (const t of tries) {
    if (
      !best ||
      t.right > best.right ||
      (t.right === best.right && t.at < best.at)
    ) {
      best = t;
    }
  }
  const totalWrong = tries.reduce((sum, t) => sum + t.wrong, 0);
  const mark = passMark(total, input.passPercent);
  const passed = tries.some((t) => t.submitted && t.right >= mark);
  const attempts = Math.max(input.started, tries.length);
  if (!best) {
    return {
      attempts,
      bestRight: 0,
      bestDurationMs: 0,
      bestAt: input.now,
      totalWrong,
      passed: false,
      score: 0,
    };
  }
  const limitMs = input.timeLimitSec * 1000;
  const timeLeft = limitMs > 0 ? Math.max(0, 1 - best.durationMs / limitMs) : 0;
  const speed =
    total > 0 ? scoring.speedBonus * (best.right / total) * timeLeft : 0;
  const raw =
    scoring.pointsRight * best.right -
    scoring.penaltyWrong * totalWrong -
    scoring.penaltyRetry * Math.max(0, attempts - 1) +
    speed;
  return {
    attempts,
    bestRight: best.right,
    bestDurationMs: best.durationMs,
    bestAt: best.at,
    totalWrong,
    passed,
    score: Math.max(0, Math.round(raw)),
  };
}

/** What ranking compares. */
export interface RankRow {
  userId: string;
  score: number;
  bestAt: Date;
  attempts: number;
}

/** Higher score first, then the earlier best try, then fewer tries. */
export function compareStanding(a: RankRow, b: RankRow): number {
  return (
    b.score - a.score ||
    a.bestAt.getTime() - b.bestAt.getTime() ||
    a.attempts - b.attempts ||
    (a.userId < b.userId ? -1 : a.userId > b.userId ? 1 : 0)
  );
}

/** Ranks [rows] (those who passed): 1, 2, 3... in order. */
export function rankRows<T extends RankRow>(rows: readonly T[]): T[] {
  return [...rows].sort(compareStanding);
}

/** The prize for [rank] (1–3), in paise; 0 for any other rank. */
export function prizeFor(
  rank: number,
  prizes: readonly [bigint, bigint, bigint],
): bigint {
  return rank >= 1 && rank <= 3 ? prizes[rank - 1] : 0n;
}

/** "1st", "2nd", "3rd", "4th"... */
export function ordinal(n: number): string {
  const tens = n % 100;
  if (tens >= 11 && tens <= 13) return `${n}th`;
  switch (n % 10) {
    case 1:
      return `${n}st`;
    case 2:
      return `${n}nd`;
    case 3:
      return `${n}rd`;
    default:
      return `${n}th`;
  }
}
