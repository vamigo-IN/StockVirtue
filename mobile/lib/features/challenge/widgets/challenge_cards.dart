import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../../core/design/tokens.dart';
import '../../../core/error_mapper.dart';
import '../../../data/models/challenge.dart';
import '../../../widgets/error_retry_view.dart';
import '../../../widgets/page_slivers.dart';
import '../../../widgets/rank_chip.dart';
import '../../../widgets/ui/market_widgets.dart';
import '../../academy/bonus_quiz_format.dart'
    show ServerCountdown, countdownText;
import '../../market/market_calendar_text.dart' show monthTitle, shortDay;
import '../challenge_repository.dart';
import '../challenge_text.dart';
import 'challenge_pieces.dart';

/// The daily challenge's cards in the Quiz tab.

/// Answers, and says so when the server refuses (the market just opened).
Future<void> answerChallenge(
  BuildContext context,
  WidgetRef ref,
  String day,
  int pick,
) async {
  final controller = ref.read(challengeProvider.notifier);
  try {
    await controller.answer(day, pick);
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

/// "MON 22 DEC" over a card.
class ChallengeDayTag extends StatelessWidget {
  const ChallengeDayTag(this.day, {super.key});
  final String day;

  @override
  Widget build(BuildContext context) => Text(
    shortDay(day).toUpperCase(),
    style: Theme.of(context).textTheme.labelSmall?.copyWith(
      fontSize: 10.5,
      fontWeight: FontWeight.w800,
      letterSpacing: 0.8,
      color: context.market.info,
    ),
  );
}

class ChallengePill extends StatelessWidget {
  const ChallengePill(this.text, this.color, {super.key, this.icon});
  final String text;
  final Color color;
  final IconData? icon;

  @override
  Widget build(BuildContext context) => Container(
    padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
    decoration: BoxDecoration(
      color: color.withValues(alpha: 0.14),
      borderRadius: BorderRadius.circular(AppRadius.pill),
    ),
    child: Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        if (icon != null) ...[
          Icon(icon, size: 14, color: color),
          const SizedBox(width: 4),
        ],
        Flexible(
          child: Text(
            text,
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: TextStyle(
              color: color,
              fontSize: 11.5,
              height: 1.2,
              fontWeight: FontWeight.w700,
              fontFeatures: const [FontFeature.tabularFigures()],
            ),
          ),
        ),
      ],
    ),
  );
}

/// "Win ₹5,000", in gold.
class ChallengeWinChip extends StatelessWidget {
  const ChallengeWinChip({super.key, required this.rupees});
  final int rupees;

  static const gold = Color(0xFFE59A0B);

  @override
  Widget build(BuildContext context) => Container(
    padding: const EdgeInsets.fromLTRB(6, 3, 9, 3),
    decoration: BoxDecoration(
      gradient: LinearGradient(
        colors: [
          gold.withValues(alpha: 0.22),
          const Color(0xFFFFC233).withValues(alpha: 0.10),
        ],
      ),
      borderRadius: BorderRadius.circular(AppRadius.pill),
      border: Border.all(color: gold.withValues(alpha: 0.45)),
    ),
    child: Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        const Icon(Icons.monetization_on_rounded, size: 15, color: gold),
        const SizedBox(width: 4),
        Text(
          'Win ${challengeRupees(rupees)}',
          style: const TextStyle(
            color: gold,
            fontSize: 12,
            height: 1.2,
            fontWeight: FontWeight.w800,
          ),
        ),
      ],
    ),
  );
}

/// The question taking answers, its answers, and the time left.
class ChallengeQuestionCard extends ConsumerWidget {
  const ChallengeQuestionCard({super.key, required this.c, required this.q});
  final Challenge c;
  final ChallengeQuestion q;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final t = Theme.of(context).textTheme;
    final m = context.market;
    final now = DateTime.now().add(c.clockOffset);
    final lock = challengeLockText(q, now);
    final answers = q.answers;
    return AppCard(
      borderColor: q.pick == null ? m.warning.withValues(alpha: 0.55) : null,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              ChallengeDayTag(q.day),
              const SizedBox(width: 8),
              Expanded(
                child: Align(
                  alignment: Alignment.centerRight,
                  child: ServerCountdown(
                    target: q.locksAt,
                    offset: c.clockOffset,
                    // The server's clock must be past it too.
                    onDone: () =>
                        Future<void>.delayed(const Duration(seconds: 3), () {
                          if (context.mounted) {
                            ref.read(challengeProvider.notifier).refresh();
                          }
                        }),
                    builder: (context, left) => left > const Duration(hours: 1)
                        ? ChallengePill(
                            'Open until $lock',
                            m.info,
                            icon: Icons.schedule_rounded,
                          )
                        : ChallengePill(
                            'Closes in ${countdownText(left)}',
                            m.warning,
                            icon: Icons.timer_outlined,
                          ),
                  ),
                ),
              ),
            ],
          ),
          if (q.bonus > 0) ...[
            const SizedBox(height: 10),
            Align(
              alignment: Alignment.centerLeft,
              child: ChallengeWinChip(rupees: q.bonus),
            ),
          ],
          const SizedBox(height: 10),
          Text(
            q.prompt,
            style: t.titleMedium?.copyWith(
              fontWeight: FontWeight.w800,
              height: 1.3,
            ),
          ),
          const SizedBox(height: 14),
          ChallengeOptions(
            options: q.options,
            pick: q.pick,
            onChoose: (i) => answerChallenge(context, ref, q.day, i),
          ),
          const SizedBox(height: 10),
          Text(
            q.pick == null
                ? 'One tap answers. You can change it until $lock, when '
                      'the market opens; the result comes then.'
                : 'Answer saved. You can change it until $lock, when the '
                      'market opens; the result comes then.',
            style: t.bodySmall?.copyWith(height: 1.4),
          ),
          if (answers != null) ...[
            const SizedBox(height: 4),
            Text(
              '${challengeCount(answers)} players have answered.',
              style: t.bodySmall,
            ),
          ],
        ],
      ),
    );
  }
}

/// No question taking answers: off for a holiday, called off, or the first
/// one isn't open yet.
class ChallengeNoQuestionCard extends StatelessWidget {
  const ChallengeNoQuestionCard({super.key});

  @override
  Widget build(BuildContext context) => const InfoBanner(
    icon: Icons.schedule_rounded,
    message:
        'No question just now. The next one opens when the market opens, '
        'at 9:15\u00a0am on the next trading day.',
  );
}

/// The last question that locked: the right answer, the person's, and why.
class ChallengeResultCard extends StatelessWidget {
  const ChallengeResultCard({super.key, required this.c, required this.r});
  final Challenge c;
  final ChallengeResult r;

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context).textTheme;
    final m = context.market;
    final grey = Theme.of(context).colorScheme.onSurfaceVariant;
    final now = DateTime.now().add(c.clockOffset);
    final settled = r.state == ChallengeDayState.settled;
    final (Color color, IconData? icon) = switch (r.state) {
      ChallengeDayState.cancelled => (grey, Icons.block_rounded),
      ChallengeDayState.waiting => (m.info, Icons.hourglass_top_rounded),
      _ when r.pick == null => (grey, null),
      _ when r.correct == true => (m.up, Icons.check_rounded),
      _ => (m.down, Icons.close_rounded),
    };
    return AppCard(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              ChallengeDayTag(r.day),
              const SizedBox(width: 8),
              Expanded(
                child: Align(
                  alignment: Alignment.centerRight,
                  child: ChallengePill(
                    challengeResultPill(r),
                    color,
                    icon: icon,
                  ),
                ),
              ),
            ],
          ),
          const SizedBox(height: 10),
          Text(
            r.prompt,
            style: t.titleSmall?.copyWith(
              fontWeight: FontWeight.w700,
              height: 1.3,
            ),
          ),
          if (r.options.isNotEmpty) ...[
            const SizedBox(height: 12),
            ChallengeOptions(
              options: r.options,
              pick: r.pick,
              answer: settled ? r.answer : null,
            ),
          ],
          if (settled && r.explanation.isNotEmpty) ...[
            const SizedBox(height: 12),
            Container(
              padding: const EdgeInsets.fromLTRB(10, 9, 12, 9),
              decoration: BoxDecoration(
                color: m.info.withValues(alpha: 0.08),
                borderRadius: BorderRadius.circular(AppRadius.sm),
              ),
              child: Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Icon(
                    Icons.lightbulb_outline_rounded,
                    size: 17,
                    color: m.info,
                  ),
                  const SizedBox(width: 8),
                  Expanded(
                    child: Text(
                      r.explanation,
                      style: t.bodySmall?.copyWith(height: 1.45),
                    ),
                  ),
                ],
              ),
            ),
          ],
          const SizedBox(height: 10),
          Text(
            challengeResultNote(r, now),
            style: t.bodySmall?.copyWith(height: 1.4),
          ),
        ],
      ),
    );
  }
}

class ChallengeStreakCard extends StatelessWidget {
  const ChallengeStreakCard({super.key, required this.c});
  final Challenge c;

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context).textTheme;
    final color = c.streak > 0
        ? context.market.warning
        : Theme.of(context).colorScheme.onSurfaceVariant;
    final badge = c.nextBadge;
    return AppCard(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              Container(
                width: 46,
                height: 46,
                alignment: Alignment.center,
                decoration: BoxDecoration(
                  color: color.withValues(alpha: 0.14),
                  shape: BoxShape.circle,
                ),
                child: Icon(
                  Icons.local_fire_department_rounded,
                  color: color,
                  size: 26,
                ),
              ),
              const SizedBox(width: 12),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      c.streak == 0
                          ? 'No streak yet'
                          : '${challengeDays(c.streak)} in a row',
                      style: t.titleMedium?.copyWith(
                        fontWeight: FontWeight.w800,
                      ),
                    ),
                    const SizedBox(height: 2),
                    Text(
                      c.bestStreak > c.streak
                          ? 'Your best is ${challengeDays(c.bestStreak)}.'
                          : c.streak > 0
                          ? 'Your best so far.'
                          : 'It counts the trading days you answer in a row.',
                      style: t.bodySmall,
                    ),
                  ],
                ),
              ),
            ],
          ),
          if (c.recent.isNotEmpty) ...[
            const SizedBox(height: AppSpace.md),
            ChallengeStrip(days: c.recent),
          ],
          const SizedBox(height: AppSpace.md),
          if (badge != null) ...[
            ClipRRect(
              borderRadius: BorderRadius.circular(AppRadius.pill),
              child: LinearProgressIndicator(
                value: (c.streak / badge.days).clamp(0, 1).toDouble(),
                minHeight: 6,
                color: context.market.warning,
                backgroundColor: context.market.warning.withValues(alpha: 0.16),
              ),
            ),
            const SizedBox(height: 8),
          ],
          Text(
            challengeStreakHint(c),
            style: t.bodySmall?.copyWith(height: 1.4),
          ),
          if (c.wallet.redeemed > 0) ...[
            const SizedBox(height: 6),
            Text(
              'Bonus redeemed so far: ${challengeRupees(c.wallet.redeemed)} '
              '(virtual money).',
              style: t.bodySmall?.copyWith(height: 1.4),
            ),
          ],
        ],
      ),
    );
  }
}

/// A month's board: the first 50, and the person above them when they're
/// further down.
class ChallengeBoardSliver extends ConsumerWidget {
  const ChallengeBoardSliver({super.key, required this.month});
  final String month;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final async = ref.watch(challengeBoardProvider(month));
    final board = async.value;
    final Widget child;
    if (board == null) {
      child = async.hasError
          ? ErrorRetryView(
              error: async.error,
              compact: true,
              onRetry: () => ref.invalidate(challengeBoardProvider(month)),
            )
          : const Padding(
              padding: EdgeInsets.all(AppSpace.xl),
              child: Center(child: CircularProgressIndicator()),
            );
    } else if (board.top.isEmpty) {
      child = Padding(
        padding: const EdgeInsets.symmetric(vertical: AppSpace.xl),
        child: Text(
          'Nobody has a result in ${monthTitle('$month-01')} yet.',
          textAlign: TextAlign.center,
          style: Theme.of(context).textTheme.bodySmall,
        ),
      );
    } else {
      final me = board.me;
      child = Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          if (me != null && !board.top.any((r) => r.me)) ...[
            _BoardRow(row: me),
            const SizedBox(height: AppSpace.sm),
          ],
          for (final r in board.top) _BoardRow(row: r),
          const SizedBox(height: 4),
          Text(
            board.players == 1
                ? '1 player with a result in ${monthTitle('$month-01')}.'
                : '${challengeCount(board.players)} players with a result in '
                      '${monthTitle('$month-01')}.',
            style: Theme.of(context).textTheme.bodySmall,
          ),
        ],
      );
    }
    return SliverSection(
      padding: const EdgeInsets.fromLTRB(
        AppSpace.md,
        AppSpace.sm,
        AppSpace.md,
        0,
      ),
      child: child,
    );
  }
}

class _BoardRow extends StatelessWidget {
  const _BoardRow({required this.row});
  final ChallengeBoardRow row;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final m = context.market;
    final color = row.me ? m.up : scheme.primary;
    return Container(
      margin: const EdgeInsets.only(bottom: 8),
      padding: const EdgeInsets.fromLTRB(12, 10, 14, 10),
      decoration: BoxDecoration(
        color: row.me ? m.upSoft : scheme.surface,
        borderRadius: BorderRadius.circular(AppRadius.sm),
        border: Border.all(
          color: row.me ? m.up.withValues(alpha: 0.35) : m.cardBorder,
        ),
      ),
      child: Row(
        children: [
          SizedBox(
            width: 40,
            child: switch (row.rank) {
              1 => const Text('🥇', style: TextStyle(fontSize: 22)),
              2 => const Text('🥈', style: TextStyle(fontSize: 22)),
              3 => const Text('🥉', style: TextStyle(fontSize: 22)),
              final rank => FittedBox(
                fit: BoxFit.scaleDown,
                alignment: Alignment.centerLeft,
                child: Text(
                  '#${challengeCount(rank)}',
                  style: TextStyle(
                    color: color,
                    fontSize: 13,
                    fontWeight: FontWeight.w800,
                  ),
                ),
              ),
            },
          ),
          const SizedBox(width: 8),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  row.me
                      ? '${row.name ?? 'Trader'} (you)'
                      : row.name ?? 'Trader',
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(
                    fontSize: 14,
                    fontWeight: row.me ? FontWeight.w700 : FontWeight.w600,
                  ),
                ),
                const SizedBox(height: 3),
                FittedBox(
                  fit: BoxFit.scaleDown,
                  alignment: Alignment.centerLeft,
                  child: RankChip(tag: row.badgeTag, compact: true),
                ),
              ],
            ),
          ),
          const SizedBox(width: 8),
          Column(
            crossAxisAlignment: CrossAxisAlignment.end,
            children: [
              Text(
                '${row.right} right',
                style: TextStyle(
                  color: m.up,
                  fontSize: 14,
                  fontWeight: FontWeight.w800,
                  fontFeatures: const [FontFeature.tabularFigures()],
                ),
              ),
              Text(
                'of ${row.answered}',
                style: Theme.of(context).textTheme.bodySmall,
              ),
            ],
          ),
        ],
      ),
    );
  }
}

/// How the daily challenge works. [bonus] is what a right answer earns.
class ChallengeRules extends StatelessWidget {
  const ChallengeRules({super.key, required this.bonus});
  final int bonus;

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context).textTheme;
    final lines = [
      (
        Icons.help_outline_rounded,
        'One question every trading day, on the market and investing. Pick '
            'one answer.',
      ),
      (
        Icons.schedule_rounded,
        'It opens when the market opens, at 9:15\u00a0am, and takes answers '
            'until the next trading day’s open. Friday’s question stays open '
            'over the weekend and is settled on Monday morning; holidays are '
            'skipped.',
      ),
      (
        Icons.flag_outlined,
        'The right answer comes at that open, with why it’s right.',
      ),
      if (bonus > 0)
        (
          Icons.monetization_on_outlined,
          'A right answer wins ${challengeRupees(bonus)} in virtual money. It '
              'waits here until you redeem it by watching a short ad; then '
              'it goes to your cash balance.',
        ),
      (
        Icons.local_fire_department_outlined,
        'Your streak counts the trading days you answer in a row, right or '
            'wrong. Weekends and holidays don’t break it.',
      ),
      (
        Icons.leaderboard_outlined,
        'The month’s board ranks right answers. Equal scores share a place.',
      ),
    ];
    return AppCard(
      child: Column(
        children: [
          for (final (i, (icon, text)) in lines.indexed)
            Padding(
              padding: EdgeInsets.only(top: i == 0 ? 0 : 12),
              child: Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Icon(icon, size: 18, color: context.market.info),
                  const SizedBox(width: 10),
                  Expanded(
                    child: Text(
                      text,
                      style: t.bodySmall?.copyWith(height: 1.45),
                    ),
                  ),
                ],
              ),
            ),
        ],
      ),
    );
  }
}
