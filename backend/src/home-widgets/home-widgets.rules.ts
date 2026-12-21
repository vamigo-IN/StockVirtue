import {
  addDays,
  istDate,
  istInstant,
  MarketCalendar,
  MarketSegment,
} from '../common/market-calendar';

/**
 * While a market is open, a widget looks for new prices this often. The
 * phone looks this often only while its screen is on (every 15 minutes or so
 * while it's off: WidgetRefreshJob.kt), and the prices come from the live
 * feed (WidgetPricesService), so each look costs the broker nothing.
 */
export const LOOK_EVERY_MS = 60_000;
/** The first look after a market opens: its first trades are in by then. */
export const OPENED_MS = 60_000;
/** After a market closes, this long until its closing price has settled. */
export const SETTLE_MS = 3 * 60_000;
/** With no session in sight (the calendar isn't loaded, say). */
const LOOK_LATER_MS = 60 * 60_000;

/**
 * When a phone should look again: every LOOK_EVERY_MS while a market it
 * shows is open, once more just after it closes (for the closing price),
 * then not before the next opening (OPENED_MS after it).
 */
export function nextLook(
  cal: MarketCalendar,
  segments: Iterable<MarketSegment>,
  now: number,
): number {
  const times: number[] = [];
  for (const segment of segments) {
    const open = cal.currentWindow(now, segment);
    if (open) {
      times.push(Math.min(now + LOOK_EVERY_MS, open.end + SETTLE_MS));
      continue;
    }
    const closed = cal.lastClose(now, segment);
    if (closed < now && closed + SETTLE_MS > now) {
      times.push(closed + SETTLE_MS);
    }
    const next = cal.nextWindow(now, segment);
    if (next) times.push(next.start + OPENED_MS);
  }
  return times.length > 0 ? Math.min(...times) : now + LOOK_LATER_MS;
}

/**
 * The trading day a "day's profit" is about: today once the stock market has
 * opened, else the last day it did, like the change beside a share price.
 */
export function tradingDay(cal: MarketCalendar, now: number): string {
  const today = istDate(now);
  for (let back = 0; back <= 15; back++) {
    const day = addDays(today, -back);
    const [first] = cal.plan(day, 'EQ').windows;
    if (first && istInstant(day, first.open) <= now) return day;
  }
  return today;
}

/** An instrument a widget shows. */
export interface Asked {
  exchange: string;
  token: string;
  /** Finds it again when the exchange gave it a new token. */
  name: string;
}

/** At most this many instruments in one answer. */
export const ASKED_MAX = 60;

/** "NSE:2885:RELIANCE,NSE:99926000:NIFTY", without repeats. */
export function parseAsked(raw: string): Asked[] {
  const out = new Map<string, Asked>();
  for (const part of raw.split(',')) {
    const [exchange, token, ...name] = part.trim().split(':');
    if (!/^[A-Z]{3}$/.test(exchange) || !/^\w{1,20}$/.test(token ?? '')) {
      continue;
    }
    out.set(`${exchange}:${token}`, {
      exchange,
      token,
      name: name.join(':').slice(0, 60),
    });
    if (out.size === ASKED_MAX) break;
  }
  return [...out.values()];
}
