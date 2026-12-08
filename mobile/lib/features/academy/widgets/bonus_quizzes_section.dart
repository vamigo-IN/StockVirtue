import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../../core/design/tokens.dart';
import '../bonus_quiz_format.dart';
import '../bonus_quiz_models.dart';
import '../learn_repository.dart';
import '../screens/bonus_quiz_screen.dart';

/// The Academy's bonus quizzes, above the lessons: live ones first, then
/// those coming up, then those that ended this past week. Nothing when
/// there are none (or on a server without them).
class BonusQuizzesSection extends ConsumerWidget {
  const BonusQuizzesSection({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final list = ref.watch(bonusQuizzesProvider).value;
    if (list == null || list.quizzes.isEmpty) return const SizedBox.shrink();
    final scheme = Theme.of(context).colorScheme;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Padding(
          padding: const EdgeInsets.symmetric(horizontal: 4),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              const Text(
                'Bonus quizzes',
                style: TextStyle(
                  fontSize: 15,
                  fontWeight: FontWeight.w800,
                  letterSpacing: -0.2,
                ),
              ),
              const SizedBox(height: 2),
              Text(
                'Pass for a reward. The top 3 win prizes when a quiz ends.',
                style: TextStyle(
                  fontSize: 11.5,
                  color: scheme.onSurface.withValues(alpha: 0.55),
                ),
              ),
            ],
          ),
        ),
        const SizedBox(height: 10),
        for (final quiz in list.quizzes) ...[
          BonusQuizCard(quiz: quiz, offset: list.offset),
          const SizedBox(height: 10),
        ],
        const SizedBox(height: 12),
      ],
    );
  }
}

/// A bonus quiz on the Academy's list: when it opens or closes, what it
/// pays, and where this person stands.
class BonusQuizCard extends StatelessWidget {
  const BonusQuizCard({super.key, required this.quiz, required this.offset});
  final BonusQuiz quiz;

  /// See clockOffset.
  final Duration offset;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final market = context.market;
    final gold = market.gold;
    final live = quiz.isLive;
    final muted = scheme.onSurface.withValues(alpha: 0.6);
    final (String status, Color statusColor) = switch (quiz.status) {
      'live' => ('LIVE', market.up),
      'upcoming' => ('SOON', market.info),
      'ended' => ('RESULTS SOON', market.warning),
      _ => ('ENDED', muted),
    };
    final chips = _chips(context);
    return InkWell(
      borderRadius: BorderRadius.circular(14),
      onTap: () => Navigator.of(context).push(
        MaterialPageRoute<void>(
          builder: (_) => BonusQuizScreen(quizId: quiz.id, title: quiz.title),
        ),
      ),
      child: Ink(
        padding: const EdgeInsets.fromLTRB(14, 12, 10, 12),
        decoration: BoxDecoration(
          gradient: live
              ? LinearGradient(
                  colors: [
                    gold.withValues(alpha: 0.14),
                    scheme.surfaceContainerHighest.withValues(alpha: 0.4),
                  ],
                  begin: Alignment.topLeft,
                  end: Alignment.bottomRight,
                )
              : null,
          color: live
              ? null
              : scheme.surfaceContainerHighest.withValues(alpha: 0.4),
          borderRadius: BorderRadius.circular(14),
          border: Border.all(
            color: live
                ? gold.withValues(alpha: 0.4)
                : scheme.outlineVariant.withValues(alpha: 0.3),
          ),
        ),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Container(
              width: 38,
              height: 38,
              alignment: Alignment.center,
              decoration: BoxDecoration(
                color: gold.withValues(alpha: 0.18),
                borderRadius: BorderRadius.circular(11),
              ),
              child: Icon(Icons.emoji_events_rounded, color: gold, size: 20),
            ),
            const SizedBox(width: 12),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Row(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Expanded(
                        child: Text(
                          quiz.title,
                          maxLines: 2,
                          overflow: TextOverflow.ellipsis,
                          style: const TextStyle(
                            fontWeight: FontWeight.w800,
                            fontSize: 14,
                          ),
                        ),
                      ),
                      const SizedBox(width: 6),
                      QuizStatusPill(label: status, color: statusColor),
                    ],
                  ),
                  const SizedBox(height: 3),
                  QuizWhenText(
                    quiz: quiz,
                    offset: offset,
                    style: TextStyle(fontSize: 11.5, color: muted),
                  ),
                  if (chips.isNotEmpty) ...[
                    const SizedBox(height: 8),
                    Wrap(spacing: 6, runSpacing: 6, children: chips),
                  ],
                ],
              ),
            ),
            const SizedBox(width: 2),
            Icon(Icons.chevron_right, size: 20, color: muted),
          ],
        ),
      ),
    );
  }

  List<Widget> _chips(BuildContext context) {
    final market = context.market;
    final reward = quiz.reward;
    final me = quiz.me;
    final out = <Widget>[];
    if (reward.claimable) {
      out.add(
        QuizChip(
          label: 'Claim ${quizRupees(reward.amount)}',
          color: market.gold,
          icon: Icons.redeem_rounded,
          filled: true,
        ),
      );
    } else if (reward.claimed) {
      out.add(
        QuizChip(
          label: '${quizRupees(reward.amount)} claimed',
          color: market.up,
          icon: Icons.check_circle_rounded,
        ),
      );
    } else if (reward.onOffer && !quiz.isOver) {
      out.add(
        QuizChip(
          label: 'Pass: ${quizRupees(reward.amount)}',
          color: market.gold,
          icon: Icons.workspace_premium_rounded,
        ),
      );
    }
    if (quiz.hasPrizes && !quiz.isOver) {
      final top = quiz.prizes.reduce((a, b) => a > b ? a : b);
      out.add(
        QuizChip(
          label: 'Top 3: up to ${quizRupees(top)}',
          color: market.violet,
          icon: Icons.emoji_events_outlined,
        ),
      );
    }
    final mine = me == null ? null : _standing(context, me);
    if (mine != null) out.add(mine);
    return out;
  }

  Widget? _standing(BuildContext context, MyStanding me) {
    final market = context.market;
    final neutral = Theme.of(
      context,
    ).colorScheme.onSurface.withValues(alpha: 0.65);
    final prize = me.prize;
    final rank = me.rank;
    if (prize != null && prize > 0 && rank != null) {
      return QuizChip(
        label: 'Won ${quizRupees(prize)} · ${ordinal(rank)}',
        color: market.gold,
        icon: Icons.emoji_events_rounded,
        filled: true,
      );
    }
    if (me.passed) {
      return QuizChip(
        label: rank == null
            ? 'Passed'
            : quiz.isLive
            ? 'Passed · ${ordinal(rank)} now'
            : 'Passed · ${ordinal(rank)}',
        color: market.up,
        icon: Icons.verified_rounded,
      );
    }
    if (!quiz.isLive) return null;
    if (quiz.openTry != null) {
      return QuizChip(
        label: 'Try under way',
        color: market.warning,
        icon: Icons.timer_outlined,
      );
    }
    if (me.attempts == 0) return null;
    return QuizChip(
      label: me.attemptsLeft == 0
          ? 'No tries left'
          : me.attemptsLeft == 1
          ? '1 try left'
          : '${me.attemptsLeft} tries left',
      color: neutral,
      icon: Icons.replay_rounded,
    );
  }
}

/// When [quiz] opens or closes, counting down by the server's clock when
/// it's close.
class QuizWhenText extends StatelessWidget {
  const QuizWhenText({
    super.key,
    required this.quiz,
    required this.offset,
    this.style,
    this.onCountdownDone,
  });

  final BonusQuiz quiz;
  final Duration offset;
  final TextStyle? style;

  /// Called once when a countdown shown here runs out.
  final VoidCallback? onCountdownDone;

  @override
  Widget build(BuildContext context) {
    final DateTime target;
    final String Function(Duration left) text;
    if (quiz.isUpcoming) {
      target = quiz.startsAt;
      text = (left) => left > const Duration(days: 2)
          ? 'Opens ${quizWhen(quiz.startsAt)}'
          : left > Duration.zero
          ? 'Opens in ${countdownText(left)}'
          : 'Opening…';
    } else if (quiz.isLive) {
      target = quiz.endsAt;
      text = (left) => left > Duration.zero
          ? 'Closes in ${countdownText(left)}'
          : 'Closing…';
    } else {
      return Text(
        quiz.isFinished
            ? 'Ended ${quizWhen(quiz.endsAt)}'
            : 'Closed ${quizWhen(quiz.endsAt)}: results in a minute',
        style: style,
      );
    }
    return ServerCountdown(
      target: target,
      offset: offset,
      onDone: onCountdownDone,
      builder: (_, left) => Text(text(left), style: style),
    );
  }
}

class QuizStatusPill extends StatelessWidget {
  const QuizStatusPill({super.key, required this.label, required this.color});
  final String label;
  final Color color;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
      decoration: BoxDecoration(
        color: color.withValues(alpha: 0.14),
        borderRadius: BorderRadius.circular(AppRadius.pill),
        border: Border.all(color: color.withValues(alpha: 0.45)),
      ),
      child: Text(
        label,
        style: TextStyle(
          fontSize: 9.5,
          fontWeight: FontWeight.w800,
          letterSpacing: 0.5,
          color: color,
        ),
      ),
    );
  }
}

class QuizChip extends StatelessWidget {
  const QuizChip({
    super.key,
    required this.label,
    required this.color,
    required this.icon,
    this.filled = false,
  });

  final String label;
  final Color color;
  final IconData icon;
  final bool filled;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
      decoration: BoxDecoration(
        color: color.withValues(alpha: filled ? 0.22 : 0.1),
        borderRadius: BorderRadius.circular(AppRadius.pill),
        border: Border.all(color: color.withValues(alpha: filled ? 0.7 : 0.35)),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(icon, size: 12, color: color),
          const SizedBox(width: 4),
          Flexible(
            child: Text(
              label,
              style: TextStyle(
                fontSize: 10.5,
                fontWeight: FontWeight.w800,
                color: color,
              ),
            ),
          ),
        ],
      ),
    );
  }
}
