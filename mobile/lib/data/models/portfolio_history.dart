/// One snapshot row from `GET /portfolio/history`. The backend writes one
/// of these per user per IST trading day at 00:05 IST.
class PortfolioHistoryPoint {
  /// "YYYY-MM-DD" in IST.
  final String asOfDate;
  final double totalEquity;
  final double invested;
  final double realizedPnL;
  final double unrealizedPnL;
  final double balance;
  final double marginReserved;

  /// Bonus credits (referrals, promos) received by the time of this point,
  /// and the trading P&L to date (equity − starting balance − credits).
  /// Null from an older server.
  final double? credits;
  final double? tradingPnL;

  const PortfolioHistoryPoint({
    required this.asOfDate,
    required this.totalEquity,
    required this.invested,
    required this.realizedPnL,
    required this.unrealizedPnL,
    required this.balance,
    required this.marginReserved,
    this.credits,
    this.tradingPnL,
  });

  DateTime get date => DateTime.parse(asOfDate);

  factory PortfolioHistoryPoint.fromJson(Map<String, dynamic> json) =>
      PortfolioHistoryPoint(
        asOfDate: json['asOfDate'] as String,
        totalEquity: (json['totalEquity'] as num).toDouble(),
        invested: (json['invested'] as num).toDouble(),
        realizedPnL: (json['realizedPnL'] as num).toDouble(),
        unrealizedPnL: (json['unrealizedPnL'] as num).toDouble(),
        balance: (json['balance'] as num).toDouble(),
        marginReserved: (json['marginReserved'] as num).toDouble(),
        credits: (json['credits'] as num?)?.toDouble(),
        tradingPnL: (json['tradingPnL'] as num?)?.toDouble(),
      );
}

class PortfolioHistory {
  final List<PortfolioHistoryPoint> points;
  final DateTime? fetchedAt;

  const PortfolioHistory({required this.points, required this.fetchedAt});

  /// Whether the server set bonus credits apart (an older one doesn't).
  bool get tradingOnly =>
      points.isNotEmpty && points.every((p) => p.credits != null);

  /// The equity curve for P&L: each point's equity less the bonus credits
  /// received since the first point, so only trading moves it (as rooms
  /// and the leaderboard measure returns). Day-over-day changes, the
  /// period's change, drawdown, best and worst day all come from this.
  /// From an older server: the equity as it was.
  List<double> get tradingCurve {
    if (!tradingOnly) return [for (final p in points) p.totalEquity];
    final base = points.first.credits!;
    return [for (final p in points) p.totalEquity - (p.credits! - base)];
  }

  /// Bonus credits received between the first and the last point: left
  /// out of the P&L above (0 when none, or from an older server).
  double get creditsExcluded => tradingOnly && points.length > 1
      ? points.last.credits! - points.first.credits!
      : 0;

  factory PortfolioHistory.fromJson(Map<String, dynamic> json) =>
      PortfolioHistory(
        points: (json['points'] as List)
            .cast<Map<String, dynamic>>()
            .map(PortfolioHistoryPoint.fromJson)
            .toList(),
        fetchedAt: DateTime.tryParse(json['fetchedAt'] as String? ?? ''),
      );
}
