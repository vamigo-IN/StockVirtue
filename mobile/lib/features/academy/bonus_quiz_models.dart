import 'package:flutter/foundation.dart';

import 'learn_models.dart';

int _int(Object? v, [int fallback = 0]) => v is num ? v.toInt() : fallback;

int? _intOrNull(Object? v) => v is num ? v.toInt() : null;

DateTime _time(Object? v) =>
    (v is String ? DateTime.tryParse(v)?.toLocal() : null) ??
    DateTime.fromMillisecondsSinceEpoch(0);

Map<dynamic, dynamic> _map(Object? v) => v is Map ? v : const {};

/// The bonus quiz an inbox note or a push is about (a prize note); null
/// when it's about none.
String? bonusQuizIdOf(Map<dynamic, dynamic>? data) {
  final id = data?['bonusQuizId'];
  return id is String && id.isNotEmpty ? id : null;
}

/// How far the server's clock is ahead of this phone's, from the time it
/// sent ([serverNow]). Countdowns go by the server's clock: it decides when
/// a quiz opens, closes and when a try's time is up.
Duration clockOffset(Object? serverNow) {
  final at = serverNow is String ? DateTime.tryParse(serverNow) : null;
  return at == null ? Duration.zero : at.difference(DateTime.now());
}

/// The four weights behind a bonus quiz's score (set per quiz).
@immutable
class QuizScoring {
  const QuizScoring({
    this.pointsRight = 100,
    this.penaltyWrong = 25,
    this.penaltyRetry = 100,
    this.speedBonus = 100,
  });

  factory QuizScoring.fromJson(Object? raw) {
    final j = _map(raw);
    return QuizScoring(
      pointsRight: _int(j['pointsRight'], 100),
      penaltyWrong: _int(j['penaltyWrong'], 25),
      penaltyRetry: _int(j['penaltyRetry'], 100),
      speedBonus: _int(j['speedBonus'], 100),
    );
  }

  /// For each right answer, in the best try.
  final int pointsRight;

  /// Off for each wrong or skipped answer, over every try.
  final int penaltyWrong;

  /// Off for each try after the first.
  final int penaltyRetry;

  /// Up to this for finishing the best try quickly.
  final int speedBonus;
}

/// A try still running: the app can go back to it.
@immutable
class OpenTry {
  const OpenTry({
    required this.attemptId,
    required this.number,
    required this.deadline,
  });

  static OpenTry? fromJson(Object? raw) {
    final j = _map(raw);
    final id = j['attemptId'];
    if (id is! String || id.isEmpty) return null;
    return OpenTry(
      attemptId: id,
      number: _int(j['number'], 1),
      deadline: _time(j['deadline']),
    );
  }

  final String attemptId;
  final int number;

  /// By the server's clock.
  final DateTime deadline;
}

/// This person's standing in a bonus quiz.
@immutable
class MyStanding {
  const MyStanding({
    this.attempts = 0,
    this.attemptsLeft = 0,
    this.bestRight = 0,
    this.bestDurationMs = 0,
    this.passed = false,
    this.score = 0,
    this.rank,
    this.prize,
    this.open,
  });

  static MyStanding? fromJson(Object? raw) {
    if (raw is! Map) return null;
    return MyStanding(
      attempts: _int(raw['attempts']),
      attemptsLeft: _int(raw['attemptsLeft']),
      bestRight: _int(raw['bestRight']),
      bestDurationMs: _int(raw['bestDurationMs']),
      passed: raw['passed'] == true,
      score: _int(raw['score']),
      rank: _intOrNull(raw['rank']),
      prize: _intOrNull(raw['prize']),
      open: OpenTry.fromJson(raw['open']),
    );
  }

  /// Tries started, handed in or not.
  final int attempts;
  final int attemptsLeft;

  /// Right answers in the best try, and how long it took.
  final int bestRight;
  final int bestDurationMs;
  final bool passed;
  final int score;

  /// Among those who passed: final once the quiz is settled, where they'd
  /// be now while it runs.
  final int? rank;

  /// Rupees: the prize paid, once settled.
  final int? prize;
  final OpenTry? open;
}

/// A bonus quiz as the app lists it.
@immutable
class BonusQuiz {
  const BonusQuiz({
    required this.id,
    required this.title,
    required this.description,
    required this.status,
    required this.startsAt,
    required this.endsAt,
    required this.questions,
    required this.timeLimitSec,
    required this.maxAttempts,
    required this.passPercent,
    required this.passMark,
    required this.reward,
    required this.prizes,
    required this.scoring,
    this.me,
  });

  factory BonusQuiz.fromJson(Map<dynamic, dynamic> j) {
    final prizes = j['prizes'] is List ? j['prizes'] as List : const [];
    return BonusQuiz(
      id: '${j['id'] ?? ''}',
      title: '${j['title'] ?? ''}',
      description: '${j['description'] ?? ''}',
      status: '${j['status'] ?? ''}',
      startsAt: _time(j['startsAt']),
      endsAt: _time(j['endsAt']),
      questions: _int(j['questions']),
      timeLimitSec: _int(j['timeLimitSec']),
      maxAttempts: _int(j['maxAttempts'], 1),
      passPercent: _int(j['passPercent']),
      passMark: _int(j['passMark']),
      reward: LessonBonus.fromJson(j['reward']),
      prizes: [
        for (var i = 0; i < 3; i++) i < prizes.length ? _int(prizes[i]) : 0,
      ],
      scoring: QuizScoring.fromJson(j['scoring']),
      me: MyStanding.fromJson(j['me']),
    );
  }

  final String id;
  final String title;
  final String description;

  /// upcoming · live · ended (being settled) · finished (prizes paid).
  final String status;

  /// By the server's clock.
  final DateTime startsAt;
  final DateTime endsAt;

  /// How many questions.
  final int questions;
  final int timeLimitSec;
  final int maxAttempts;
  final int passPercent;

  /// Right answers needed in one try to pass.
  final int passMark;

  /// The reward for passing, for this person (claimed like a lesson bonus).
  final LessonBonus reward;

  /// Rupees for 1st, 2nd and 3rd.
  final List<int> prizes;
  final QuizScoring scoring;
  final MyStanding? me;

  bool get isUpcoming => status == 'upcoming';
  bool get isLive => status == 'live';
  bool get isOver => status == 'ended' || status == 'finished';
  bool get isFinished => status == 'finished';
  bool get hasPrizes => prizes.any((p) => p > 0);
  bool get passed => me?.passed ?? false;
  int get attemptsLeft => me?.attemptsLeft ?? maxAttempts;
  OpenTry? get openTry => isLive ? me?.open : null;

  /// Something here for this person: a reward to claim, a try to finish,
  /// or a live quiz they can still pass for a reward or a prize.
  bool get waiting =>
      reward.claimable ||
      openTry != null ||
      (isLive && !passed && attemptsLeft > 0 && (reward.onOffer || hasPrizes));
}

/// GET /learn/bonus-quizzes: live and upcoming quizzes, then those that
/// ended in the past week.
@immutable
class BonusQuizList {
  const BonusQuizList({this.quizzes = const [], this.offset = Duration.zero});

  factory BonusQuizList.fromJson(Map<dynamic, dynamic> j) => BonusQuizList(
    quizzes: [
      for (final q in (j['quizzes'] as List? ?? const []))
        if (q is Map && q['id'] is String) BonusQuiz.fromJson(q),
    ],
    offset: clockOffset(j['serverNow']),
  );

  static const empty = BonusQuizList();

  final List<BonusQuiz> quizzes;

  /// See [clockOffset].
  final Duration offset;
}

/// A row of a quiz's leaderboard (those who passed, best first).
@immutable
class LeaderRow {
  const LeaderRow({
    required this.rank,
    required this.name,
    required this.score,
    required this.bestRight,
    required this.bestDurationMs,
    required this.attempts,
    required this.prize,
    required this.me,
  });

  factory LeaderRow.fromJson(Map<dynamic, dynamic> j) => LeaderRow(
    rank: _int(j['rank']),
    name: j['name'] is String && (j['name'] as String).trim().isNotEmpty
        ? (j['name'] as String).trim()
        : null,
    score: _int(j['score']),
    bestRight: _int(j['bestRight']),
    bestDurationMs: _int(j['bestDurationMs']),
    attempts: _int(j['attempts']),
    prize: _intOrNull(j['prize']),
    me: j['me'] == true,
  );

  final int rank;

  /// Null when they haven't set a display name.
  final String? name;
  final int score;
  final int bestRight;
  final int bestDurationMs;
  final int attempts;

  /// Rupees, once settled.
  final int? prize;
  final bool me;
}

/// Once a quiz is over: a question of this person's best try, the answer
/// and why.
@immutable
class ReviewItem {
  const ReviewItem({
    required this.question,
    required this.options,
    required this.answer,
    required this.why,
    required this.chosen,
  });

  factory ReviewItem.fromJson(Map<dynamic, dynamic> j) => ReviewItem(
    question: '${j['question'] ?? ''}',
    options: [for (final o in (j['options'] as List? ?? const [])) '$o'],
    answer: _int(j['answer'], -1),
    why: '${j['why'] ?? ''}',
    chosen: _int(j['chosen'], -1),
  );

  final String question;
  final List<String> options;
  final int answer;
  final String why;

  /// What they chose (-1: skipped, or no try handed in).
  final int chosen;
}

/// GET /learn/bonus-quizzes/:id.
@immutable
class BonusQuizDetail {
  const BonusQuizDetail({
    required this.quiz,
    required this.offset,
    required this.passers,
    required this.leaders,
    this.review,
  });

  factory BonusQuizDetail.fromJson(Map<dynamic, dynamic> j) => BonusQuizDetail(
    quiz: BonusQuiz.fromJson(j),
    offset: clockOffset(j['serverNow']),
    passers: _int(j['passers']),
    leaders: [
      for (final r in (j['leaders'] as List? ?? const []))
        if (r is Map) LeaderRow.fromJson(r),
    ],
    review: j['review'] is List
        ? [
            for (final r in j['review'] as List)
              if (r is Map) ReviewItem.fromJson(r),
          ]
        : null,
  );

  final BonusQuiz quiz;

  /// See [clockOffset].
  final Duration offset;

  /// How many have passed so far.
  final int passers;

  /// The top ten who passed.
  final List<LeaderRow> leaders;

  /// Once the quiz is over.
  final List<ReviewItem>? review;
}

/// A try started (or the one still running): its questions, no answers.
@immutable
class StartedTry {
  const StartedTry({
    required this.attemptId,
    required this.number,
    required this.deadline,
    required this.offset,
    required this.questions,
  });

  factory StartedTry.fromJson(Map<dynamic, dynamic> j) => StartedTry(
    attemptId: '${j['attemptId'] ?? ''}',
    number: _int(j['number'], 1),
    deadline: _time(j['deadline']),
    offset: clockOffset(j['serverNow']),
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
  );

  final String attemptId;
  final int number;

  /// By the server's clock.
  final DateTime deadline;

  /// See [clockOffset].
  final Duration offset;
  final List<QuizQuestion> questions;
}

/// A try handed in. While the quiz runs it says how many answers were
/// right, not which.
@immutable
class TryResult {
  const TryResult({
    required this.right,
    required this.total,
    required this.passed,
    required this.passMark,
    required this.timedOut,
    required this.me,
    required this.reward,
  });

  factory TryResult.fromJson(Map<dynamic, dynamic> j) => TryResult(
    right: _int(j['right']),
    total: _int(j['total']),
    passed: j['passed'] == true,
    passMark: _int(j['passMark']),
    timedOut: j['timedOut'] == true,
    me: MyStanding.fromJson(j['me']) ?? const MyStanding(),
    reward: LessonBonus.fromJson(j['reward']),
  );

  final int right;
  final int total;

  /// This try reached the pass mark.
  final bool passed;
  final int passMark;

  /// Handed in after its time ran out: it counts as all wrong.
  final bool timedOut;
  final MyStanding me;
  final LessonBonus reward;
}
