import 'package:flutter/foundation.dart';

/// The market calendar: when each Indian market segment trades, day by day,
/// in IST. Regular weekly hours, the exchanges' holidays, MCX's half days and
/// special sessions such as Muhurat trading on a Sunday.
///
/// The backend keeps the calendar (GET /v1/market/calendar for the months
/// ahead, GET /v1/market/status for today and the next few events). The app
/// decides "open or closed" from the copy it holds, so every check is instant
/// and still works offline. For each date the answer comes from, best first:
///   1. the live (or last saved) answers, each authoritative for the dates it
///      covers: a date it doesn't list is an ordinary weekday or weekend;
///   2. outside those dates, a plain holiday list (GET /market/holidays from
///      an older backend, or the list bundled below): every segment is shut
///      all day on a listed date, as the app always did;
///   3. the regular hours, from the live calendar or else the bundled ones
///      below, which follow the backend's own rules:
///        EQ   NSE & BSE equity: pre-open 09:00–09:15, trading 09:15–15:30;
///        FO   NFO & BFO derivatives: pre-open 09:00–09:15, trading
///             09:15–15:45 from 7 Dec 2026 (15:40 from 3 Aug 2026,
///             NSE/FAOP/74467; 15:30 before);
///        CDS  currency derivatives: 09:00–17:00;
///        MCX  commodities: morning 09:00–17:00 and evening 17:00–23:30, or
///             23:55 while the US is on daylight saving time;
///      Monday to Friday.
///
/// Pure and synchronous: widgets ask on every build.

// ─── Segments ─────────────────────────────────────────────────────────────

/// A market segment, as the backend's calendar names them.
enum MarketSegment {
  eq('EQ', 'Equity', 'NSE · BSE'),
  fo('FO', 'F&O', 'NFO · BFO'),
  cds('CDS', 'Currency', 'NSE currency'),
  mcx('MCX', 'MCX', 'Commodities');

  const MarketSegment(this.id, this.label, this.venues);

  /// The API's id: EQ, FO, CDS or MCX.
  final String id;

  /// The app's short name: Equity, F&O, Currency, MCX.
  final String label;

  /// Where it trades, for a subtitle.
  final String venues;

  static MarketSegment? fromId(Object? id) {
    for (final s in values) {
      if (s.id == id) return s;
    }
    return null;
  }
}

/// The segment an exchange code trades in (NSE and BSE cash by default).
MarketSegment segmentOfExchange(String? exchange) =>
    switch ((exchange ?? '').toUpperCase()) {
      'NFO' || 'BFO' => MarketSegment.fo,
      'CDS' || 'BCD' => MarketSegment.cds,
      'MCX' || 'NCO' => MarketSegment.mcx,
      _ => MarketSegment.eq,
    };

// ─── Dates and times (IST) ────────────────────────────────────────────────

const Duration istOffset = Duration(hours: 5, minutes: 30);

String _two(int n) => n.toString().padLeft(2, '0');

/// "2026-11-08" from a date's year, month and day fields.
String ymdOf(DateTime d) =>
    '${d.year.toString().padLeft(4, '0')}-${_two(d.month)}-${_two(d.day)}';

final _ymdPattern = RegExp(r'^\d{4}-\d{2}-\d{2}$');
final _hhmmPattern = RegExp(r'^([01]\d|2[0-3]):([0-5]\d)$');

/// Whether [value] is a real "YYYY-MM-DD" date.
bool isYmd(Object? value) {
  if (value is! String || !_ymdPattern.hasMatch(value)) return false;
  final d = DateTime.tryParse('${value}T00:00:00Z');
  return d != null && ymdOf(d) == value;
}

DateTime _midnight(String ymd) => DateTime.parse('${ymd}T00:00:00Z');

/// The date [days] calendar days after [ymd] (before, if negative).
String addDays(String ymd, int days) =>
    ymdOf(_midnight(ymd).add(Duration(days: days)));

/// The date [months] calendar months after [ymd]; a day past the end of the
/// month rolls over, as on the backend.
String addMonths(String ymd, int months) {
  final d = _midnight(ymd);
  return ymdOf(DateTime.utc(d.year, d.month + months, d.day));
}

/// 1 = Monday … 7 = Sunday.
int weekdayOf(String ymd) => _midnight(ymd).weekday;

bool isWeekend(String ymd) => weekdayOf(ymd) >= DateTime.saturday;

/// The instant [minutes] after IST midnight on [ymd].
DateTime istInstant(String ymd, int minutes) =>
    _midnight(ymd).subtract(istOffset).add(Duration(minutes: minutes));

/// "14:20" → 860; null for anything that isn't a 24-hour time.
int? parseHhmm(Object? raw) {
  if (raw is! String) return null;
  final m = _hhmmPattern.firstMatch(raw.trim());
  return m == null ? null : int.parse(m[1]!) * 60 + int.parse(m[2]!);
}

/// 860 → "14:20".
String hhmm(int minutes) => '${_two(minutes ~/ 60)}:${_two(minutes % 60)}';

/// A moment as the market sees it: the real instant, its IST date and the
/// minutes after IST midnight.
@immutable
class IstMoment {
  const IstMoment._(this.instant, this.date, this.minutes, this.second);

  /// [instant] is a real point in time (local or UTC).
  factory IstMoment.at(DateTime instant) {
    final utc = instant.toUtc();
    final wall = utc.add(istOffset);
    return IstMoment._(
      utc,
      ymdOf(wall),
      wall.hour * 60 + wall.minute,
      wall.second,
    );
  }

  /// [wall]'s fields are an IST wall-clock reading, whatever its zone flag
  /// says (what `istNow()` hands out).
  factory IstMoment.wall(DateTime wall) {
    final w = DateTime.utc(
      wall.year,
      wall.month,
      wall.day,
      wall.hour,
      wall.minute,
      wall.second,
      wall.millisecond,
      wall.microsecond,
    );
    return IstMoment._(
      w.subtract(istOffset),
      ymdOf(w),
      w.hour * 60 + w.minute,
      w.second,
    );
  }

  /// The real instant, in UTC.
  final DateTime instant;

  /// The IST calendar date, "2026-11-08".
  final String date;

  /// Minutes after IST midnight.
  final int minutes;
  final int second;

  @override
  String toString() => '$date ${hhmm(minutes)} IST';
}

// ─── MCX and F&O hour rules ───────────────────────────────────────────────

/// Day-of-month of the nth Sunday (1-based) of a month.
int _nthSunday(int year, int month, int n) {
  final firstDow = DateTime.utc(year, month, 1).weekday % 7; // Sun = 0
  return 1 + ((7 - firstDow) % 7) + (n - 1) * 7;
}

/// True while the US is on daylight saving time (second Sunday of March to
/// the first Sunday of November): MCX follows COMEX/NYMEX and then closes at
/// 23:55 instead of 23:30.
bool usDaylightSavingOn(int year, int month, int day) {
  if (month < 3 || month > 11) return false;
  if (month > 3 && month < 11) return true;
  if (month == 3) return day >= _nthSunday(year, 3, 2);
  return day < _nthSunday(year, 11, 1);
}

/// Minutes after IST midnight when MCX's evening session closes on [ymd].
int mcxCloseOn(String ymd) {
  final d = _midnight(ymd);
  return usDaylightSavingOn(d.year, d.month, d.day)
      ? 23 * 60 + 55
      : 23 * 60 + 30;
}

/// When equity derivatives close on [ymd]: 15:45 from 7 Dec 2026 (SEBI's
/// circular of 15 Oct 2026), 15:40 from 3 Aug 2026 (NSE/FAOP/74467), 15:30
/// before.
int foCloseOn(String ymd) {
  if (ymd.compareTo('2026-12-07') >= 0) return 15 * 60 + 45;
  if (ymd.compareTo('2026-08-03') >= 0) return 15 * 60 + 40;
  return 15 * 60 + 30;
}

// ─── Sessions and regular hours ───────────────────────────────────────────

/// A trading window in minutes after IST midnight: [open, close).
@immutable
class SessionWindow {
  const SessionWindow(this.open, this.close);

  final int open;
  final int close;

  bool contains(int minutes) => minutes >= open && minutes < close;

  /// `{"start": "14:20", "end": "15:30"}`; null if it isn't one.
  static SessionWindow? fromJson(Object? json) {
    if (json is! Map) return null;
    final open = parseHhmm(json['start']);
    final close = parseHhmm(json['end']);
    if (open == null || close == null || close <= open) return null;
    return SessionWindow(open, close);
  }

  @override
  bool operator ==(Object other) =>
      other is SessionWindow && other.open == open && other.close == close;

  @override
  int get hashCode => Object.hash(open, close);

  @override
  String toString() => '${hhmm(open)}–${hhmm(close)}';
}

/// Sorted, with touching or overlapping windows joined (MCX's morning and
/// evening sessions make one trading day).
List<SessionWindow> mergeWindows(Iterable<SessionWindow> windows) {
  final sorted = windows.where((w) => w.close > w.open).toList()
    ..sort((a, b) => a.open.compareTo(b.open));
  final out = <SessionWindow>[];
  for (final w in sorted) {
    if (out.isNotEmpty && w.open <= out.last.close) {
      final last = out.removeLast();
      out.add(
        SessionWindow(last.open, w.close > last.close ? w.close : last.close),
      );
    } else {
      out.add(w);
    }
  }
  return List.unmodifiable(out);
}

List<SessionWindow> _windowsFrom(Object? json) => mergeWindows([
  for (final raw in (json is List ? json : const []))
    ?SessionWindow.fromJson(raw),
]);

String? _text(Object? value) {
  if (value is! String) return null;
  final t = value.trim();
  return t.isEmpty ? null : t;
}

/// One regular session, with its label ("Morning", "Evening") if it has one.
@immutable
class RegularSession {
  const RegularSession(this.window, [this.label]);
  final SessionWindow window;
  final String? label;
}

/// A segment's regular weekly hours.
@immutable
class RegularHours {
  const RegularHours({
    required this.segment,
    required this.name,
    required this.exchanges,
    required this.days,
    required this.preOpen,
    required this.sessions,
    this.note,
  });

  final MarketSegment segment;

  /// "NSE & BSE equity".
  final String name;
  final List<String> exchanges;

  /// "Monday to Friday".
  final String days;
  final SessionWindow? preOpen;
  final List<RegularSession> sessions;
  final String? note;

  /// The trading windows, merged.
  List<SessionWindow> get windows =>
      mergeWindows(sessions.map((s) => s.window));

  RegularHours withSessions(List<RegularSession> next) => RegularHours(
    segment: segment,
    name: name,
    exchanges: exchanges,
    days: days,
    preOpen: preOpen,
    sessions: next,
    note: note,
  );

  /// One row of the calendar's `segments`; null if it isn't one.
  static RegularHours? fromJson(Object? json) {
    if (json is! Map) return null;
    final segment = MarketSegment.fromId(json['id']);
    if (segment == null) return null;
    final sessions = <RegularSession>[
      for (final raw
          in (json['sessions'] is List ? json['sessions'] as List : const []))
        if (SessionWindow.fromJson(raw) case final w?)
          RegularSession(w, _text(raw is Map ? raw['label'] : null)),
    ];
    if (sessions.isEmpty) return null;
    return RegularHours(
      segment: segment,
      name: _text(json['name']) ?? segment.label,
      exchanges: [
        for (final e
            in (json['exchanges'] is List
                ? json['exchanges'] as List
                : const []))
          ?_text(e),
      ],
      days: _text(json['days']) ?? 'Monday to Friday',
      preOpen: SessionWindow.fromJson(json['preOpen']),
      sessions: List.unmodifiable(sessions),
      note: _text(json['note']),
    );
  }
}

/// The regular hours bundled with the app for [segment] on [ymd]: the
/// backend's rules, used until (and unless) the live calendar arrives.
RegularHours bundledRegularHours(MarketSegment segment, String ymd) {
  const preOpen = SessionWindow(9 * 60, 9 * 60 + 15);
  const days = 'Monday to Friday';
  switch (segment) {
    case MarketSegment.eq:
      return const RegularHours(
        segment: MarketSegment.eq,
        name: 'NSE & BSE equity',
        exchanges: ['NSE', 'BSE'],
        days: days,
        preOpen: preOpen,
        sessions: [RegularSession(SessionWindow(9 * 60 + 15, 15 * 60 + 30))],
        note:
            'Stocks with F&O contracts end continuous trading at 15:15 and '
            'close in an auction to 15:35.',
      );
    case MarketSegment.fo:
      return RegularHours(
        segment: MarketSegment.fo,
        name: 'F&O',
        exchanges: const ['NFO', 'BFO'],
        days: days,
        preOpen: preOpen,
        sessions: [RegularSession(SessionWindow(9 * 60 + 15, foCloseOn(ymd)))],
      );
    case MarketSegment.cds:
      return const RegularHours(
        segment: MarketSegment.cds,
        name: 'Currency',
        exchanges: ['CDS'],
        days: days,
        preOpen: null,
        sessions: [RegularSession(SessionWindow(9 * 60, 17 * 60))],
      );
    case MarketSegment.mcx:
      return RegularHours(
        segment: MarketSegment.mcx,
        name: 'MCX commodities',
        exchanges: const ['MCX', 'NCO'],
        days: days,
        preOpen: null,
        sessions: [
          const RegularSession(SessionWindow(9 * 60, 17 * 60), 'Morning'),
          RegularSession(SessionWindow(17 * 60, mcxCloseOn(ymd)), 'Evening'),
        ],
        note:
            'The evening session ends at 23:55 while the US is on daylight '
            'saving time (March to early November), and at 23:30 otherwise.',
      );
  }
}

// ─── Events (holidays, special sessions) ──────────────────────────────────

enum SegmentDayStatus { open, closed, partial, special }

/// What one segment does on an event's day.
@immutable
class SegmentDay {
  const SegmentDay({
    required this.status,
    this.sessions = const [],
    this.timingsTba = false,
    this.name,
    this.note,
    this.source,
    this.sourceUrl,
  });

  final SegmentDayStatus status;

  /// The day's trading windows; empty when closed or timings are pending.
  final List<SessionWindow> sessions;
  final bool timingsTba;
  final String? name;
  final String? note;
  final String? source;
  final String? sourceUrl;

  static SegmentDay? fromJson(Object? json) {
    if (json is! Map) return null;
    final status = switch (json['status']) {
      'open' => SegmentDayStatus.open,
      'closed' => SegmentDayStatus.closed,
      'partial' => SegmentDayStatus.partial,
      'special' => SegmentDayStatus.special,
      _ => null,
    };
    if (status == null) return null;
    final sessions = _windowsFrom(json['sessions']);
    return SegmentDay(
      status: status,
      sessions: sessions,
      timingsTba:
          json['timingsTba'] == true ||
          (status == SegmentDayStatus.special && sessions.isEmpty),
      name: _text(json['name']),
      note: _text(json['note']),
      source: _text(json['source']),
      sourceUrl: _text(json['sourceUrl']),
    );
  }
}

enum CalendarEventKind { holiday, special, partial, tradingDay }

/// A day that differs from a plain week for some segment: a weekday
/// holiday, an MCX half day, a special session, or a trading day the owner
/// added.
@immutable
class CalendarEvent {
  const CalendarEvent({
    required this.date,
    required this.kind,
    required this.name,
    this.note,
    required this.segments,
  });

  /// IST date, "2026-11-08".
  final String date;
  final CalendarEventKind kind;
  final String name;
  final String? note;
  final Map<MarketSegment, SegmentDay> segments;

  /// A holiday for every segment: all a plain holiday list can say.
  factory CalendarEvent.allClosed(String date, String name) {
    final day = SegmentDay(status: SegmentDayStatus.closed, name: name);
    return CalendarEvent(
      date: date,
      kind: CalendarEventKind.holiday,
      name: name,
      segments: {for (final s in MarketSegment.values) s: day},
    );
  }

  static CalendarEvent? fromJson(Object? json) {
    if (json is! Map) return null;
    final date = json['date'];
    if (!isYmd(date)) return null;
    final segments = <MarketSegment, SegmentDay>{};
    final raw = json['segments'];
    if (raw is Map) {
      for (final entry in raw.entries) {
        final segment = MarketSegment.fromId(entry.key);
        final day = SegmentDay.fromJson(entry.value);
        if (segment != null && day != null) segments[segment] = day;
      }
    }
    if (segments.isEmpty) return null;
    final statuses = segments.values.map((d) => d.status).toSet();
    final kind =
        switch (json['kind']) {
          'holiday' => CalendarEventKind.holiday,
          'special' => CalendarEventKind.special,
          'partial' => CalendarEventKind.partial,
          'tradingDay' => CalendarEventKind.tradingDay,
          _ => null,
        } ??
        // A kind this app doesn't know: read it from the segments.
        (statuses.contains(SegmentDayStatus.special)
            ? CalendarEventKind.special
            : statuses.contains(SegmentDayStatus.closed)
            ? CalendarEventKind.holiday
            : statuses.contains(SegmentDayStatus.partial)
            ? CalendarEventKind.partial
            : CalendarEventKind.tradingDay);
    return CalendarEvent(
      date: date as String,
      kind: kind,
      name:
          _text(json['name']) ??
          (kind == CalendarEventKind.holiday
              ? 'Trading holiday'
              : 'Special session'),
      note: _text(json['note']),
      segments: Map.unmodifiable(segments),
    );
  }
}

/// A run of dates for which one answer lists every event: a date in range
/// without an event is an ordinary weekday or weekend.
@immutable
class CalendarLayer {
  const CalendarLayer({
    required this.from,
    required this.to,
    required this.events,
    this.asOf,
  });

  final String from;
  final String to;
  final Map<String, CalendarEvent> events;

  /// When the server built the answer.
  final DateTime? asOf;

  bool covers(String ymd) => ymd.compareTo(from) >= 0 && ymd.compareTo(to) <= 0;
}

/// GET /v1/market/calendar: regular hours per segment and every event in
/// [from, to].
@immutable
class MarketCalendarPayload {
  const MarketCalendarPayload._({
    required this.json,
    required this.from,
    required this.to,
    required this.generatedAt,
    required this.holidaySource,
    required this.sourceName,
    required this.sourceUrl,
    required this.regular,
    required this.events,
  });

  /// The answer as the API sent it, for the copy saved on the phone.
  final Map<String, dynamic> json;
  final String from;
  final String to;
  final DateTime? generatedAt;

  /// Where the holidays came from: nse, curated or none.
  final String? holidaySource;
  final String? sourceName;
  final String? sourceUrl;
  final Map<MarketSegment, RegularHours> regular;
  final List<CalendarEvent> events;

  /// Null when [json] isn't a calendar.
  static MarketCalendarPayload? tryParse(Object? json) {
    if (json is! Map) return null;
    final map = Map<String, dynamic>.from(json);
    final from = map['from'];
    final to = map['to'];
    if (!isYmd(from) ||
        !isYmd(to) ||
        (from as String).compareTo(to as String) > 0) {
      return null;
    }
    final rawEvents = map['events'];
    if (rawEvents is! List) return null;
    final source = map['source'] is Map ? map['source'] as Map : const {};
    final regular = <MarketSegment, RegularHours>{};
    for (final raw
        in (map['segments'] is List ? map['segments'] as List : const [])) {
      final hours = RegularHours.fromJson(raw);
      if (hours != null) regular[hours.segment] = hours;
    }
    return MarketCalendarPayload._(
      json: map,
      from: from,
      to: to,
      generatedAt: DateTime.tryParse('${map['generatedAt']}'),
      holidaySource: _text(source['holidays']),
      sourceName: _text(source['name']),
      sourceUrl: _text(source['url']),
      regular: Map.unmodifiable(regular),
      events: List.unmodifiable([
        for (final raw in rawEvents) ?CalendarEvent.fromJson(raw),
      ]),
    );
  }

  CalendarLayer get layer => CalendarLayer(
    from: from,
    to: to,
    asOf: generatedAt,
    events: {for (final e in events) e.date: e},
  );
}

/// GET /v1/market/status: today's event and the next few after it.
@immutable
class MarketStatusPayload {
  const MarketStatusPayload._({
    required this.json,
    required this.now,
    required this.date,
    required this.today,
    required this.upcoming,
    required this.holidaySource,
  });

  final Map<String, dynamic> json;

  /// The server's clock when it answered.
  final DateTime? now;

  /// The IST date the answer is for.
  final String date;
  final CalendarEvent? today;
  final List<CalendarEvent> upcoming;
  final String? holidaySource;

  /// Null when [json] isn't a status answer.
  static MarketStatusPayload? tryParse(Object? json) {
    if (json is! Map) return null;
    final map = Map<String, dynamic>.from(json);
    final date = map['date'];
    final rawUpcoming = map['upcoming'];
    if (!isYmd(date) || rawUpcoming is! List || !map.containsKey('today')) {
      return null;
    }
    final source = map['source'] is Map ? map['source'] as Map : const {};
    final today = CalendarEvent.fromJson(map['today']);
    return MarketStatusPayload._(
      json: map,
      now: DateTime.tryParse('${map['now']}'),
      date: date as String,
      today: today?.date == date ? today : null,
      upcoming: List.unmodifiable([
        for (final raw in rawUpcoming)
          if (CalendarEvent.fromJson(raw) case final e?)
            if (e.date.compareTo(date) > 0) e,
      ]),
      holidaySource: _text(source['holidays']),
    );
  }

  /// The answer lists every event from its date up to its last upcoming one
  /// (the server sends the first few only, so nothing is claimed past it).
  CalendarLayer get layer {
    var to = date;
    for (final e in upcoming) {
      if (e.date.compareTo(to) > 0) to = e.date;
    }
    final events = {for (final e in upcoming) e.date: e};
    final t = today;
    if (t != null) events[t.date] = t;
    return CalendarLayer(from: date, to: to, asOf: now, events: events);
  }
}

// ─── The bundled holiday list ─────────────────────────────────────────────

/// NSE and BSE equity holidays bundled with the app, for a phone that has
/// never reached the server (NSE's holiday master: 2025, and 2026 as fetched
/// on 6 Nov 2026). Sunday 8 Nov 2026, Diwali Laxmi Pujan, is left out: the
/// market held Muhurat trading that day.
const Map<String, String> bundledEquityHolidays = {
  '2025-02-26': 'Maha Shivaratri',
  '2025-03-14': 'Holi',
  '2025-03-31': 'Eid-ul-Fitr',
  '2025-04-10': 'Mahavir Jayanti',
  '2025-04-14': 'Ambedkar Jayanti',
  '2025-04-18': 'Good Friday',
  '2025-05-01': 'Maharashtra Day',
  '2025-08-15': 'Independence Day',
  '2025-08-27': 'Ganesh Chaturthi',
  '2025-10-02': 'Mahatma Gandhi Jayanti',
  '2025-10-21': 'Diwali (Laxmi Pujan)',
  '2025-10-22': 'Balipratipada',
  '2025-11-05': 'Guru Nanak Jayanti',
  '2025-12-25': 'Christmas',
  '2026-01-15': 'Municipal Corporation Election - Maharashtra',
  '2026-01-26': 'Republic Day',
  '2026-02-15': 'Mahashivratri',
  '2026-03-03': 'Holi',
  '2026-03-21': 'Id-Ul-Fitr (Ramadan Eid)',
  '2026-03-26': 'Shri Ram Navami',
  '2026-03-31': 'Shri Mahavir Jayanti',
  '2026-04-03': 'Good Friday',
  '2026-04-14': 'Dr. Baba Saheb Ambedkar Jayanti',
  '2026-05-01': 'Maharashtra Day',
  '2026-05-28': 'Bakri Id',
  '2026-06-26': 'Muharram',
  '2026-08-15': 'Independence Day',
  '2026-09-14': 'Ganesh Chaturthi',
  '2026-10-02': 'Mahatma Gandhi Jayanti',
  '2026-10-20': 'Dussehra',
  '2026-11-10': 'Diwali-Balipratipada',
  '2026-11-24': 'Prakash Gurpurb Sri Guru Nanak Dev',
  '2026-12-25': 'Christmas',
};

/// [live] for the years it covers, [bundled] for the rest.
Map<String, String> mergeHolidayLists(
  Map<String, String>? live,
  Map<String, String> bundled,
) {
  if (live == null || live.isEmpty) return bundled;
  final years = {for (final d in live.keys) d.substring(0, 4)};
  return {
    for (final e in bundled.entries)
      if (!years.contains(e.key.substring(0, 4))) e.key: e.value,
    ...live,
  };
}

// ─── Day plans and decisions ──────────────────────────────────────────────

enum DayKind { regular, weekend, holiday, partial, special }

/// What one segment does on one IST date.
@immutable
class DayPlan {
  const DayPlan({
    required this.date,
    required this.segment,
    required this.kind,
    this.windows = const [],
    this.preOpen,
    this.name,
    this.note,
    this.timingsTba = false,
  });

  final String date;
  final MarketSegment segment;
  final DayKind kind;

  /// Trading windows, sorted and merged; empty when closed all day.
  final List<SessionWindow> windows;

  /// The regular pre-open auction (equity and F&O on trading days).
  final SessionWindow? preOpen;

  /// The holiday's or the special session's name.
  final String? name;
  final String? note;

  /// A special session whose times aren't announced yet (closed until then).
  final bool timingsTba;

  bool get trades => windows.isNotEmpty;
}

enum MarketStateKind { open, preOpen, closed, holiday }

/// Whether a segment trades at a moment.
@immutable
class MarketState {
  const MarketState(
    this.kind,
    this.label, {
    this.segment = MarketSegment.eq,
    this.plan,
  });

  final MarketStateKind kind;

  /// "MARKET OPEN", "PRE-OPEN", "CLOSED", "CLOSED · HOLIDAY", …
  final String label;
  final MarketSegment segment;

  /// The segment's plan for the day.
  final DayPlan? plan;

  bool get isOpen => kind == MarketStateKind.open;
  bool get isPreOpen => kind == MarketStateKind.preOpen;
  bool get isActive => isOpen || isPreOpen;
}

/// A trading window on a date.
@immutable
class MarketWindow {
  const MarketWindow(this.date, this.window, this.plan);

  final String date;
  final SessionWindow window;
  final DayPlan plan;

  DateTime get start => istInstant(date, window.open);
  DateTime get end => istInstant(date, window.close);
}

/// Where the calendar the app holds came from.
enum CalendarOrigin {
  /// Fetched from the server in this session.
  live,

  /// The copy last saved on the phone (offline).
  saved,

  /// An older server: its plain holiday list, no special sessions.
  legacy,

  /// Never reached the server: the hours and holidays bundled with the app.
  bundled,
}

/// The calendar the app decides with. Immutable: an update builds a new one.
class MarketCalendar {
  MarketCalendar({
    Map<MarketSegment, RegularHours> regular = const {},
    this.regularAsOf,
    List<CalendarLayer> layers = const [],
    Map<String, String> holidays = const {},
    this.origin = CalendarOrigin.bundled,
    this.updatedAt,
    this.holidaySource,
    this.sourceName,
    this.sourceUrl,
  }) : _regular = Map.unmodifiable(regular),
       layers = List.unmodifiable(layers),
       holidays = Map.unmodifiable(holidays);

  /// The bundled hours and holidays alone.
  factory MarketCalendar.bundled() =>
      MarketCalendar(holidays: bundledEquityHolidays);

  /// The calendar from whatever the app has, best first: [status] and
  /// [calendar] (the newer answer first where both cover a date), then the
  /// [legacyHolidays] list, then the bundled one.
  factory MarketCalendar.compose({
    MarketCalendarPayload? calendar,
    MarketStatusPayload? status,
    Map<String, String>? legacyHolidays,
    CalendarOrigin origin = CalendarOrigin.live,
    DateTime? updatedAt,
  }) {
    final layers = <CalendarLayer>[];
    final statusLayer = status?.layer;
    final calendarLayer = calendar?.layer;
    if (statusLayer != null && calendarLayer != null) {
      final s = statusLayer.asOf;
      final c = calendarLayer.asOf;
      final calendarNewer = s != null && c != null && c.isAfter(s);
      layers.addAll(
        calendarNewer
            ? [calendarLayer, statusLayer]
            : [statusLayer, calendarLayer],
      );
    } else {
      if (statusLayer != null) layers.add(statusLayer);
      if (calendarLayer != null) layers.add(calendarLayer);
    }
    return MarketCalendar(
      regular: calendar?.regular ?? const {},
      regularAsOf: calendar?.from,
      layers: layers,
      holidays: mergeHolidayLists(legacyHolidays, bundledEquityHolidays),
      origin: origin,
      updatedAt: updatedAt,
      holidaySource: calendar?.holidaySource ?? status?.holidaySource,
      sourceName: calendar?.sourceName,
      sourceUrl: calendar?.sourceUrl,
    );
  }

  final Map<MarketSegment, RegularHours> _regular;

  /// The date the live regular hours were given for (MCX's evening close
  /// moves with US daylight saving time on other dates).
  final String? regularAsOf;

  /// Answers that list every event in their dates, best first.
  final List<CalendarLayer> layers;

  /// Plain holiday list for the dates no layer covers: every segment shut.
  final Map<String, String> holidays;

  final CalendarOrigin origin;

  /// When the data was fetched (live) or built by the server (saved).
  final DateTime? updatedAt;

  /// nse (NSE's holiday master) or curated (the server's bundled list).
  final String? holidaySource;
  final String? sourceName;
  final String? sourceUrl;

  final Map<String, DayPlan> _plans = {};

  /// Whether the regular hours came from the server.
  bool get hasLiveHours => _regular.isNotEmpty;

  /// The last date the live answers cover, if any.
  String? get coveredTo {
    String? to;
    for (final l in layers) {
      if (to == null || l.to.compareTo(to) > 0) to = l.to;
    }
    return to;
  }

  /// The same calendar with another plain holiday list.
  MarketCalendar withHolidays(Map<String, String> next) => MarketCalendar(
    regular: _regular,
    regularAsOf: regularAsOf,
    layers: layers,
    holidays: next,
    origin: origin,
    updatedAt: updatedAt,
    holidaySource: holidaySource,
    sourceName: sourceName,
    sourceUrl: sourceUrl,
  );

  /// [segment]'s regular hours as they apply on [ymd].
  RegularHours regularHours(MarketSegment segment, String ymd) {
    final live = _regular[segment];
    if (live == null) return bundledRegularHours(segment, ymd);
    final asOf = regularAsOf;
    if (segment != MarketSegment.mcx || asOf == null || live.sessions.isEmpty) {
      return live;
    }
    // The server gives MCX's evening close for its own date; on the other
    // side of a US daylight-saving change it moves by 25 minutes.
    final last = live.sessions.last;
    final asOfClose = mcxCloseOn(asOf);
    final dayClose = mcxCloseOn(ymd);
    if (last.window.close != asOfClose || dayClose == asOfClose) return live;
    return live.withSessions([
      ...live.sessions.take(live.sessions.length - 1),
      RegularSession(SessionWindow(last.window.open, dayClose), last.label),
    ]);
  }

  /// What [segment] does on the IST date [ymd].
  DayPlan plan(String ymd, MarketSegment segment) =>
      _plans['$ymd|${segment.id}'] ??= _computePlan(ymd, segment);

  DayPlan _computePlan(String ymd, MarketSegment segment) {
    for (final layer in layers) {
      if (!layer.covers(ymd)) continue;
      final day = layer.events[ymd]?.segments[segment];
      return day == null
          ? _ordinary(ymd, segment)
          : _fromDay(ymd, segment, day);
    }
    final holiday = holidays[ymd];
    if (holiday != null) {
      return DayPlan(
        date: ymd,
        segment: segment,
        kind: DayKind.holiday,
        name: holiday.isEmpty ? null : holiday,
      );
    }
    return _ordinary(ymd, segment);
  }

  DayPlan _ordinary(String ymd, MarketSegment segment) {
    if (isWeekend(ymd)) {
      return DayPlan(date: ymd, segment: segment, kind: DayKind.weekend);
    }
    final r = regularHours(segment, ymd);
    return DayPlan(
      date: ymd,
      segment: segment,
      kind: DayKind.regular,
      windows: r.windows,
      preOpen: r.preOpen,
    );
  }

  DayPlan _fromDay(String ymd, MarketSegment segment, SegmentDay day) {
    switch (day.status) {
      case SegmentDayStatus.open:
        final r = regularHours(segment, ymd);
        return DayPlan(
          date: ymd,
          segment: segment,
          kind: DayKind.regular,
          windows: day.sessions.isNotEmpty ? day.sessions : r.windows,
          preOpen: r.preOpen,
          name: day.name,
          note: day.note,
        );
      case SegmentDayStatus.closed:
        return DayPlan(
          date: ymd,
          segment: segment,
          kind: isWeekend(ymd) && day.name == null
              ? DayKind.weekend
              : DayKind.holiday,
          name: day.name,
          note: day.note,
        );
      case SegmentDayStatus.partial:
        return DayPlan(
          date: ymd,
          segment: segment,
          kind: DayKind.partial,
          windows: day.sessions,
          name: day.name,
          note: day.note,
        );
      case SegmentDayStatus.special:
        return DayPlan(
          date: ymd,
          segment: segment,
          kind: DayKind.special,
          windows: day.sessions,
          name: day.name,
          note: day.note,
          timingsTba: day.timingsTba || day.sessions.isEmpty,
        );
    }
  }

  /// Whether [segment] trades at [at], and why not.
  MarketState stateAt(IstMoment at, MarketSegment segment) {
    final p = plan(at.date, segment);
    final mins = at.minutes;
    MarketState state(MarketStateKind kind, String label) =>
        MarketState(kind, label, segment: segment, plan: p);
    if (p.windows.any((w) => w.contains(mins))) {
      return state(MarketStateKind.open, 'MARKET OPEN');
    }
    final pre = p.preOpen;
    if (pre != null && pre.contains(mins)) {
      return state(MarketStateKind.preOpen, 'PRE-OPEN');
    }
    switch (p.kind) {
      case DayKind.holiday:
        return state(MarketStateKind.holiday, 'CLOSED · HOLIDAY');
      case DayKind.weekend:
        return state(MarketStateKind.closed, 'CLOSED · WEEKEND');
      case DayKind.partial:
        // Before the day's only session it reads as the holiday it is.
        final before = p.windows.isEmpty || mins < p.windows.first.open;
        return before
            ? state(MarketStateKind.holiday, 'CLOSED · HOLIDAY')
            : state(MarketStateKind.closed, 'CLOSED');
      case DayKind.special:
      case DayKind.regular:
        return state(MarketStateKind.closed, 'CLOSED');
    }
  }

  /// The window [segment] is trading in at [at], or null.
  MarketWindow? currentWindow(IstMoment at, MarketSegment segment) {
    final p = plan(at.date, segment);
    for (final w in p.windows) {
      if (w.contains(at.minutes)) return MarketWindow(at.date, w, p);
    }
    return null;
  }

  /// The next window of [segment] that opens after [at], within [maxDays].
  MarketWindow? nextWindow(
    IstMoment at,
    MarketSegment segment, {
    int maxDays = 30,
  }) {
    for (var i = 0; i <= maxDays; i++) {
      final ymd = addDays(at.date, i);
      final p = plan(ymd, segment);
      for (final w in p.windows) {
        final window = MarketWindow(ymd, w, p);
        if (window.start.isAfter(at.instant)) return window;
      }
    }
    return null;
  }

  /// The day's event, or null for an ordinary trading day or weekend.
  CalendarEvent? eventOn(String ymd) {
    for (final layer in layers) {
      if (layer.covers(ymd)) return layer.events[ymd];
    }
    final name = holidays[ymd];
    if (name == null || isWeekend(ymd)) return null;
    return CalendarEvent.allClosed(
      ymd,
      name.isEmpty ? 'Trading holiday' : name,
    );
  }

  /// Every event from [from] to [to], inclusive.
  List<CalendarEvent> eventsBetween(String from, String to) {
    final out = <CalendarEvent>[];
    var ymd = from;
    for (var i = 0; i < 800 && ymd.compareTo(to) <= 0; i++) {
      final e = eventOn(ymd);
      if (e != null) out.add(e);
      ymd = addDays(ymd, 1);
    }
    return out;
  }

  /// Equity holidays (date and name) in [year], weekends included where a
  /// plain list names them.
  List<MapEntry<String, String>> equityHolidaysIn(int year) {
    final out = <MapEntry<String, String>>[];
    final end = '${year.toString().padLeft(4, '0')}-12-31';
    var ymd = '${year.toString().padLeft(4, '0')}-01-01';
    while (ymd.compareTo(end) <= 0) {
      final p = plan(ymd, MarketSegment.eq);
      if (p.kind == DayKind.holiday) {
        out.add(MapEntry(ymd, p.name ?? 'Trading holiday'));
      }
      ymd = addDays(ymd, 1);
    }
    return out;
  }
}
