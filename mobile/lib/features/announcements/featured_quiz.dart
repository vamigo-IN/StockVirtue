import 'package:flutter/foundation.dart';

import '../academy/bonus_quiz_models.dart';

/// Where a bonus quiz is, for the Home banner. Closing the banner hides
/// that stage only: the quiz comes back when it moves on.
enum QuizStage {
  /// A reward to claim (passed, not claimed yet).
  claim,
  live,
  upcoming,

  /// Closed; the top three are being worked out (about a minute).
  settling,

  /// Settled: the results and prizes are out.
  results,
}

/// Results stay on the banner this long after a quiz closes.
const kQuizResultsShown = Duration(days: 2);

@immutable
class FeaturedQuiz {
  const FeaturedQuiz(this.quiz, this.stage);
  final BonusQuiz quiz;
  final QuizStage stage;

  /// What closing it remembers (DismissedBanners).
  String get dismissKey => 'q:${quiz.id}:${stage.name}';
}

/// The bonus quiz for the Home banner, by what matters most to this
/// person: a reward to claim; then a live quiz (one with a try under way
/// first, then the one closing soonest); then the next one to open; then
/// the results of one that closed in the last [kQuizResultsShown]. Null
/// when there's none. [now] is by the server's clock.
FeaturedQuiz? featuredQuiz(BonusQuizList list, DateTime now) {
  final quizzes = list.quizzes;
  for (final q in quizzes) {
    if (q.reward.claimable) return FeaturedQuiz(q, QuizStage.claim);
  }
  final live = quizzes.where((q) => q.isLive).toList()
    ..sort((a, b) {
      final open = (b.openTry != null ? 1 : 0) - (a.openTry != null ? 1 : 0);
      return open != 0 ? open : a.endsAt.compareTo(b.endsAt);
    });
  if (live.isNotEmpty) return FeaturedQuiz(live.first, QuizStage.live);
  final upcoming = quizzes.where((q) => q.isUpcoming).toList()
    ..sort((a, b) => a.startsAt.compareTo(b.startsAt));
  if (upcoming.isNotEmpty) {
    return FeaturedQuiz(upcoming.first, QuizStage.upcoming);
  }
  final recent =
      quizzes
          .where(
            (q) => q.isOver && now.difference(q.endsAt) < kQuizResultsShown,
          )
          .toList()
        ..sort((a, b) => b.endsAt.compareTo(a.endsAt));
  if (recent.isEmpty) return null;
  final q = recent.first;
  return FeaturedQuiz(q, q.isFinished ? QuizStage.results : QuizStage.settling);
}

/// The banner's call to action for [f], or null for none (while settling).
String? featuredQuizAction(FeaturedQuiz f) {
  final quiz = f.quiz;
  switch (f.stage) {
    case QuizStage.claim:
      return 'Claim your reward';
    case QuizStage.upcoming:
      return 'See the prizes and rules';
    case QuizStage.settling:
      return null;
    case QuizStage.results:
      return 'See the results';
    case QuizStage.live:
      if (quiz.openTry != null) return 'Finish your try';
      if (quiz.passed || quiz.attemptsLeft == 0) return 'See the leaderboard';
      return (quiz.me?.attempts ?? 0) > 0 ? 'Try again' : 'Play now';
  }
}
