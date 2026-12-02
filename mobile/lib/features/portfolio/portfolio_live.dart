import '../../core/pnl.dart';
import '../../data/models/portfolio.dart';
import '../../data/models/tick.dart';
import '../../widgets/fno_badge.dart';
import '../ticks/ticks_service.dart';

/// Tick-map key for a position (`${exchange}:${symboltoken}` — matches
/// [Tick.key]). Token-based, so it's correct for both cash and F&O.
String tickKeyForPosition(PortfolioPosition p) =>
    '${p.exchange}:${p.symboltoken}';

/// Live-feed subscription for a holding. Derivative contracts (NFO/BFO, and
/// MCX/CDS commodities & currency) must be addressed by their
/// `tradingsymbol` — the underlying name ("NIFTY", "GOLD") doesn't resolve
/// to a contract. Cash equity uses its plain symbol. Either way the streamed
/// tick is keyed by exchange:token, so it matches [tickKeyForPosition].
TickSubscription subForPosition(PortfolioPosition p) {
  return TickSubscription(
    symbol: isFnoExchange(p.exchange) ? p.tradingsymbol : p.symbol,
    exchange: p.exchange,
  );
}

/// A position's values overlaid with the latest live LTP (when present);
/// current value and unrealised P&L are recomputed so the holding moves
/// continuously while the market is open, without re-hitting the API.
/// Unrealised always comes from the one shared formula, [unrealizedPnl].
class LivePosition {
  final double? ltp;
  final double currentValue;
  final double unrealizedPnL;
  final double unrealizedPnLPct;

  /// Signed amount this position adds to total equity beyond the wallet:
  /// market value for cash longs, −market value for shorts, and only the
  /// P&L for margined futures (their margin never left the balance).
  final double equityContribution;

  /// This position's realised / charges / net split with the live
  /// unrealised figure.
  final PnlBreakdown pnl;

  const LivePosition(
    this.ltp,
    this.currentValue,
    this.unrealizedPnL,
    this.unrealizedPnLPct,
    this.equityContribution, [
    this.pnl = PnlBreakdown.zero,
  ]);

  factory LivePosition.of(PortfolioPosition p, double? liveLtp) {
    final ltp = liveLtp ?? p.ltp;
    final absQty = p.quantity.abs();
    final isShort = p.quantity < 0;
    if (ltp == null) {
      final equity = p.leveraged && !isShort
          ? p.unrealizedPnL
          : (isShort ? -p.currentValue : p.currentValue);
      return LivePosition(
        null,
        p.currentValue,
        p.unrealizedPnL,
        p.unrealizedPnLPct,
        equity,
        p.pnl.withUnrealized(p.unrealizedPnL),
      );
    }
    final pnl =
        unrealizedPnl(avgPrice: p.avgPrice, ltp: ltp, quantity: p.quantity);
    final live = p.pnl.withUnrealized(pnl);
    if (p.leveraged && !isShort) {
      final pct = p.margin > 0 ? (pnl / p.margin) * 100 : 0.0;
      return LivePosition(ltp, p.margin + pnl, pnl, pct, pnl, live);
    }
    final invested = p.invested;
    final currentAbs = ltp * absQty;
    final pct = invested > 0 ? (pnl / invested) * 100 : 0.0;
    return LivePosition(
      ltp,
      currentAbs,
      pnl,
      pct,
      isShort ? -currentAbs : currentAbs,
      live,
    );
  }
}

/// Live-overlaid totals for the equity hero / home strip. Cost basis
/// (invested) doesn't move; equity = cash + each position's contribution.
/// [pnl] is the whole book's split (all time) with the live unrealised.
typedef LiveSummary = ({
  double totalEquity,
  double unrealizedPnL,
  double invested,
  PnlBreakdown pnl,
});

LiveSummary liveSummaryOf(PortfolioSnapshot snap, Map<String, Tick> ticks) {
  double equity = snap.wallet.balance;
  double unrealized = 0;
  for (final p in snap.positions) {
    final live = LivePosition.of(p, ticks[tickKeyForPosition(p)]?.ltp);
    equity += live.equityContribution;
    unrealized += live.unrealizedPnL;
  }
  return (
    totalEquity: equity,
    unrealizedPnL: unrealized,
    invested: snap.summary.invested,
    pnl: snap.summary.pnl.withUnrealized(unrealized),
  );
}
