import 'package:flutter/foundation.dart';

/// A lesson's bonus for this person, as the server sees it.
@immutable
class LessonBonus {
  const LessonBonus({
    required this.amount,
    required this.state,
    this.needsAd = false,
    this.verify = 'app',
    this.noAdFallback = true,
    this.retryWithAd = false,
  });

  factory LessonBonus.fromJson(Object? raw) {
    final j = raw is Map ? raw : const {};
    const states = {'none', 'available', 'earned', 'claimed'};
    return LessonBonus(
      amount: j['amount'] is num ? (j['amount'] as num).toInt() : 0,
      state: states.contains(j['state']) ? j['state'] as String : 'none',
      needsAd: j['needsAd'] == true,
      verify: j['verify'] == 'ssv' ? 'ssv' : 'app',
      noAdFallback: j['noAdFallback'] != false,
      retryWithAd: j['retryWithAd'] == true,
    );
  }

  static const none = LessonBonus(amount: 0, state: 'none');

  /// Rupees: what was earned, or what passing would earn.
  final int amount;

  /// none: no bonus on offer · available: pass the quiz to earn it ·
  /// earned: claim it · claimed: paid.
  final String state;

  /// Claiming needs a rewarded ad.
  final bool needsAd;

  /// 'ssv': AdMob's server-side callback confirms the ad.
  final String verify;

  /// No ad to show: the bonus is paid anyway.
  final bool noAdFallback;

  /// A failed quiz can be retried at once after a rewarded ad.
  final bool retryWithAd;

  bool get onOffer => state == 'available' && amount > 0;
  bool get claimable => state == 'earned';
  bool get claimed => state == 'claimed';

  /// A rewarded ad may be offered for it: to claim it, or to retry at once.
  bool get mayShowAd => retryWithAd || (needsAd && (onOffer || claimable));

  LessonBonus withState(String next) => LessonBonus(
    amount: amount,
    state: next,
    needsAd: needsAd,
    verify: verify,
    noAdFallback: noAdFallback,
    retryWithAd: retryWithAd,
  );
}

@immutable
class QuizQuestion {
  const QuizQuestion({required this.question, required this.options});
  final String question;
  final List<String> options;
}

/// A lesson's quick quiz from the server (no answers) and its bonus.
@immutable
class ServerQuiz {
  const ServerQuiz({required this.questions, required this.bonus});

  factory ServerQuiz.fromJson(Map<String, dynamic> j) => ServerQuiz(
    questions: [
      for (final q in (j['questions'] as List? ?? const []))
        if (q is Map)
          QuizQuestion(
            question: '${q['question'] ?? ''}',
            options: [
              for (final o in (q['options'] as List? ?? const [])) '$o',
            ],
          ),
    ],
    bonus: LessonBonus.fromJson(j['bonus']),
  );

  final List<QuizQuestion> questions;
  final LessonBonus bonus;
}

/// One question's mark. The right [answer] and [why] come only with a pass.
@immutable
class QuestionMark {
  const QuestionMark({required this.correct, this.answer, this.why});
  final bool correct;
  final int? answer;
  final String? why;
}

/// A graded attempt.
@immutable
class QuizResult {
  const QuizResult({
    required this.passed,
    required this.score,
    required this.total,
    required this.marks,
    this.completedLessons,
    this.bonus = LessonBonus.none,
  });

  factory QuizResult.fromJson(Map<String, dynamic> j) => QuizResult(
    passed: j['passed'] == true,
    score: (j['score'] as num?)?.toInt() ?? 0,
    total: (j['total'] as num?)?.toInt() ?? 0,
    marks: [
      for (final r in (j['results'] as List? ?? const []))
        if (r is Map)
          QuestionMark(
            correct: r['correct'] == true,
            answer: (r['answer'] as num?)?.toInt(),
            why: r['why'] as String?,
          ),
    ],
    completedLessons: {
      for (final id in (j['completedLessons'] as List? ?? const [])) '$id',
    },
    bonus: LessonBonus.fromJson(j['bonus']),
  );

  final bool passed;
  final int score;
  final int total;
  final List<QuestionMark> marks;

  /// The server's completed-lesson set, after this attempt.
  final Set<String>? completedLessons;
  final LessonBonus bonus;
}

/// What claiming a bonus did.
@immutable
class BonusClaim {
  const BonusClaim({required this.claimed, required this.amount});

  factory BonusClaim.fromJson(Map<String, dynamic> j) => BonusClaim(
    claimed: j['state'] == 'claimed',
    amount: (j['amount'] as num?)?.toInt() ?? 0,
  );

  /// False while AdMob's confirmation is on its way (ask again shortly).
  final bool claimed;
  final int amount;
}

/// The Academy's bonuses: what passing a lesson earns, and each one earned.
@immutable
class AcademyBonuses {
  const AcademyBonuses({
    this.offer = 0,
    this.earned = const {},
    this.terms = LessonBonus.none,
  });

  factory AcademyBonuses.fromJson(Map<String, dynamic> j) {
    final bonus = j['bonus'] is Map ? j['bonus'] as Map : const {};
    return AcademyBonuses(
      offer: bonus['amount'] is num ? (bonus['amount'] as num).toInt() : 0,
      earned: {
        for (final r in (j['rewards'] as List? ?? const []))
          if (r is Map && r['lessonId'] is String)
            r['lessonId'] as String: (
              amount: (r['amount'] as num?)?.toInt() ?? 0,
              claimed: r['claimed'] == true,
            ),
      },
      terms: LessonBonus.fromJson(bonus),
    );
  }

  /// Rupees for passing a lesson's quiz now; 0 when there's no bonus.
  final int offer;
  final Map<String, ({int amount, bool claimed})> earned;

  /// How a bonus is claimed now (an ad or not, how it's checked); its state
  /// is none.
  final LessonBonus terms;

  /// The bonus earned on [lessonId] and not claimed yet, as the quiz screen
  /// claims it; null when there's none.
  LessonBonus? unclaimed(String lessonId) {
    final e = earned[lessonId];
    if (e == null || e.claimed) return null;
    return LessonBonus(
      amount: e.amount,
      state: 'earned',
      needsAd: terms.needsAd,
      verify: terms.verify,
      noAdFallback: terms.noAdFallback,
      retryWithAd: terms.retryWithAd,
    );
  }
}
