import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../data/api_client.dart';
import '../../data/models/tournament.dart';

/// Hosted tournaments (`/tournaments`): the lists, one by its code, the
/// detail with its leaderboard, joining, leaving and the certificate.
class TournamentsRepository {
  TournamentsRepository(this._dio);
  final Dio _dio;

  /// Public tournaments: live, upcoming and recently ended.
  Future<List<TournamentSummary>> listPublic() async {
    final res = await _dio.get<Map<String, dynamic>>('/tournaments/public');
    return _list(res.data);
  }

  /// The tournaments the person joined, newest first, with their standing.
  Future<List<TournamentSummary>> listMine() async {
    final res = await _dio.get<Map<String, dynamic>>('/tournaments/mine');
    return _list(res.data);
  }

  /// A tournament by its joining code, with its rules, to look at before
  /// joining. A 404 means no tournament has that code.
  Future<TournamentDetail> byCode(String code) async {
    final res = await _dio.get<Map<String, dynamic>>(
      '/tournaments/code/${Uri.encodeComponent(code)}',
    );
    return TournamentDetail.fromJson(res.data!, preview: true);
  }

  /// The tournament, its rules and its leaderboard. Private ones answer 403
  /// until the person has joined.
  Future<TournamentDetail> detail(String id) async {
    final res = await _dio.get<Map<String, dynamic>>('/tournaments/$id');
    return TournamentDetail.fromJson(res.data!);
  }

  /// Joins: [code] for a private tournament, [answer] to the organizer's
  /// question. Answers the detail.
  Future<TournamentDetail> join(
    String id, {
    String? code,
    String? answer,
  }) async {
    final res = await _dio.post<Map<String, dynamic>>(
      '/tournaments/$id/join',
      data: {
        'code': ?code,
        if (answer != null && answer.trim().isNotEmpty) 'answer': answer.trim(),
        'acceptRules': true,
      },
    );
    return TournamentDetail.fromJson(res.data!);
  }

  Future<void> leave(String id) async {
    await _dio.post<Map<String, dynamic>>('/tournaments/$id/leave');
  }

  /// Puts [name] on the person's certificate. The server allows a few
  /// changes, and says so in words when they're used up.
  Future<TournamentCertificate> renameCertificate(
    String id,
    String name,
  ) async {
    final res = await _dio.post<Map<String, dynamic>>(
      '/tournaments/$id/certificate/name',
      data: {'name': name},
    );
    final c = TournamentCertificate.tryParse(res.data?['certificate']);
    if (c == null) throw StateError('No certificate came back');
    return c;
  }

  static List<TournamentSummary> _list(Map<String, dynamic>? data) => [
    for (final t in (data?['tournaments'] as List?) ?? const [])
      if (t is Map) TournamentSummary.fromJson(Map<String, dynamic>.from(t)),
  ];
}

final tournamentsRepositoryProvider = Provider<TournamentsRepository>((ref) {
  return TournamentsRepository(ref.watch(apiClientProvider).dio);
});

/// Public tournaments for the Tournaments tab.
final publicTournamentsProvider =
    FutureProvider.autoDispose<List<TournamentSummary>>((ref) {
      return ref.watch(tournamentsRepositoryProvider).listPublic();
    });

/// The tournaments the person joined.
final myTournamentsProvider =
    FutureProvider.autoDispose<List<TournamentSummary>>((ref) {
      return ref.watch(tournamentsRepositoryProvider).listMine();
    });

/// One tournament with its leaderboard.
final tournamentDetailProvider = FutureProvider.autoDispose
    .family<TournamentDetail, String>((ref, id) {
      return ref.watch(tournamentsRepositoryProvider).detail(id);
    });

/// Reloads every tournament list and [id]'s detail (after joining or
/// leaving).
void refreshTournaments(WidgetRef ref, [String? id]) {
  ref
    ..invalidate(publicTournamentsProvider)
    ..invalidate(myTournamentsProvider);
  if (id != null) ref.invalidate(tournamentDetailProvider(id));
}
