import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../../core/design/tokens.dart';
import '../../../data/models/challenge.dart';
import '../../../widgets/error_retry_view.dart';
import '../../../widgets/page_slivers.dart';
import '../../../widgets/ui/market_widgets.dart';
import '../../academy/learn_repository.dart';
import '../../academy/screens/academy_screen.dart';
import '../../academy/widgets/bonus_quizzes_section.dart';
import '../../challenge/challenge_repository.dart';
import '../../challenge/challenge_text.dart';
import '../../challenge/widgets/challenge_cards.dart';
import '../../challenge/widgets/challenge_notify_tile.dart';
import '../../challenge/widgets/challenge_pieces.dart';
import '../../challenge/widgets/challenge_wallet_card.dart';
import '../../home/screens/shell_screen.dart'
    show quizTabIndex, shellTabIndexProvider;
import '../widgets/coin_burst.dart';

/// The Quiz tab, in the middle of the bar: the daily challenge (the day's
/// question, the bonus waiting to be redeemed, the last result, the streak
/// and the month's board), then the bonus quizzes and the Academy. Opened
/// on its own from a notification too.
class QuizScreen extends ConsumerStatefulWidget {
  const QuizScreen({super.key, this.inTab = false});

  /// In the shell's Quiz tab; otherwise a page of its own.
  final bool inTab;

  @override
  ConsumerState<QuizScreen> createState() => _QuizScreenState();
}

class _QuizScreenState extends ConsumerState<QuizScreen> {
  /// Right answers already celebrated with a coin burst, this run of the app.
  static final _celebrated = <String>{};

  final _result = GlobalKey();
  bool _lastMonth = false;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted || widget.inTab) return;
      // Opened from a notification: Home's copy may be some minutes old.
      if (ref.read(challengeProvider).hasValue) _refresh();
      _celebrate();
    });
  }

  bool get _showing {
    if (ModalRoute.of(context)?.isCurrent == false) return false;
    return !widget.inTab || ref.read(shellTabIndexProvider) == quizTabIndex;
  }

  Future<void> _refresh() async {
    ref.invalidate(challengeBoardProvider);
    ref.invalidate(bonusQuizzesProvider);
    await ref.read(challengeProvider.notifier).refresh();
  }

  /// A right answer that earned a bonus, not yet redeemed: coins, once.
  void _celebrate() {
    if (!mounted || !_showing) return;
    final c = ref.read(challengeProvider).value;
    final r = c?.latest;
    if (c == null ||
        r == null ||
        r.state != ChallengeDayState.settled ||
        r.correct != true ||
        r.earned <= 0 ||
        c.wallet.waiting <= 0 ||
        _celebrated.contains(r.day)) {
      return;
    }
    WidgetsBinding.instance.addPostFrameCallback((_) {
      final from = _result.currentContext;
      if (!mounted || from == null || !_celebrated.add(r.day)) return;
      showCoinBurst(from);
    });
  }

  @override
  Widget build(BuildContext context) {
    if (widget.inTab) {
      ref.listen<int>(shellTabIndexProvider, (before, now) {
        if (now != quizTabIndex || before == now) return;
        _refresh();
        _celebrate();
      });
    }
    ref.listen<AsyncValue<Challenge?>>(challengeProvider, (_, _) {
      _celebrate();
    });
    final async = ref.watch(challengeProvider);
    final c = async.value;
    return Scaffold(
      appBar: AppBar(
        title: const Text(
          'Quiz',
          style: TextStyle(fontWeight: FontWeight.w700),
        ),
        actions: [
          if (c != null && c.streak > 0)
            Padding(
              padding: const EdgeInsets.only(right: AppSpace.md),
              child: Center(child: StreakChip(days: c.streak)),
            ),
        ],
      ),
      body: RefreshIndicator(
        onRefresh: _refresh,
        child: CustomScrollView(
          physics: const AlwaysScrollableScrollPhysics(),
          slivers: [
            ..._challenge(async),
            const SliverSection(
              padding: EdgeInsets.fromLTRB(
                AppSpace.md,
                AppSpace.lg,
                AppSpace.md,
                0,
              ),
              child: BonusQuizzesSection(),
            ),
            const SliverToBoxAdapter(
              child: SectionHeader(
                title: 'Learn',
                subtitle: 'Short lessons, each with a quiz',
              ),
            ),
            const SliverSection(
              padding: EdgeInsets.symmetric(horizontal: AppSpace.md),
              child: _AcademyCard(),
            ),
            if (c != null) ...[
              const SliverToBoxAdapter(
                child: SectionHeader(title: 'Notifications'),
              ),
              SliverSection(
                padding: const EdgeInsets.symmetric(horizontal: AppSpace.md),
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
              const SliverToBoxAdapter(
                child: SectionHeader(title: 'How it works'),
              ),
              SliverSection(
                padding: const EdgeInsets.symmetric(horizontal: AppSpace.md),
                child: ChallengeRules(bonus: c.bonus),
              ),
            ],
            SliverToBoxAdapter(
              child: SizedBox(
                height: AppSpace.xxl + MediaQuery.paddingOf(context).bottom,
              ),
            ),
          ],
        ),
      ),
    );
  }

  /// The daily challenge's part of the page.
  List<Widget> _challenge(AsyncValue<Challenge?> async) {
    const side = EdgeInsets.symmetric(horizontal: AppSpace.md);
    final c = async.value;
    if (c == null) {
      final Widget child;
      if (async.hasError) {
        child = ErrorRetryView(
          error: async.error,
          compact: true,
          onRetry: () => ref.invalidate(challengeProvider),
        );
      } else if (async.isLoading) {
        child = const AppCard(
          child: SizedBox(
            height: 200,
            child: Center(child: CircularProgressIndicator()),
          ),
        );
      } else {
        child = const InfoBanner(
          icon: Icons.pause_circle_outline_rounded,
          message:
              'The daily challenge is off just now. The bonus quizzes and '
              'the Academy are below.',
        );
      }
      return [
        const SliverToBoxAdapter(
          child: SectionHeader(title: 'Daily challenge'),
        ),
        SliverSection(padding: side, child: child),
      ];
    }
    final q = c.question;
    final latest = c.latest;
    final month = _lastMonth && c.month.isNotEmpty
        ? previousMonth(c.month)
        : c.month;
    return [
      if (c.wallet.waiting > 0)
        const SliverSection(
          padding: EdgeInsets.fromLTRB(
            AppSpace.md,
            AppSpace.sm,
            AppSpace.md,
            0,
          ),
          child: ChallengeWalletCard(),
        ),
      SliverToBoxAdapter(
        child: SectionHeader(
          title: 'Daily challenge',
          subtitle: c.bonus > 0
              ? 'A question every trading day. Answer right to win '
                    '${challengeRupees(c.bonus)} (virtual).'
              : 'A question every trading day.',
        ),
      ),
      SliverSection(
        padding: side,
        child: q != null
            ? ChallengeQuestionCard(c: c, q: q)
            : const ChallengeNoQuestionCard(),
      ),
      if (latest != null)
        SliverSection(
          padding: side.copyWith(top: AppSpace.sm),
          child: KeyedSubtree(
            key: _result,
            child: ChallengeResultCard(c: c, r: latest),
          ),
        ),
      const SliverToBoxAdapter(child: SectionHeader(title: 'Your streak')),
      SliverSection(
        padding: side,
        child: ChallengeStreakCard(c: c),
      ),
      const SliverToBoxAdapter(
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
      if (month.isNotEmpty) ChallengeBoardSliver(month: month),
    ];
  }
}

/// The way into the Trading Academy.
class _AcademyCard extends StatelessWidget {
  const _AcademyCard();

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context).textTheme;
    final m = context.market;
    return AppCard(
      onTap: () => Navigator.of(
        context,
      ).push(MaterialPageRoute<void>(builder: (_) => const AcademyScreen())),
      child: Row(
        children: [
          Container(
            width: 44,
            height: 44,
            alignment: Alignment.center,
            decoration: BoxDecoration(
              color: m.info.withValues(alpha: 0.14),
              borderRadius: BorderRadius.circular(AppRadius.sm),
            ),
            child: Icon(Icons.school_rounded, color: m.info),
          ),
          const SizedBox(width: 12),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  'Trading Academy',
                  style: t.titleSmall?.copyWith(fontWeight: FontWeight.w700),
                ),
                const SizedBox(height: 2),
                Text(
                  'Learn the basics step by step. Pass a lesson’s quiz for a '
                  'bonus in virtual money.',
                  style: t.bodySmall?.copyWith(height: 1.35),
                ),
              ],
            ),
          ),
          const Icon(Icons.chevron_right_rounded),
        ],
      ),
    );
  }
}
