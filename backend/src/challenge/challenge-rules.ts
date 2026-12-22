import { ChallengeChoice, ChallengeStatus } from '@prisma/client';
import {
  addDays,
  type DayPlan,
  istDate,
  istInstant,
  type MarketCalendar,
  weekdayOf,
} from '../common/market-calendar';

/**
 * The daily challenge's rules, pure and tested on their own.
 *
 * Owner, 22 Dec 2026: one question per trading day from a bank the admin
 * edits. Each opens at its day's market open (9:15) and takes answers until
 * the next trading day's open, when it is settled: Friday's question is
 * settled on Monday morning, and holidays are skipped. A right answer earns
 * a bonus (₹5,000 unless the admin sets another amount) that waits in the
 * challenge until it is redeemed after a rewarded ad.
 *
 * The run ("streak") counts question days answered in a row, right or
 * wrong; right answers count on the month's board (18 Dec 2026). Days from
 * before the bank asked "will Nifty 50 close higher or lower?".
 */

/** A question needs a full trading day: a Muhurat hour or a Saturday drill has none. */
const FULL_DAY_MIN = 180;
/** Results are pushed only this soon after the lock: a late one is stale. */
const RESULT_PUSH_MS = 3 * 60 * 60_000;

/** What a right answer earns unless the admin sets another amount (rupees). */
export const DEFAULT_BONUS = 5_000;
/** The highest bonus the admin can set (rupees). */
export const MAX_BONUS = 1_00_000;

// ─── Days ─────────────────────────────────────────────────────────────────

/** A trading day with a question: when the market opens and closes on it. */
export interface QuestionDay {
  day: string;
  opens: number;
  closes: number;
}

/** The day's question, or null for a day without one. */
export function questionDay(
  cal: MarketCalendar,
  ymd: string,
): QuestionDay | null {
  const { windows }: DayPlan = cal.plan(ymd, 'EQ');
  const minutes = windows.reduce((sum, w) => sum + w.close - w.open, 0);
  if (minutes < FULL_DAY_MIN) return null;
  return {
    day: ymd,
    opens: istInstant(ymd, windows[0].open),
    closes: istInstant(ymd, windows[windows.length - 1].close),
  };
}

/** The nearest question day from `from` on (step 1) or back (step -1). */
export function seekDay(
  cal: MarketCalendar,
  from: string,
  step: 1 | -1,
): QuestionDay | null {
  for (let i = 0, ymd = from; i < 30; i++, ymd = addDays(ymd, step)) {
    const found = questionDay(cal, ymd);
    if (found) return found;
  }
  return null;
}

/** One question's time: open from its day's open to the next day's. */
export interface Cycle {
  day: string;
  opensAt: number;
  locksAt: number;
}

/** The cycle of the question asked on `day`, or null for a day without one. */
export function cycleOf(cal: MarketCalendar, day: string): Cycle | null {
  const own = questionDay(cal, day);
  if (!own) return null;
  const next = seekDay(cal, addDays(day, 1), 1);
  if (!next) return null;
  return { day, opensAt: own.opens, locksAt: next.opens };
}

/**
 * The question taking answers at `now`: today's once the market has opened,
 * before that the last trading day's (still open until this morning's open).
 */
export function currentCycle(cal: MarketCalendar, now: number): Cycle | null {
  const today = istDate(now);
  const own = questionDay(cal, today);
  const day =
    own && now >= own.opens ? own : seekDay(cal, addDays(today, -1), -1);
  return day ? cycleOf(cal, day.day) : null;
}

/** Whether a result settled at `now` is still worth a push. */
export function pushesResult(locksAt: number, now: number): boolean {
  return now - locksAt < RESULT_PUSH_MS;
}

// ─── The question bank ────────────────────────────────────────────────────

export const QUESTION_LIMITS = {
  prompt: { min: 10, max: 300 },
  option: { max: 120 },
  options: { min: 2, max: 4 },
  explanation: { max: 600 },
} as const;

export interface QuestionInput {
  prompt: string;
  options: string[];
  answer: number;
  explanation: string;
}

/** A question from the admin's form, tidied, or why it can't be saved. */
export function checkQuestion(
  raw: QuestionInput,
): { ok: true; value: QuestionInput } | { ok: false; error: string } {
  const tidy = (s: string) => s.replace(/\s+/g, ' ').trim();
  const prompt = tidy(raw.prompt);
  const explanation = tidy(raw.explanation);
  // Blank boxes are left out; the right answer follows its box.
  const kept: { text: string; at: number }[] = [];
  raw.options.forEach((o, at) => {
    const text = tidy(o);
    if (text) kept.push({ text, at });
  });
  const L = QUESTION_LIMITS;
  if (prompt.length < L.prompt.min) {
    return { ok: false, error: 'Write the question (at least 10 characters).' };
  }
  if (prompt.length > L.prompt.max) {
    return {
      ok: false,
      error: `Keep the question to ${L.prompt.max} characters.`,
    };
  }
  if (kept.length < L.options.min || kept.length > L.options.max) {
    return { ok: false, error: 'Give two, three or four answers.' };
  }
  if (kept.some((o) => o.text.length > L.option.max)) {
    return {
      ok: false,
      error: `Keep each answer to ${L.option.max} characters.`,
    };
  }
  const lower = kept.map((o) => o.text.toLowerCase());
  if (new Set(lower).size !== lower.length) {
    return { ok: false, error: 'Two answers are the same.' };
  }
  const answer = kept.findIndex((o) => o.at === raw.answer);
  if (answer < 0) {
    return { ok: false, error: 'Mark which answer is right.' };
  }
  if (explanation.length > L.explanation.max) {
    return {
      ok: false,
      error: `Keep the explanation to ${L.explanation.max} characters.`,
    };
  }
  return {
    ok: true,
    value: { prompt, options: kept.map((o) => o.text), answer, explanation },
  };
}

/** What picking a day's question needs to know of each bank question. */
export interface Candidate {
  id: string;
  position: number;
  createdAt: Date;
  pinnedDay: string | null;
  askedOn: string | null;
}

/**
 * The question for `day`: the one pinned to it; else the first never asked
 * (lowest position, then oldest); else the one asked longest ago. Only
 * active questions are candidates. Null when there are none.
 */
export function pickQuestion<T extends Candidate>(
  candidates: readonly T[],
  day: string,
): T | null {
  const pinned = candidates.find((c) => c.pinnedDay === day);
  if (pinned) return pinned;
  // Pinned to another day: kept for it.
  const free = candidates.filter(
    (c) => c.pinnedDay === null || c.pinnedDay < day,
  );
  const inOrder = (a: T, b: T) =>
    a.position - b.position || a.createdAt.getTime() - b.createdAt.getTime();
  const fresh = free.filter((c) => c.askedOn === null).sort(inOrder);
  if (fresh.length > 0) return fresh[0];
  const asked = [...free].sort(
    (a, b) => (a.askedOn ?? '').localeCompare(b.askedOn ?? '') || inOrder(a, b),
  );
  return asked[0] ?? null;
}

// ─── Days from before the bank ────────────────────────────────────────────

export const NIFTY_PROMPT =
  'Will Nifty 50 close higher or lower than the day before?';
export const NIFTY_OPTIONS = ['Higher', 'Lower'];

/** A Nifty answer as an option: Higher 0, Lower 1. */
export const niftyPick = (c: ChallengeChoice | null): number | null =>
  c === null ? null : c === ChallengeChoice.HIGHER ? 0 : 1;

// ─── The run of days answered ─────────────────────────────────────────────

export interface Run {
  streak: number;
  bestStreak: number;
  lastDay: string | null;
}

/**
 * The run after a first answer for `day`. `before` is the question day
 * before it that wasn't called off, or null when there was none.
 */
export function runAfter(
  run: Run | null,
  day: string,
  before: string | null,
): Run {
  const had = run ?? { streak: 0, bestStreak: 0, lastDay: null };
  // A later day was answered already (an extra trading day was added in
  // between): nothing to count back.
  if (had.lastDay !== null && had.lastDay >= day) return had;
  const goesOn =
    had.lastDay !== null && (before === null || had.lastDay >= before);
  const streak = goesOn ? had.streak + 1 : 1;
  return {
    streak,
    bestStreak: Math.max(had.bestStreak, streak),
    lastDay: day,
  };
}

/**
 * The run as it stands: over (0) once a day that has locked went unanswered.
 * `lastLocked` is the latest locked question day that wasn't called off.
 */
export function runNow(run: Run | null, lastLocked: string | null): number {
  if (!run || run.lastDay === null) return 0;
  return lastLocked === null || run.lastDay >= lastLocked ? run.streak : 0;
}

/** The streak badges (achievements/badge-catalog.ts), shortest first. */
export const STREAK_BADGES = [
  { id: 'streak_3', days: 3, name: 'Hat-trick' },
  { id: 'streak_7', days: 7, name: 'Steady seven' },
  { id: 'streak_15', days: 15, name: 'Fifteen and counting' },
  { id: 'streak_30', days: 30, name: 'Thirty not out' },
  { id: 'streak_100', days: 100, name: 'Century' },
] as const;

/** The first streak badge this best run hasn't reached, or null. */
export const nextStreakBadge = (best: number) =>
  STREAK_BADGES.find((b) => b.days > best) ?? null;

// ─── The month's board ────────────────────────────────────────────────────

/** "2026-12" → its first day and the first day of the next month. */
export function monthRange(month: string): { from: string; to: string } {
  const [y, m] = month.split('-').map(Number);
  const next =
    m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
  return { from: `${month}-01`, to: `${next}-01` };
}

export const isMonth = (v: unknown): v is string =>
  typeof v === 'string' && /^20\d{2}-(0[1-9]|1[0-2])$/.test(v);

/**
 * Ranks rows already sorted by right answers, most first: the same number
 * shares a rank (1, 2, 2, 4).
 */
export function ranked<T extends { right: number }>(
  rows: readonly T[],
): (T & { rank: number })[] {
  let rank = 0;
  return rows.map((r, i) => {
    if (i === 0 || r.right !== rows[i - 1].right) rank = i + 1;
    return { ...r, rank };
  });
}

// ─── Words ────────────────────────────────────────────────────────────────

const DAYS = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
];
const MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

/** "Monday" */
export const dayName = (ymd: string): string => DAYS[weekdayOf(ymd)];

/** "Monday, 21 Dec" */
export const dayLabel = (ymd: string): string =>
  `${dayName(ymd)}, ${Number(ymd.slice(8))} ${MONTHS[Number(ymd.slice(5, 7)) - 1]}`;

/** "9:15 AM" for an instant, in IST. */
export function clockIst(ms: number): string {
  const d = new Date(ms + 330 * 60_000);
  const h = d.getUTCHours();
  const m = String(d.getUTCMinutes()).padStart(2, '0');
  return `${h % 12 === 0 ? 12 : h % 12}:${m} ${h >= 12 ? 'PM' : 'AM'}`;
}

/** "Monday 9:15 AM", or "9:15 AM" when it's on `today`. */
export function whenIst(ms: number, today: string): string {
  const day = istDate(ms);
  return day === today ? clockIst(ms) : `${dayName(day)} ${clockIst(ms)}`;
}

/** "₹5,000" */
export const rupees = (n: number): string => `₹${n.toLocaleString('en-IN')}`;

/** "A", "B", "C", "D" */
export const optionLetter = (i: number): string =>
  String.fromCharCode(65 + Math.max(0, i));

/** Long text cut at a word, for a push. */
export function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1);
  const space = cut.lastIndexOf(' ');
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

export interface PushText {
  title: string;
  body: string;
}

/** The morning's last call. `streak` is the run as it stands (0: none to keep). */
export function reminderText(o: {
  prompt: string;
  locksAt: number;
  streak: number;
  /** What a right answer earns (rupees, 0: nothing). */
  bonus: number;
}): PushText {
  const keep =
    o.streak >= 2
      ? ` and keep your ${o.streak}-day streak going`
      : o.streak === 1
        ? ' and make it 2 days in a row'
        : '';
  const win = o.bonus > 0 ? `Win ${rupees(o.bonus)}${keep}.` : '';
  return {
    title: `Last call: the question closes at ${clockIst(o.locksAt)}`,
    body: [clip(o.prompt, 110), win || (keep ? `Answer${keep}.` : '')]
      .filter(Boolean)
      .join(' '),
  };
}

/** The push once a day is settled, for someone who answered it. */
export function resultText(o: {
  /** The day the question was asked on. */
  day: string;
  correct: boolean;
  /** The right answer, as shown: "B. Sell at the strike price". */
  right: string;
  /** What they earned (rupees, 0: nothing). */
  earned: number;
  /** The run as it stands. */
  streak: number;
  /** The question now open, if any. */
  next: string | null;
}): PushText {
  const run = o.streak >= 2 ? ` You’re on a ${o.streak}-day streak.` : '';
  const next = o.next ? ` ${dayName(o.next)}’s question is open.` : '';
  if (o.correct) {
    return {
      title:
        o.earned > 0
          ? `Right answer! ${rupees(o.earned)} is waiting for you`
          : `You got ${dayName(o.day)}’s question right`,
      body:
        o.earned > 0
          ? `Redeem it in the Quiz tab.${run}${next}`
          : `${clip(o.right, 80)}.${run}${next}`,
    };
  }
  return {
    title: `Not this time: the answer was ${clip(o.right, 70)}`,
    body: `${dayName(o.day)}’s question is settled.${run}${next}`.trim(),
  };
}

/** What a day looks like to one person, oldest word first in the app's strip. */
export type DayMark =
  | 'right'
  | 'wrong'
  | 'missed'
  /** Answered; the result isn't in yet. */
  | 'answered'
  /** Still taking answers, and not answered. */
  | 'open'
  | 'cancelled';

export function dayMark(
  status: ChallengeStatus,
  locked: boolean,
  answer: { correct: boolean | null } | null,
): DayMark {
  if (status === ChallengeStatus.CANCELLED) return 'cancelled';
  if (!answer) return locked ? 'missed' : 'open';
  if (answer.correct === null) return 'answered';
  return answer.correct ? 'right' : 'wrong';
}
