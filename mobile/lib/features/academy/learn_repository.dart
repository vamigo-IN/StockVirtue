import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../data/api_client.dart';
import '../auth/auth_controller.dart';
import 'learn_models.dart';

/// Syncs Academy progress with the server. Lesson *content* is bundled in the
/// app; *completion* + quiz attempts live server-side so progress follows the
/// user across devices and feeds learning achievements. Each lesson's quick
/// quiz is served and graded by the server, which pays its bonus.
class LearnRepository {
  LearnRepository(this._dio);
  final Dio _dio;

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
