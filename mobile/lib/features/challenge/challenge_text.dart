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

String challengeQuestionText(String day, DateTime now) =>
    'Will Nifty 50 close higher or lower ${challengeDayWord(day, now)}?';

/// "9:15 am today", "9:15 am tomorrow" or "9:15 am on Monday".
String challengeLockText(ChallengeQuestion q, DateTime now) =>
    '${istClock(q.locksAt)} ${challengeDayWord(q.day, now)}';

/// "You say higher on Monday"; "You said higher on Friday" once it's past.
String challengeAnswerText(String day, ChallengeChoice choice, DateTime now) {
  final past = day.compareTo(_ymd(_ist(now))) < 0;
  return 'You ${past ? 'said' : 'say'} ${choice.name} '
      '${challengeDayWord(day, now)}';
}

/// "Monday’s question opens at 3:30 pm."
String challengeOpensText(ChallengeQuestion q) =>
    '${weekdayName(q.day)}’s question opens at ${istClock(q.opensAt)}.';

/// "closed higher", "closed level".
String challengeClosedText(ChallengeResult r) =>
    'closed ${r.result?.name ?? 'level'}';

/// "+0.42%", "−0.42%", "0.00%".
String challengeChangeText(double pct) {
  final size = '${pct.abs().toStringAsFixed(2)}%';
  if (size == '0.00%') return size;
  return '${pct > 0 ? '+' : '−'}$size';
}

/// "Today", or the day's name.
String challengeDayTitle(String day, DateTime now) =>
    challengeDayWord(day, now) == 'today' ? 'Today' : weekdayName(day);

/// One line on the last question: how it went, or that the result is still
/// to come. Null when the person had no part in it.
String? challengeLatestText(ChallengeResult r, DateTime now) {
  if (r.answer == null) return null;
  final day = challengeDayTitle(r.day, now);
  switch (r.state) {
    case ChallengeDayState.cancelled:
      return '$day’s question was called off.';
    case ChallengeDayState.waiting:
      return '$day’s result is on its way.';
    case ChallengeDayState.settled:
      final correct = r.correct;
      final pct = r.changePct;
      if (correct == null || pct == null) return null;
      return '$day: ${correct ? 'you were right' : 'not this time'} '
          '(${challengeChangeText(pct)}).';
  }
}

/// What Home's card says: the question, then the answer given, then the
/// wait for the close.
({String title, String note}) challengeCardText(Challenge c, DateTime now) {
  final q = c.question;
  final latest = c.latest;
  final last = latest == null ? null : challengeLatestText(latest, now);
  if (q != null && q.open) {
    final answer = q.answer;
    if (answer == null) {
      return (
        title: challengeQuestionText(q.day, now),
        note: ['Answer by ${challengeLockText(q, now)}.', ?last].join(' '),
      );
    }
    final split = q.split;
    return (
      title: challengeAnswerText(q.day, answer, now),
      note: [
        'Change it until ${challengeLockText(q, now)}.',
        if (split != null) challengeSplitText(split),
      ].join(' '),
    );
  }
  // The market is open (or the next question was called off).
  final opens = q == null ? null : challengeOpensText(q);
  final answer = latest?.answer;
  if (latest != null &&
      latest.state == ChallengeDayState.waiting &&
      answer != null) {
    return (
      title: challengeAnswerText(latest.day, answer, now),
      note: ['The result comes a little after the close.', ?opens].join(' '),
    );
  }
  return (title: last ?? 'Higher or lower?', note: opens ?? '');
}

/// "62% of 1,316 players say higher."
String challengeSplitText(ChallengeSplit s) {
  final more = s.higherPct >= 50;
  final pct = more ? s.higherPct : s.lowerPct;
  return '$pct% of ${challengeCount(s.total)} '
      'players say ${more ? 'higher' : 'lower'}.';
}

/// 1,316
String challengeCount(int n) => formatInrPlain(n.toDouble(), decimals: 0);

/// "1 day", "5 days".
String challengeDays(int n) => '$n ${n == 1 ? 'day' : 'days'}';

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
