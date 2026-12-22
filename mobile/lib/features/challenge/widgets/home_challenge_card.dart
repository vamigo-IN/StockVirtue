import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../../core/design/tokens.dart';
import '../../../data/models/challenge.dart';
import '../../../widgets/ui/market_widgets.dart';
import '../../home/screens/shell_screen.dart'
    show quizTabIndex, shellTabIndexProvider;
import '../challenge_repository.dart';
import '../challenge_text.dart';
import 'challenge_cards.dart' show ChallengeWinChip;
import 'challenge_pieces.dart';

/// Home's daily challenge: the day's question, or the answer given, or the
/// bonus waiting. A tap opens the Quiz tab, where it's answered. Nothing
/// while it loads, when the challenge is switched off, and if the server
/// can't be reached.
class HomeChallengeCard extends ConsumerWidget {
  const HomeChallengeCard({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final c = ref.watch(challengeProvider).value;
    final has =
        c != null &&
        (c.question != null || c.latest != null || c.wallet.waiting > 0);
    return AnimatedSize(
      duration: AppMotion.medium,
      curve: AppMotion.emphasized,
      alignment: Alignment.topCenter,
      child: has
          ? Padding(
              padding: const EdgeInsets.fromLTRB(
                AppSpace.md,
                AppSpace.md,
                AppSpace.md,
                0,
              ),
              child: _Card(c: c),
            )
          : const SizedBox(width: double.infinity),
    );
  }
}

class _Card extends ConsumerWidget {
  const _Card({required this.c});
  final Challenge c;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final t = Theme.of(context).textTheme;
    final m = context.market;
    final q = c.question;
    final asking = c.unanswered;
    final waiting = c.wallet.waiting > 0;
    final color = waiting
        ? const Color(0xFFE59A0B)
        : asking
        ? m.warning
        : m.info;
    final text = challengeCardText(c, DateTime.now().add(c.clockOffset));
    return AppCard(
      radius: AppRadius.md,
      padding: const EdgeInsets.all(14),
      borderColor: asking || waiting ? color.withValues(alpha: 0.5) : null,
      onTap: () {
        HapticFeedback.selectionClick();
        ref.read(shellTabIndexProvider.notifier).state = quizTabIndex;
      },
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Container(
            width: 40,
            height: 40,
            alignment: Alignment.center,
            decoration: BoxDecoration(
              color: color.withValues(alpha: 0.14),
              borderRadius: BorderRadius.circular(AppRadius.sm),
            ),
            child: Icon(
              waiting
                  ? Icons.savings_rounded
                  : asking
                  ? Icons.quiz_rounded
                  : Icons.task_alt_rounded,
              color: color,
              size: 22,
            ),
          ),
          const SizedBox(width: 12),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    Expanded(
                      child: Text(
                        'DAILY CHALLENGE',
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: t.labelSmall?.copyWith(
                          fontSize: 10.5,
                          fontWeight: FontWeight.w800,
                          letterSpacing: 0.8,
                          color: m.info,
                        ),
                      ),
                    ),
                    if (c.streak > 0) StreakChip(days: c.streak),
                  ],
                ),
                const SizedBox(height: 3),
                Text(
                  text.title,
                  maxLines: 3,
                  overflow: TextOverflow.ellipsis,
                  style: t.titleSmall?.copyWith(
                    fontWeight: FontWeight.w700,
                    height: 1.3,
                  ),
                ),
                if (text.note.isNotEmpty) ...[
                  const SizedBox(height: 3),
                  Text(text.note, style: t.bodySmall?.copyWith(height: 1.4)),
                ],
                if (asking && q != null && q.bonus > 0) ...[
                  const SizedBox(height: 8),
                  // Side by side; one under the other when the text is
                  // large and the phone narrow.
                  SizedBox(
                    width: double.infinity,
                    child: Wrap(
                      alignment: WrapAlignment.spaceBetween,
                      crossAxisAlignment: WrapCrossAlignment.center,
                      spacing: 8,
                      runSpacing: 6,
                      children: [
                        ChallengeWinChip(rupees: q.bonus),
                        Row(
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            Text(
                              'Answer',
                              style: TextStyle(
                                color: Theme.of(context).colorScheme.primary,
                                fontWeight: FontWeight.w700,
                                fontSize: 13,
                              ),
                            ),
                            Icon(
                              Icons.chevron_right_rounded,
                              size: 18,
                              color: Theme.of(context).colorScheme.primary,
                            ),
                          ],
                        ),
                      ],
                    ),
                  ),
                ],
              ],
            ),
          ),
        ],
      ),
    );
  }
}
