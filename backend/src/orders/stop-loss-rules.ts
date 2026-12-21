import { OrderProduct, OrderSide, OrderType } from '@prisma/client';

/**
 * Stop-loss rules every exchange enforces, so a stop does what its owner
 * meant (a Play Store review of 8 Dec 2026 asked for stop-losses that can
 * be set as intended):
 * - a sell stop sits below the price now, a buy stop above it. One on the
 *   near side triggers at once: a market order nobody meant to place;
 * - a stop-loss limit's limit is no better than its trigger (a sell's at or
 *   below it, a buy's at or above it), or the order it turns into waits for
 *   the price to come back instead of getting out;
 * - a stop-loss + target order has its stop-loss below the price now and its
 *   target above it, or one of the two would sell at once.
 * Each returns what's wrong, in words for the person, or null.
 */

const rupees = (v: number) =>
  `₹${v.toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;

/** The trigger against the price now (null: no current price to judge by). */
export function stopSideProblem(
  side: OrderSide,
  trigger: number,
  ltp: number | null | undefined,
): string | null {
  if (!ltp || !(ltp > 0)) return null;
  if (side === OrderSide.SELL && trigger >= ltp) {
    return `A sell stop-loss triggers when the price falls to it, so it must be below the price now (${rupees(ltp)}). To sell when the price rises, place a Limit order.`;
  }
  if (side === OrderSide.BUY && trigger <= ltp) {
    return `A buy stop-loss triggers when the price rises to it, so it must be above the price now (${rupees(ltp)}). To buy when the price falls, place a Limit order.`;
  }
  return null;
}

/** A stop-loss limit's limit price against its trigger. */
export function stopLimitProblem(
  side: OrderSide,
  trigger: number,
  limit: number,
): string | null {
  if (side === OrderSide.SELL && limit > trigger) {
    return `For a sell stop-loss limit, the limit price must be at or below the trigger (${rupees(trigger)}).`;
  }
  if (side === OrderSide.BUY && limit < trigger) {
    return `For a buy stop-loss limit, the limit price must be at or above the trigger (${rupees(trigger)}).`;
  }
  return null;
}

/**
 * A stop-loss + target order's two prices (it only ever sells), against each
 * other and against the price now (null: no current price to judge by).
 */
export function stopTargetProblem(
  stop: number,
  target: number,
  ltp: number | null | undefined,
): string | null {
  if (stop >= target) {
    return `The stop-loss (${rupees(stop)}) must be below the target (${rupees(target)}).`;
  }
  if (!ltp || !(ltp > 0)) return null;
  if (stop >= ltp) {
    return `The stop-loss sells when the price falls to it, so it must be below the price now (${rupees(ltp)}).`;
  }
  if (target <= ltp) {
    return `The target sells when the price rises to it, so it must be above the price now (${rupees(ltp)}).`;
  }
  return null;
}

/**
 * Which side of a filled stop-loss + target order sold, or null for any
 * other order. Its fill price says it: the two sides never overlap.
 */
export function sideHit(order: {
  type: OrderType;
  fillPriceP: bigint | null;
  limitPriceP: bigint | null;
}): 'target' | 'stop-loss' | null {
  if (
    order.type !== OrderType.OCO ||
    order.fillPriceP === null ||
    order.limitPriceP === null
  ) {
    return null;
  }
  return order.fillPriceP >= order.limitPriceP ? 'target' : 'stop-loss';
}

/** A product as the app names it: shares and contracts differ. */
export function productLabel(product: OrderProduct, equity: boolean): string {
  if (product === OrderProduct.INTRADAY) return 'Intraday (MIS)';
  return equity ? 'Delivery (CNC)' : 'Carry forward (NRML)';
}

/**
 * A sell names one product, and each product is its own holding. When the
 * person holds the instrument only under the other one, say so: otherwise
 * the sell is refused as a short sale, which reads as "you can't sell".
 * [heldUnder] lists the products holding a long position in it.
 */
export function wrongProductProblem(
  requested: OrderProduct,
  heldUnder: readonly OrderProduct[],
  name: string,
  equity: boolean,
): string | null {
  if (heldUnder.length === 0 || heldUnder.includes(requested)) return null;
  const held = productLabel(heldUnder[0], equity);
  return `You hold ${name} under ${held}, not ${productLabel(requested, equity)}. Choose ${held} to sell it.`;
}
