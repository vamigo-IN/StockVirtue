import { dateOnly } from '@/news/format';
import type { ValidCertificate } from './types';

/** "1st", "2nd", "3rd", "11th", "22nd", "1,240th". */
export function ordinal(n: number): string {
  const tens = n % 100;
  const teen = tens >= 11 && tens <= 13;
  const ending = teen ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] ?? 'th');
  return `${n.toLocaleString('en-IN')}${ending}`;
}

/** "3 Dec 2026 to 12 Dec 2026", or the one day, in India time. */
export function dayRange(from: string, to: string): string {
  const [a, b] = [dateOnly(from), dateOnly(to)];
  return a === b ? a : `${a} to ${b}`;
}

/** ₹10,00,000 */
export function rupees(n: number): string {
  return `₹${n.toLocaleString('en-IN', { maximumFractionDigits: 0 })}`;
}

/** +12.50% / −3.10% / 0.00% */
export function signedPct(n: number): string {
  const sign = n > 0 ? '+' : n < 0 ? '−' : '';
  return `${sign}${Math.abs(n).toFixed(2)}%`;
}

export function people(n: number): string {
  return `${n.toLocaleString('en-IN')} ${n === 1 ? 'participant' : 'participants'}`;
}

export const PHASE_LABEL = {
  live: 'Live',
  upcoming: 'Coming up',
  ended: 'Ended',
  cancelled: 'Cancelled',
} as const;

/** What the holder did: "finishing 1st of 120" / "taking part". */
export function achievement(c: ValidCertificate): string {
  return c.award !== 'participant' && c.rank
    ? `finishing ${ordinal(c.rank)} of ${c.ranked.toLocaleString('en-IN')}`
    : 'taking part';
}
