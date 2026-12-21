import type { CorporateActionKindName } from './corporate-actions.parse';
import { describeAction, rupees } from './corporate-actions.parse';

/** An action's terms, as the messages need them. */
export interface ActionTerms {
  symbol: string;
  kind: CorporateActionKindName;
  amountP: bigint | null;
  ratioNum: number | null;
  ratioDen: number | null;
}

/** What it did to one holding (CorporateActionEntry). */
export interface EntryFigures {
  qtyBefore: number;
  qtyAfter: number;
  avgAfterP: bigint;
  cashP: bigint;
  ordersChanged: number;
  ordersCancelled: number;
}

const count = (n: number, one: string, many = `${one}s`) =>
  `${n.toLocaleString('en-IN')} ${n === 1 ? one : many}`;

/**
 * "BOSCHLTD split: 1 share is now 5", "GAIL virtual dividend: ₹500.00", …
 * What a holder got always says "virtual": a push on a lock screen reading
 * "GAIL dividend: ₹500.00" could pass for a real payment from a broker.
 */
export function actionTitle(a: ActionTerms, e?: EntryFigures): string {
  if (a.kind === 'DIVIDEND') {
    return e
      ? `${a.symbol} virtual dividend: ${rupees(e.cashP)}`
      : `${a.symbol}: ${describeAction(a)}`;
  }
  const num = a.ratioNum ?? 1;
  const den = a.ratioDen ?? 1;
  if (a.kind === 'BONUS') return `${a.symbol} bonus ${num - den}:${den}`;
  const from = den === 1 ? '1 share is' : `${den} shares are`;
  return num > den
    ? `${a.symbol} split: ${from} now ${num}`
    : `${a.symbol} consolidation: ${from} now ${num}`;
}

/** The inbox message for one holding (or only pending orders on it). */
export function actionNotice(
  a: ActionTerms,
  e: EntryFigures,
): { title: string; body: string } {
  const title = actionTitle(a, e);
  if (a.kind === 'DIVIDEND') {
    return {
      title,
      body: `${rupees(a.amountP ?? 0n)} a share on your ${count(e.qtyBefore, 'share')}. It’s in your virtual wallet and counts as profit. A share’s price often falls by about its dividend on this day.`,
    };
  }
  const parts: string[] = [];
  const avg = `at an average of ${rupees(e.avgAfterP)}`;
  if (e.qtyBefore > 0) {
    const fresh = e.qtyAfter - e.qtyBefore;
    parts.push(
      a.kind === 'BONUS' && fresh > 0
        ? `You got ${count(fresh, 'free share')}: you now hold ${count(e.qtyAfter, 'share')}, ${avg}.`
        : `Your ${count(e.qtyBefore, 'share')} ${e.qtyBefore === 1 ? 'is' : 'are'} now ${count(e.qtyAfter, 'share')}, ${avg}.`,
    );
    if (e.cashP > 0n) {
      parts.push(
        `${rupees(e.cashP)} for the part of a share left over is in your virtual wallet.`,
      );
    }
    parts.push(
      'The price changes to match, so what you hold is worth the same.',
    );
  }
  if (e.ordersChanged > 0) {
    parts.push(
      `Your ${count(e.ordersChanged, 'pending order')} on it ${e.ordersChanged === 1 ? 'was' : 'were'} changed to match the new price.`,
    );
  }
  if (e.ordersCancelled > 0) {
    parts.push(
      `${count(e.ordersCancelled, 'pending order')} had no whole share left and ${e.ordersCancelled === 1 ? 'was' : 'were'} cancelled.`,
    );
  }
  return { title, body: parts.join(' ') };
}

/** What a person placing an order on a stock held for a split is told. */
export function holdMessage(a: ActionTerms, openAt: string): string {
  return `${actionTitle(a)} today. Orders on ${a.symbol} open at ${openAt}, when it starts trading at the new price.`;
}
