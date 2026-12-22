import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/app_front.dart';
import '../../data/api_client.dart';
import '../../data/models/challenge.dart';
import '../auth/auth_controller.dart';

/// The daily challenge (`/challenge/daily`): the question, answering it, the
/// month's board, its notifications and the bonus wallet.
class ChallengeRepository {
  ChallengeRepository(this._dio);
  final Dio _dio;

  /// Null while the challenge is switched off, and on a server from before
  /// the question bank (404).
  Future<Challenge?> load() async {
    try {
      final res = await _dio.get<Map<String, dynamic>>('/challenge/daily');
      return Challenge.tryParse(res.data, DateTime.now());
    } on DioException catch (e) {
      if (e.response?.statusCode == 404) return null;
      rethrow;
    }
  }

  /// Answers [day]'s question with option [pick], or changes the answer.
  /// After the lock the server refuses, in words.
  Future<Challenge?> answer(String day, int pick) async {
    final res = await _dio.post<Map<String, dynamic>>(
      '/challenge/daily/answer',
      data: {'day': day, 'pick': pick},
    );
    return Challenge.tryParse(res.data, DateTime.now());
  }

  Future<Challenge?> setNotify(bool on) async {
    final res = await _dio.patch<Map<String, dynamic>>(
      '/challenge/daily/notifications',
      data: {'on': on},
    );
    return Challenge.tryParse(res.data, DateTime.now());
  }

  Future<ChallengeBoard> board(String month) async {
    final res = await _dio.get<Map<String, dynamic>>(
      '/challenge/board',
      queryParameters: {'month': month},
    );
    return ChallengeBoard.fromJson(res.data!);
  }

  /// A ticket for the rewarded ad that redeems the bonus waiting.
  Future<String> bonusTicket() async {
    final res = await _dio.post<Map<String, dynamic>>(
      '/challenge/bonus/ticket',
    );
    return res.data!['ticket'] as String;
  }

  /// Redeems the bonus waiting: with the watched ad's [ticket], without an
  /// ad when none is needed, or with [noAd] when none could be shown.
  Future<ChallengeClaim> claimBonus({String? ticket, bool noAd = false}) async {
    final res = await _dio.post<Map<String, dynamic>>(
      '/challenge/bonus/claim',
      data: {'ticket': ?ticket, if (noAd) 'noAd': true},
    );
    return ChallengeClaim.fromJson(res.data!);
  }
}

final challengeRepositoryProvider = Provider<ChallengeRepository>((ref) {
  return ChallengeRepository(ref.watch(apiClientProvider).dio);
});

/// When [c] is worth asking for again: the question locks (the result comes
/// then, and the next question opens), or a little later when none is open.
/// [now] is the phone's clock.
DateTime challengeNextLook(Challenge c, DateTime now) {
  final q = c.question;
  if (q == null) {
    // Between a lock and the next question, or none today.
    return now.add(
      c.latest?.state == ChallengeDayState.waiting
          ? const Duration(seconds: 30)
          : const Duration(minutes: 10),
    );
  }
  // A moment later, so the server's clock is surely past it.
  final lock = q.locksAt
      .subtract(c.clockOffset)
      .add(const Duration(seconds: 3));
  final hour = now.add(const Duration(hours: 1));
  return lock.isAfter(now) && lock.isBefore(hour) ? lock : hour;
}

/// The person's daily challenge, or null when there is none to show (signed
/// out, switched off). Asks again by itself when the question locks, while
/// the app is on the screen.
class ChallengeController extends AsyncNotifier<Challenge?> {
  DateTime? _nextLook;

  /// The ticket of an ad whose bonus AdMob is still confirming (server-side
  /// verification): the next redeem confirms with it, no second ad.
  String? pendingTicket;

  @override
  Future<Challenge?> build() async {
    final userId = ref.watch(authControllerProvider.select((s) => s.value?.id));
    // In case this look fails (offline); an answer sets its own time.
    _nextLook = DateTime.now().add(const Duration(minutes: 2));
    pendingTicket = null;
    if (userId == null) return null;
    final timer = FrontTimer(const Duration(seconds: 20), _look);
    ref.onDispose(timer.cancel);
    return _planned(await ref.watch(challengeRepositoryProvider).load());
  }

  Challenge? _planned(Challenge? c) {
    final now = DateTime.now();
    _nextLook = c == null
        ? now.add(const Duration(hours: 1))
        : challengeNextLook(c, now);
    return c;
  }

  void _look() {
    final at = _nextLook;
    if (at == null || DateTime.now().isBefore(at)) return;
    _nextLook = null;
    refresh();
  }

  /// Asks again, keeping what is shown until the answer is in (and if none
  /// comes).
  Future<void> refresh() async {
    try {
      final c = await ref.read(challengeRepositoryProvider).load();
      if (ref.mounted) state = AsyncData(_planned(c));
    } catch (_) {
      _nextLook = DateTime.now().add(const Duration(minutes: 2));
    }
  }

  /// Throws when the server refuses (the market just opened) or can't be
  /// reached; what is shown goes back to what it was.
  Future<void> answer(String day, int pick) async {
    final before = state.value;
    final q = before?.question;
    // Shown at once; the server's answer replaces it.
    if (before != null && q != null && q.day == day) {
      state = AsyncData(before.copyWith(question: q.withPick(pick)));
    }
    try {
      final c = await ref.read(challengeRepositoryProvider).answer(day, pick);
      if (ref.mounted) state = AsyncData(_planned(c));
    } catch (_) {
      if (ref.mounted && before != null) state = AsyncData(before);
      rethrow;
    }
  }

  Future<void> setNotify(bool on) async {
    final c = await ref.read(challengeRepositoryProvider).setNotify(on);
    if (ref.mounted) state = AsyncData(_planned(c));
  }
}

final challengeProvider =
    AsyncNotifierProvider<ChallengeController, Challenge?>(
      ChallengeController.new,
    );

/// A month's board ("2026-12"). Asked again each time the screen opens.
final challengeBoardProvider = FutureProvider.autoDispose
    .family<ChallengeBoard, String>((ref, month) {
      return ref.watch(challengeRepositoryProvider).board(month);
    });
