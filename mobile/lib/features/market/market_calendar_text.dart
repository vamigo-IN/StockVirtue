import '../../core/market_calendar.dart';

/// Words for the market calendar: times, dates, the home card's status
/// lines and notes, and how an event treats each segment. Pure, so the
/// copy is tested without widgets. Times are IST, 12-hour ("2:20 pm").

const _monthsShort = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];
const _monthsLong = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];
const _daysShort = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const _daysLong = [
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
  'Sunday',
];

DateTime _day(String ymd) => DateTime.parse('${ymd}T00:00:00Z');

/// "2:20 pm" for minutes after IST midnight.
String clock12(int minutes) {
  final h24 = (minutes ~/ 60) % 24;
  final h = h24 % 12 == 0 ? 12 : h24 % 12;
  final m = (minutes % 60).toString().padLeft(2, '0');
  return '$h:$m ${h24 >= 12 ? 'pm' : 'am'}';
}

/// "2:20–3:30 pm"; "9:15 am–3:30 pm" across noon.
String windowText(SessionWindow w) {
  final open = clock12(w.open);
  final close = clock12(w.close);
  final sameHalf = (w.open ~/ 720) == (w.close ~/ 720);
  return sameHalf ? '${open.split(' ').first}–$close' : '$open–$close';
}

final _timeSuffix = RegExp(r'(\d) (am|pm)\b');

/// [text] with every time held to its "am" or "pm" by a no-break space, so
/// a wrapped line never ends in "9:15" with "am" below it.
String keepTimesTogether(String text) =>
    text.replaceAllMapped(_timeSuffix, (m) => '${m[1]}\u00a0${m[2]}');

/// "9:00 am–5:00 pm and 5:00–11:30 pm".
String windowsText(Iterable<SessionWindow> windows) =>
    windows.map(windowText).join(' and ');

/// "Sun 8 Nov".
String shortDay(String ymd) {
  final d = _day(ymd);
  return '${_daysShort[d.weekday - 1]} ${d.day} ${_monthsShort[d.month - 1]}';
}

/// "Sunday".
String weekdayName(String ymd) => _daysLong[_day(ymd).weekday - 1];

/// "SUN".
String weekdayTag(String ymd) =>
    _daysShort[_day(ymd).weekday - 1].toUpperCase();

/// "NOV".
String monthTag(String ymd) => _monthsShort[_day(ymd).month - 1].toUpperCase();

/// "8".
String dayOfMonth(String ymd) => '${_day(ymd).day}';

/// "8 Nov 2026".
String dateText(String ymd) {
  final d = _day(ymd);
  return '${d.day} ${_monthsShort[d.month - 1]} ${d.year}';
}

/// "November 2026".
String monthTitle(String ymd) {
  final d = _day(ymd);
  return '${_monthsLong[d.month - 1]} ${d.year}';
}

/// "2h 15m" / "7m", rounded up so the last minute reads "1m", not "0m".
String countdownText(Duration d) {
  var mins = (d.inSeconds / 60).ceil();
  if (mins < 0) mins = 0;
  final h = mins ~/ 60;
  final m = mins % 60;
  return h > 0 ? '${h}h ${m}m' : '${m}m';
}

/// "today at 2:20 pm", "tomorrow at 9:15 am" or "Mon 7 Dec at 9:15 am".
String whenText(MarketWindow w, String today) {
  final at = clock12(w.window.open);
  if (w.date == today) return 'today at $at';
  if (w.date == addDays(today, 1)) return 'tomorrow at $at';
  return '${shortDay(w.date)} at $at';
}

/// When [exchange]'s segment next opens after [now] ("tomorrow at 9:15 am",
/// "today at 2:20 pm" on a Muhurat Sunday), or null if not within a month.
String? reopensText(MarketCalendar calendar, IstMoment now, String? exchange) {
  final next = calendar.nextWindow(now, segmentOfExchange(exchange));
  return next == null ? null : whenText(next, now.date);
}

// ─── The home card ────────────────────────────────────────────────────────

enum MarketNoteKind { specialToday, closedNext, upcomingSpecial }

/// A line under the status: a special session today, the market shut on
/// the next weekday, or a special session in the week ahead.
class MarketNote {
  const MarketNote(this.kind, this.text, this.date);
  final MarketNoteKind kind;
  final String text;

  /// The day it's about.
  final String date;
}

/// What the home market card says.
class MarketSummary {
  const MarketSummary({
    required this.equity,
    required this.title,
    required this.line,
    this.mcxLine,
    this.notes = const [],
  });

  /// NSE & BSE equity now.
  final MarketState equity;

  /// "Market open", "Pre-open session", "Market holiday", "Market closed".
  final String title;

  /// "Closes in 2h 15m · at 3:30 pm", "Opens tomorrow at 9:15 am", …
  final String line;

  /// "MCX commodities open till 11:30 pm" while equity is shut.
  final String? mcxLine;

  /// At most two notes, the most pressing first.
  final List<MarketNote> notes;
}

/// The home card's words for [now].
MarketSummary summarizeMarket(MarketCalendar calendar, IstMoment now) {
  final equity = calendar.stateAt(now, MarketSegment.eq);
  return MarketSummary(
    equity: equity,
    title: switch (equity.kind) {
      MarketStateKind.open => 'Market open',
      MarketStateKind.preOpen => 'Pre-open session',
      MarketStateKind.holiday => 'Market holiday',
      MarketStateKind.closed => 'Market closed',
    },
    line: _equityLine(calendar, now, equity),
    mcxLine: _mcxLine(calendar, now, equity),
    notes: marketNotes(calendar, now),
  );
}

String _equityLine(MarketCalendar calendar, IstMoment now, MarketState equity) {
  switch (equity.kind) {
    case MarketStateKind.open:
      final current = calendar.currentWindow(now, MarketSegment.eq);
      if (current == null) return 'Trading now';
      return 'Closes in ${countdownText(current.end.difference(now.instant))} '
          '· at ${clock12(current.window.close)}';
    case MarketStateKind.preOpen:
      final next = calendar.nextWindow(now, MarketSegment.eq);
      if (next == null) return 'Pre-open auction';
      return 'Pre-open auction · trading starts in '
          '${countdownText(next.start.difference(now.instant))}';
    case MarketStateKind.holiday:
      final name = equity.plan?.name;
      final next = _nextOpenText(calendar, now);
      return name == null ? next : '$name · $next';
    case MarketStateKind.closed:
      return _nextOpenText(calendar, now);
  }
}

String _nextOpenText(MarketCalendar calendar, IstMoment now) {
  final next = calendar.nextWindow(now, MarketSegment.eq);
  if (next == null) return 'Closed';
  final at = clock12(next.window.open);
  if (next.date == now.date) {
    return 'Opens in ${countdownText(next.start.difference(now.instant))} · at $at';
  }
  if (next.date == addDays(now.date, 1)) return 'Opens tomorrow at $at';
  return 'Opens ${shortDay(next.date)} at $at';
}

String? _mcxLine(MarketCalendar calendar, IstMoment now, MarketState equity) {
  if (equity.isOpen) return null;
  final current = calendar.currentWindow(now, MarketSegment.mcx);
  if (current != null) {
    return 'MCX commodities open till ${clock12(current.window.close)}';
  }
  // With equity done for the day, say when MCX still opens today (the
  // evening session on an equity holiday).
  final equityNext = calendar.nextWindow(now, MarketSegment.eq);
  if (equityNext != null && equityNext.date == now.date) return null;
  final next = calendar.nextWindow(now, MarketSegment.mcx);
  if (next == null || next.date != now.date) return null;
  return 'MCX commodities open at ${clock12(next.window.open)} today';
}

/// "2:20–3:30 pm" for a special session: equity's times, else the first
/// segment's that has them ("MCX 6:15–7:15 pm"), else "timings to be
/// announced". Null when no segment has a special session.
String? specialTimesText(CalendarEvent event) {
  final eq = event.segments[MarketSegment.eq];
  if (eq != null &&
      eq.status == SegmentDayStatus.special &&
      eq.sessions.isNotEmpty) {
    return windowsText(eq.sessions);
  }
  for (final s in MarketSegment.values) {
    final d = event.segments[s];
    if (d != null &&
        d.status == SegmentDayStatus.special &&
        d.sessions.isNotEmpty) {
      return '${s.label} ${windowsText(d.sessions)}';
    }
  }
  final pending = event.segments.values.any(
    (d) => d.status == SegmentDayStatus.special,
  );
  return pending ? 'timings to be announced' : null;
}

/// The home card's notes for [now], the most pressing first:
///   • "Special session today: Muhurat trading, 2:20–3:30 pm";
///   • "Markets closed tomorrow: Christmas" (or "Markets closed Mon 7 Dec: …"
///     when the next weekday is further off);
///   • "Upcoming: Muhurat trading, Sun 8 Nov" for one in the next 7 days.
List<MarketNote> marketNotes(MarketCalendar calendar, IstMoment now) {
  final notes = <MarketNote>[];
  final today = calendar.eventOn(now.date);
  if (today != null && today.kind == CalendarEventKind.special) {
    final times = specialTimesText(today);
    notes.add(
      MarketNote(
        MarketNoteKind.specialToday,
        'Special session today: ${today.name}${times == null ? '' : ', $times'}',
        today.date,
      ),
    );
  }
  var next = addDays(now.date, 1);
  while (isWeekend(next)) {
    next = addDays(next, 1);
  }
  final plan = calendar.plan(next, MarketSegment.eq);
  if (plan.kind == DayKind.holiday) {
    final when = next == addDays(now.date, 1) ? 'tomorrow' : shortDay(next);
    notes.add(
      MarketNote(
        MarketNoteKind.closedNext,
        'Markets closed $when: ${plan.name ?? 'trading holiday'}',
        next,
      ),
    );
  }
  final week = calendar.eventsBetween(
    addDays(now.date, 1),
    addDays(now.date, 7),
  );
  for (final e in week) {
    if (e.kind == CalendarEventKind.special) {
      notes.add(
        MarketNote(
          MarketNoteKind.upcomingSpecial,
          'Upcoming: ${e.name}, ${shortDay(e.date)}',
          e.date,
        ),
      );
      break;
    }
  }
  return notes.take(2).toList();
}

// ─── The calendar screen ──────────────────────────────────────────────────

/// Segments that do the same thing on an event's day.
class SegmentLine {
  const SegmentLine(this.segments, this.text, this.status);

  final List<MarketSegment> segments;

  /// "Closed", "2:20–3:30 pm", "Evening session only, 5:00–11:30 pm", …
  final String text;
  final SegmentDayStatus status;

  /// "Equity, Currency", or "All markets".
  String get who => segments.length == MarketSegment.values.length
      ? 'All markets'
      : segments.map((s) => s.label).join(', ');
}

String _dayText(SegmentDay day) => switch (day.status) {
  SegmentDayStatus.closed => 'Closed',
  SegmentDayStatus.open => 'Regular hours',
  SegmentDayStatus.partial => _partialText(day.sessions),
  SegmentDayStatus.special =>
    day.sessions.isEmpty
        ? 'Timings to be announced'
        : windowsText(day.sessions),
};

String _partialText(List<SessionWindow> windows) {
  if (windows.isEmpty) return 'Closed';
  if (windows.length == 1) {
    final w = windows.single;
    if (w.open == 17 * 60) return 'Evening session only, ${windowText(w)}';
    if (w.close == 17 * 60) return 'Morning session only, ${windowText(w)}';
  }
  return 'Trades ${windowsText(windows)}';
}

/// How [event] treats each segment, segments with the same hours together,
/// in the order Equity, F&O, Currency, MCX.
List<SegmentLine> describeEvent(CalendarEvent event) {
  final order = <String>[];
  final members = <String, List<MarketSegment>>{};
  final statuses = <String, SegmentDayStatus>{};
  for (final s in MarketSegment.values) {
    final day = event.segments[s];
    if (day == null) continue;
    final text = _dayText(day);
    if (!members.containsKey(text)) {
      order.add(text);
      members[text] = [];
      statuses[text] = day.status;
    }
    members[text]!.add(s);
  }
  return [
    for (final text in order)
      SegmentLine(members[text]!, text, statuses[text]!),
  ];
}

/// One segment right now, for the calendar screen: "Open" and "till 3:30 pm".
class SegmentNow {
  const SegmentNow(this.segment, this.kind, this.state, this.detail);
  final MarketSegment segment;
  final MarketStateKind kind;

  /// "Open", "Pre-open", "Closed" or "Holiday".
  final String state;
  final String detail;
}

SegmentNow segmentNow(
  MarketCalendar calendar,
  IstMoment now,
  MarketSegment segment,
) {
  final state = calendar.stateAt(now, segment);
  final plan = state.plan ?? calendar.plan(now.date, segment);
  final special = plan.kind == DayKind.special
      ? (plan.name ?? 'Special session')
      : null;
  String opens() {
    final next = calendar.nextWindow(now, segment);
    return next == null
        ? 'Next session not announced'
        : 'Opens ${whenText(next, now.date)}';
  }

  switch (state.kind) {
    case MarketStateKind.open:
      final current = calendar.currentWindow(now, segment);
      final till = current == null
          ? ''
          : 'till ${clock12(current.window.close)}';
      return SegmentNow(
        segment,
        state.kind,
        'Open',
        special == null ? till : '$special $till',
      );
    case MarketStateKind.preOpen:
      final next = calendar.nextWindow(now, segment);
      return SegmentNow(
        segment,
        state.kind,
        'Pre-open',
        next == null
            ? 'Pre-open auction'
            : 'Trading from ${clock12(next.window.open)}',
      );
    case MarketStateKind.holiday:
    case MarketStateKind.closed:
      final label = state.kind == MarketStateKind.holiday
          ? 'Holiday'
          : 'Closed';
      if (special != null && plan.timingsTba) {
        return SegmentNow(
          segment,
          state.kind,
          label,
          '$special today: timings to be announced',
        );
      }
      final name = plan.kind == DayKind.holiday || plan.kind == DayKind.partial
          ? plan.name
          : null;
      return SegmentNow(
        segment,
        state.kind,
        label,
        name == null ? opens() : '$name · ${opens()}',
      );
  }
}

/// [segment]'s hours today, for a subtitle: "9:00 am–11:30 pm IST",
/// "Today 5:00–11:30 pm IST" (MCX's evening on an equity holiday),
/// "Closed today: Christmas", "Muhurat trading 2:20–3:30 pm IST", and on a
/// weekend the weekday hours, "Mon–Fri 9:00 am–11:30 pm IST".
String todayHoursText(
  MarketCalendar calendar,
  IstMoment now,
  MarketSegment segment,
) {
  final plan = calendar.plan(now.date, segment);
  switch (plan.kind) {
    case DayKind.regular:
      return '${windowsText(plan.windows)} IST';
    case DayKind.partial:
      return plan.windows.isEmpty
          ? 'Closed today'
          : 'Today ${windowsText(plan.windows)} IST';
    case DayKind.holiday:
      return plan.name == null ? 'Closed today' : 'Closed today: ${plan.name}';
    case DayKind.special:
      final name = plan.name ?? 'Special session';
      return plan.timingsTba
          ? '$name today: timings to be announced'
          : '$name ${windowsText(plan.windows)} IST';
    case DayKind.weekend:
      var weekday = addDays(now.date, 1);
      while (isWeekend(weekday)) {
        weekday = addDays(weekday, 1);
      }
      return 'Mon–Fri ${windowsText(calendar.regularHours(segment, weekday).windows)} IST';
  }
}

/// A segment's regular hours as lines: "9:15 am–3:30 pm", or for MCX
/// "Morning 9:00 am–5:00 pm" and "Evening 5:00–11:30 pm".
List<String> regularHoursLines(RegularHours hours) => [
  for (final s in hours.sessions)
    s.label == null
        ? windowText(s.window)
        : '${s.label} ${windowText(s.window)}',
];
