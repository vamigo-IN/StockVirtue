import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../../core/design/tokens.dart';
import '../../../core/money_format.dart';
import '../../../data/models/challenge.dart';
import '../../../data/models/tick.dart';
import '../../../widgets/error_retry_view.dart';
import '../../../widgets/page_slivers.dart';
import '../../../widgets/rank_chip.dart';
import '../../../widgets/ui/market_widgets.dart';
import '../../../widgets/ui/skeletons.dart';
import '../../academy/bonus_quiz_format.dart'
    show ServerCountdown, countdownText;
import '../../home/home_providers.dart';
import '../../market/market_calendar_text.dart' show monthTitle, shortDay;
import '../../ticks/ticks_providers.dart';
import '../../ticks/ticks_service.dart';
import '../challenge_repository.dart';
import '../challenge_text.dart';
import '../widgets/challenge_notify_tile.dart';
import '../widgets/challenge_pieces.dart';
import '../widgets/home_challenge_card.dart' show answerChallenge;

const _nifty = TickSubscription(symbol: 'NIFTY', exchange: 'NSE');

/// The daily challenge: the question, how the last one went, the streak, the
/// month's board, its notifications and how it works.
class ChallengeScreen extends ConsumerStatefulWidget {
  const ChallengeScreen({super.key});

  @override
  ConsumerState<ChallengeScreen> createState() => _ChallengeScreenState();
}

class _ChallengeScreenState extends ConsumerState<ChallengeScreen> {
  /// Read once while mounted: `ref` is off-limits in dispose().
  late final TicksService _ticks;
  bool _lastMonth = false;

  @override
  void initState() {
    super.initState();
    _ticks = ref.read(ticksServiceProvider)..subscribe(const [_nifty]);
    WidgetsBinding.instance.addPostFrameCallback((_) {
      // Home's copy may be some minutes old (a tapped result push).
      if (mounted && ref.read(challengeProvider).hasValue) {
        ref.read(challengeProvider.notifier).refresh();
      }
    });
  }

  @override
  void dispose() {
    _ticks.unsubscribe(const [_nifty]);
    super.dispose();
  }

  Future<void> _refresh() async {
    ref.invalidate(challengeBoardProvider);
    await ref.read(challengeProvider.notifier).refresh();
  }

  @override
  Widget build(BuildContext context) {
    final async = ref.watch(challengeProvider);
    final c = async.value;
    final Widget body;
    if (c != null) {
      body = RefreshIndicator(onRefresh: _refresh, child: _page(c));
    } else if (async.hasError) {
      body = ErrorRetryView(
        error: async.error,
        onRetry: () => ref.invalidate(challengeProvider),
      );
    } else if (async.isLoading) {
      body = const SkeletonList(rows: 6, showHeader: true);
    } else {
      body = const _Off();
    }
    return Scaffold(
      appBar: AppBar(
        title: const Text(
          'Daily challenge',
          style: TextStyle(fontWeight: FontWeight.w700),
        ),
      ),
      body: body,
    );
  }

  Widget _page(Challenge c) {
    final q = c.question;
    final latest = c.latest;
    final month = _lastMonth && c.month.isNotEmpty
        ? previousMonth(c.month)
        : c.month;
    const side = EdgeInsets.symmetric(horizontal: AppSpace.md);
    return CustomScrollView(
      physics: const AlwaysScrollableScrollPhysics(),
      slivers: [
        if (q != null && q.open)
          SliverSection(
            padding: side.copyWith(top: AppSpace.sm),
            child: _QuestionCard(c: c, q: q),
          ),
        if (latest != null)
          SliverSection(
            padding: side.copyWith(top: AppSpace.sm),
            child: _LatestCard(c: c, r: latest),
          ),
        if (q != null && !q.open)
          SliverSection(
            padding: side.copyWith(top: AppSpace.sm),
            child: InfoBanner(
              icon: Icons.schedule_rounded,
              message: challengeOpensText(q),
            ),
          ),
        const SliverToBoxAdapter(child: SectionHeader(title: 'Your streak')),
        SliverSection(
          padding: side,
          child: _StreakCard(c: c),
        ),
        SliverToBoxAdapter(
          child: SectionHeader(
            title: 'Right answers',
            subtitle: 'The most in a month leads. Equal scores share a place.',
          ),
        ),
        SliverPadding(
          padding: side,
          sliver: SliverToBoxAdapter(
            child: SegmentedButton<bool>(
              segments: const [
                ButtonSegment(value: false, label: Text('This month')),
                ButtonSegment(value: true, label: Text('Last month')),
              ],
              selected: {_lastMonth},
              showSelectedIcon: false,
              onSelectionChanged: (v) => setState(() => _lastMonth = v.first),
            ),
          ),
        ),
        if (month.isNotEmpty) _Board(month: month),
        const SliverToBoxAdapter(child: SectionHeader(title: 'Notifications')),
        SliverSection(
          padding: side,
          child: Material(
            color: Theme.of(context).colorScheme.surface,
            shape: RoundedRectangleBorder(
              borderRadius: BorderRadius.circular(AppRadius.md),
              side: BorderSide(color: context.market.cardBorder),
            ),
            clipBehavior: Clip.antiAlias,
            child: const ChallengeNotifyTile(),
          ),
        ),
        const SliverToBoxAdapter(child: SectionHeader(title: 'How it works')),
        const SliverSection(padding: side, child: _Rules()),
        SliverToBoxAdapter(
          child: SizedBox(
            height: AppSpace.xxl + MediaQuery.paddingOf(context).bottom,
          ),
        ),
      ],
    );
  }
}

/// Switched off by the owner, or a server from before the challenge.
class _Off extends StatelessWidget {
  const _Off();

  @override
  Widget build(BuildContext context) => Center(
    child: Padding(
      padding: const EdgeInsets.all(AppSpace.xxl),
      child: Text(
        'The daily challenge is off just now. Please look again later.',
        textAlign: TextAlign.center,
        style: Theme.of(context).textTheme.bodyMedium,
      ),
    ),
  );
}

/// "MON 21 DEC" over a card.
class _Day extends StatelessWidget {
  const _Day(this.day);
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

class _Pill extends StatelessWidget {
  const _Pill(this.text, this.color, {this.icon});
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

/// Nifty 50 as Home's index tiles have it, live while the market trades.
class _NiftyNow extends ConsumerWidget {
  const _NiftyNow();

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final quote = ref
        .watch(homeIndicesProvider)
        .value
        ?.where((q) => q.symbol == _nifty.symbol)
        .firstOrNull;
    if (quote == null) return const SizedBox.shrink();
    final tick = ref.watch(
      latestTicksProvider.select<Tick?>((m) => m[quote.key]),
    );
    final ltp = tick?.ltp ?? quote.ltp;
    final close = tick?.close ?? quote.close;
    if (ltp == null || close == null || close <= 0) {
      return const SizedBox.shrink();
    }
    final t = Theme.of(context).textTheme;
    return Padding(
      padding: const EdgeInsets.only(top: 10),
      child: Wrap(
        spacing: 8,
        runSpacing: 2,
        crossAxisAlignment: WrapCrossAlignment.center,
        children: [
          Text('Nifty 50', style: t.bodySmall),
          Text(
            formatInrPlain(ltp),
            style: t.titleSmall?.copyWith(
              fontWeight: FontWeight.w800,
              fontFeatures: const [FontFeature.tabularFigures()],
            ),
          ),
          DayChange(change: ltp - close, percent: (ltp / close - 1) * 100),
        ],
      ),
    );
  }
}

/// How everyone answered, under a card.
class _Split extends StatelessWidget {
  const _Split(this.split, this.title);
  final ChallengeSplit split;
  final String title;

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.only(top: AppSpace.md),
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Text(
          '$title (${challengeCount(split.total)})',
          style: Theme.of(context).textTheme.bodySmall,
        ),
        const SizedBox(height: 6),
        ChallengeSplitBar(split: split),
      ],
    ),
  );
}

/// The open question, its two answers, and the time left.
class _QuestionCard extends ConsumerWidget {
  const _QuestionCard({required this.c, required this.q});
  final Challenge c;
  final ChallengeQuestion q;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final t = Theme.of(context).textTheme;
    final m = context.market;
    final now = DateTime.now().add(c.clockOffset);
    final answer = q.answer;
    final split = q.split;
    return AppCard(
      borderColor: answer == null ? m.info.withValues(alpha: 0.45) : null,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              _Day(q.day),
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
                        ? _Pill(
                            'Open until ${istClock(q.locksAt)}',
                            m.info,
                            icon: Icons.schedule_rounded,
                          )
                        : _Pill(
                            'Closes in ${countdownText(left)}',
                            m.warning,
                            icon: Icons.timer_outlined,
                          ),
                  ),
                ),
              ),
            ],
          ),
          const SizedBox(height: 10),
          Text(
            challengeQuestionText(q.day, now),
            style: t.titleMedium?.copyWith(
              fontWeight: FontWeight.w800,
              height: 1.3,
            ),
          ),
          const SizedBox(height: 4),
          Text(
            'Compared with its close on the trading day before.',
            style: t.bodySmall,
          ),
          const _NiftyNow(),
          const SizedBox(height: 14),
          ChallengeChoices(
            chosen: answer,
            onChoose: (choice) => answerChallenge(context, ref, q.day, choice),
          ),
          const SizedBox(height: 10),
          Text(
            answer == null
                ? 'One tap answers. You can change it until '
                      '${challengeLockText(q, now)}.'
                : 'You can change your answer until '
                      '${challengeLockText(q, now)}.',
            style: t.bodySmall?.copyWith(height: 1.4),
          ),
          if (split != null) _Split(split, 'Everyone’s answers so far'),
        ],
      ),
    );
  }
}

/// The last question that locked: the wait for its result, or how it went.
class _LatestCard extends StatelessWidget {
  const _LatestCard({required this.c, required this.r});
  final Challenge c;
  final ChallengeResult r;

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context).textTheme;
    final m = context.market;
    final grey = Theme.of(context).colorScheme.onSurfaceVariant;
    final now = DateTime.now().add(c.clockOffset);
    final answer = r.answer;
    final split = r.split;
    final close = r.close;
    final before = r.previousClose;
    final pct = r.changePct;

    final (String pill, Color color, IconData? icon) = switch (r.state) {
      ChallengeDayState.cancelled => ('Called off', grey, null),
      _ when answer == null => ('Not answered', grey, null),
      ChallengeDayState.waiting => (
        'Waiting for the close',
        m.info,
        Icons.hourglass_top_rounded,
      ),
      ChallengeDayState.settled =>
        r.correct == true
            ? ('You were right', m.up, Icons.check_rounded)
            : ('Not this time', m.down, Icons.close_rounded),
    };

    final (String title, String note) = switch (r.state) {
      ChallengeDayState.cancelled => (
        '${challengeDayTitle(r.day, now)}’s question was called off',
        'It doesn’t count, and it breaks nobody’s streak.',
      ),
      ChallengeDayState.waiting => (
        answer == null
            ? '${challengeDayTitle(r.day, now)}’s question has closed'
            : challengeAnswerText(r.day, answer, now),
        'The result comes a little after the close, usually by 4:15\u00a0pm.',
      ),
      ChallengeDayState.settled => (
        'Nifty 50 ${challengeClosedText(r)}',
        [
          if (close != null && before != null && pct != null)
            'From ${formatInrPlain(before)} to ${formatInrPlain(close)} '
                '(${challengeChangeText(pct)}).',
          if (answer != null) 'You said ${answer.name}.',
          if (r.result == null) 'Level, so every answer was right.',
        ].join(' '),
      ),
    };

    return AppCard(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              _Day(r.day),
              const SizedBox(width: 8),
              Expanded(
                child: Align(
                  alignment: Alignment.centerRight,
                  child: _Pill(pill, color, icon: icon),
                ),
              ),
            ],
          ),
          const SizedBox(height: 10),
          Text(
            title,
            style: t.titleMedium?.copyWith(
              fontWeight: FontWeight.w800,
              height: 1.3,
            ),
          ),
          if (r.state == ChallengeDayState.waiting) const _NiftyNow(),
          const SizedBox(height: 6),
          Text(note, style: t.bodySmall?.copyWith(height: 1.45)),
          if (split != null) _Split(split, 'How everyone answered'),
        ],
      ),
    );
  }
}

class _StreakCard extends StatelessWidget {
  const _StreakCard({required this.c});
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
        ],
      ),
    );
  }
}

/// A month's board: the first 50, and the person below them when they're
/// further down.
class _Board extends ConsumerWidget {
  const _Board({required this.month});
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

class _Rules extends StatelessWidget {
  const _Rules();

  static const _lines = [
    (
      Icons.help_outline_rounded,
      'One question for every trading day: will Nifty 50 close higher or '
          'lower than the day before?',
    ),
    (
      Icons.schedule_rounded,
      'Answer from 3:30\u00a0pm, when the market closes, until it opens again '
          'at 9:15\u00a0am. Over a weekend or a holiday you have longer.',
    ),
    (
      Icons.flag_outlined,
      'The result comes once the exchange has set the day’s closing price, '
          'usually by 4:15\u00a0pm. If Nifty 50 closes level, every answer is '
          'right.',
    ),
    (
      Icons.local_fire_department_outlined,
      'Your streak counts the trading days you answer in a row, right or '
          'wrong. Weekends and holidays don’t break it.',
    ),
    (
      Icons.savings_outlined,
      'It’s for practice and fun: no virtual money is won or lost.',
    ),
  ];

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context).textTheme;
    return AppCard(
      child: Column(
        children: [
          for (final (i, (icon, text)) in _lines.indexed)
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
