import '../../core/pnl.dart';

/// One row in the per-symbol P&L list: one position (exchange + contract +
/// product). Mirrors the SymbolPnL DTO on the backend.
class SymbolPnL {
  final String symbol;
  final String exchange;

  /// The contract and product (null from an older server, which grouped an
  /// underlying's contracts together).
  final String? tradingsymbol;
  final String? product;
  final double invested;

  /// Realised P&L: before charges from a current server (see [pnl]); from
  /// an older one, net of the closing fills' charges only.
  final double realizedPnL;
  final int openQty;
  final double avgPrice;
  final double? currentValue;
  final double totalPnL;
  final int trades;

  /// Charges and taxes on this position's fills.
  final double fees;

  /// Realised before charges, charges and net realised (not priced:
  /// unrealised is 0 here). Legacy (not exact) from an older server.
  final PnlBreakdown pnl;

  const SymbolPnL({
    required this.symbol,
    required this.exchange,
    required this.invested,
    required this.realizedPnL,
    required this.openQty,
    required this.avgPrice,
    required this.currentValue,
    required this.totalPnL,
    required this.trades,
    required this.fees,
    required this.pnl,
    this.tradingsymbol,
    this.product,
  });

  factory SymbolPnL.fromJson(Map<String, dynamic> json) => SymbolPnL(
        symbol: json['symbol'] as String,
        exchange: json['exchange'] as String,
        tradingsymbol: json['tradingsymbol'] as String?,
        product: json['product'] as String?,
        invested: (json['invested'] as num).toDouble(),
        realizedPnL: (json['realizedPnL'] as num).toDouble(),
        openQty: (json['openQty'] as num).toInt(),
        avgPrice: (json['avgPrice'] as num).toDouble(),
        currentValue: (json['currentValue'] as num?)?.toDouble(),
        totalPnL: (json['totalPnL'] as num).toDouble(),
        trades: (json['trades'] as num).toInt(),
        fees: (json['fees'] as num).toDouble(),
        pnl: PnlBreakdown.tryParse(json['pnl']) ??
            PnlBreakdown.legacy(
              realized: (json['realizedPnL'] as num).toDouble(),
              charges: (json['fees'] as num).toDouble(),
            ),
      );
}

/// Risk metrics derived from the trailing snapshot curve.
class RiskMetrics {
  final int points;
  final double totalReturnPct;
  final double annualisedVolPct;
  final double sharpe;
  final double sortino;
  final double maxDrawdownPct;
  final double cagrPct;
  final double? beta;

  const RiskMetrics({
    required this.points,
    required this.totalReturnPct,
    required this.annualisedVolPct,
    required this.sharpe,
    required this.sortino,
    required this.maxDrawdownPct,
    required this.cagrPct,
    required this.beta,
  });

  factory RiskMetrics.fromJson(Map<String, dynamic> json) => RiskMetrics(
        points: (json['points'] as num).toInt(),
        totalReturnPct: (json['totalReturnPct'] as num).toDouble(),
        annualisedVolPct: (json['annualisedVolPct'] as num).toDouble(),
        sharpe: (json['sharpe'] as num).toDouble(),
        sortino: (json['sortino'] as num).toDouble(),
        maxDrawdownPct: (json['maxDrawdownPct'] as num).toDouble(),
        cagrPct: (json['cagrPct'] as num).toDouble(),
        beta: (json['beta'] as num?)?.toDouble(),
      );
}

class CapGainRow {
  final String symbol;
  final String exchange;
  final int quantity;
  final String buyDate;
  final String sellDate;
  final double buyPrice;
  final double sellPrice;
  final double gain;
  /// "SHORT" | "LONG".
  final String term;

  /// Bonus shares: for tax they cost nothing, and count from their ex-date.
  final bool bonus;

  const CapGainRow({
    required this.symbol,
    required this.exchange,
    required this.quantity,
    required this.buyDate,
    required this.sellDate,
    required this.buyPrice,
    required this.sellPrice,
    required this.gain,
    required this.term,
    this.bonus = false,
  });

  factory CapGainRow.fromJson(Map<String, dynamic> json) => CapGainRow(
        symbol: json['symbol'] as String,
        exchange: json['exchange'] as String,
        quantity: (json['quantity'] as num).toInt(),
        buyDate: json['buyDate'] as String,
        sellDate: json['sellDate'] as String,
        buyPrice: (json['buyPrice'] as num).toDouble(),
        sellPrice: (json['sellPrice'] as num).toDouble(),
        gain: (json['gain'] as num).toDouble(),
        term: json['term'] as String,
        bonus: json['bonus'] as bool? ?? false,
      );
}

class CapGainsReport {
  final List<CapGainRow> rows;
  final double shortTermTotal;
  final double longTermTotal;
  final double total;
  final String? from;
  final String to;

  /// A bonus issue is in it, so it can differ a lot from the P&L for a time.
  final bool bonusShares;

  const CapGainsReport({
    required this.rows,
    required this.shortTermTotal,
    required this.longTermTotal,
    required this.total,
    required this.from,
    required this.to,
    this.bonusShares = false,
  });

  factory CapGainsReport.fromJson(Map<String, dynamic> json) => CapGainsReport(
        rows: ((json['rows'] as List?) ?? const [])
            .cast<Map<String, dynamic>>()
            .map(CapGainRow.fromJson)
            .toList(),
        shortTermTotal: (json['shortTermTotal'] as num).toDouble(),
        longTermTotal: (json['longTermTotal'] as num).toDouble(),
        total: (json['total'] as num).toDouble(),
        from: json['from'] as String?,
        to: json['to'] as String,
        bonusShares: json['bonusShares'] as bool? ?? false,
      );
}
