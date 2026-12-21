import {
  addDays,
  istDate,
  istInstant,
  isValidYmd,
  MARKET_SEGMENTS,
  MarketCalendar,
  weekdayOf,
} from '../common/market-calendar';
import {
  adjustmentsByPosition,
  computePnl,
  FillEffect,
  fillsByPosition,
  PnlAdjustment,
  PnlFill,
  PnlSide,
  positionKey,
  replayPosition,
} from '../pnl/pnl.math';

/**
 * The weekly report card's rules, pure so they can be tested without a
 * database: which days a week has and when its card goes out, and what the
 * week's trades add up to.
 *
 * A card goes out on the Saturday, or on the Sunday when any market trades
 * that Saturday (a special session). Its week runs from the day the card
 * before it went out to its own, midnight to midnight IST, so the weeks join
 * up and no trade is in two of them.
 */

/** 9:30 IST: no card goes out earlier in the day. */
const SEND_MINUTES = 9 * 60 + 30;
const SATURDAY = 6;

export interface ReportWeek {
  /** Its Saturday, "2026-12-19": its name, even if the card goes out later. */
  id: string;
  /** The trades it covers: filled in [start, end), ms. */
  start: number;
  end: number;
  /** The first and last day anything trades in it. */
  from: string;
  to: string;
  /** When its card goes out (ms). */
  sendAt: number;
}

const marketTrades = (cal: MarketCalendar, ymd: string): boolean =>
  MARKET_SEGMENTS.some((s) => cal.plan(ymd, s).windows.length > 0);

const sendDay = (cal: MarketCalendar, saturday: string): string =>
  marketTrades(cal, saturday) ? addDays(saturday, 1) : saturday;

/** True for a week's id: a Saturday, "2026-12-19". */
export const isWeekId = (value: unknown): value is string =>
  isValidYmd(value) && weekdayOf(value) === SATURDAY;

export function reportWeek(cal: MarketCalendar, saturday: string): ReportWeek {
  const opens = sendDay(cal, addDays(saturday, -7));
  const closes = sendDay(cal, saturday);
  const days: string[] = [];
  for (let day = opens; day < closes; day = addDays(day, 1)) {
    if (marketTrades(cal, day)) days.push(day);
  }
  return {
    id: saturday,
    start: istInstant(opens, 0),
    end: istInstant(closes, 0),
    // A week of holidays all round still has a Monday and a Friday.
    from: days[0] ?? addDays(saturday, -5),
    to: days.at(-1) ?? addDays(saturday, -1),
    sendAt: istInstant(closes, SEND_MINUTES),
  };
}

/** The week running at an instant. */
export function weekAt(cal: MarketCalendar, at: number): ReportWeek {
  const today = istDate(at);
  const saturday = addDays(today, SATURDAY - weekdayOf(today));
  const week = reportWeek(cal, saturday);
  return at < week.end ? week : reportWeek(cal, addDays(saturday, 7));
}

/** The newest week whose card is due to have gone out. */
export function dueWeek(cal: MarketCalendar, at: number): ReportWeek {
  const last = reportWeek(cal, addDays(weekAt(cal, at).id, -7));
  return last.sendAt <= at ? last : reportWeek(cal, addDays(last.id, -7));
}

// ─── Trades ───────────────────────────────────────────────────────────────

/**
 * A trade closed in a week: a position from its first fill until it is flat
 * again. What was closed of it in the week counts, so a trade sold in two
 * halves over two weeks is in both, each with its own half.
 */
export interface ClosedTrade {
  key: string;
  symbol: string;
  tradingsymbol: string;
  symboltoken: string;
  exchange: string;
  product: string;
  direction: 'long' | 'short';
  /** What the week closed of it, at its average entry and exit prices. */
  quantity: number;
  entryPriceP: bigint;
  exitPriceP: bigint;
  /**
   * After all of its own charges: those of these exits, and the share of the
   * entries' that went with what was closed (in the P&L, an entry's charges
   * count on the day of the entry).
   */
  netP: bigint;
  /** Its first fill, and its last exit in the week (ms). */
  openedAt: number;
  closedAt: number;
  /** How long what was closed had been held, on average (ms). */
  heldMs: number;
}

/** A position since it was last flat. */
interface Trip {
  openedAt: number;
  /** When it was entered: averaged by quantity, as the price is. */
  entryAt: number;
  /** Entry charges that haven't gone with an exit yet. */
  chargesP: bigint;
  /** What the week has closed of it so far. */
  closed: { trade: ClosedTrade; entryP: bigint; exitP: bigint } | null;
}

/** The trades closed in [start, end), by when they were closed. */
export function closedTrades(
  fills: readonly PnlFill[],
  adjustments: readonly PnlAdjustment[],
  start: number,
  end: number,
): ClosedTrade[] {
  const actions = adjustmentsByPosition(adjustments);
  const out: ClosedTrade[] = [];
  for (const [key, list] of fillsByPosition(fills)) {
    out.push(
      ...tradesOf(
        key,
        replayPosition(list, actions.get(key)).effects,
        (at) => at >= start && at < end,
      ),
    );
  }
  return out.sort((a, b) => a.closedAt - b.closedAt);
}

/** One position's, from its fills as the P&L replays them. */
function tradesOf(
  key: string,
  effects: readonly FillEffect[],
  inWeek: (at: number) => boolean,
): ClosedTrade[] {
  const out: ClosedTrade[] = [];
  let trip: Trip | null = null;
  for (const e of effects) {
    const at = e.fill.filledAt.getTime();
    const left = Math.abs(e.quantityAfter);
    const added = e.fill.quantity - e.closedQty;
    if (trip && e.closedQty > 0 && e.direction) {
      // A fill that goes through zero (the engine allows none) ends the trip.
      const held = e.closedQty + (added > 0 ? 0 : left);
      const entryChargesP: bigint =
        (trip.chargesP * BigInt(e.closedQty)) / BigInt(held);
      trip.chargesP -= entryChargesP;
      if (inWeek(at)) {
        if (!trip.closed) {
          const trade: ClosedTrade = {
            key,
            symbol: e.fill.symbol ?? e.fill.symboltoken,
            tradingsymbol:
              e.fill.tradingsymbol ?? e.fill.symbol ?? e.fill.symboltoken,
            symboltoken: e.fill.symboltoken,
            exchange: e.fill.exchange,
            product: e.fill.product,
            direction: e.direction,
            quantity: 0,
            entryPriceP: 0n,
            exitPriceP: 0n,
            netP: 0n,
            openedAt: trip.openedAt,
            closedAt: at,
            heldMs: 0,
          };
          trip.closed = { trade, entryP: 0n, exitP: 0n };
          out.push(trade);
        }
        const { closed } = trip;
        const { trade } = closed;
        const quantity = BigInt(e.closedQty);
        closed.entryP += e.entryPriceP * quantity;
        closed.exitP += e.fill.fillPriceP * quantity;
        trade.quantity += e.closedQty;
        trade.entryPriceP = closed.entryP / BigInt(trade.quantity);
        trade.exitPriceP = closed.exitP / BigInt(trade.quantity);
        trade.netP += e.grossP - e.chargesP - entryChargesP;
        trade.closedAt = at;
        trade.heldMs +=
          ((at - trip.entryAt - trade.heldMs) * e.closedQty) / trade.quantity;
      }
      if (left === 0 || added > 0) trip = null;
    }
    if (added > 0) {
      trip ??= { openedAt: at, entryAt: at, chargesP: 0n, closed: null };
      trip.entryAt += ((at - trip.entryAt) * added) / left;
      // A fill that also closed something paid its charges there.
      if (e.closedQty === 0) trip.chargesP += e.chargesP;
    }
  }
  return out;
}

// ─── The card ─────────────────────────────────────────────────────────────

/** An order that can stop a loss, whatever became of it. */
export interface StopOrder {
  exchange: string;
  symboltoken: string;
  product: string;
  side: PnlSide;
  createdAt: Date;
}

/** How long a group of trades was held, on average. */
export interface Held {
  trades: number;
  heldMs: number;
}

export interface WeekCard {
  /** Orders filled in the week. */
  orders: number;
  /** The week's P&L, as everywhere in the app (pnl/): realised only. */
  netP: bigint;
  grossP: bigint;
  chargesP: bigint;
  /** Part of grossP. */
  dividendsP: bigint;
  /** Trades closed, and those that made money after their charges. */
  trades: number;
  won: number;
  /** The trade that made the most, and the one that made the least (none
   *  when the week closed just one). */
  best: ClosedTrade | null;
  worst: ClosedTrade | null;
  /** Average holding time: all trades, then those closed on the day they
   *  were opened apart from those held longer. One trade kept for months
   *  would otherwise make a week of quick ones look slow. */
  held: Held | null;
  sameDay: Held | null;
  longer: Held | null;
  /** Trades that had a stop-loss waiting at some time before their exit. */
  withStop: number;
}

export function weekCard(input: {
  fills: readonly PnlFill[];
  adjustments: readonly PnlAdjustment[];
  /** closedTrades() of the same fills and week. */
  trades: readonly ClosedTrade[];
  stops: readonly StopOrder[];
  start: number;
  end: number;
}): WeekCard {
  const { fills, adjustments, trades, start, end } = input;
  const pnl = computePnl({ fills, adjustments, window: { start, end } });
  const ranked = [...trades].sort((a, b) =>
    a.netP === b.netP ? 0 : a.netP > b.netP ? -1 : 1,
  );
  const inOneDay = (t: ClosedTrade) =>
    istDate(t.openedAt) === istDate(t.closedAt);
  return {
    orders: pnl.fills,
    netP: pnl.realizedNetP,
    grossP: pnl.realizedGrossP,
    chargesP: pnl.chargesP,
    dividendsP: pnl.dividendsP,
    trades: trades.length,
    won: trades.filter((t) => t.netP > 0n).length,
    best: ranked[0] ?? null,
    worst: ranked.length > 1 ? ranked[ranked.length - 1] : null,
    held: heldOf(trades),
    sameDay: heldOf(trades.filter(inOneDay)),
    longer: heldOf(trades.filter((t) => !inOneDay(t))),
    withStop: withStop(trades, input.stops),
  };
}

function heldOf(trades: readonly ClosedTrade[]): Held | null {
  if (trades.length === 0) return null;
  return {
    trades: trades.length,
    heldMs: trades.reduce((sum, t) => sum + t.heldMs, 0) / trades.length,
  };
}

/**
 * How many of these trades had a stop: one placed while the trade ran, on the
 * side that closes it. One cancelled later counts too, as selling at the
 * market cancels the stop that was waiting.
 */
function withStop(
  trades: readonly ClosedTrade[],
  stops: readonly StopOrder[],
): number {
  const placed = new Map<string, StopOrder[]>();
  for (const s of stops) {
    const key = positionKey(s);
    const list = placed.get(key);
    if (list) list.push(s);
    else placed.set(key, [s]);
  }
  return trades.filter((t) =>
    placed.get(t.key)?.some((s) => {
      const at = s.createdAt.getTime();
      return (
        s.side === (t.direction === 'long' ? 'SELL' : 'BUY') &&
        at >= t.openedAt &&
        at <= t.closedAt
      );
    }),
  ).length;
}

/** Won trades in a hundred, whole; null in a week that closed none. */
export function winRate(card: Pick<WeekCard, 'trades' | 'won'>): number | null {
  return card.trades === 0 ? null : Math.round((card.won / card.trades) * 100);
}
