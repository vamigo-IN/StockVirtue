/// Backend mirror of the mobile `core/market_hours.dart` helper, now a thin
/// layer over the market calendar (common/market-calendar.ts), which knows
/// every segment's regular hours, the exchanges' holidays per segment and
/// special sessions such as Muhurat trading.
///
/// The order-placement path uses it to queue MARKET orders outside a live
/// session (where SmartAPI's LTP just echoes the prior close — filling at that
/// price would feel like a bug to users). LIMIT / SL / SL-L / trailing-stop
/// orders sit PENDING and the limit-watcher fires them when the next live
/// tick crosses the user's threshold. Pre-open (09:00–09:15) is also treated
/// as "no MARKET orders" — real Indian brokers only accept limit-style price
/// discovery during that window.
///
/// Pass the calendar from HolidaysService (`getCachedHolidayDates()`; it is a
/// Set of the equity holiday dates as well, for older callers). A bare Set of
/// dates still works: every segment is then shut all day on those dates.
/// Without one, only weekends and the regular hours apply.

import {
  calendarOf,
  istDate,
  mcxCloseMinutes,
  usDaylightSavingOn,
} from './market-calendar';
import type { MarketSession, MarketSessionKind } from './market-calendar';

export type { MarketSession, MarketSessionKind };

const IST_OFFSET_MS = (5 * 60 + 30) * 60 * 1000;

export function istNow(at?: Date): Date {
  const t = at ?? new Date();
  return new Date(t.getTime() + IST_OFFSET_MS);
}

/// True when the US is on daylight-saving time for this IST calendar date
/// (second Sunday of March → first Sunday of November). MCX extends its
/// close to 23:55 IST over that period.
export function isUsDaylightSaving(at: Date = new Date()): boolean {
  return usDaylightSavingOn(istDate(at));
}

/// Minutes after IST midnight when the MCX evening session closes.
export function commodityCloseMinutes(at: Date = new Date()): number {
  return mcxCloseMinutes(istDate(at));
}

/// Decides the current trading session for `exchange` (defaults to NSE/BSE
/// equity; NFO/BFO are F&O, CDS currency, MCX/NCO commodities).
/// `holidayDates` is the calendar, or a bare Set of YYYY-MM-DD dates (IST).
export function marketSession(
  at: Date = new Date(),
  holidayDates?: Set<string> | null,
  exchange?: string,
): MarketSession {
  return calendarOf(holidayDates).session(at, exchange);
}

export function isMarketOpen(
  at: Date = new Date(),
  holidayDates?: Set<string> | null,
  exchange?: string,
): boolean {
  return marketSession(at, holidayDates, exchange).kind === 'open';
}
