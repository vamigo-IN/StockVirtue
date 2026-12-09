import 'package:flutter_riverpod/flutter_riverpod.dart';

/// A hosted tournament's trading account, while someone trades in it.
///
/// Joining a hosted tournament gives the person a separate account holding
/// the tournament's capital. While it is the active account, every orders,
/// portfolio and wallet call carries [tradingAccountHeader] with the
/// tournament's id, and the server acts on that account instead of their
/// own. Everything else (market data, rooms, the leaderboard) is unchanged.
class TournamentAccount {
  const TournamentAccount({
    required this.tournamentId,
    required this.name,
    required this.capital,
    required this.startsAt,
    required this.endsAt,
    this.segmentLabels = const [],
  });

  final String tournamentId;
  final String name;

  /// The starting capital, in rupees.
  final double capital;
  final DateTime startsAt;
  final DateTime endsAt;

  /// The markets the tournament allows ("Stocks", "F&O", …).
  final List<String> segmentLabels;
}

/// Which account orders, portfolio and wallet calls act on: null is the
/// person's own account. Kept in memory only, so the app always opens on
/// the person's own account.
class TradingAccountController extends Notifier<TournamentAccount?> {
  @override
  TournamentAccount? build() => null;

  void enter(TournamentAccount account) => state = account;

  void leave() => state = null;

  /// Leaves [tournamentId]'s account if it is the active one.
  void leaveIf(String tournamentId) {
    if (state?.tournamentId == tournamentId) state = null;
  }
}

final tradingAccountProvider =
    NotifierProvider<TradingAccountController, TournamentAccount?>(
      TradingAccountController.new,
    );

/// The active tournament's id (null for the person's own account). The
/// orders, portfolio and analytics repositories watch it, so everything
/// built on them reloads when the account changes.
final tradingAccountIdProvider = Provider<String?>(
  (ref) => ref.watch(tradingAccountProvider)?.tournamentId,
);

/// The header that picks the account; "main" is the person's own.
const tradingAccountHeader = 'x-sv-account';

/// The server's codes for "this tournament account can't be used": the
/// person left or was removed, or trading in it is closed.
const tournamentAccountGone = 'tournament_account_gone';
const tournamentTradingClosed = 'tournament_trading_closed';

final _tradingPath = RegExp(r'^/?(orders|portfolio|wallet)(?:[/?]|$)');

/// Whether a request to [path] acts on the trading account.
bool isTradingPath(String path) => _tradingPath.hasMatch(path);

/// The suffix that keeps a tournament account's cached responses apart from
/// the person's own ('' for their own account).
String accountCacheSuffix(String? tournamentId) =>
    tournamentId == null ? '' : '@$tournamentId';
