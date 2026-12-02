/// The daily trade summary, as its inbox notification (or its push) carries
/// it. Every number is the server's centralised P&L for the summary's window
/// (`GET /portfolio/pnl?start=…&end=…` answers the same), so the app only
/// formats them.
library;

import '../../core/market_calendar.dart' show IstMoment, isYmd, weekdayOf;
import '../../core/pnl.dart';

/// The server's notification kind for it.
const tradeSummaryKind = 'trade-summary';

const _weekdays = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const _months = [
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

/// "Tue 1 Dec" for an IST date ("2026-12-01").
String summaryDayLabel(String ymd) =>
    '${_weekdays[weekdayOf(ymd) - 1]} ${int.parse(ymd.substring(8, 10))} '
    '${_months[int.parse(ymd.substring(5, 7)) - 1]}';

/// "4:00 pm" for minutes after IST midnight.
String clock12(int minutes) {
  final h24 = (minutes ~/ 60) % 24;
  final h = h24 % 12 == 0 ? 12 : h24 % 12;
  return '$h:${(minutes % 60).toString().padLeft(2, '0')} '
      '${h24 >= 12 ? 'pm' : 'am'}';
}

/// "Mon 30 Nov, 4:00 pm" for an instant, in IST.
String istMomentLabel(DateTime instant) {
  final m = IstMoment.at(instant);
  return '${summaryDayLabel(m.date)}, ${clock12(m.minutes)}';
}

double? _num(Object? v) {
  if (v is num) return v.toDouble();
  // A push carries every value as a string.
  if (v is String) return double.tryParse(v);
  return null;
}

DateTime? _instant(Object? v) =>
    v is String ? DateTime.tryParse(v)?.toUtc() : null;

double _paisa(double v) => (v * 100).roundToDouble() / 100;

class TradeSummaryNote {
  const TradeSummaryNote({
    required this.date,
    required this.start,
    required this.end,
    required this.realizedGross,
    required this.charges,
    required this.realizedNet,
    this.unrealized,
    required this.fills,
    this.realizedPositions,
  });

  /// The summary's IST date, "2026-12-01".
  final String date;

  /// The trades it covers: filled in [start, end) (UTC).
  final DateTime start;
  final DateTime end;

  /// Realised P&L before charges, the charges, and realised net.
  final double realizedGross;
  final double charges;
  final double realizedNet;

  /// Open positions at the cut-off, when the server could price them (it
  /// can't yet: null, and the screen leaves the line out).
  final double? unrealized;

  /// Fills in the window, and positions that closed (part of) a position.
  final int fills;
  final int? realizedPositions;

  /// From a notification's data (numbers) or a push's (strings); null when
  /// it isn't a summary's.
  static TradeSummaryNote? tryParse(Object? data) {
    if (data is! Map) return null;
    final date = data['date'];
    final start = _instant(data['start']);
    final end = _instant(data['end']);
    final gross = _num(data['realizedGross']);
    final charges = _num(data['charges']);
    if (!isYmd(date) ||
        start == null ||
        end == null ||
        !start.isBefore(end) ||
        gross == null ||
        charges == null) {
      return null;
    }
    return TradeSummaryNote(
      date: date as String,
      start: start,
      end: end,
      realizedGross: gross,
      charges: charges,
      realizedNet: _num(data['realizedNet']) ?? _paisa(gross - charges),
      unrealized: _num(data['unrealized']),
      fills: _num(data['fills'])?.toInt() ?? 0,
      realizedPositions: _num(data['realizedPositions'])?.toInt(),
    );
  }

  bool get hasUnrealized => unrealized != null;

  /// The split for core/pnl.dart's rows: realised, charges, net realised
  /// (and unrealised when the server had it).
  PnlBreakdown get breakdown => PnlBreakdown(
    realizedGross: realizedGross,
    charges: charges,
    realizedNet: realizedNet,
    unrealized: unrealized ?? 0,
    exact: true,
  );

  /// "Tue 1 Dec".
  String get dayLabel => summaryDayLabel(date);

  /// "Trades from Mon 30 Nov, 4:00 pm to Tue 1 Dec, 4:00 pm IST".
  String get windowLabel =>
      'Trades from ${istMomentLabel(start)} to ${istMomentLabel(end)} IST';
}
