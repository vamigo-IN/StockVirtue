import type { Phase } from './types';

/** ₹12,34,567 (whole rupees) or ₹12,34,567.89. */
export function rupees(n: number, decimals = false): string {
  return `₹${n.toLocaleString('en-IN', {
    minimumFractionDigits: decimals ? 2 : 0,
    maximumFractionDigits: decimals ? 2 : 0,
  })}`;
}

/** +3.25% / −1.10% / 0.00%. */
export function signedPct(n: number): string {
  const sign = n > 0 ? '+' : n < 0 ? '−' : '';
  return `${sign}${Math.abs(n).toFixed(2)}%`;
}

/** "9 Dec 2026, 9:15 am" in India time. */
export function istDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleString('en-IN', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'Asia/Kolkata',
  });
}

const IST_OFFSET_MS = (5 * 60 + 30) * 60_000;

/** An instant → the value of a datetime-local input, in India time. */
export function toIstInput(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(new Date(iso).getTime() + IST_OFFSET_MS);
  return d.toISOString().slice(0, 16);
}

/** A datetime-local value (India time) → ISO with its +05:30 offset. */
export function fromIstInput(value: string): string {
  return value ? `${value.length === 16 ? `${value}:00` : value}+05:30` : '';
}

export const PHASE_LABELS: Record<Phase, string> = {
  upcoming: 'Upcoming',
  live: 'Live',
  ended: 'Ended',
  cancelled: 'Cancelled',
};
