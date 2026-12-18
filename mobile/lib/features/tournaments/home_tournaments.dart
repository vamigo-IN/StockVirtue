import '../../data/models/tournament.dart';

/// At most this many of the person's tournaments show on Home.
const kHomeTournaments = 3;

/// The hosted tournaments Home shows this person: the ones they're still in
/// that haven't ended. Live ones first (ending soonest), then the soonest
/// to start.
List<TournamentSummary> homeTournaments(List<TournamentSummary> mine) {
  bool current(TournamentSummary t) =>
      t.inIt &&
      (t.phase == TournamentPhase.live || t.phase == TournamentPhase.upcoming);
  bool live(TournamentSummary t) => t.phase == TournamentPhase.live;
  final list = mine.where(current).toList()
    ..sort((a, b) {
      if (live(a) != live(b)) return live(a) ? -1 : 1;
      return live(a)
          ? a.endsAt.compareTo(b.endsAt)
          : a.startsAt.compareTo(b.startsAt);
    });
  return list.take(kHomeTournaments).toList();
}

/// What closing a tournament's card before it starts remembers
/// (dismissedBannersProvider): the card is back when the tournament starts.
/// Apart from the key of the banner that invited them to join.
String myTournamentDismissKey(TournamentSummary t) =>
    'my:${t.id}:${t.phase.name}';

/// Closed, the tip on joining with an organizer's code stays away this long.
const kJoinTipRest = Duration(days: 30);

const _joinTipPrefix = 'jointip:';

/// What closing the tip at [at] remembers.
String joinTipKey(DateTime at) =>
    '$_joinTipPrefix${at.toUtc().toIso8601String()}';

/// Whether the tip was closed less than [kJoinTipRest] ago.
bool joinTipResting(Iterable<String> closed, DateTime now) {
  for (final key in closed) {
    if (!key.startsWith(_joinTipPrefix)) continue;
    final at = DateTime.tryParse(key.substring(_joinTipPrefix.length));
    if (at != null && now.difference(at) < kJoinTipRest) return true;
  }
  return false;
}
