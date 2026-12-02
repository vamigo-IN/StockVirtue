import type { CreateNotificationInput } from '../notifications/notifications.service';
import { PnlReport } from '../pnl/pnl.math';
import { realizedPnlJson } from '../pnl/pnl.serializer';
import { dayLabel } from './trade-summary.email';
import { SummaryWindow } from './trade-summary.math';

/** The inbox notification's kind; the app opens its Daily summary screen. */
export const TRADE_SUMMARY_KIND = 'trade-summary';

/**
 * What the in-app channel needs from NotificationsService: an inbox item
 * (with its realtime message and push) at most once per key; null when the
 * key was taken already.
 */
export interface SummaryNotifier {
  createOnce(
    userId: string,
    key: string,
    input: CreateNotificationInput,
  ): Promise<unknown>;
}

/**
 * The DI token the worker binds to NotificationsService (useExisting). A
 * token, not the class, so this module never loads Firebase Admin: anything
 * that imports the summary (its specs too) stays light.
 */
export const SUMMARY_NOTIFIER = 'TRADE_SUMMARY_NOTIFIER';

/**
 * What the in-app summary carries (the notification's `data`), every number
 * from the central P&L (PnlService.window) in the same names and rupees as
 * `GET /portfolio/pnl?start=…&end=…` for the same window. Flat, so the push
 * carries it too (FCM data values are strings). No unrealised P&L: the
 * worker has no prices at the cut-off.
 */
export interface TradeSummaryData {
  /** The summary's IST date, "2026-12-01". */
  date: string;
  /** The trades it covers: filled in [start, end), ISO instants. */
  start: string;
  end: string;
  /** Realised P&L before charges, the charges, and realised net. */
  realizedGross: number;
  charges: number;
  realizedNet: number;
  /** Fills in the window. */
  fills: number;
  /** Positions traded in it; of them, ones that closed (part of) a
   *  position, and of those, ones net positive after their charges. */
  positions: number;
  realizedPositions: number;
  winningPositions: number;
}

export interface InAppSummary {
  title: string;
  body: string;
  data: TradeSummaryData;
}

const WHOLE = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 });
const PAISE = new Intl.NumberFormat('en-IN', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
const COUNT = new Intl.NumberFormat('en-IN');
const MINUS = '−';

/** "₹1,240", "₹40.25": whole rupees from ₹100, with paise below. No sign. */
export function shortInr(paise: bigint): string {
  const abs = paise < 0n ? -paise : paise;
  const rupees = Number(abs) / 100;
  return `₹${abs >= 10_000n ? WHOLE.format(Math.round(rupees)) : PAISE.format(rupees)}`;
}

/** "+₹870", "−₹12.40", "₹0.00". */
export function signedShortInr(paise: bigint): string {
  if (paise === 0n) return shortInr(0n);
  return `${paise > 0n ? '+' : MINUS}${shortInr(paise)}`;
}

const plural = (n: number, one: string, many = `${one}s`) =>
  `${COUNT.format(n)} ${n === 1 ? one : many}`;

/**
 * The notification: "Your trades on Tue 1 Dec" and, when something closed,
 * "+₹870 net · 5 trades · ₹40.25 charges" (net = realised net, after
 * charges); with nothing closed, "3 trades · ₹12.40 charges · no position
 * closed".
 */
export function inAppSummary(
  window: SummaryWindow,
  report: PnlReport,
): InAppSummary {
  const trades = plural(report.fills, 'trade');
  const charges = `${shortInr(report.chargesP)} charges`;
  const body =
    report.realizedPositions > 0
      ? `${signedShortInr(report.realizedNetP)} net · ${trades} · ${charges}`
      : `${trades} · ${charges} · no position closed`;
  return {
    title: `Your trades on ${dayLabel(window.date)}`,
    body,
    data: {
      date: window.date,
      start: new Date(window.start).toISOString(),
      end: new Date(window.end).toISOString(),
      ...realizedPnlJson(report),
      fills: report.fills,
      positions: report.positions.length,
      realizedPositions: report.realizedPositions,
      winningPositions: report.winningPositions,
    },
  };
}
