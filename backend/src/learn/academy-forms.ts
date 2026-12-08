/**
 * The admin console's Academy and Bonus quiz forms, read and checked. Pure:
 * each returns what was typed (so a form with problems comes back as typed)
 * and the problems, if any.
 */

import {
  CONTENT_LIMITS,
  type ContentProblem,
  type LessonCard,
  type QuizQuestion,
  isIcon,
  isTint,
  parseCards,
  parseQuestions,
  slugProblem,
  storedQuestions,
  text,
  textProblem,
} from './academy-content';
import { QUIZ_LIMITS, type Scoring } from './bonus-quiz-rules';

export interface ModuleInput {
  id: string;
  title: string;
  blurb: string;
  published: boolean;
}

export interface LessonInput {
  id: string;
  moduleId: string;
  title: string;
  blurb: string;
  icon: string;
  tint: string;
  published: boolean;
  cards: LessonCard[];
  quiz: QuizQuestion[];
}

export interface BonusQuizInput {
  title: string;
  description: string;
  published: boolean;
  /** Null when what was typed isn't a date. */
  startsAt: Date | null;
  endsAt: Date | null;
  timeLimitSec: number;
  maxAttempts: number;
  passPercent: number;
  rewardP: bigint;
  prizesP: [bigint, bigint, bigint];
  scoring: Scoring;
  questions: QuizQuestion[];
}

/** A saved quiz, as its form reads it. */
export interface SavedQuiz extends BonusQuizInput {
  startsAt: Date;
  endsAt: Date;
}

/**
 * What a saved quiz's form may no longer change: once anyone has started a
 * try, the opening time, the questions and the rules; once it's settled,
 * everything but the title, the description and whether it's published.
 */
export interface QuizKeep {
  saved: SavedQuiz;
  started: boolean;
  settled: boolean;
}

/** How the parts of a quiz that stay as saved are named to the admin. */
export const KEPT = {
  opening: 'the opening time',
  closing: 'the closing time',
  money: 'the reward and prizes',
  rules: 'the questions, time, tries, pass mark and scoring',
} as const;

/** A quiz row as its form's values. */
export function savedQuizInput(q: {
  title: string;
  description: string;
  published: boolean;
  startsAt: Date;
  endsAt: Date;
  timeLimitSec: number;
  maxAttempts: number;
  passPercent: number;
  rewardP: bigint;
  prize1P: bigint;
  prize2P: bigint;
  prize3P: bigint;
  pointsRight: number;
  penaltyWrong: number;
  penaltyRetry: number;
  speedBonus: number;
  questions: unknown;
}): SavedQuiz {
  return {
    title: q.title,
    description: q.description,
    published: q.published,
    startsAt: q.startsAt,
    endsAt: q.endsAt,
    timeLimitSec: q.timeLimitSec,
    maxAttempts: q.maxAttempts,
    passPercent: q.passPercent,
    rewardP: q.rewardP,
    prizesP: [q.prize1P, q.prize2P, q.prize3P],
    scoring: {
      pointsRight: q.pointsRight,
      penaltyWrong: q.penaltyWrong,
      penaltyRetry: q.penaltyRetry,
      speedBonus: q.speedBonus,
    },
    questions: storedQuestions(q.questions),
  };
}

type QuizRules = Pick<
  BonusQuizInput,
  'timeLimitSec' | 'maxAttempts' | 'passPercent' | 'scoring' | 'questions'
>;

/** Same time, tries, pass mark, scoring and questions. */
export function sameRules(a: QuizRules, b: QuizRules): boolean {
  return (
    a.timeLimitSec === b.timeLimitSec &&
    a.maxAttempts === b.maxAttempts &&
    a.passPercent === b.passPercent &&
    a.scoring.pointsRight === b.scoring.pointsRight &&
    a.scoring.penaltyWrong === b.scoring.penaltyWrong &&
    a.scoring.penaltyRetry === b.scoring.penaltyRetry &&
    a.scoring.speedBonus === b.scoring.speedBonus &&
    JSON.stringify(a.questions) === JSON.stringify(b.questions)
  );
}

/** Same reward and prizes. */
export function sameMoney(
  a: Pick<BonusQuizInput, 'rewardP' | 'prizesP'>,
  b: Pick<BonusQuizInput, 'rewardP' | 'prizesP'>,
): boolean {
  return (
    a.rewardP === b.rewardP && a.prizesP.every((p, i) => p === b.prizesP[i])
  );
}

type Body = Record<string, unknown>;

const IST_OFFSET_MS = (5 * 60 + 30) * 60_000;

/** A checkbox: present ("on") when ticked. */
function checked(value: unknown): boolean {
  return value === 'on' || value === 'true' || value === '1' || value === true;
}

/**
 * A datetime-local value ("2026-12-10T18:00"), read as India time. Null
 * for anything else.
 */
export function parseIstLocal(value: unknown): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(text(value));
  if (!m) return null;
  const [y, mo, d, h, mi] = m.slice(1).map(Number);
  const utc = Date.UTC(y, mo - 1, d, h, mi) - IST_OFFSET_MS;
  const date = new Date(utc);
  // Reject what Date.UTC rolled over (31 Feb, 25:00...).
  const back = new Date(utc + IST_OFFSET_MS);
  if (
    back.getUTCFullYear() !== y ||
    back.getUTCMonth() !== mo - 1 ||
    back.getUTCDate() !== d ||
    back.getUTCHours() !== h
  ) {
    return null;
  }
  return date;
}

/** [date] as a datetime-local value in India time. */
export function istLocalValue(date: Date): string {
  return new Date(date.getTime() + IST_OFFSET_MS).toISOString().slice(0, 16);
}

/** A whole number typed in a form, within [limits]; problems otherwise. */
function whole(
  body: Body,
  field: string,
  label: string,
  limits: { min: number; max: number },
  fallback: number,
  problems: ContentProblem[],
): number {
  const raw = text(body[field]).replace(/[,\s₹]/g, '');
  const n = raw === '' ? NaN : Number(raw);
  if (!Number.isInteger(n) || n < limits.min || n > limits.max) {
    problems.push({
      field,
      message: `${label}: a whole number from ${limits.min.toLocaleString('en-IN')} to ${limits.max.toLocaleString('en-IN')}.`,
    });
    return fallback;
  }
  return n;
}

export function moduleFromForm(
  body: Body,
  opts: { creating: boolean },
): { input: ModuleInput; problems: ContentProblem[] } {
  const problems: ContentProblem[] = [];
  const input: ModuleInput = {
    id: text(body.id).toLowerCase(),
    title: text(body.title),
    blurb: text(body.blurb),
    published: checked(body.published),
  };
  if (opts.creating) {
    const p = slugProblem(input.id);
    if (p) problems.push({ field: 'id', message: `Module id: ${p}` });
  }
  textProblem('title', 'Title', input.title, CONTENT_LIMITS.title, problems);
  textProblem('blurb', 'Summary', input.blurb, CONTENT_LIMITS.blurb, problems);
  return { input, problems };
}

export function lessonFromForm(
  body: Body,
  opts: { creating: boolean },
): { input: LessonInput; problems: ContentProblem[] } {
  const problems: ContentProblem[] = [];
  const cards = parseCards(body.cards);
  const quiz = parseQuestions(body.quiz, CONTENT_LIMITS.lessonQuestions);
  const input: LessonInput = {
    id: text(body.id).toLowerCase(),
    moduleId: text(body.moduleId),
    title: text(body.title),
    blurb: text(body.blurb),
    icon: text(body.icon),
    tint: text(body.tint).toUpperCase(),
    published: checked(body.published),
    cards: cards.cards,
    quiz: quiz.questions,
  };
  if (opts.creating) {
    const p = slugProblem(input.id);
    if (p) problems.push({ field: 'id', message: `Lesson id: ${p}` });
  }
  if (!input.moduleId) {
    problems.push({ field: 'moduleId', message: 'Pick a module.' });
  }
  textProblem('title', 'Title', input.title, CONTENT_LIMITS.title, problems);
  textProblem('blurb', 'Summary', input.blurb, CONTENT_LIMITS.blurb, problems);
  if (!isIcon(input.icon)) {
    problems.push({ field: 'icon', message: 'Pick an icon.' });
  }
  if (!isTint(input.tint)) {
    problems.push({
      field: 'tint',
      message: 'The colour must look like #22C55E.',
    });
  }
  problems.push(...cards.problems, ...quiz.problems);
  return { input, problems };
}

/**
 * A bonus quiz form. With [keep] (a saved quiz), what may no longer change
 * is taken as saved and not read from the form (its fields are disabled);
 * [ignored] names what a form drawn before the lock tried to change.
 */
export function bonusQuizFromForm(
  body: Body,
  keep?: QuizKeep,
): {
  input: BonusQuizInput;
  problems: ContentProblem[];
  ignored: string[];
} {
  const problems: ContentProblem[] = [];
  const ignored: string[] = [];
  const L = QUIZ_LIMITS;
  const saved = keep?.saved ?? null;
  const settled = keep?.settled ?? false;
  const started = settled || (keep?.started ?? false);
  const sent = (...fields: string[]) =>
    fields.some((f) => text(body[f]) !== '');

  const readRules = (into: ContentProblem[]): QuizRules => ({
    timeLimitSec:
      whole(body, 'minutes', 'Minutes for one try', L.minutes, 5, into) * 60,
    maxAttempts: whole(
      body,
      'maxAttempts',
      'Tries per person',
      L.attempts,
      1,
      into,
    ),
    passPercent: whole(
      body,
      'passPercent',
      'Pass mark (%)',
      L.passPercent,
      60,
      into,
    ),
    scoring: {
      pointsRight: whole(
        body,
        'pointsRight',
        'Points per right answer',
        L.pointsRight,
        100,
        into,
      ),
      penaltyWrong: whole(
        body,
        'penaltyWrong',
        'Points off per wrong answer',
        L.points,
        0,
        into,
      ),
      penaltyRetry: whole(
        body,
        'penaltyRetry',
        'Points off per retry',
        L.points,
        0,
        into,
      ),
      speedBonus: whole(
        body,
        'speedBonus',
        'Most points for speed',
        L.points,
        0,
        into,
      ),
    },
    questions: (() => {
      const quiz = parseQuestions(
        body.questions,
        CONTENT_LIMITS.bonusQuestions,
      );
      into.push(...quiz.problems);
      return quiz.questions;
    })(),
  });
  const RULE_FIELDS = [
    'minutes',
    'maxAttempts',
    'passPercent',
    'pointsRight',
    'penaltyWrong',
    'penaltyRetry',
    'speedBonus',
    'questions',
  ];
  let rules: QuizRules;
  if (saved && started) {
    if (sent(...RULE_FIELDS) && !sameRules(readRules([]), saved)) {
      ignored.push(KEPT.rules);
    }
    rules = saved;
  } else {
    rules = readRules(problems);
  }

  const readMoney = (into: ContentProblem[]) => {
    const rupees = (
      field: string,
      label: string,
      limits: { min: number; max: number },
    ) => BigInt(whole(body, field, label, limits, 0, into)) * 100n;
    return {
      rewardP: rupees('reward', 'Reward for passing (₹)', L.reward),
      prizesP: [
        rupees('prize1', '1st prize (₹)', L.prize),
        rupees('prize2', '2nd prize (₹)', L.prize),
        rupees('prize3', '3rd prize (₹)', L.prize),
      ] as [bigint, bigint, bigint],
    };
  };
  let money: Pick<BonusQuizInput, 'rewardP' | 'prizesP'>;
  if (saved && settled) {
    if (
      sent('reward', 'prize1', 'prize2', 'prize3') &&
      !sameMoney(readMoney([]), saved)
    ) {
      ignored.push(KEPT.money);
    }
    money = saved;
  } else {
    money = readMoney(problems);
    const [p1, p2, p3] = money.prizesP;
    if (p2 > p1 || p3 > p2) {
      problems.push({
        field: 'prize2',
        message: 'Prizes go down: 1st at least 2nd, 2nd at least 3rd.',
      });
    }
  }

  // The form shows minutes: a time sent back unchanged keeps its seconds.
  const date = (field: 'startsAt' | 'endsAt'): Date | null => {
    const typed = text(body[field]);
    if (saved && typed === istLocalValue(saved[field])) return saved[field];
    return parseIstLocal(typed);
  };
  const changed = (field: 'startsAt' | 'endsAt') =>
    saved !== null &&
    sent(field) &&
    text(body[field]) !== istLocalValue(saved[field]);
  let startsAt: Date | null;
  if (saved && started) {
    if (changed('startsAt')) ignored.push(KEPT.opening);
    startsAt = saved.startsAt;
  } else {
    startsAt = date('startsAt');
    if (!startsAt) {
      problems.push({
        field: 'startsAt',
        message: 'Pick when the quiz opens.',
      });
    }
  }
  let endsAt: Date | null;
  if (saved && settled) {
    if (changed('endsAt')) ignored.push(KEPT.closing);
    endsAt = saved.endsAt;
  } else {
    endsAt = date('endsAt');
    if (!endsAt) {
      problems.push({ field: 'endsAt', message: 'Pick when the quiz closes.' });
    }
  }
  const asSaved =
    saved !== null &&
    startsAt?.getTime() === saved.startsAt.getTime() &&
    endsAt?.getTime() === saved.endsAt.getTime();
  if (startsAt && endsAt && !asSaved && endsAt <= startsAt) {
    problems.push({
      field: 'endsAt',
      message: 'The quiz must close after it opens.',
    });
  }

  const input: BonusQuizInput = {
    title: text(body.title),
    description: text(body.description),
    published: checked(body.published),
    startsAt,
    endsAt,
    timeLimitSec: rules.timeLimitSec,
    maxAttempts: rules.maxAttempts,
    passPercent: rules.passPercent,
    rewardP: money.rewardP,
    prizesP: [...money.prizesP],
    scoring: { ...rules.scoring },
    questions: rules.questions,
  };
  textProblem('title', 'Title', input.title, L.title, problems);
  if (input.description.length > L.description) {
    problems.push({
      field: 'description',
      message: `The description is ${input.description.length} characters; the most is ${L.description}.`,
    });
  }
  return { input, problems, ignored };
}
