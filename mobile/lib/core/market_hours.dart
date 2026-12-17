import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'app_front.dart';
import 'market_calendar.dart';

export 'market_calendar.dart';

/// Single source of truth for "is this market open right now?", per segment:
/// NSE & BSE equity, F&O, currency and MCX commodities, with holidays, MCX
/// half days and special sessions (Muhurat trading on a Sunday).
///
/// Every check reads the market calendar the app holds ([MarketCalendar]):
/// the live one from the backend (see market_calendar_loader.dart, started
/// from app.dart), else the copy last saved on the phone, else an older
/// server's holiday list, else the hours and holidays bundled with the app.
/// The helpers stay synchronous so widgets can call them directly; widgets
/// that must redraw when the calendar changes watch [marketCalendarProvider].

const _istOffset = Duration(hours: 5, minutes: 30);

DateTime istNow([DateTime? at]) {
  final t = at ?? DateTime.now();
  // Shift to the IST instant, then REBUILD as a local-flagged DateTime whose
  // field values ARE the IST wall-clock. Returning a UTC-flagged value here
  // would make marketState()/todayHoliday()/upcomingHoliday() — which re-test
  // `at.isUtc` and add the offset again — apply +5:30 a SECOND time (the
  // "market open before 09:15" bug). Do NOT collapse this back to a plain
  // `.add()` return.
  final u = t.isUtc ? t.add(_istOffset) : t.toUtc().add(_istOffset);
  return DateTime(
    u.year,
    u.month,
    u.day,
    u.hour,
    u.minute,
    u.second,
    u.millisecond,
    u.microsecond,
  );
}

// ─── The calendar every check reads ───────────────────────────────────────

MarketCalendar _current = MarketCalendar.bundled();

/// The calendar the synchronous helpers below decide with.
MarketCalendar get currentMarketCalendar => _current;

/// Replaces the calendar for every later check. The loader calls this
/// through [MarketCalendarNotifier.publish], which also redraws watchers.
void bindMarketCalendar(MarketCalendar calendar) => _current = calendar;

/// Back to the bundled hours and holidays (tests).
@visibleForTesting
void resetMarketCalendar() => _current = MarketCalendar.bundled();

/// `at` as the helpers have always read it: null is now; a UTC value is a
/// real instant; anything else holds the IST wall clock in its fields (what
/// [istNow] returns).
IstMoment _moment(DateTime? at) {
  if (at == null) return IstMoment.at(DateTime.now());
  return at.isUtc ? IstMoment.at(at) : IstMoment.wall(at);
}

/// Whether [exchange]'s segment (NSE & BSE equity when null) trades at [at].
MarketState marketState([DateTime? at, String? exchange]) =>
    _current.stateAt(_moment(at), segmentOfExchange(exchange));

bool isMarketOpen([DateTime? at, String? exchange]) =>
    marketState(at, exchange).isOpen;

bool isMarketActive([DateTime? at, String? exchange]) =>
    marketState(at, exchange).isActive;

/// When [exchange] next opens after [at] (null: not within a month), as a
/// window on the calendar.
MarketWindow? nextMarketOpen([DateTime? at, String? exchange]) =>
    _current.nextWindow(_moment(at), segmentOfExchange(exchange));

// ─── MCX's evening close (US daylight saving time) ────────────────────────

/// US daylight saving (2nd Sunday of March → 1st Sunday of November) for an
/// IST wall-clock date.
bool isUsDaylightSaving(DateTime ist) =>
    usDaylightSavingOn(ist.year, ist.month, ist.day);

/// Minutes after IST midnight when the MCX evening session ends on a regular
/// day: 23:55 during US daylight saving time, else 23:30.
int commodityCloseMinutes(DateTime ist) =>
    isUsDaylightSaving(ist) ? 23 * 60 + 55 : 23 * 60 + 30;

/// "23:55" / "23:30" — for copy such as "MCX trades 09:00–23:55 IST".
String commodityCloseLabel([DateTime? at]) =>
    hhmm(commodityCloseMinutes(at ?? istNow()));

// ─── Holidays (the older API, read from the calendar) ─────────────────────

class MarketHoliday {
  final DateTime date;
  final String name;
  const MarketHoliday(this.date, this.name);
}

MarketHoliday _holiday(MapEntry<String, String> e) {
  final d = DateTime.parse(e.key);
  return MarketHoliday(DateTime(d.year, d.month, d.day), e.value);
}

/// Today's NSE & BSE holiday, if the market is shut for one.
String? todayHoliday([DateTime? at]) {
  final p = _current.plan(_moment(at).date, MarketSegment.eq);
  return p.kind == DayKind.holiday ? (p.name ?? 'Trading holiday') : null;
}

/// The next NSE & BSE holiday from today, within this year and the next.
MarketHoliday? upcomingHoliday([DateTime? at]) {
  final today = _moment(at).date;
  final year = int.parse(today.substring(0, 4));
  for (final y in [year, year + 1]) {
    for (final e in _current.equityHolidaysIn(y)) {
      if (e.key.compareTo(today) >= 0) return _holiday(e);
    }
  }
  return null;
}

/// NSE & BSE holidays in [year], from the calendar the app holds.
List<MarketHoliday> holidaysFor(int year) =>
    [for (final e in _current.equityHolidaysIn(year)) _holiday(e)];

/// Uses [list] as the plain holiday list for dates the live calendar doesn't
/// cover (what an older server's GET /market/holidays gives).
void bindLiveHolidays(List<MarketHoliday> list) {
  _current = _current.withHolidays(mergeHolidayLists(
    {for (final h in list) ymdOf(h.date): h.name},
    bundledEquityHolidays,
  ));
}

// ─── Providers ────────────────────────────────────────────────────────────

/// The clock the market widgets read; tests replace it.
final marketClockProvider =
    Provider<DateTime Function()>((ref) => DateTime.now);

/// The calendar the app decides with. Watch it to redraw when it changes;
/// the loader (market_calendar_loader.dart) publishes into it.
final marketCalendarProvider =
    NotifierProvider<MarketCalendarNotifier, MarketCalendar>(
  MarketCalendarNotifier.new,
);

class MarketCalendarNotifier extends Notifier<MarketCalendar> {
  @override
  MarketCalendar build() => _current;

  /// Makes [calendar] the one every check reads, and redraws watchers.
  void publish(MarketCalendar calendar) {
    bindMarketCalendar(calendar);
    state = calendar;
  }
}

/// The time, every 15 seconds while the app is on the screen: drives
/// countdowns and open/closed flips.
final marketTickProvider = StreamProvider<DateTime>((ref) {
  final now = ref.watch(marketClockProvider);
  final controller = StreamController<DateTime>();
  controller.add(now());
  final timer = FrontTimer(const Duration(seconds: 15), () {
    if (!controller.isClosed) controller.add(now());
  });
  ref.onDispose(() {
    timer.cancel();
    controller.close();
  });
  return controller.stream;
});

/// The moment the market widgets show: the latest tick, else the clock.
IstMoment marketMoment(Ref ref) => IstMoment.at(
      ref.watch(marketTickProvider).value ?? ref.read(marketClockProvider)(),
    );

/// NSE & BSE equity now, on the live calendar. Recomputed every 15 seconds
/// and whenever the calendar changes; select what you need, e.g.
/// `marketStateProvider.select((s) => s.isOpen)`.
final marketStateProvider = Provider<MarketState>((ref) {
  final calendar = ref.watch(marketCalendarProvider);
  return calendar.stateAt(marketMoment(ref), MarketSegment.eq);
});

/// One exchange's segment now (MCX, NFO, …), like [marketStateProvider].
final exchangeStateProvider =
    Provider.family<MarketState, String>((ref, exchange) {
  final calendar = ref.watch(marketCalendarProvider);
  return calendar.stateAt(marketMoment(ref), segmentOfExchange(exchange));
});

/// Convenience: true while NSE & BSE trade. Rebuilds only on the flip.
final marketOpenProvider = Provider<bool>(
  (ref) => ref.watch(marketStateProvider.select((s) => s.isOpen)),
);
