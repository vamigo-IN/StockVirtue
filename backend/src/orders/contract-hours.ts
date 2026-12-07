import { isIndexUnderlying } from '../common/margin';
import { hhmm, istDate, istMinutes } from '../common/market-calendar';
import { expiryDate } from '../market/option-chain-near';

/**
 * From 7 Dec 2026 NSE and BSE stop an expiring index future or option at
 * 15:30 on its expiry day, while the rest of F&O trades to 15:45 (SEBI's
 * circular of 15 Oct 2026 on market timings). Such a contract has no later
 * session: it is settled after the close (expiry-settlement.service.ts), so
 * an order for it after 15:30 can't be queued for the next open either.
 */
export const EXPIRING_INDEX_CLOSE_MIN = 15 * 60 + 30;
export const EXPIRING_INDEX_STOP_FROM = '2026-12-07';

/** What the rule needs to know about a contract. */
export interface ContractFacts {
  exchange: string;
  instrumentType: string;
  /** The underlying, e.g. NIFTY. */
  name: string;
  /** The scrip master's form, e.g. "08DEC2026"; null for cash. */
  expiry: string | null;
}

/** An NSE or BSE index future or option. */
export function isIndexDerivative(c: ContractFacts): boolean {
  if (c.exchange !== 'NFO' && c.exchange !== 'BFO') return false;
  const type = c.instrumentType.toUpperCase();
  if (type === 'FUTIDX' || type === 'OPTIDX') return true;
  return (
    (type.startsWith('FUT') || type.startsWith('OPT')) &&
    isIndexUnderlying(c.name)
  );
}

/**
 * When the contract has stopped trading for good today, the time it stopped
 * ("15:30"): an expiring index contract past 15:30 on its expiry day.
 * Otherwise null, and the segment's own hours decide.
 */
export function stoppedForExpiry(c: ContractFacts, at: number): string | null {
  const today = istDate(at);
  if (today < EXPIRING_INDEX_STOP_FROM) return null;
  if (!c.expiry || expiryDate(c.expiry) !== today) return null;
  if (!isIndexDerivative(c)) return null;
  return istMinutes(at) >= EXPIRING_INDEX_CLOSE_MIN
    ? hhmm(EXPIRING_INDEX_CLOSE_MIN)
    : null;
}
