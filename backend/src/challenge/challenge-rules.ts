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
 * The daily challenge's rules (owner, 18 Dec 2026), pure and tested on their
 * own: one question per trading day, "will Nifty 50 close higher or lower
 * than the close before it?".
 *
 * Answers open when the day before closes (15:30) and stop when the market
 * opens (9:15). The result comes a little after the close. The run ("streak")
 * counts trading days answered in a row, right or wrong, because a run of
 * right answers would be luck; right answers count on the month's board.
 * There is no wallet money in it.
 */

/** A question needs a full trading day: a Muhurat hour or a Saturday drill has none. */
const FULL_DAY_MIN = 180;
/** The result is worked out this long after the close: the closing auction is over and the index's close is out. */
const SETTLE_AFTER_MS = 35 * 60_000;
/** From this long after the close, the day's candle is trusted on its own. */
const CERTAIN_AFTER_MS = 150 * 60_000;
/** Nearer to level than this (in %), it waits until it's certain. */
const CLOSE_CALL_PCT = 0.05;
/** Results are pushed on the day itself, until this hour of the evening. */
const PUSH_UNTIL_MIN = 21 * 60;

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
function seek(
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

export interface Question extends QuestionDay {
  /** When answers open: the close of the question day before it. */
  from: number;
}

/**
 * The next question that hasn't locked. During the trading day that is
 * tomorrow's, which opens (`from`) at the close.
 */
export function nextQuestion(
  cal: MarketCalendar,
  now: number,
): Question | null {
  const today = istDate(now);
  const own = questionDay(cal, today);
  const next = own && now < own.opens ? own : seek(cal, addDays(today, 1), 1);
  if (!next) return null;
  const before = seek(cal, addDays(next.day, -1), -1);
  return { ...next, from: before?.closes ?? now };
}

/** When the day's result is first looked for, and when it is certain. */
export function settleTimes(day: QuestionDay): {
  from: number;
  certain: number;
} {
  return {
    from: day.closes + SETTLE_AFTER_MS,
    certain: day.closes + CERTAIN_AFTER_MS,
  };
}

/** Whether a result worked out at `now` is still worth a push. */
export function pushesResult(day: string, now: number): boolean {
  return istDate(now) === day && now < istInstant(day, PUSH_UNTIL_MIN);
}

// ─── The result ───────────────────────────────────────────────────────────

/** Nifty 50's close, and the one before it. */
export interface Closes {
  close: number;
  previousClose: number;
}

/** Nifty 50's live quote. */
export interface IndexQuote {
  ltp: number;
  previousClose: number;
  /** The exchange's own time for it (ms), 0 when the broker sent none. */
  at: number;
}

const pct = (c: Closes) => (c.close / c.previousClose - 1) * 100;

/**
 * What the day closed at, or null while it isn't certain.
 *
 * On the day itself Nifty's live quote decides: after the closing auction it
 * holds the official close, the number every screen of the app shows. The
 * daily candle may still hold the last trade before the auction, so it only
 * proves that the market traded, and decides alone once it's certain (later
 * that evening, or a later day). A change of almost nothing waits until then
 * too, as the official close could still turn it round.
 */
export function closesOf(
  day: QuestionDay,
  now: number,
  quote: IndexQuote | null,
  candles: readonly { day: string; close: number }[],
): Closes | null {
  const certain = now >= settleTimes(day).certain;
  const own = candles.find((c) => c.day === day.day);
  const before = candles.filter((c) => c.day < day.day).at(-1);
  // The quote is this day's: asked on the day, and the market did trade.
  const live =
    quote !== null &&
    istDate(now) === day.day &&
    (quote.at > 0 ? istDate(quote.at) === day.day : own !== undefined);
  if (live && quote.ltp > 0 && quote.previousClose > 0) {
    const closes = { close: quote.ltp, previousClose: quote.previousClose };
    // Exactly equal may mean the broker has moved on to the next day's
    // "previous close": the candles know.
    if (
      quote.ltp !== quote.previousClose &&
      (certain || Math.abs(pct(closes)) >= CLOSE_CALL_PCT)
    ) {
      return closes;
    }
  }
  return certain && own && before
    ? { close: own.close, previousClose: before.close }
    : null;
}

/** The right answer; null when it closed exactly level (everyone is right). */
export function resultOf(
  closeP: number,
  previousCloseP: number,
): ChallengeChoice | null {
  if (closeP === previousCloseP) return null;
  return closeP > previousCloseP
    ? ChallengeChoice.HIGHER
    : ChallengeChoice.LOWER;
}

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

/** "26,012.35" for index points × 100. */
export const points = (p: number): string =>
  (p / 100).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });

/** "+0.42%", "−0.42%", "0.00%" */
export function changeText(closeP: number, previousCloseP: number): string {
  const p = (closeP / previousCloseP - 1) * 100;
  const size = `${Math.abs(p).toFixed(2)}%`;
  return closeP === previousCloseP ? size : `${p > 0 ? '+' : '−'}${size}`;
}

export interface PushText {
  title: string;
  body: string;
}

/** The morning push. `streak` is the run as it stands (0: none to keep). */
export function reminderText(locksAt: number, streak: number): PushText {
  const by = `Answer by ${clockIst(locksAt)}`;
  return {
    title: 'Will Nifty 50 close higher or lower today?',
    body:
      streak >= 2
        ? `${by} to keep your ${streak}-day streak going.`
        : streak === 1
          ? `${by} to make it 2 days in a row.`
          : `${by} and start a new streak.`,
  };
}

/** The push once the day is settled, for someone who answered it. */
export function resultText(o: {
  closeP: number;
  previousCloseP: number;
  correct: boolean;
  /** The run as it stands. */
  streak: number;
  /** The next question, while it's open. */
  next: string | null;
}): PushText {
  const result = resultOf(o.closeP, o.previousCloseP);
  const how =
    result === null
      ? 'level'
      : result === ChallengeChoice.HIGHER
        ? 'higher'
        : 'lower';
  const run = o.streak >= 2 ? ` You’re on a ${o.streak}-day streak.` : '';
  const next = o.next ? ` ${dayName(o.next)}’s question is open.` : '';
  return {
    title: o.correct
      ? `You were right: Nifty 50 closed ${how}`
      : `Not this time: Nifty 50 closed ${how}`,
    body: `${points(o.closeP)} (${changeText(o.closeP, o.previousCloseP)}).${run}${next}`,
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
