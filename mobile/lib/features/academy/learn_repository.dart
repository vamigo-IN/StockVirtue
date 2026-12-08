import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../data/api_client.dart';
import '../auth/auth_controller.dart';
import 'bonus_quiz_models.dart';
import 'learn_models.dart';

/// Syncs Academy progress with the server. Lesson *content* is written in
/// the admin console and listed by the server (the app keeps a copy, and
/// ships with the lessons it was built with); *completion* + quiz attempts
/// live server-side so progress follows the user across devices and feeds
/// learning achievements. Each lesson's quick quiz is served and graded by
/// the server, which pays its bonus; so are the admin's bonus quizzes.
class LearnRepository {
  LearnRepository(this._dio);
  final Dio _dio;

  /// GET /learn/catalog → the published modules and lessons, in order
  /// (each lesson's quiz stays on the server: the list gives its size).
  Future<Map<String, dynamic>> catalog() async {
    final res = await _dio.get<Map<String, dynamic>>('/learn/catalog');
    return res.data ?? const {};
  }

  /// GET /learn/progress → completed lesson ids.
  Future<Set<String>> fetchCompleted() async {
    final res = await _dio.get<Map<String, dynamic>>('/learn/progress');
    final list = (res.data?['completedLessons'] as List?) ?? const [];
    return list.map((e) => e.toString()).toSet();
  }

  /// POST /learn/lessons/:id/complete, optionally recording the end-of-lesson
  /// quiz result. Returns the refreshed completed-lesson set.
  Future<Set<String>> complete(String lessonId, {int? score, int? total}) async {
    final body = <String, dynamic>{};
    if (score != null) body['score'] = score;
    if (total != null) body['total'] = total;
    final res = await _dio.post<Map<String, dynamic>>(
      '/learn/lessons/$lessonId/complete',
      data: body,
    );
    final list = (res.data?['completedLessons'] as List?) ?? const [];
    return list.map((e) => e.toString()).toSet();
  }

  /// GET /learn/progress → the bonus on offer and each one earned (none on
  /// a server from before bonuses).
  Future<AcademyBonuses> bonuses() async {
    final res = await _dio.get<Map<String, dynamic>>('/learn/progress');
    return AcademyBonuses.fromJson(res.data ?? const {});
  }

  /// GET /learn/lessons/:id/quiz → the lesson's quick quiz (no answers) and
  /// its bonus; null when the server has none (a server from before
  /// server-graded quizzes).
  Future<ServerQuiz?> quiz(String lessonId) async {
    try {
      final res = await _dio.get<Map<String, dynamic>>(
        '/learn/lessons/$lessonId/quiz',
      );
      final quiz = ServerQuiz.fromJson(res.data ?? const {});
      return quiz.questions.isEmpty ? null : quiz;
    } on DioException catch (e) {
      if (e.response?.statusCode == 404) return null;
      rethrow;
    }
  }

  /// POST /learn/lessons/:id/quiz: grades the attempt (0-based option per
  /// question). A pass completes the lesson and earns its bonus.
  Future<QuizResult> submitQuiz(String lessonId, List<int> answers) async {
    final res = await _dio.post<Map<String, dynamic>>(
      '/learn/lessons/$lessonId/quiz',
      data: {'answers': answers},
    );
    return QuizResult.fromJson(res.data ?? const {});
  }

  /// POST /learn/lessons/:id/bonus/ticket → the ticket for the rewarded ad
  /// that claims the bonus.
  Future<String> bonusTicket(String lessonId) async {
    final res = await _dio.post<Map<String, dynamic>>(
      '/learn/lessons/$lessonId/bonus/ticket',
    );
    final ticket = res.data?['ticket'];
    if (ticket is! String || ticket.isEmpty) {
      throw StateError('The server sent no ticket.');
    }
    return ticket;
  }

  /// POST /learn/lessons/:id/bonus/claim with the watched ad's [ticket], or
  /// [noAd] when no ad could be shown. Not yet claimed (202) while AdMob's
  /// confirmation is on its way.
  Future<BonusClaim> claimBonus(
    String lessonId, {
    String? ticket,
    bool noAd = false,
  }) async {
    final res = await _dio.post<Map<String, dynamic>>(
      '/learn/lessons/$lessonId/bonus/claim',
      data: {'ticket': ?ticket, if (noAd) 'noAd': true},
    );
    return BonusClaim.fromJson(res.data ?? const {});
  }

  // ─── Bonus quizzes ─────────────────────────────────────────────────

  /// GET /learn/bonus-quizzes → live and upcoming quizzes, then those that
  /// ended this past week; none on a server from before them.
  Future<BonusQuizList> bonusQuizzes() async {
    try {
      final res = await _dio.get<Map<String, dynamic>>('/learn/bonus-quizzes');
      return BonusQuizList.fromJson(res.data ?? const {});
    } on DioException catch (e) {
      if (e.response?.statusCode == 404) return BonusQuizList.empty;
      rethrow;
    }
  }

  /// GET /learn/bonus-quizzes/:id → the quiz, this person's standing, the
  /// leaders and, once it's over, their best try with the answers.
  Future<BonusQuizDetail> bonusQuiz(String id) async {
    final res = await _dio.get<Map<String, dynamic>>(
      '/learn/bonus-quizzes/$id',
    );
    return BonusQuizDetail.fromJson(res.data ?? const {});
  }

  /// POST /learn/bonus-quizzes/:id/start → a new try, or the one still
  /// running: its questions (no answers) and when its time is up.
  Future<StartedTry> startBonusTry(String id) async {
    final res = await _dio.post<Map<String, dynamic>>(
      '/learn/bonus-quizzes/$id/start',
    );
    final started = StartedTry.fromJson(res.data ?? const {});
    if (started.attemptId.isEmpty || started.questions.isEmpty) {
      throw StateError('The server sent no questions.');
    }
    return started;
  }

  /// POST /learn/bonus-quizzes/:id/attempts/:attemptId: hands in a try,
  /// one answer per question (0-based; -1 skips it).
  Future<TryResult> submitBonusTry(
    String id,
    String attemptId,
    List<int> answers,
  ) async {
    final res = await _dio.post<Map<String, dynamic>>(
      '/learn/bonus-quizzes/$id/attempts/$attemptId',
      data: {'answers': answers},
    );
    return TryResult.fromJson(res.data ?? const {});
  }

  /// POST /learn/bonus-quizzes/:id/reward/ticket → the ticket for the
  /// rewarded ad that claims the reward for passing.
  Future<String> quizRewardTicket(String id) async {
    final res = await _dio.post<Map<String, dynamic>>(
      '/learn/bonus-quizzes/$id/reward/ticket',
    );
    final ticket = res.data?['ticket'];
    if (ticket is! String || ticket.isEmpty) {
      throw StateError('The server sent no ticket.');
    }
    return ticket;
  }

  /// POST /learn/bonus-quizzes/:id/reward/claim, as [claimBonus].
  Future<BonusClaim> claimQuizReward(
    String id, {
    String? ticket,
    bool noAd = false,
  }) async {
    final res = await _dio.post<Map<String, dynamic>>(
      '/learn/bonus-quizzes/$id/reward/claim',
      data: {'ticket': ?ticket, if (noAd) 'noAd': true},
    );
    return BonusClaim.fromJson(res.data ?? const {});
  }
}

final learnRepositoryProvider = Provider<LearnRepository>((ref) {
  return LearnRepository(ref.watch(apiClientProvider).dio);
});

/// The Academy's bonuses (amount on offer, and each one earned), for the
/// lesson list's chips and the "Bonus" tag on Home and Profile. Asked again
/// for each account signed in: the tag outlives a sign-out on Home.
final academyBonusesProvider = FutureProvider.autoDispose<AcademyBonuses>((
  ref,
) {
  final userId = ref.watch(
    authControllerProvider.select((s) => s.value?.id),
  );
  if (userId == null) return const AcademyBonuses();
  return ref.watch(learnRepositoryProvider).bonuses();
});

/// The bonus quizzes, for the Academy's list and the "Bonus" tag. Asked
/// again for each account signed in, and each time the Academy opens.
final bonusQuizzesProvider = FutureProvider.autoDispose<BonusQuizList>((
  ref,
) {
  final userId = ref.watch(
    authControllerProvider.select((s) => s.value?.id),
  );
  if (userId == null) return BonusQuizList.empty;
  return ref.watch(learnRepositoryProvider).bonusQuizzes();
});
