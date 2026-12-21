import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/app_front.dart';
import '../../data/api_client.dart';
import '../../data/models/challenge.dart';
import '../auth/auth_controller.dart';

/// The daily challenge (`/challenge`): the question, answering it, the
/// month's board and its notifications.
class ChallengeRepository {
  ChallengeRepository(this._dio);
  final Dio _dio;

  /// Null while the challenge is switched off, and on a server from before
  /// it existed (404).
  Future<Challenge?> load() async {
    try {
      final res = await _dio.get<Map<String, dynamic>>('/challenge');
      return Challenge.tryParse(res.data, DateTime.now());
    } on DioException catch (e) {
      if (e.response?.statusCode == 404) return null;
      rethrow;
    }
  }

  /// Answers [day]'s question, or changes the answer. After the lock the
  /// server refuses, in words.
  Future<Challenge?> answer(String day, ChallengeChoice choice) async {
    final res = await _dio.post<Map<String, dynamic>>(
      '/challenge/answer',
      data: {'day': day, 'choice': choice.wire},
    );
    return Challenge.tryParse(res.data, DateTime.now());
  }

  Future<Challenge?> setNotify(bool on) async {
    final res = await _dio.patch<Map<String, dynamic>>(
      '/challenge/notifications',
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
}

final challengeRepositoryProvider = Provider<ChallengeRepository>((ref) {
  return ChallengeRepository(ref.watch(apiClientProvider).dio);
});

/// When [c] is worth asking for again: the question locks or opens, or the
/// day's result should be in. [now] is the phone's clock.
DateTime challengeNextLook(Challenge c, DateTime now) {
  DateTime here(DateTime server) => server.subtract(c.clockOffset);
  final looks = <DateTime>[];
  final q = c.question;
  if (q != null) {
    // A moment later, so the server's clock is surely past it.
    looks.add(
      here(q.open ? q.locksAt : q.opensAt).add(const Duration(seconds: 3)),
    );
  }
  final latest = c.latest;
  if (latest != null && latest.state == ChallengeDayState.waiting) {
    final from = latest.resultFrom;
    final first = from == null
        ? now
        : here(from).add(const Duration(seconds: 90));
    looks.add(first.isAfter(now) ? first : now.add(const Duration(minutes: 5)));
  }
  if (looks.isEmpty) return now.add(const Duration(hours: 1));
  return looks.reduce((a, b) => a.isBefore(b) ? a : b);
}

/// The person's daily challenge, or null when there is none to show (signed
/// out, switched off). Asks again by itself when the question opens or
/// locks and when the result is due, while the app is on the screen.
class ChallengeController extends AsyncNotifier<Challenge?> {
  DateTime? _nextLook;

  @override
  Future<Challenge?> build() async {
    final userId = ref.watch(authControllerProvider.select((s) => s.value?.id));
    // In case this look fails (offline); an answer sets its own time.
    _nextLook = DateTime.now().add(const Duration(minutes: 2));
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
  /// reached; what is shown stays.
  Future<void> answer(String day, ChallengeChoice choice) async {
    final c = await ref.read(challengeRepositoryProvider).answer(day, choice);
    if (ref.mounted) state = AsyncData(_planned(c));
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
