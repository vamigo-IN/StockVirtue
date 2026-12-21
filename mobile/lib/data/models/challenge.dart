/// The daily challenge (`/challenge`): will Nifty 50 close higher or lower?
library;

/// The server's name for the challenge's notifications.
const challengeKind = 'challenge';

enum ChallengeChoice {
  higher,
  lower;

  /// As the server writes it: HIGHER, LOWER.
  String get wire => name.toUpperCase();

  static ChallengeChoice? tryParse(Object? v) => switch (v) {
    'HIGHER' => higher,
    'LOWER' => lower,
    _ => null,
  };
}

/// How everyone answered a day.
class ChallengeSplit {
  const ChallengeSplit({required this.higher, required this.lower});

  final int higher;
  final int lower;

  int get total => higher + lower;

  /// Whole percent; the two always add up to 100.
  int get higherPct => total == 0 ? 50 : (higher * 100 / total).round();
  int get lowerPct => 100 - higherPct;

  static ChallengeSplit? tryParse(Object? json) {
    if (json is! Map) return null;
    return ChallengeSplit(
      higher: _int(json['higher']),
      lower: _int(json['lower']),
    );
  }
}

/// The next question, and the person's answer to it.
class ChallengeQuestion {
  const ChallengeQuestion({
    required this.day,
    required this.opensAt,
    required this.locksAt,
    this.open = true,
    this.answer,
    this.split,
  });

  /// The trading day it is about, "2026-12-21".
  final String day;
  final DateTime opensAt;

  /// Answers stop when the market opens that day.
  final DateTime locksAt;
  final bool open;
  final ChallengeChoice? answer;

  /// Only once they've answered.
  final ChallengeSplit? split;

  static ChallengeQuestion? tryParse(Object? json) {
    if (json is! Map) return null;
    final day = json['day'];
    final opensAt = _time(json['opensAt']);
    final locksAt = _time(json['locksAt']);
    if (day is! String || opensAt == null || locksAt == null) return null;
    return ChallengeQuestion(
      day: day,
      opensAt: opensAt,
      locksAt: locksAt,
      open: json['open'] == true,
      answer: ChallengeChoice.tryParse(json['answer']),
      split: ChallengeSplit.tryParse(json['split']),
    );
  }
}

enum ChallengeDayState { waiting, settled, cancelled }

/// The last question that locked: how the day closed, and whether the
/// person was right.
class ChallengeResult {
  const ChallengeResult({
    required this.day,
    required this.state,
    this.answer,
    this.correct,
    this.result,
    this.close,
    this.previousClose,
    this.split,
    this.resultFrom,
  });

  final String day;
  final ChallengeDayState state;
  final ChallengeChoice? answer;
  final bool? correct;

  /// Null when it isn't settled, or closed exactly level (every answer was
  /// right then).
  final ChallengeChoice? result;
  final double? close;
  final double? previousClose;
  final ChallengeSplit? split;

  /// When the result is first looked for (a little after the close).
  final DateTime? resultFrom;

  double? get changePct {
    final c = close;
    final p = previousClose;
    return c == null || p == null || p == 0 ? null : (c / p - 1) * 100;
  }

  static ChallengeResult? tryParse(Object? json) {
    if (json is! Map) return null;
    final day = json['day'];
    if (day is! String) return null;
    return ChallengeResult(
      day: day,
      state: switch (json['state']) {
        'settled' => ChallengeDayState.settled,
        'cancelled' => ChallengeDayState.cancelled,
        _ => ChallengeDayState.waiting,
      },
      answer: ChallengeChoice.tryParse(json['answer']),
      correct: json['correct'] as bool?,
      result: ChallengeChoice.tryParse(json['result']),
      close: (json['close'] as num?)?.toDouble(),
      previousClose: (json['previousClose'] as num?)?.toDouble(),
      split: ChallengeSplit.tryParse(json['split']),
      resultFrom: _time(json['resultFrom']),
    );
  }
}

/// How one day went for the person, on the strip of the last days.
enum ChallengeMark { right, wrong, missed, answered, open, cancelled }

typedef ChallengeStripDay = ({String day, ChallengeMark mark});

class Challenge {
  const Challenge({
    this.clockOffset = Duration.zero,
    this.question,
    this.latest,
    this.streak = 0,
    this.bestStreak = 0,
    this.nextBadge,
    this.recent = const [],
    this.month = '',
    this.right = 0,
    this.answered = 0,
    this.rank,
    this.players = 0,
    this.notify = true,
  });

  /// The server's clock minus this phone's.
  final Duration clockOffset;
  final ChallengeQuestion? question;
  final ChallengeResult? latest;

  /// Trading days answered in a row, as it stands.
  final int streak;
  final int bestStreak;

  /// The next streak badge, or null when they have them all.
  final ({int days, String name})? nextBadge;

  /// The last question days, oldest first.
  final List<ChallengeStripDay> recent;

  /// This month so far, "2026-12".
  final String month;
  final int right;
  final int answered;
  final int? rank;
  final int players;

  /// The morning reminder and the result, as pushes.
  final bool notify;

  /// Null while the owner has the challenge switched off.
  static Challenge? tryParse(Map<String, dynamic>? json, DateTime receivedAt) {
    if (json == null || json['enabled'] != true) return null;
    final streak = json['streak'] as Map? ?? const {};
    final badge = streak['nextBadge'];
    final month = json['month'] as Map? ?? const {};
    final now = _time(json['now']);
    return Challenge(
      clockOffset: now == null ? Duration.zero : now.difference(receivedAt),
      question: ChallengeQuestion.tryParse(json['question']),
      latest: ChallengeResult.tryParse(json['latest']),
      streak: _int(streak['current']),
      bestStreak: _int(streak['best']),
      nextBadge: badge is Map && badge['name'] is String
          ? (days: _int(badge['days']), name: badge['name'] as String)
          : null,
      recent: [
        for (final r in (json['recent'] as List?) ?? const [])
          if (r is Map && r['day'] is String)
            (
              day: r['day'] as String,
              mark:
                  ChallengeMark.values.asNameMap()[r['mark']] ??
                  ChallengeMark.cancelled,
            ),
      ],
      month: month['month'] as String? ?? '',
      right: _int(month['right']),
      answered: _int(month['answered']),
      rank: (month['rank'] as num?)?.toInt(),
      players: _int(month['players']),
      notify: json['notify'] != false,
    );
  }
}

/// One person on a month's board.
class ChallengeBoardRow {
  const ChallengeBoardRow({
    required this.rank,
    required this.name,
    required this.badgeTag,
    required this.right,
    required this.answered,
    this.me = false,
  });

  final int rank;
  final String? name;
  final String badgeTag;
  final int right;
  final int answered;
  final bool me;

  static ChallengeBoardRow? tryParse(Object? json, {bool? me}) {
    if (json is! Map) return null;
    return ChallengeBoardRow(
      rank: _int(json['rank']),
      name: json['name'] as String?,
      badgeTag: json['badgeTag'] as String? ?? 'Rookie',
      right: _int(json['right']),
      answered: _int(json['answered']),
      me: me ?? json['me'] == true,
    );
  }
}

class ChallengeBoard {
  const ChallengeBoard({
    required this.month,
    required this.players,
    required this.top,
    this.me,
  });

  final String month;
  final int players;
  final List<ChallengeBoardRow> top;

  /// The person, when they have a settled answer that month.
  final ChallengeBoardRow? me;

  factory ChallengeBoard.fromJson(Map<String, dynamic> json) => ChallengeBoard(
    month: json['month'] as String? ?? '',
    players: _int(json['players']),
    top: [
      for (final r in (json['top'] as List?) ?? const [])
        ?ChallengeBoardRow.tryParse(r),
    ],
    me: ChallengeBoardRow.tryParse(json['me'], me: true),
  );
}

int _int(Object? v) => v is num ? v.toInt() : 0;

DateTime? _time(Object? v) => v is String ? DateTime.tryParse(v) : null;
