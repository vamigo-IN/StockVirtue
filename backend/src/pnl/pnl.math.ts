/**
 * The one P&L calculation (broker style), pure so every caller gets the same
 * numbers and it can be tested without a database. Money in BigInt paise.
 *
 *   realised (gross)  P&L of what was closed, before charges, by the order
 *                     engine's own position-cost method (weighted average)
 *   charges           brokerage, STT/CTT, exchange + SEBI fees, stamp duty
 *                     and GST: each fill's `feesP`, counted once, in the
 *                     scope that holds that fill
 *   realised (net)    realised gross − charges, same scope
 *   unrealised        (last price − average) × open quantity, signed by side;
 *                     gross: exit charges haven't happened
 *   net (incl. open)  realised net + unrealised
 *
 * For all time, net incl. open = equity − starting balance − bonus credits
 * (what the leaderboard ranks on): every charge left the wallet exactly once.
 *
 * Why from fills: the engine books `Position.realizedPnLP` as
 * `(exit − average) × qty − charges of the CLOSING fill` (orders.service.ts);
 * the opening fill's charges never reach it. That stored figure is neither
 * gross nor net, so nothing here adds or subtracts charges to or from it,
 * except to rebuild a position whose fills are missing (see `computePnl`).
 */

export type PnlSide = 'BUY' | 'SELL';

/** A filled order, as P&L reads it. */
export interface PnlFill {
  id: string;
  side: PnlSide;
  quantity: number;
  fillPriceP: bigint;
  /** Every charge taken on this fill (Order.feesP). */
  feesP: bigint;
  filledAt: Date;
  exchange: string;
  symboltoken: string;
  product: string;
  symbol?: string;
  tradingsymbol?: string;
}

/**
 * A corporate action on a holding (corporate-actions/): a split or bonus
 * that changed its quantity and average, or a dividend it was paid. Not a
 * trade, so it carries no charges; what it booked counts as realised P&L.
 */
export interface PnlAdjustment {
  /** When it took effect: the start of the ex-date (IST). */
  at: Date;
  kind: 'DIVIDEND' | 'SPLIT' | 'BONUS';
  exchange: string;
  symboltoken: string;
  product: string;
  symbol?: string;
  tradingsymbol?: string;
  /** Shares after = shares before × ratioNum / ratioDen (1 / 1: a dividend). */
  ratioNum: number;
  ratioDen: number;
  /** What it did to the holding the engine keeps. */
  qtyBefore: number;
  qtyAfter: number;
  avgAfterP: bigint;
  /** Realised P&L it booked: the dividend, or a fraction of a share paid. */
  bookedP: bigint;
}

/** One position as the engine keys it (per user): exchange, token, product. */
export function positionKey(f: {
  exchange: string;
  symboltoken: string;
  product: string;
}): string {
  return `${f.exchange}|${f.symboltoken}|${f.product}`;
}

/** Key of a price map: the feed's `exchange:token`. */
export function priceKey(p: { exchange: string; symboltoken: string }): string {
  return `${p.exchange}:${p.symboltoken}`;
}

/**
 * Unrealised P&L of an open position: (last price − average) × quantity,
 * quantity signed (negative = short), so a short gains when the price falls.
 * Margined futures longs are the same formula (only their margin is blocked).
 * No price → 0 (the position is marked at cost, as the portfolio does).
 */
export function unrealizedPnlP(
  quantity: number,
  avgPriceP: bigint,
  ltpP: bigint | null | undefined,
): bigint {
  if (ltpP === null || ltpP === undefined || quantity === 0) return 0n;
  return (ltpP - avgPriceP) * BigInt(quantity);
}

/** What one fill did to its position. */
export interface FillEffect {
  fill: PnlFill;
  /** Quantity this fill closed; 0 for a fill that only opened or added. */
  closedQty: number;
  /** Side of the position it closed (null when it closed nothing). */
  direction: 'long' | 'short' | null;
  /** The position's average price when it closed (0 when nothing closed). */
  entryPriceP: bigint;
  /** Realised P&L of the close, before charges (0 for an opening fill). */
  grossP: bigint;
  /** This fill's charges. */
  chargesP: bigint;
  /** The position after the fill. */
  quantityAfter: number;
  avgPriceAfterP: bigint;
}

export interface PositionState {
  quantity: number;
  avgPriceP: bigint;
}

/** What one corporate action did to its position in a replay. */
export interface AdjustmentEffect {
  adjustment: PnlAdjustment;
  /** Realised P&L it booked. */
  grossP: bigint;
  quantityAfter: number;
  avgPriceAfterP: bigint;
}

/**
 * Replays ONE position's fills, oldest first, with the order engine's rules
 * (orders.service.ts): a buy into a long (or from flat) moves the average to
 * the quantity-weighted price, in whole paise rounded down; a sell out of a
 * long closes at that average; a sell from flat or a short opens or adds to
 * a short (legacy shorts); a buy into a short covers it. The average stays
 * when a position goes flat and a reopening fill starts a fresh one. The
 * engine never lets a fill cross zero; if one did, the rest opens at its
 * price.
 *
 * `adjustments` are the position's corporate actions, oldest first, each
 * applied before the fills from its time on: a split or bonus sets the
 * quantity and average it recorded (or, when the fills before it don't
 * reproduce the quantity it started from, scales what they give), and a
 * dividend books its cash.
 */
export function replayPosition(
  fills: readonly PnlFill[],
  adjustments: readonly PnlAdjustment[] = [],
): {
  effects: FillEffect[];
  adjustments: AdjustmentEffect[];
  state: PositionState;
} {
  const adjusted: AdjustmentEffect[] = [];
  let upcoming = 0;
  const effects: FillEffect[] = [];
  let qty = 0;
  let avg = 0n;
  const adjustUntil = (before: number) => {
    while (
      upcoming < adjustments.length &&
      adjustments[upcoming].at.getTime() <= before
    ) {
      const a = adjustments[upcoming++];
      // An entry that changed no shares (only pending orders) has nothing to
      // replay.
      if (a.ratioNum !== a.ratioDen && a.qtyBefore !== 0 && qty !== 0) {
        if (qty === a.qtyBefore) {
          qty = a.qtyAfter;
          avg = a.avgAfterP;
        } else {
          const num = BigInt(a.ratioNum);
          const den = BigInt(a.ratioDen);
          const scaled = (BigInt(Math.abs(qty)) * num) / den;
          qty = qty < 0 ? -Number(scaled) : Number(scaled);
          avg = (avg * den * 2n + num) / (num * 2n);
        }
      }
      adjusted.push({
        adjustment: a,
        grossP: a.bookedP,
        quantityAfter: qty,
        avgPriceAfterP: avg,
      });
    }
  };
  for (const f of fills) {
    adjustUntil(f.filledAt.getTime());
    const q = f.quantity;
    const price = f.fillPriceP;
    let closedQty = 0;
    let direction: FillEffect['direction'] = null;
    let entryPriceP = 0n;
    let grossP = 0n;
    if (q > 0) {
      if (f.side === 'BUY') {
        if (qty < 0) {
          closedQty = Math.min(q, -qty);
          direction = 'short';
          entryPriceP = avg;
          grossP = (avg - price) * BigInt(closedQty);
          qty += q;
          if (qty > 0) avg = price;
        } else {
          const next = qty + q;
          avg = (avg * BigInt(qty) + price * BigInt(q)) / BigInt(next);
          qty = next;
        }
      } else if (qty > 0) {
        closedQty = Math.min(q, qty);
        direction = 'long';
        entryPriceP = avg;
        grossP = (price - avg) * BigInt(closedQty);
        qty -= q;
        if (qty < 0) avg = price;
      } else {
        const held = -qty;
        avg =
          held === 0
            ? price
            : (avg * BigInt(held) + price * BigInt(q)) / BigInt(held + q);
        qty -= q;
      }
    }
    effects.push({
      fill: f,
      closedQty,
      direction,
      entryPriceP,
      grossP,
      chargesP: f.feesP,
      quantityAfter: qty,
      avgPriceAfterP: avg,
    });
  }
  adjustUntil(Number.POSITIVE_INFINITY);
  return {
    effects,
    adjustments: adjusted,
    state: { quantity: qty, avgPriceP: avg },
  };
}

/** Corporate actions by position key, each group oldest first. */
export function adjustmentsByPosition(
  adjustments: readonly PnlAdjustment[],
): Map<string, PnlAdjustment[]> {
  const out = new Map<string, PnlAdjustment[]>();
  const sorted = [...adjustments].sort(
    (a, b) => a.at.getTime() - b.at.getTime(),
  );
  for (const a of sorted) {
    const key = positionKey(a);
    const list = out.get(key);
    if (list) list.push(a);
    else out.set(key, [a]);
  }
  return out;
}

/** Fills in the order the engine applied them: by fill time, ties as given. */
export function sortFills<T extends { filledAt: Date }>(
  fills: readonly T[],
): T[] {
  // Array.prototype.sort is stable, so equal times keep the caller's order
  // (the database's createdAt order).
  return [...fills].sort((a, b) => a.filledAt.getTime() - b.filledAt.getTime());
}

/** Groups fills by position key, each group oldest first. */
export function fillsByPosition<T extends PnlFill>(
  fills: readonly T[],
): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const f of sortFills(fills)) {
    const key = positionKey(f);
    const list = out.get(key);
    if (list) list.push(f);
    else out.set(key, [f]);
  }
  return out;
}

// ─── Totals ───────────────────────────────────────────────────────────────

export interface PnlTotals {
  /** Realised P&L before charges. */
  realizedGrossP: bigint;
  /** Charges and taxes on the scope's fills, each fill once. */
  chargesP: bigint;
  /** realizedGrossP − chargesP. */
  realizedNetP: bigint;
  /** Open positions at the given prices (0 when unpriced). */
  unrealizedP: bigint;
  /** realizedNetP + unrealizedP: "net P&L incl. open". */
  netP: bigint;
}

export function totalsOf(
  realizedGrossP: bigint,
  chargesP: bigint,
  unrealizedP: bigint,
): PnlTotals {
  const realizedNetP = realizedGrossP - chargesP;
  return {
    realizedGrossP,
    chargesP,
    realizedNetP,
    unrealizedP,
    netP: realizedNetP + unrealizedP,
  };
}

/** The P&L of one fill on its own: its close (if any) and its charges. */
export interface FillPnl {
  closedQuantity: number;
  /** Average price of what it closed (null when it closed nothing). */
  entryPriceP: bigint | null;
  realizedGrossP: bigint;
  chargesP: bigint;
  /** realizedGrossP − chargesP (an opening fill: −charges). */
  realizedNetP: bigint;
}

export function fillPnlOf(e: FillEffect): FillPnl {
  return {
    closedQuantity: e.closedQty,
    entryPriceP: e.closedQty > 0 ? e.entryPriceP : null,
    realizedGrossP: e.grossP,
    chargesP: e.chargesP,
    realizedNetP: e.grossP - e.chargesP,
  };
}

/** A position row as the engine stores it (the current state). */
export interface StoredPosition {
  exchange: string;
  symboltoken: string;
  product: string;
  symbol: string;
  tradingsymbol: string;
  quantity: number;
  avgPriceP: bigint;
  realizedPnLP: bigint;
}

/** One position's P&L in a scope. */
export interface PositionPnl extends PnlTotals {
  key: string;
  exchange: string;
  symboltoken: string;
  product: string;
  symbol: string;
  tradingsymbol: string;
  /** Open quantity at the end of the scope (signed) and its average. */
  quantity: number;
  avgPriceP: bigint;
  /** The price the open quantity was valued at (null: unpriced). */
  ltpP: bigint | null;
  /** Quantity closed in the scope. */
  closedQuantity: number;
  /** Fills in the scope. */
  fills: number;
  /** Notional of the scope's buy fills (price × quantity). */
  boughtP: bigint;
  /**
   * False when the fills don't reproduce the stored row (legacy data). If
   * even the quantity differs, realised gross is rebuilt from the stored
   * row: its booked P&L plus the charges of its closing-side fills.
   */
  reconciled: boolean;
  /** First fill (ms) in the scope, for ordering; null without fills. */
  firstFillAt: number | null;
}

export interface PnlReport extends PnlTotals {
  /** [start, end) in ms; null bounds = open-ended (all time). */
  window: { start: number | null; end: number | null };
  /** Fills in the scope. */
  fills: number;
  /** Dividends paid in the scope (part of realizedGrossP). */
  dividendsP: bigint;
  positions: PositionPnl[];
  /** Positions that realised something in the scope, and how many of them
   *  finished it net positive (after their charges). */
  realizedPositions: number;
  winningPositions: number;
}

export interface PnlInput {
  /**
   * Fills of the positions in scope: their whole history up to the scope's
   * end (the average at a close depends on every earlier fill).
   */
  fills: readonly PnlFill[];
  /**
   * The corporate actions (splits, bonuses, dividends) on the positions in
   * scope, their whole history up to the scope's end like the fills.
   */
  adjustments?: readonly PnlAdjustment[];
  /** [start, end) in ms. Absent: all time. */
  window?: { start?: number | null; end?: number | null };
  /**
   * The stored positions, for an all-time scope only: their open quantity and
   * average value the unrealised P&L, and they check the replay.
   */
  positions?: readonly StoredPosition[];
  /** Last price in paise by `exchange:token` (see priceKey). */
  prices?: ReadonlyMap<string, bigint>;
}

/**
 * The P&L of a scope: all time, or the window [start, end).
 *
 * Realised gross comes from the closes inside the scope, each at the
 * position's average when it happened (from its full history). Charges are
 * the scope's fills' charges. The open quantity and average are the stored
 * rows' when given (the engine's truth, now), else the replay's at the end of
 * the scope; they are valued at `prices`.
 */
export function computePnl(input: PnlInput): PnlReport {
  const start = input.window?.start ?? null;
  const end = input.window?.end ?? null;
  const inScope = (at: number) =>
    (start === null || at >= start) && (end === null || at < end);
  const allTime = start === null && end === null;

  const history =
    end === null
      ? input.fills
      : input.fills.filter((f) => f.filledAt.getTime() < end);
  const byKey = fillsByPosition(history);
  const actions = adjustmentsByPosition(
    end === null
      ? (input.adjustments ?? [])
      : (input.adjustments ?? []).filter((a) => a.at.getTime() < end),
  );
  const stored = new Map<string, StoredPosition>();
  for (const p of input.positions ?? []) stored.set(positionKey(p), p);
  const keys = new Set<string>([
    ...byKey.keys(),
    ...stored.keys(),
    ...actions.keys(),
  ]);
  let dividendsP = 0n;

  const positions: PositionPnl[] = [];
  for (const key of keys) {
    const fills = byKey.get(key) ?? [];
    const row = stored.get(key);
    const replay = replayPosition(fills, actions.get(key));
    const { effects, state } = replay;
    let realizedGrossP = 0n;
    for (const a of replay.adjustments) {
      if (!inScope(a.adjustment.at.getTime())) continue;
      realizedGrossP += a.grossP;
      if (a.adjustment.kind === 'DIVIDEND') dividendsP += a.grossP;
    }
    let chargesP = 0n;
    let closedQuantity = 0;
    let count = 0;
    let boughtP = 0n;
    let firstFillAt: number | null = null;
    for (const e of effects) {
      const at = e.fill.filledAt.getTime();
      if (!inScope(at)) continue;
      realizedGrossP += e.grossP;
      chargesP += e.chargesP;
      closedQuantity += e.closedQty;
      count++;
      if (e.fill.side === 'BUY') {
        boughtP += e.fill.fillPriceP * BigInt(e.fill.quantity);
      }
      if (firstFillAt === null) firstFillAt = at;
    }

    let quantity = state.quantity;
    let avgPriceP = state.avgPriceP;
    let reconciled = true;
    if (row && allTime) {
      const booked =
        effects.reduce(
          (s, e) => s + e.grossP - (e.closedQty > 0 ? e.chargesP : 0n),
          0n,
        ) + replay.adjustments.reduce((s, a) => s + a.grossP, 0n);
      reconciled =
        state.quantity === row.quantity && booked === row.realizedPnLP;
      if (
        state.quantity !== row.quantity ||
        (fills.length === 0 && row.realizedPnLP !== 0n)
      ) {
        // The fills can't explain the stored row (they're incomplete): take
        // the engine's booked P&L and add back the charges it deducted, the
        // closing-side fills' (SELLs of a long, BUYs of a legacy short).
        const closingSide: PnlSide = row.quantity < 0 ? 'BUY' : 'SELL';
        realizedGrossP =
          row.realizedPnLP +
          fills
            .filter((f) => f.side === closingSide)
            .reduce((s, f) => s + f.feesP, 0n);
      }
      quantity = row.quantity;
      avgPriceP = row.avgPriceP;
    }
    if (count === 0 && quantity === 0 && realizedGrossP === 0n) {
      // Nothing in scope (an untouched flat row, or a window it missed).
      continue;
    }
    const names = namesOf(row, fills, actions.get(key));
    const ltpP =
      quantity === 0 ? null : (input.prices?.get(priceKey(names)) ?? null);
    positions.push({
      key,
      ...names,
      quantity,
      avgPriceP,
      ltpP,
      closedQuantity,
      fills: count,
      boughtP,
      reconciled,
      firstFillAt,
      ...totalsOf(
        realizedGrossP,
        chargesP,
        unrealizedPnlP(quantity, avgPriceP, ltpP),
      ),
    });
  }
  positions.sort(
    (a, b) =>
      (a.firstFillAt ?? Number.MAX_SAFE_INTEGER) -
        (b.firstFillAt ?? Number.MAX_SAFE_INTEGER) ||
      a.key.localeCompare(b.key),
  );

  let realizedGrossP = 0n;
  let chargesP = 0n;
  let unrealizedP = 0n;
  let fills = 0;
  let realizedPositions = 0;
  let winningPositions = 0;
  for (const p of positions) {
    realizedGrossP += p.realizedGrossP;
    chargesP += p.chargesP;
    unrealizedP += p.unrealizedP;
    fills += p.fills;
    if (p.closedQuantity > 0 || p.realizedGrossP !== 0n) {
      realizedPositions++;
      if (p.realizedNetP > 0n) winningPositions++;
    }
  }
  return {
    window: { start, end },
    fills,
    dividendsP,
    positions,
    realizedPositions,
    winningPositions,
    ...totalsOf(realizedGrossP, chargesP, unrealizedP),
  };
}

/** A position's names: the stored row's, else its latest fill's. */
function namesOf(
  row: StoredPosition | undefined,
  fills: readonly PnlFill[],
  adjustments?: readonly PnlAdjustment[],
): Pick<
  PositionPnl,
  'exchange' | 'symboltoken' | 'product' | 'symbol' | 'tradingsymbol'
> {
  if (row) {
    return {
      exchange: row.exchange,
      symboltoken: row.symboltoken,
      product: row.product,
      symbol: row.symbol,
      tradingsymbol: row.tradingsymbol,
    };
  }
  const f = fills[fills.length - 1] ?? adjustments![adjustments!.length - 1];
  return {
    exchange: f.exchange,
    symboltoken: f.symboltoken,
    product: f.product,
    symbol: f.symbol ?? f.symboltoken,
    tradingsymbol: f.tradingsymbol ?? f.symbol ?? f.symboltoken,
  };
}

// ─── History: trading only ────────────────────────────────────────────────

/** Every wallet starts with ₹10,00,000 (WalletService). */
export const STARTING_BALANCE_P = 100_000_000n;

/** One history point, with the money that didn't come from trading set apart. */
export interface TradingPoint {
  /** Bonus credits (referrals, promos) received by the time of the point. */
  creditsP: bigint;
  /**
   * Trading P&L to date: equity − starting balance − credits. This is the
   * central "net P&L incl. open" as of that moment, and what the
   * leaderboard ranks on; a day's P&L is its change from the day before.
   */
  tradingPnlP: bigint;
  /**
   * The equity this point would show had no credit arrived since the first
   * point: equity − (its credits − the first point's credits). A curve,
   * drawdown or return over the series measures trading alone.
   */
  tradingEquityP: bigint;
}

/**
 * A history of equity points (oldest first, `at` = when each was captured)
 * with wallet credits taken out, the way rooms and the leaderboard measure
 * returns: a referral bonus grows the balance but is never P&L.
 */
export function tradingSeries(
  points: readonly { at: Date; equityP: bigint }[],
  credits: readonly { at: Date; amountP: bigint }[],
): TradingPoint[] {
  const sorted = [...credits].sort((a, b) => a.at.getTime() - b.at.getTime());
  const prefix: bigint[] = [0n];
  for (const c of sorted) prefix.push(prefix[prefix.length - 1] + c.amountP);
  /** Credits received at or before `at`. */
  const creditsBy = (at: number) => {
    let lo = 0;
    let hi = sorted.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (sorted[mid].at.getTime() <= at) lo = mid + 1;
      else hi = mid;
    }
    return prefix[lo];
  };
  const firstCreditsP =
    points.length > 0 ? creditsBy(points[0].at.getTime()) : 0n;
  return points.map((p) => {
    const creditsP = creditsBy(p.at.getTime());
    return {
      creditsP,
      tradingPnlP: p.equityP - STARTING_BALANCE_P - creditsP,
      tradingEquityP: p.equityP - (creditsP - firstCreditsP),
    };
  });
}

/**
 * Per-fill P&L for these fill ids, from the full history of their positions
 * (`history` must hold every fill of those positions up to the latest one,
 * and `adjustments` their corporate actions).
 */
export function fillPnls(
  history: readonly PnlFill[],
  ids?: ReadonlySet<string>,
  adjustments: readonly PnlAdjustment[] = [],
): Map<string, FillPnl> {
  const out = new Map<string, FillPnl>();
  const actions = adjustmentsByPosition(adjustments);
  for (const [key, fills] of fillsByPosition(history)) {
    for (const e of replayPosition(fills, actions.get(key)).effects) {
      if (!ids || ids.has(e.fill.id)) out.set(e.fill.id, fillPnlOf(e));
    }
  }
  return out;
}
