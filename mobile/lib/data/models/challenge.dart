/// The daily challenge (`/challenge/daily`): one question a trading day from
/// the admin's bank. A right answer earns a bonus in virtual money, which
/// waits in the challenge until it's redeemed with a rewarded ad.
library;

/// The server's name for the challenge's notifications.
const challengeKind = 'challenge';

/// The question taking answers, and the person's pick.
class ChallengeQuestion {
  const ChallengeQuestion({
    required this.day,
    required this.opensAt,
    required this.locksAt,
    required this.prompt,
    required this.options,
    this.pick,
    this.bonus = 0,
    this.answers,
  });

  /// The trading day it was asked on, "2026-12-21".
  final String day;
  final DateTime opensAt;

  /// Answers stop when the market opens on the next trading day; the result
  /// comes then.
  final DateTime locksAt;
  final String prompt;

  /// Two to four answers.
  final List<String> options;

  /// The option picked, from 0.
  final int? pick;

  /// What a right answer earns, in rupees (0: nothing).
  final int bonus;

  /// How many have answered, from a few on.
  final int? answers;

  ChallengeQuestion withPick(int pick) => ChallengeQuestion(
    day: day,
    opensAt: opensAt,
    locksAt: locksAt,
    prompt: prompt,
    options: options,
    pick: pick,
    bonus: bonus,
    answers: answers,
  );

  static ChallengeQuestion? tryParse(Object? json) {
    if (json is! Map) return null;
    final day = json['day'];
    final opensAt = _time(json['opensAt']);
    final locksAt = _time(json['locksAt']);
    final prompt = json['prompt'];
    final options = _strings(json['options']);
    if (day is! String ||
        opensAt == null ||
        locksAt == null ||
        prompt is! String ||
        options.length < 2) {
      return null;
    }
    return ChallengeQuestion(
      day: day,
      opensAt: opensAt,
      locksAt: locksAt,
      prompt: prompt,
      options: options,
      pick: _index(json['pick'], options.length),
      bonus: _int(json['bonus']),
      answers: (json['answers'] as num?)?.toInt(),
    );
  }
}

enum ChallengeDayState { waiting, settled, cancelled }

/// The last question that locked: its right answer, and whether the person
/// had it.
class ChallengeResult {
  const ChallengeResult({
    required this.day,
    required this.state,
    required this.prompt,
    required this.options,
    this.answer,
    this.pick,
    this.correct,
    this.explanation = '',
    this.earned = 0,
    this.right,
    this.answered,
  });

  final String day;
  final ChallengeDayState state;
  final String prompt;
  final List<String> options;

  /// The right option, once settled.
  final int? answer;
  final int? pick;
  final bool? correct;

  /// Why the answer is right (may be empty).
  final String explanation;

  /// Rupees this right answer earned (virtual money).
  final int earned;

  /// How many got it right, of how many answered (from a few on).
  final int? right;
  final int? answered;

  static ChallengeResult? tryParse(Object? json) {
    if (json is! Map) return null;
    final day = json['day'];
    final options = _strings(json['options']);
    if (day is! String) return null;
    return ChallengeResult(
      day: day,
      state: switch (json['state']) {
        'settled' => ChallengeDayState.settled,
        'cancelled' => ChallengeDayState.cancelled,
        _ => ChallengeDayState.waiting,
      },
      prompt: json['prompt'] as String? ?? '',
      options: options,
      answer: _index(json['answer'], options.length),
      pick: _index(json['pick'], options.length),
      correct: json['correct'] as bool?,
      explanation: json['explanation'] as String? ?? '',
      earned: _int(json['earned']),
      right: (json['right'] as num?)?.toInt(),
      answered: (json['answered'] as num?)?.toInt(),
    );
  }
}

/// Right answers wait here until they're redeemed.
class ChallengeWallet {
  const ChallengeWallet({
    this.waiting = 0,
    this.days = 0,
    this.redeemed = 0,
    this.needsAd = false,
    this.verify = 'app',
    this.noAdFallback = false,
  });

  /// Rupees waiting to be redeemed, and how many right answers they're for.
  final int waiting;
  final int days;

  /// Rupees redeemed so far.
  final int redeemed;

  /// Redeeming needs a rewarded ad.
  final bool needsAd;

  /// "ssv": the bonus is paid once AdMob's callback reaches the server.
  final String verify;

  /// No ad available: redeem anyway.
  final bool noAdFallback;

  static ChallengeWallet tryParse(Object? json) {
    if (json is! Map) return const ChallengeWallet();
    return ChallengeWallet(
      waiting: _int(json['waiting']),
      days: _int(json['days']),
      redeemed: _int(json['redeemed']),
      needsAd: json['needsAd'] == true,
      verify: json['verify'] == 'ssv' ? 'ssv' : 'app',
      noAdFallback: json['noAdFallback'] == true,
    );
  }
}

/// How one day went for the person, on the strip of the last days.
enum ChallengeMark { right, wrong, missed, answered, open, cancelled }

typedef ChallengeStripDay = ({String day, ChallengeMark mark});

class Challenge {
  const Challenge({
    this.clockOffset = Duration.zero,
    this.bonus = 0,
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
    this.wallet = const ChallengeWallet(),
  });

  /// The server's clock minus this phone's.
  final Duration clockOffset;

  /// What a right answer earns now, in rupees (0: nothing).
  final int bonus;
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

  /// The morning's last call and the result, as pushes.
  final bool notify;
  final ChallengeWallet wallet;

  /// The question is open and not answered yet.
  bool get unanswered => question != null && question!.pick == null;

  Challenge copyWith({ChallengeQuestion? question}) => Challenge(
    clockOffset: clockOffset,
    bonus: bonus,
    question: question ?? this.question,
    latest: latest,
    streak: streak,
    bestStreak: bestStreak,
    nextBadge: nextBadge,
    recent: recent,
    month: month,
    right: right,
    answered: answered,
    rank: rank,
    players: players,
    notify: notify,
    wallet: wallet,
  );

  /// Null while the owner has the challenge switched off.
  static Challenge? tryParse(Map<String, dynamic>? json, DateTime receivedAt) {
    if (json == null || json['enabled'] != true) return null;
    final streak = json['streak'] as Map? ?? const {};
    final badge = streak['nextBadge'];
    final month = json['month'] as Map? ?? const {};
    final now = _time(json['now']);
    return Challenge(
      clockOffset: now == null ? Duration.zero : now.difference(receivedAt),
      bonus: _int(json['bonus']),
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
      wallet: ChallengeWallet.tryParse(json['wallet']),
    );
  }
}

/// What redeeming the bonus did.
class ChallengeClaim {
  const ChallengeClaim({required this.state, this.amount = 0, this.balance});

  /// "claimed", or "pending" while AdMob's callback is on its way.
  final String state;

  /// Rupees paid (or waiting, while pending).
  final int amount;

  /// The cash balance after paying, when this call paid it.
  final double? balance;

  bool get claimed => state == 'claimed';

  factory ChallengeClaim.fromJson(Map<String, dynamic> json) => ChallengeClaim(
    state: json['state'] == 'pending' ? 'pending' : 'claimed',
    amount: _int(json['amount']),
    balance: (json['balance'] as num?)?.toDouble(),
  );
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

/// An option's index, when it is one of [count].
int? _index(Object? v, int count) {
  if (v is! num) return null;
  final i = v.toInt();
  return i >= 0 && i < count ? i : null;
}

List<String> _strings(Object? v) => [
  for (final s in (v as List?) ?? const [])
    if (s is String) s,
];

DateTime? _time(Object? v) => v is String ? DateTime.tryParse(v) : null;
