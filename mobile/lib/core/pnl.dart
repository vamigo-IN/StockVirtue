/// The broker-style P&L split, shared by every screen. Mirrors the server's
/// centralised calculation (backend/src/pnl):
///
///   realised (gross)   P&L of what was closed, before charges
///   charges            brokerage, STT, exchange + SEBI fees, stamp duty, GST:
///                      each fill once
///   realised (net)     realised gross − charges
///   unrealised         (last price − average) × open quantity, signed by
///                      side; gross (exit charges haven't happened)
///   net incl. open     realised net + unrealised
///
/// The app computes only the unrealised part itself, from live ticks, with
/// [unrealizedPnl]; everything else comes from the server.
library;

import 'money_format.dart';

/// Unrealised P&L of an open position: (last − average) × quantity, with the
/// quantity signed (negative = short), so a short gains when the price
/// falls. Margined futures longs use the same formula.
double unrealizedPnl({
  required double avgPrice,
  required double ltp,
  required int quantity,
}) =>
    (ltp - avgPrice) * quantity;

/// Rupees rounded to the paisa, so sums of server figures compare cleanly.
double _paisa(double v) => (v * 100).roundToDouble() / 100;

double? _num(Object? v) => v is num ? v.toDouble() : null;

/// Realised / charges / net realised / unrealised for a scope (the whole
/// book, one position, a day).
///
/// [exact] is false when it was rebuilt from an older server's fields: then
/// [realizedGross] is the server's old "realised" figure (already net of the
/// closing charges) and [realizedNet] is unknown (null): subtracting the
/// charges from it again would count the closing charges twice.
class PnlBreakdown {
  final double realizedGross;
  final double? charges;
  final double? realizedNet;
  final double unrealized;
  final bool exact;

  const PnlBreakdown({
    required this.realizedGross,
    required this.charges,
    required this.realizedNet,
    required this.unrealized,
    required this.exact,
  });

  static const zero = PnlBreakdown(
    realizedGross: 0,
    charges: 0,
    realizedNet: 0,
    unrealized: 0,
    exact: true,
  );

  /// Net P&L incl. open positions: realised net + unrealised (null when the
  /// realised net is unknown).
  double? get net => realizedNet == null ? null : _paisa(realizedNet! + unrealized);

  /// The server's `pnl` object, or null when it didn't send one.
  static PnlBreakdown? tryParse(Object? json) {
    if (json is! Map) return null;
    final gross = _num(json['realizedGross']);
    final charges = _num(json['charges']);
    if (gross == null || charges == null) return null;
    return PnlBreakdown(
      realizedGross: gross,
      charges: charges,
      realizedNet: _num(json['realizedNet']) ?? _paisa(gross - charges),
      unrealized: _num(json['unrealized']) ?? 0,
      exact: true,
    );
  }

  /// From an older server that only sent `realizedPnL`/`totalRealizedPnL`
  /// (net of the closing charges only) and maybe `totalFeesPaid`.
  factory PnlBreakdown.legacy({
    required double realized,
    double? charges,
    double unrealized = 0,
  }) =>
      PnlBreakdown(
        realizedGross: realized,
        charges: charges,
        realizedNet: null,
        unrealized: unrealized,
        exact: false,
      );

  /// The same split with a live unrealised figure (ticks).
  PnlBreakdown withUnrealized(double value) => PnlBreakdown(
        realizedGross: realizedGross,
        charges: charges,
        realizedNet: realizedNet,
        unrealized: value,
        exact: exact,
      );

  /// Round-trips through the offline cache. A legacy split isn't written,
  /// so a cached snapshot re-reads its old fields the same way.
  Map<String, dynamic>? toJson() => exact
      ? {
          'realizedGross': realizedGross,
          'charges': charges,
          'realizedNet': realizedNet,
          'unrealized': unrealized,
          'net': net,
        }
      : null;

  @override
  bool operator ==(Object other) =>
      other is PnlBreakdown &&
      other.realizedGross == realizedGross &&
      other.charges == charges &&
      other.realizedNet == realizedNet &&
      other.unrealized == unrealized &&
      other.exact == exact;

  @override
  int get hashCode =>
      Object.hash(realizedGross, charges, realizedNet, unrealized, exact);
}

/// One fill's own P&L (trade history): what it closed, before charges, and
/// its charges. Null on orders that didn't fill, or from an older server.
class FillPnl {
  final int closedQuantity;
  final double? entryPrice;
  final double realizedGross;
  final double charges;
  final double realizedNet;

  const FillPnl({
    required this.closedQuantity,
    required this.entryPrice,
    required this.realizedGross,
    required this.charges,
    required this.realizedNet,
  });

  /// Did this fill close (part of) a position?
  bool get closed => closedQuantity > 0;

  static FillPnl? tryParse(Object? json) {
    if (json is! Map) return null;
    final gross = _num(json['realizedGross']);
    final charges = _num(json['charges']);
    if (gross == null || charges == null) return null;
    return FillPnl(
      closedQuantity: _num(json['closedQuantity'])?.toInt() ?? 0,
      entryPrice: _num(json['entryPrice']),
      realizedGross: gross,
      charges: charges,
      realizedNet: _num(json['realizedNet']) ?? _paisa(gross - charges),
    );
  }

  Map<String, dynamic> toJson() => {
        'closedQuantity': closedQuantity,
        'entryPrice': entryPrice,
        'realizedGross': realizedGross,
        'charges': charges,
        'realizedNet': realizedNet,
      };
}

/// A period's P&L from `GET /portfolio/pnl` (e.g. today): realised before
/// charges, charges and net realised of its fills.
class PeriodPnl {
  final double realizedGross;
  final double charges;
  final double realizedNet;
  final int fills;

  const PeriodPnl({
    required this.realizedGross,
    required this.charges,
    required this.realizedNet,
    required this.fills,
  });

  static PeriodPnl? tryParse(Object? json) {
    if (json is! Map) return null;
    final gross = _num(json['realizedGross']);
    final charges = _num(json['charges']);
    if (gross == null || charges == null) return null;
    return PeriodPnl(
      realizedGross: gross,
      charges: charges,
      realizedNet: _num(json['realizedNet']) ?? _paisa(gross - charges),
      fills: _num(json['fills'])?.toInt() ?? 0,
    );
  }
}

// ─── Display ──────────────────────────────────────────────────────────────

enum PnlRowKind { realizedGross, charges, realizedNet, unrealized, net }

/// One line of a P&L breakdown: same labels, order and signs on every
/// screen (gross first, then charges, then net).
class PnlRow {
  final PnlRowKind kind;
  final String label;
  final double value;

  const PnlRow(this.kind, this.label, this.value);

  /// Charges are shown as a deduction ("-₹60.00"), never as a P&L.
  bool get isCharge => kind == PnlRowKind.charges;

  /// "+₹1,240.00" / "-₹310.00"; charges always with a minus.
  String get text => isCharge ? chargesText(value) : pnlText(value);
}

/// "+₹1,240.00" / "-₹310.00".
String pnlText(double v) => formatInr(v, sign: true);

/// A charge as the deduction it is: "-₹60.00" (₹0.00 when none).
String chargesText(double charges) =>
    charges == 0 ? formatInr(0) : formatInr(-charges.abs(), sign: true);

/// The breakdown as rows. With [includeOpen], the unrealised P&L and the
/// net incl. open (labelled with its parts) follow the realised lines.
///
/// From an older server ([PnlBreakdown.exact] false) the realised figure
/// already has the closing charges taken off, so it keeps its old label and
/// no net line is derived from it (that would count those charges twice).
List<PnlRow> pnlRows(PnlBreakdown p, {bool includeOpen = true}) {
  if (!p.exact) {
    return [
      PnlRow(PnlRowKind.realizedGross, 'Realized P&L (lifetime)',
          p.realizedGross),
      if (p.charges != null)
        PnlRow(PnlRowKind.charges, 'Brokerage & taxes paid', p.charges!),
      if (includeOpen)
        PnlRow(PnlRowKind.unrealized, 'Unrealized P&L (open)', p.unrealized),
    ];
  }
  return [
    PnlRow(PnlRowKind.realizedGross, 'Realized P&L (before charges)',
        p.realizedGross),
    PnlRow(PnlRowKind.charges, 'Charges & taxes', p.charges ?? 0),
    PnlRow(PnlRowKind.realizedNet, 'Net realized P&L', p.realizedNet ?? 0),
    if (includeOpen) ...[
      PnlRow(PnlRowKind.unrealized, 'Unrealized P&L (open)', p.unrealized),
      PnlRow(PnlRowKind.net, 'Net P&L (realized net + unrealized)', p.net ?? 0),
    ],
  ];
}
