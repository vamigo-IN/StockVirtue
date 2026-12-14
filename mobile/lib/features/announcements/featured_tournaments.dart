import '../../data/models/tournament.dart';

/// At most this many tournaments ride in the Home banner.
const kBannerTournaments = 2;

/// Public tournaments anyone can join now, for the Home banner: joining is
/// open, there's room, and this person isn't in it yet. Live ones first,
/// then the soonest to start.
List<TournamentSummary> bannerTournaments(List<TournamentSummary> all) {
  bool joinable(TournamentSummary t) =>
      t.isPublic &&
      t.joinOpen &&
      !t.joined &&
      !t.isFull &&
      (t.phase == TournamentPhase.live || t.phase == TournamentPhase.upcoming);
  int live(TournamentSummary t) => t.phase == TournamentPhase.live ? 0 : 1;
  final open = all.where(joinable).toList()
    ..sort((a, b) {
      final first = live(a) - live(b);
      return first != 0 ? first : a.startsAt.compareTo(b.startsAt);
    });
  return open.take(kBannerTournaments).toList();
}

/// What closing a tournament's banner remembers (DismissedBanners): it
/// comes back once the tournament moves on (when it starts).
String tournamentDismissKey(TournamentSummary t) => 't:${t.id}:${t.phase.name}';
