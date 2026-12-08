import { JobsOptions } from 'bullmq';
import { isCommodityExchange } from '../common/contract-specs';
import {
  addDays,
  DayPlan,
  foCloseMinutes,
  hhmm,
  istDate,
  istInstant,
  istMinutes,
  MarketCalendar,
  MarketSegment,
  mcxCloseMinutes,
} from '../common/market-calendar';

/**
 * The fills queue's timetable: when the server's own runs that fill orders
 * for everyone happen, what their jobs are called, and how they retry.
 *
 * Two kinds of run, each for two books:
 *  - auto-square closes intraday (MIS) positions before the close: equity
 *    (NSE/BSE cash, NFO/BFO, CDS) at 15:20 IST, commodity (MCX/NCO) 15
 *    minutes before the MCX close; on a day a book closes at another time (a
 *    special session such as Muhurat trading, a half day) also that long
 *    before that close. Only while the book trades: never on a weekend or a
 *    holiday (see squareOffTimes). After the day's square-off no new
 *    intraday position can be opened (intradayClosedAt).
 *  - expiry-settle closes the derivatives that expire that day at the last
 *    price: equity derivatives 5 minutes after the F&O close, commodity
 *    derivatives 2 minutes after the MCX close.
 *
 * Each run is one job whose id is made from its kind, book and time
 * ("auto-square.equity.2026-12-08.1520"). Planning a run again is a no-op,
 * so a run happens once however often the API restarts, and a run the API
 * was down for is found and made up (see catchUpDue).
 */

export type FillRunKind = 'auto-square' | 'expiry-settle';
export type RunSegment = 'equity' | 'commodity';

export const FILL_RUN_KINDS: readonly FillRunKind[] = [
  'auto-square',
  'expiry-settle',
];
export const RUN_SEGMENTS: readonly RunSegment[] = ['equity', 'commodity'];

/** One planned run: the fills queue's job data. */
export interface FillRun {
  kind: FillRunKind;
  segment: RunSegment;
  /** The planned instant (ms since the epoch), on a whole minute. */
  at: number;
}

// 15:20 IST, 10 minutes before the 15:30 close: Indian intraday squares off
// around this time at most retail brokers. It runs on a day the book trades
// at that time; on a day whose NSE and BSE session ends at another time it
// also runs EQUITY_SQUARE_LEAD_MIN before that close.
export const EQUITY_REGULAR_CLOSE_MIN = 15 * 60 + 30;
export const EQUITY_SQUARE_LEAD_MIN = 10;
export const EQUITY_SQUARE_MIN =
  EQUITY_REGULAR_CLOSE_MIN - EQUITY_SQUARE_LEAD_MIN;
/**
 * MCX intraday (MIS) is squared off this long before the evening close
 * (23:30 / 23:55 IST, depending on US daylight saving), or before an earlier
 * close (a morning-only holiday, a special session).
 */
export const MCX_SQUARE_LEAD_MIN = 15;
/**
 * Equity derivatives settle this long after the F&O close (15:50 since F&O
 * moved to 15:45 on 7 Dec 2026; 15:45 from 3 Aug 2026, 15:35 before), so a
 * contract can't be traded after its settlement.
 */
export const EQUITY_SETTLE_AFTER_MIN = 5;
/** Commodity derivatives settle this long after the MCX close. */
export const COMMODITY_SETTLE_AFTER_MIN = 2;

/**
 * A square-off that leaves positions open (the broker busy or paused, say)
 * runs again this long after, up to this many runs in all, so intraday
 * positions aren't carried overnight. A forced square-off fills at the last
 * price, so a run after the close still works.
 */
export const SQUARE_OFF_RUNS = 6;
export const SQUARE_OFF_RETRY_MS = 2 * 60_000;
/** A settlement that leaves contracts open: the same, every 5 minutes. */
export const SETTLE_RUNS = 3;
export const SETTLE_RETRY_MS = 5 * 60_000;

/** How many days back a run that never happened is looked for. */
export const CATCH_UP_DAYS = 7;
/**
 * Finished runs stay in Redis this long: longer than the look-back, so a
 * run that happened is never made up again.
 */
export const KEEP_RUNS_SECONDS = (CATCH_UP_DAYS + 1) * 86_400;

const DAY_MS = 86_400_000;

/** The markets whose trading a book's runs close. */
const BOOK_MARKETS: Record<RunSegment, readonly MarketSegment[]> = {
  equity: ['EQ', 'FO', 'CDS'],
  commodity: ['MCX'],
};

/** The book whose runs close intraday positions on `exchange`. */
export function bookOf(exchange: string): RunSegment {
  return isCommodityExchange(exchange) ? 'commodity' : 'equity';
}

/**
 * The regular square-off instant on `ymd`, if one of the book's markets is
 * trading at that minute; else null. A run while none is (a weekend, a
 * holiday, before an evening-only special session, after a morning-only half
 * day) would force-fill, at the last price, positions left from the last
 * session, and cancel intraday orders queued for the next one.
 */
function whileTrading(
  cal: MarketCalendar,
  segment: RunSegment,
  ymd: string,
  minutes: number,
): number | null {
  const trading = BOOK_MARKETS[segment].some((market) =>
    cal
      .plan(ymd, market)
      .windows.some((w) => w.open <= minutes && minutes < w.close),
  );
  return trading ? istInstant(ymd, minutes) : null;
}

/** The square-off before a close other than the regular one, or null. */
function earlySquareOff(
  plan: DayPlan,
  regularCloseMin: number,
  leadMin: number,
): number | null {
  const last = plan.windows[plan.windows.length - 1];
  if (!last || last.close === regularCloseMin) return null;
  return istInstant(plan.date, Math.max(last.open, last.close - leadMin));
}

function sortedDistinct(times: (number | null)[]): number[] {
  return [...new Set(times.filter((t): t is number => t !== null))].sort(
    (a, b) => a - b,
  );
}

/** A book's square-off instants on an IST date, earliest first. */
export function squareOffTimes(
  cal: MarketCalendar,
  segment: RunSegment,
  ymd: string,
): number[] {
  if (segment === 'equity') {
    return sortedDistinct([
      whileTrading(cal, segment, ymd, EQUITY_SQUARE_MIN),
      earlySquareOff(
        cal.plan(ymd, 'EQ'),
        EQUITY_REGULAR_CLOSE_MIN,
        EQUITY_SQUARE_LEAD_MIN,
      ),
    ]);
  }
  const close = mcxCloseMinutes(ymd);
  return sortedDistinct([
    whileTrading(cal, segment, ymd, close - MCX_SQUARE_LEAD_MIN),
    earlySquareOff(cal.plan(ymd, 'MCX'), close, MCX_SQUARE_LEAD_MIN),
  ]);
}

/**
 * When today's last intraday square-off for `exchange`'s book has passed:
 * the time it ran ("15:20"), else null. An intraday position opened after it
 * would outlive the day's square-off (F&O trades to 15:45, currency to 17:00),
 * to be force-filled on a later day, so the order engine refuses new ones
 * while the market is still open. Exits stay allowed.
 */
export function intradayClosedAt(
  cal: MarketCalendar,
  exchange: string,
  now: number,
): string | null {
  const times = squareOffTimes(cal, bookOf(exchange), istDate(now));
  if (times.length === 0 || times.some((t) => t > now)) return null;
  return hhmm(istMinutes(times[times.length - 1]));
}

/** A book's expiry settlement instant on an IST date (one a day). */
export function expirySettleTimes(segment: RunSegment, ymd: string): number[] {
  return [
    segment === 'equity'
      ? istInstant(ymd, foCloseMinutes(ymd) + EQUITY_SETTLE_AFTER_MIN)
      : istInstant(ymd, mcxCloseMinutes(ymd) + COMMODITY_SETTLE_AFTER_MIN),
  ];
}

/** Every run of one kind for one book on an IST date, earliest first. */
export function runTimes(
  cal: MarketCalendar,
  kind: FillRunKind,
  segment: RunSegment,
  ymd: string,
): number[] {
  return kind === 'auto-square'
    ? squareOffTimes(cal, segment, ymd)
    : expirySettleTimes(segment, ymd);
}

/** The runs after `now` and no later than `now + horizonMs`, earliest first. */
export function upcomingRunTimes(
  cal: MarketCalendar,
  kind: FillRunKind,
  segment: RunSegment,
  now: number,
  horizonMs: number,
): number[] {
  const today = istDate(now);
  const days = Math.ceil(horizonMs / DAY_MS) + 1;
  const out: number[] = [];
  for (let i = 0; i <= days; i++) {
    for (const t of runTimes(cal, kind, segment, addDays(today, i))) {
      if (t > now && t <= now + horizonMs) out.push(t);
    }
  }
  return out;
}

/** The latest run at or before `now`, within CATCH_UP_DAYS; null if none. */
export function previousRunAt(
  cal: MarketCalendar,
  kind: FillRunKind,
  segment: RunSegment,
  now: number,
): number | null {
  const today = istDate(now);
  for (let i = 0; i <= CATCH_UP_DAYS; i++) {
    const past = runTimes(cal, kind, segment, addDays(today, -i)).filter(
      (t) => t <= now,
    );
    if (past.length > 0) return past[past.length - 1];
  }
  return null;
}

/**
 * When trading next opens (a session or a pre-open) in any of a book's
 * markets strictly after `after`; null if not within two weeks.
 */
export function nextOpenAfter(
  cal: MarketCalendar,
  segment: RunSegment,
  after: number,
): number | null {
  const start = istDate(after);
  for (let i = 0; i <= 14; i++) {
    const ymd = addDays(start, i);
    let best: number | null = null;
    for (const market of BOOK_MARKETS[segment]) {
      const plan = cal.plan(ymd, market);
      const opens = plan.windows.map((w) => w.open);
      if (plan.preOpen) opens.push(plan.preOpen.open);
      for (const open of opens) {
        const t = istInstant(ymd, open);
        if (t > after && (best === null || t < best)) best = t;
      }
    }
    if (best !== null) return best;
  }
  return null;
}

/**
 * Whether a run planned for `at` that has no record should happen now: only
 * until the book's markets open again. A late square-off or settlement then
 * can only close what was open at its time, never positions opened in a
 * later session (nor settle, in the morning, contracts that expire that
 * afternoon).
 */
export function catchUpDue(
  cal: MarketCalendar,
  segment: RunSegment,
  at: number,
  now: number,
): boolean {
  if (at > now) return false;
  const reopens = nextOpenAfter(cal, segment, at);
  return reopens === null || now < reopens;
}

/**
 * When a run's trading day ended for its book: the latest close among the
 * book's markets on the run's IST date (equity: currency's 17:00 on a
 * regular day; commodity: the MCX close), never before the run itself.
 * Intraday orders placed after it were queued for a later session, so a
 * square-off made up late (the API was down at 15:20) leaves them alone.
 */
export function runDayEnd(cal: MarketCalendar, run: FillRun): number {
  const ymd = istDate(run.at);
  let end = run.at;
  for (const market of BOOK_MARKETS[run.segment]) {
    for (const w of cal.plan(ymd, market).windows) {
      end = Math.max(end, istInstant(ymd, w.close));
    }
  }
  return end;
}

/** True while `run` is still on the calendar (the owner can move sessions). */
export function isPlanned(cal: MarketCalendar, run: FillRun): boolean {
  return runTimes(cal, run.kind, run.segment, istDate(run.at)).includes(run.at);
}

/** "auto-square.equity.2026-12-08.1520" (BullMQ ids can't hold a ':'). */
export function fillRunJobId(run: FillRun): string {
  const time = hhmm(istMinutes(run.at)).replace(':', '');
  return `${run.kind}.${run.segment}.${istDate(run.at)}.${time}`;
}

/** "2026-12-08 15:20 IST". */
export function istWhen(at: number): string {
  return `${istDate(at)} ${hhmm(istMinutes(at))} IST`;
}

/** "Auto-square (equity)", "Expiry settlement (commodity)". */
export function fillRunLabel(run: Pick<FillRun, 'kind' | 'segment'>): string {
  return `${run.kind === 'auto-square' ? 'Auto-square' : 'Expiry settlement'} (${run.segment})`;
}

/** The job options for a run, queued at `now`. */
export function fillRunOptions(run: FillRun, now: number): JobsOptions {
  const square = run.kind === 'auto-square';
  return {
    jobId: fillRunJobId(run),
    delay: Math.max(0, run.at - now),
    attempts: square ? SQUARE_OFF_RUNS : SETTLE_RUNS,
    backoff: {
      type: 'fixed',
      delay: square ? SQUARE_OFF_RETRY_MS : SETTLE_RETRY_MS,
    },
    removeOnComplete: { age: KEEP_RUNS_SECONDS },
    removeOnFail: { age: KEEP_RUNS_SECONDS },
  };
}

/** True for well-formed job data (anything else fails the job for good). */
export function isFillRun(data: unknown): data is FillRun {
  const run = data as Partial<FillRun> | null;
  return (
    !!run &&
    FILL_RUN_KINDS.includes(run.kind as FillRunKind) &&
    RUN_SEGMENTS.includes(run.segment as RunSegment) &&
    typeof run.at === 'number' &&
    Number.isFinite(run.at) &&
    run.at % 60_000 === 0
  );
}
