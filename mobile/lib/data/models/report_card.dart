/// The weekly report card (`GET /report-card`): how a week of trading went.
library;

/// The server's name for its notification.
const reportCardKind = 'report-card';

/// How long a group of trades was held, on average.
class HeldTime {
  const HeldTime({required this.trades, required this.average});

  final int trades;
  final Duration average;

  static HeldTime? tryParse(Object? json) => json is Map
      ? HeldTime(
          trades: _int(json['trades']),
          average: Duration(seconds: _int(json['seconds'])),
        )
      : null;
}

/// A trade the week closed, from its first fill until it was flat again (or
/// the part of it closed in the week).
class ReportTrade {
  const ReportTrade({
    required this.symbol,
    required this.tradingsymbol,
    required this.exchange,
    this.intraday = false,
    this.short = false,
    required this.quantity,
    required this.entryPrice,
    required this.exitPrice,
    required this.net,
    required this.held,
    required this.closedAt,
  });

  final String symbol;
  final String tradingsymbol;
  final String exchange;
  final bool intraday;

  /// Sold first, bought back later.
  final bool short;
  final int quantity;
  final double entryPrice;
  final double exitPrice;

  /// After its own charges, those of its entries included.
  final double net;
  final Duration held;
  final DateTime closedAt;

  static ReportTrade? tryParse(Object? json) {
    if (json is! Map) return null;
    final symbol = json['symbol'];
    final closedAt = DateTime.tryParse('${json['closedAt']}');
    if (symbol is! String || closedAt == null) return null;
    return ReportTrade(
      symbol: symbol,
      tradingsymbol: '${json['tradingsymbol'] ?? symbol}',
      exchange: '${json['exchange'] ?? ''}',
      intraday: json['product'] == 'INTRADAY',
      short: json['direction'] == 'short',
      quantity: _int(json['quantity']),
      entryPrice: _double(json['entryPrice']),
      exitPrice: _double(json['exitPrice']),
      net: _double(json['net']),
      held: Duration(seconds: _int(json['heldSeconds'])),
      closedAt: closedAt,
    );
  }
}

/// What the card has of the week before, to compare with.
class ReportWeekBefore {
  const ReportWeekBefore({
    required this.net,
    required this.trades,
    this.winRate,
    this.withStop = 0,
    this.held,
  });

  final double net;
  final int trades;

  /// Null when it closed no trade.
  final int? winRate;
  final int withStop;
  final HeldTime? held;

  static ReportWeekBefore? tryParse(Object? json) => json is Map
      ? ReportWeekBefore(
          net: _double(json['net']),
          trades: _int(json['trades']),
          winRate: (json['winRate'] as num?)?.round(),
          withStop: _int(json['withStop']),
          held: HeldTime.tryParse(json['held']),
        )
      : null;
}

class ReportCard {
  const ReportCard({
    required this.week,
    required this.from,
    required this.to,
    this.running = false,
    this.earlier,
    this.later,
    this.orders = 0,
    this.net = 0,
    this.gross = 0,
    this.charges = 0,
    this.dividends = 0,
    this.trades = 0,
    this.won = 0,
    this.winRate,
    this.best,
    this.worst,
    this.held,
    this.sameDay,
    this.longer,
    this.withStop = 0,
    this.before,
  });

  /// The week's Saturday, "2026-12-19": how the server names it.
  final String week;

  /// Its first and last trading day.
  final String from;
  final String to;

  /// Still running: the numbers are so far.
  final bool running;

  /// The weeks next to it; null at the first trade, and after this week.
  final String? earlier;
  final String? later;

  /// Orders filled.
  final int orders;

  /// Realised P&L after and before charges, as everywhere in the app.
  final double net;
  final double gross;
  final double charges;

  /// Part of [gross].
  final double dividends;

  /// Trades closed, and those that made money after their charges.
  final int trades;
  final int won;
  final int? winRate;

  final ReportTrade? best;

  /// Null when the week closed a single trade.
  final ReportTrade? worst;

  /// The average of all trades, and of those closed on the day they were
  /// opened apart from those held longer.
  final HeldTime? held;
  final HeldTime? sameDay;
  final HeldTime? longer;

  /// Trades that had a stop-loss waiting at some time before their exit.
  final int withStop;

  final ReportWeekBefore? before;

  factory ReportCard.fromJson(Map<String, dynamic> json) => ReportCard(
    week: json['week'] as String,
    from: json['from'] as String,
    to: json['to'] as String,
    running: json['running'] == true,
    earlier: json['earlier'] as String?,
    later: json['later'] as String?,
    orders: _int(json['orders']),
    net: _double(json['net']),
    gross: _double(json['gross']),
    charges: _double(json['charges']),
    dividends: _double(json['dividends']),
    trades: _int(json['trades']),
    won: _int(json['won']),
    winRate: (json['winRate'] as num?)?.round(),
    best: ReportTrade.tryParse(json['best']),
    worst: ReportTrade.tryParse(json['worst']),
    held: HeldTime.tryParse(json['held']),
    sameDay: HeldTime.tryParse(json['sameDay']),
    longer: HeldTime.tryParse(json['longer']),
    withStop: _int(json['withStop']),
    before: ReportWeekBefore.tryParse(json['before']),
  );
}

int _int(Object? v) => v is num ? v.toInt() : 0;
double _double(Object? v) => v is num ? v.toDouble() : 0;
