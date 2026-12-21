import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../../core/design/tokens.dart';
import '../../../core/error_mapper.dart';
import '../../../data/models/challenge.dart';
import '../../../widgets/ui/market_widgets.dart';
import '../challenge_repository.dart';
import '../challenge_text.dart';
import '../screens/challenge_screen.dart';
import 'challenge_pieces.dart';

/// Answers, and says so when the server refuses (the market just opened).
Future<void> answerChallenge(
  BuildContext context,
  WidgetRef ref,
  String day,
  ChallengeChoice choice,
) async {
  final controller = ref.read(challengeProvider.notifier);
  try {
    await controller.answer(day, choice);
  } catch (e) {
    if (context.mounted) {
      ScaffoldMessenger.of(context)
        ..hideCurrentSnackBar()
        ..showSnackBar(SnackBar(content: Text(friendlyError(e))));
    }
    // The lock may have passed: show what stands now.
    await controller.refresh();
  }
}

/// Home's daily challenge: the question with its two answers, then the
/// answer, then the wait for the close. Tap for the streak and the board.
/// Nothing while it loads, when the challenge is switched off, and if the
/// server can't be reached.
class HomeChallengeCard extends ConsumerWidget {
  const HomeChallengeCard({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final c = ref.watch(challengeProvider).value;
    final has = c != null && (c.question != null || c.latest != null);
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
    final open = q != null && q.open;
    final asking = open && q.answer == null;
    final latest = c.latest;
    final answered = open
        ? q.answer
        : latest?.state == ChallengeDayState.waiting
        ? latest?.answer
        : null;
    final color = answered == null ? m.info : challengeColor(context, answered);
    final text = challengeCardText(c, DateTime.now().add(c.clockOffset));

    return AppCard(
      radius: AppRadius.md,
      padding: const EdgeInsets.all(14),
      borderColor: asking ? m.info.withValues(alpha: 0.45) : null,
      onTap: () => Navigator.of(
        context,
      ).push(MaterialPageRoute<void>(builder: (_) => const ChallengeScreen())),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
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
                  answered == null
                      ? Icons.swap_vert_rounded
                      : challengeIcon(answered),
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
                      style: t.titleSmall?.copyWith(
                        fontWeight: FontWeight.w700,
                        height: 1.3,
                      ),
                    ),
                    if (text.note.isNotEmpty) ...[
                      const SizedBox(height: 3),
                      Text(
                        text.note,
                        style: t.bodySmall?.copyWith(height: 1.4),
                      ),
                    ],
                  ],
                ),
              ),
            ],
          ),
          if (asking) ...[
            const SizedBox(height: 12),
            ChallengeChoices(
              chosen: null,
              onChoose: (choice) =>
                  answerChallenge(context, ref, q.day, choice),
            ),
          ],
        ],
      ),
    );
  }
}
