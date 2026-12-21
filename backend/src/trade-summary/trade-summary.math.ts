import {
  addDays,
  istInstant,
  MarketCalendar,
  MarketSegment,
} from '../common/market-calendar';
import {
  adjustmentsByPosition,
  fillsByPosition,
  PnlAdjustment,
  positionKey as pnlPositionKey,
  replayPosition,
  totalsOf,
} from '../pnl/pnl.math';

/**
 * The daily trade summary's rules, pure so they can be tested without a
 * database: which days get a summary, which trades it covers, and the P&L.
 *
 * A summary day is one where NSE/BSE equity or F&O trades, regular hours or a
 * special session (Muhurat trading on a Sunday counts). The day is cut at
 * 16:00 IST, after equity (15:30) and F&O (15:45) close; on a special session
 * that ends later, 20 minutes after it ends. Each summary covers the trades
 * since the previous summary day's cut, so trades after a cut (MCX's evening
 * session) appear in the next day's summary and none is counted twice.
 */

/** 16:00 IST: no summary is cut earlier. */
export const SUMMARY_FLOOR_MIN = 16 * 60;
/** A cut comes this long after the day's last equity or F&O close. */
export const SUMMARY_LAG_MIN = 20;
/** The segments whose close sets the cut (MCX and currency trade later). */
const SUMMARY_SEGMENTS: readonly MarketSegment[] = ['EQ', 'FO'];
/** How far back the previous summary day is looked for. */
const LOOK_BACK_DAYS = 30;
/** Window start when no earlier summary day is found (first day, long break). */
const FALLBACK_WINDOW_MS = 7 * 86_400_000;

/** True when equity or F&O has a trading window on this IST date. */
export function isSummaryDay(cal: MarketCalendar, ymd: string): boolean {
  return SUMMARY_SEGMENTS.some((s) => cal.plan(ymd, s).windows.length > 0);
}

/** Minutes after IST midnight when the day's summary is cut. */
export function summaryCutoffMinutes(cal: MarketCalendar, ymd: string): number {
  let lastClose = 0;
  for (const s of SUMMARY_SEGMENTS) {
    for (const w of cal.plan(ymd, s).windows) {
      lastClose = Math.max(lastClose, w.close);
    }
  }
  return Math.max(SUMMARY_FLOOR_MIN, lastClose + SUMMARY_LAG_MIN);
}

/** The instant (ms) the day's summary is cut. */
export function summaryCutoff(cal: MarketCalendar, ymd: string): number {
  return istInstant(ymd, summaryCutoffMinutes(cal, ymd));
}

/** The latest summary day before `ymd`, or null within the look-back. */
export function previousSummaryDay(
  cal: MarketCalendar,
  ymd: string,
): string | null {
  for (let i = 1; i <= LOOK_BACK_DAYS; i++) {
    const day = addDays(ymd, -i);
    if (isSummaryDay(cal, day)) return day;
  }
  return null;
}

/** The trades a summary covers: filled in [start, end). */
export interface SummaryWindow {
  /** The summary's IST date. */
  date: string;
  /** The previous summary day, whose cut opens the window (null: none). */
  since: string | null;
  start: number;
  end: number;
}

export function summaryWindow(cal: MarketCalendar, ymd: string): SummaryWindow {
  const end = summaryCutoff(cal, ymd);
  const since = previousSummaryDay(cal, ymd);
  return {
    date: ymd,
    since,
    start: since ? summaryCutoff(cal, since) : end - FALLBACK_WINDOW_MS,
    end,
  };
}

/**
 * Summary days after `after` up to and including `upTo`, oldest first: the
 * days a run owes (one, unless the worker was down over a cut). At most
 * `max`, the latest ones. With no `after` (the first run ever), just `upTo`.
 */
export function summaryDaysBetween(
  cal: MarketCalendar,
  after: string | null,
  upTo: string,
  max = 5,
): string[] {
  if (!after) return isSummaryDay(cal, upTo) ? [upTo] : [];
  const out: string[] = [];
  for (let i = 0; i <= LOOK_BACK_DAYS && out.length < max; i++) {
    const day = addDays(upTo, -i);
    if (day <= after) break;
    if (isSummaryDay(cal, day)) out.push(day);
  }
  return out.reverse();
}

// ─── P&L ──────────────────────────────────────────────────────────────────

export type Side = 'BUY' | 'SELL';

/** A filled order, as the summary reads it. Money in paise. */
export interface Fill {
  id: string;
  side: Side;
  quantity: number;
  fillPriceP: bigint;
  feesP: bigint;
  filledAt: Date;
  symbol: string;
  symboltoken: string;
  exchange: string;
  product: string;
  type: string;
  origin: string;
}

/** One position, as the order engine keys it (the central P&L's key). */
export const positionKey = pnlPositionKey;

/** A fill that closed (part of) a position, before charges. */
export interface Close {
  fillId: string;
  at: number;
  direction: 'long' | 'short';
  quantity: number;
  /** The position's average price when it closed. */
  entryPriceP: bigint;
  exitPriceP: bigint;
  /** (exit − entry) × qty for a long, (entry − exit) × qty for a short. */
  grossP: bigint;
}

/**
 * The closes in one position's fills (oldest first), by the centralised P&L's
 * replay of the order engine's rules (pnl/pnl.math.ts `replayPosition`): the
 * weighted average in whole paise rounded down, a sell out of a long or a buy
 * into a short closing at it.
 *
 * The P&L of a close is before charges: the engine books
 * `(exit − average) × qty − that fill's charges`, and the summary lists all
 * the day's charges once, on their own line.
 */
export function replayCloses(
  fills: readonly Fill[],
  adjustments: readonly PnlAdjustment[] = [],
): Close[] {
  const closes: Close[] = [];
  for (const e of replayPosition(fills, adjustments).effects) {
    if (e.closedQty === 0 || e.direction === null) continue;
    closes.push({
      fillId: e.fill.id,
      at: e.fill.filledAt.getTime(),
      direction: e.direction,
      quantity: e.closedQty,
      entryPriceP: e.entryPriceP,
      exitPriceP: e.fill.fillPriceP,
      grossP: e.grossP,
    });
  }
  return closes;
}

/**
 * The closes inside a window, from each position's full history up to the
 * window's end (the average price at a close depends on every earlier fill,
 * and on every split and bonus before it: `adjustments`).
 */
export function closesInWindow(
  history: readonly Fill[],
  window: { start: number; end: number },
  adjustments: readonly PnlAdjustment[] = [],
): Map<string, Close[]> {
  const byKey = fillsByPosition(history);
  const actions = adjustmentsByPosition(adjustments);
  const out = new Map<string, Close[]>();
  for (const [key, fills] of byKey) {
    const closes = replayCloses(fills, actions.get(key)).filter(
      (c) => c.at >= window.start && c.at < window.end,
    );
    if (closes.length) out.set(key, closes);
  }
  return out;
}

/** One position's closes in the window, added up. */
export interface ClosedLine {
  symbol: string;
  exchange: string;
  product: string;
  direction: 'long' | 'short';
  quantity: number;
  /** Quantity-weighted average entry and exit prices of what closed. */
  entryAvgP: bigint;
  exitAvgP: bigint;
  grossP: bigint;
}

/** A position still open after the window. */
export interface OpenLine {
  symbol: string;
  exchange: string;
  product: string;
  /** Signed: positive long, negative short. */
  quantity: number;
  avgPriceP: bigint;
}

export interface TradeSummary {
  window: SummaryWindow;
  /** Every fill in the window, oldest first. */
  trades: Fill[];
  buys: number;
  sells: number;
  /** All charges and taxes on the window's fills. */
  chargesP: bigint;
  /** P&L of the positions closed in the window, before charges. */
  grossRealizedP: bigint;
  /** grossRealizedP − chargesP. */
  netRealizedP: bigint;
  closed: ClosedLine[];
  open: OpenLine[];
  openCount: number;
}

/** Puts a summary together. `trades` must be the window's fills only. */
export function summarize(
  window: SummaryWindow,
  trades: readonly Fill[],
  closes: Map<string, Close[]>,
  open: { rows: OpenLine[]; count: number },
): TradeSummary {
  const sorted = [...trades].sort(
    (a, b) => a.filledAt.getTime() - b.filledAt.getTime(),
  );
  // Names come from the window's fills (every close in it is one of them).
  const byKey = new Map<string, Fill>();
  for (const f of sorted) byKey.set(positionKey(f), f);

  const lines: { line: ClosedLine; first: number }[] = [];
  for (const [key, list] of closes) {
    const [exchange, token, product] = key.split('|');
    const ref = byKey.get(key);
    for (const direction of ['long', 'short'] as const) {
      const part = list.filter((c) => c.direction === direction);
      if (part.length === 0) continue;
      const quantity = part.reduce((n, c) => n + c.quantity, 0);
      const qty = BigInt(quantity);
      lines.push({
        first: Math.min(...part.map((c) => c.at)),
        line: {
          symbol: ref?.symbol ?? token,
          exchange: ref?.exchange ?? exchange,
          product: ref?.product ?? product,
          direction,
          quantity,
          entryAvgP:
            part.reduce((s, c) => s + c.entryPriceP * BigInt(c.quantity), 0n) /
            qty,
          exitAvgP:
            part.reduce((s, c) => s + c.exitPriceP * BigInt(c.quantity), 0n) /
            qty,
          grossP: part.reduce((s, c) => s + c.grossP, 0n),
        },
      });
    }
  }
  lines.sort((a, b) => a.first - b.first);
  const closed = lines.map((l) => l.line);

  // The central split: gross from the closes, every window fill's charges
  // once, net = gross − charges.
  const totals = totalsOf(
    closed.reduce((s, c) => s + c.grossP, 0n),
    sorted.reduce((s, f) => s + f.feesP, 0n),
    0n,
  );
  return {
    window,
    trades: sorted,
    buys: sorted.filter((f) => f.side === 'BUY').length,
    sells: sorted.filter((f) => f.side === 'SELL').length,
    chargesP: totals.chargesP,
    grossRealizedP: totals.realizedGrossP,
    netRealizedP: totals.realizedNetP,
    closed,
    open: open.rows,
    openCount: open.count,
  };
}

/**
 * The summary's id per person and day: the email's job id and the in-app
 * notification's key, so whatever re-runs, neither goes out twice.
 */
export function summaryJobId(userId: string, ymd: string): string {
  return `trade-summary:${userId}:${ymd}`;
}
