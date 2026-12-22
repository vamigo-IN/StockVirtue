import '../../core/money_format.dart';
import '../../data/models/challenge.dart';
import '../market/market_calendar_text.dart';

/// The daily challenge's words. Pure, so they're tested without widgets.
/// [now] is the server's clock (the phone's plus `Challenge.clockOffset`).

DateTime _ist(DateTime t) =>
    t.toUtc().add(const Duration(hours: 5, minutes: 30));

String _ymd(DateTime ist) => ist.toIso8601String().substring(0, 10);

/// "9:15 am", kept on one line.
String istClock(DateTime t) {
  final i = _ist(t);
  return keepTimesTogether(clock12(i.hour * 60 + i.minute));
}

/// "today", "tomorrow" or "on Monday".
String challengeDayWord(String day, DateTime now) {
  final ist = _ist(now);
  if (day == _ymd(ist)) return 'today';
  if (day == _ymd(ist.add(const Duration(days: 1)))) return 'tomorrow';
  return 'on ${weekdayName(day)}';
}

/// "Today", or the day's name.
String challengeDayTitle(String day, DateTime now) =>
    challengeDayWord(day, now) == 'today' ? 'Today' : weekdayName(day);

/// When answers stop and the result comes: "9:15 am tomorrow", "9:15 am on
/// Monday" (the next trading day's market open).
String challengeLockText(ChallengeQuestion q, DateTime now) =>
    '${istClock(q.locksAt)} ${challengeDayWord(_ymd(_ist(q.locksAt)), now)}';

/// "A", "B", "C", "D"
String optionLetter(int i) => String.fromCharCode(65 + i);

/// "B. Sell at the strike price"
String optionText(List<String> options, int i) =>
    i >= 0 && i < options.length ? '${optionLetter(i)}. ${options[i]}' : '';

/// ₹5,000
String challengeRupees(int n) => formatInr(n.toDouble(), decimals: 0);

/// 1,316
String challengeCount(int n) => formatInrPlain(n.toDouble(), decimals: 0);

/// "1 day", "5 days".
String challengeDays(int n) => '$n ${n == 1 ? 'day' : 'days'}';

/// The pill on the last result.
String challengeResultPill(ChallengeResult r) => switch (r.state) {
  ChallengeDayState.cancelled => 'Called off',
  ChallengeDayState.waiting => r.pick == null ? 'Closed' : 'Result coming',
  ChallengeDayState.settled when r.pick == null => 'Not answered',
  ChallengeDayState.settled when r.correct == true =>
    r.earned > 0 ? 'Right · +${challengeRupees(r.earned)}' : 'Right',
  ChallengeDayState.settled => 'Not this time',
};

/// Under the last result: what it means for the person.
String challengeResultNote(ChallengeResult r, DateTime now) {
  final day = challengeDayTitle(r.day, now);
  switch (r.state) {
    case ChallengeDayState.cancelled:
      return '$day’s question was called off. It doesn’t count, and it '
          'breaks nobody’s streak.';
    case ChallengeDayState.waiting:
      return 'The result is on its way.';
    case ChallengeDayState.settled:
      final right = r.right;
      final answered = r.answered;
      final crowd = right != null && answered != null && answered > 0
          ? ' ${challengeCount(right)} of ${challengeCount(answered)} '
                'players got it right.'
          : '';
      if (r.pick == null) return 'You didn’t answer $day’s question.$crowd';
      if (r.correct == true) {
        return r.earned > 0
            ? 'You won ${challengeRupees(r.earned)} in virtual money.$crowd'
            : 'You got it right.$crowd';
      }
      return 'You picked ${optionLetter(r.pick!)}.$crowd';
  }
}

/// What Home's card says.
({String title, String note}) challengeCardText(Challenge c, DateTime now) {
  final q = c.question;
  final waiting = c.wallet.waiting > 0
      ? '${challengeRupees(c.wallet.waiting)} is waiting for you: redeem it '
            'in the Quiz tab.'
      : null;
  if (q != null && q.pick == null) {
    // What it wins is on the card beside it.
    return (
      title: q.prompt,
      note: ['Answer by ${challengeLockText(q, now)}.', ?waiting].join(' '),
    );
  }
  if (q != null) {
    return (
      title: 'Your answer: ${optionText(q.options, q.pick!)}',
      note: [
        'The result comes at ${challengeLockText(q, now)}.',
        ?waiting,
      ].join(' '),
    );
  }
  final r = c.latest;
  if (waiting != null) {
    return (title: 'Your challenge bonus is waiting', note: waiting);
  }
  if (r != null && r.state == ChallengeDayState.settled && r.pick != null) {
    return (
      title: r.correct == true
          ? 'You got ${challengeDayTitle(r.day, now)}’s question right'
          : 'Not this time: ${challengeDayTitle(r.day, now)}’s answer was '
                '${optionLetter(r.answer ?? 0)}',
      note: 'The next question opens when the market opens.',
    );
  }
  return (
    title: 'A new question every trading day',
    note: 'The next one opens when the market opens.',
  );
}

/// "4 more days in a row for the “Steady seven” badge."
String challengeStreakHint(Challenge c) {
  final badge = c.nextBadge;
  if (badge == null) return 'You have every streak badge.';
  final left = badge.days - c.streak;
  final need = c.streak == 0
      ? 'Answer ${challengeDays(left)}'
      : '$left more ${left == 1 ? 'day' : 'days'}';
  return '$need in a row for the “${badge.name}” badge.';
}

/// "2026-11" for "2026-12".
String previousMonth(String month) {
  final y = int.parse(month.substring(0, 4));
  final m = int.parse(month.substring(5, 7));
  return m == 1 ? '${y - 1}-12' : '$y-${(m - 1).toString().padLeft(2, '0')}';
}
