/**
 * What a corporate action does to one holding and its pending orders (owner,
 * 18 Dec 2026). Pure, money in BigInt paise, so it can be tested alone.
 *
 * A split or bonus multiplies the shares by num / den (a 1:5 split is 5/1,
 * a 1:1 bonus 2/1, a 1:2 bonus 3/2, a consolidation of 10 into 1 is 1/10):
 *   - shares after = floor(shares × num / den); a fraction of a share left
 *     over is paid in cash at the last price before the action, as a
 *     company's trustee sells fractional entitlements and pays them out;
 *   - the average price becomes average × den / num, so what was paid for
 *     the shares stays the same;
 *   - a pending order's quantity is multiplied and its prices divided the
 *     same way (to NSE's tick at the new price), so a stop-loss keeps protecting
 *     the same holding; an order left with no whole share is cancelled.
 * A dividend pays amount × shares into the wallet and books it as realised
 * profit on the holding (the owner's choice: it counts as return, as in real
 * "total return", since the share price falls by about as much that day).
 */

export interface Ratio {
  num: number;
  den: number;
}

/** floor(qty × num / den), and what is left over in units of 1/den share. */
export function sharesAfter(
  qty: number,
  r: Ratio,
): { qty: number; remainder: bigint } {
  const scaled = BigInt(qty) * BigInt(r.num);
  const den = BigInt(r.den);
  return { qty: Number(scaled / den), remainder: scaled % den };
}

/** a × b / c rounded half up (all non-negative). */
function mulDivRound(a: bigint, b: bigint, c: bigint): bigint {
  return (a * b * 2n + c) / (c * 2n);
}

/** Which way a price is rounded. */
export type Rounding = 'nearest' | 'down' | 'up';

/** A price after the action: price × den / num, in whole paise. */
export function priceAfterP(
  priceP: bigint,
  r: Ratio,
  rounding: Rounding = 'nearest',
): bigint {
  const num = BigInt(r.num);
  const scaled = priceP * BigInt(r.den);
  if (rounding === 'down') return scaled / num;
  if (rounding === 'up') return (scaled + num - 1n) / num;
  return mulDivRound(priceP, BigInt(r.den), num);
}

/**
 * NSE's tick for a share at this price (its price bands since April 2025):
 * ₹0.01 below ₹250, ₹0.05 to ₹1,000, ₹0.10 to ₹5,000, ₹0.50 to ₹10,000,
 * ₹1 to ₹20,000, ₹5 above. In paise.
 */
export function tickForP(priceP: bigint): bigint {
  if (priceP < 25_000n) return 1n;
  if (priceP <= 100_000n) return 5n;
  if (priceP <= 500_000n) return 10n;
  if (priceP <= 1_000_000n) return 50n;
  if (priceP <= 2_000_000n) return 100n;
  return 500n;
}

/** A price on its tick (tickForP), never below one tick. */
export function onTickP(
  priceP: bigint,
  rounding: Rounding = 'nearest',
): bigint {
  const tickP = tickForP(priceP);
  const ticks =
    rounding === 'down'
      ? priceP / tickP
      : rounding === 'up'
        ? (priceP + tickP - 1n) / tickP
        : (priceP * 2n + tickP) / (tickP * 2n);
  return ticks < 1n ? tickP : ticks * tickP;
}

export interface HoldingChange {
  qtyBefore: number;
  qtyAfter: number;
  avgBeforeP: bigint;
  avgAfterP: bigint;
  /** Cash for the fraction of a share left over (0 when none). */
  cashP: bigint;
  /** Realised P&L of that fraction: its cash less its cost. */
  bookedP: bigint;
}

/**
 * A long holding after a split or bonus. `lastPriceP` is the share's last
 * price before the action (the previous close, in the old shares); without
 * one, the fraction is paid at its cost, so it books nothing.
 */
export function splitHolding(
  qty: number,
  avgP: bigint,
  r: Ratio,
  lastPriceP: bigint | null,
): HoldingChange {
  const after = sharesAfter(qty, r);
  const avgAfterP = priceAfterP(avgP, r);
  // The fraction is remainder / den new shares; one new share is worth
  // price × den / num, so the fraction is worth remainder × price / num.
  const num = BigInt(r.num);
  const costP =
    after.remainder === 0n ? 0n : mulDivRound(after.remainder, avgP, num);
  const cashP =
    after.remainder === 0n
      ? 0n
      : lastPriceP !== null && lastPriceP > 0n
        ? mulDivRound(after.remainder, lastPriceP, num)
        : costP;
  return {
    qtyBefore: qty,
    qtyAfter: after.qty,
    avgBeforeP: avgP,
    avgAfterP,
    cashP,
    bookedP: cashP - costP,
  };
}

/** A dividend on `qty` shares at `amountP` a share. */
export function dividendHolding(
  qty: number,
  avgP: bigint,
  amountP: bigint,
): HoldingChange {
  const cashP = qty > 0 ? amountP * BigInt(qty) : 0n;
  return {
    qtyBefore: qty,
    qtyAfter: qty,
    avgBeforeP: avgP,
    avgAfterP: avgP,
    cashP,
    bookedP: cashP,
  };
}

/** The parts of a pending order a split or bonus changes. */
export interface OrderTerms {
  side: 'BUY' | 'SELL';
  type:
    | 'MARKET'
    | 'LIMIT'
    | 'STOP_LOSS'
    | 'STOP_LOSS_LIMIT'
    | 'TRAILING_STOP'
    | 'OCO';
  quantity: number;
  limitPriceP: bigint | null;
  triggerPriceP: bigint | null;
  trailAmountP: bigint | null;
}

/**
 * A pending order after a split or bonus, or null when no whole share of it
 * is left (it is cancelled). Prices go to the tick: a plain buy limit down
 * and a sell limit or target up, so the order never asks for a worse price
 * than before; triggers, trails and stop-limit prices to the nearest tick.
 */
export function splitOrder(
  o: OrderTerms,
  r: Ratio,
): Pick<
  OrderTerms,
  'quantity' | 'limitPriceP' | 'triggerPriceP' | 'trailAmountP'
> | null {
  const quantity = sharesAfter(o.quantity, r).qty;
  if (quantity < 1) return null;
  const at = (p: bigint | null, rounding: Rounding) =>
    p === null ? null : onTickP(priceAfterP(p, r, rounding), rounding);
  const limitRounding: Rounding =
    o.type === 'STOP_LOSS_LIMIT' ? 'nearest' : o.side === 'BUY' ? 'down' : 'up';
  return {
    quantity,
    limitPriceP: at(o.limitPriceP, limitRounding),
    triggerPriceP: at(o.triggerPriceP, 'nearest'),
    trailAmountP: at(o.trailAmountP, 'nearest'),
  };
}
