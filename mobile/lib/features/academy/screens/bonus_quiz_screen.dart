import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../../core/design/tokens.dart';
import '../../../core/error_mapper.dart';
import '../../../widgets/error_retry_view.dart';
import '../../ads/ads_providers.dart';
import '../../ads/rewarded_ads.dart';
import '../../notifications/notifications_provider.dart';
import '../../portfolio/portfolio_providers.dart';
import '../bonus_quiz_format.dart';
import '../bonus_quiz_models.dart';
import '../learn_models.dart';
import '../learn_repository.dart';
import '../widgets/bonus_quizzes_section.dart';
import 'bonus_quiz_play_screen.dart';

/// Readable text on [color]: white on a dark one, deep brown on a light one.
Color _inkOn(Color color) =>
    ThemeData.estimateBrightnessForColor(color) == Brightness.dark
    ? Colors.white
    : const Color(0xFF2A1A00);

/// A bonus quiz made in the admin console: what passing earns and the
/// prizes for the top three, how they're picked, this person's standing and
/// the leaders. Tries are taken on [BonusQuizPlayScreen]. Passing earns the
/// reward, claimed here like a lesson's bonus (after a rewarded ad when the
/// admin asks for one). When the quiz ends the top three are paid their
/// prizes straight away (no ad; an inbox note says so) and everyone sees
/// the answers to their best try.
class BonusQuizScreen extends ConsumerStatefulWidget {
  const BonusQuizScreen({super.key, required this.quizId, this.title});
  final String quizId;

  /// Shown while the quiz loads.
  final String? title;

  @override
  ConsumerState<BonusQuizScreen> createState() => _BonusQuizScreenState();
}

class _BonusQuizScreenState extends ConsumerState<BonusQuizScreen> {
  late final LearnRepository _repo;

  BonusQuizDetail? _detail;
  bool _loading = true;
  Object? _loadError;

  /// The reward for passing, as this screen last saw it.
  LessonBonus _reward = LessonBonus.none;

  /// The try just handed in.
  TryResult? _lastTry;

  bool _starting = false;
  bool _claiming = false;
  String? _claimNote;

  /// An ad was watched but AdMob's confirmation hadn't reached the server.
  String? _pendingTicket;

  /// The countdown that last ran out (each reloads the quiz once).
  DateTime? _reloadedFor;

  @override
  void initState() {
    super.initState();
    _repo = ref.read(learnRepositoryProvider);
    unawaited(_load());
  }

  Future<void> _load() async {
    try {
      final detail = await _repo.bonusQuiz(widget.quizId);
      if (!mounted) return;
      setState(() {
        _detail = detail;
        _reward = detail.quiz.reward;
        _loading = false;
        _loadError = null;
      });
      // Live, an ad may back a retry or the claim; otherwise only a claim.
      final reward = _reward;
      if (detail.quiz.isLive
          ? reward.mayShowAd
          : reward.needsAd && reward.claimable) {
        warmRewardedAd(ref.read(adsProvider));
      }
    } catch (e) {
      if (!mounted) return;
      final shown = _detail != null;
      setState(() {
        _loading = false;
        if (!shown) _loadError = e;
      });
      if (shown) _say(friendlyError(e));
    }
  }

  void _retryLoad() {
    setState(() {
      _loading = true;
      _loadError = null;
    });
    unawaited(_load());
  }

  void _say(String text) {
    ScaffoldMessenger.of(context)
      ..hideCurrentSnackBar()
      ..showSnackBar(SnackBar(content: Text(text)));
  }

  /// The quiz opened or closed: show it as it is now (once per change; the
  /// server goes by its own clock, so after a moment's grace).
  void _countdownDone(DateTime target) {
    if (_reloadedFor == target) return;
    _reloadedFor = target;
    ref.invalidate(bonusQuizzesProvider);
    Future<void>.delayed(const Duration(seconds: 2), () {
      if (mounted) unawaited(_load());
    });
  }

  Future<bool> _confirmStart(BonusQuiz quiz, {required bool retry}) async {
    final s = quiz.scoring;
    final time = quizDuration(quiz.timeLimitSec * 1000);
    final costs = [
      if (s.penaltyRetry > 0) 'another try costs ${s.penaltyRetry} points',
      if (s.penaltyWrong > 0) 'its wrong answers count against you too',
    ];
    final body = retry
        ? 'Your best try counts for the reward. For the top 3, '
              '${costs.isEmpty ? 'it only adds a chance' : costs.join(', and ')}. '
              'You’ll have $time, and the clock keeps running if you leave.'
        : '${quiz.questions == 1 ? '1 question' : '${quiz.questions} questions'}, '
              '$time. The clock starts now and keeps running if you leave '
              'the quiz.';
    final go = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(retry ? 'Try again?' : 'Start the quiz?'),
        content: Text(body),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(ctx).pop(false),
            child: const Text('Not now'),
          ),
          FilledButton(
            onPressed: () => Navigator.of(ctx).pop(true),
            child: Text(retry ? 'Try again' : 'Start'),
          ),
        ],
      ),
    );
    return go == true;
  }

  Future<void> _play() async {
    final detail = _detail;
    if (detail == null || _starting) return;
    final quiz = detail.quiz;
    final open = quiz.openTry;
    if (open != null &&
        !open.deadline.isAfter(DateTime.now().add(detail.offset))) {
      // Its time ran out while this page was open: starting now would
      // begin another try, unasked. Show the quiz as it is instead.
      _say('Your try’s time ran out, so it counts as all wrong.');
      ref.invalidate(bonusQuizzesProvider);
      await _load();
      return;
    }
    if (open == null) {
      final retry = (quiz.me?.attempts ?? 0) > 0;
      if (!await _confirmStart(quiz, retry: retry) || !mounted) return;
      if (retry && _reward.retryWithAd) {
        setState(() => _starting = true);
        final outcome = await showRewardedAd(ref.read(adsProvider));
        if (!mounted) return;
        if (outcome == RewardedOutcome.closedEarly) {
          setState(() => _starting = false);
          _say('Watch the ad to the end to try again.');
          return;
        }
        // No ad to show right now: the try isn't held back for that.
      }
    }
    setState(() => _starting = true);
    try {
      final started = await _repo.startBonusTry(quiz.id);
      if (!mounted) return;
      final result = await Navigator.of(context).push<TryResult>(
        MaterialPageRoute(
          builder: (_) => BonusQuizPlayScreen(quiz: quiz, started: started),
        ),
      );
      if (!mounted) return;
      if (result != null) {
        setState(() {
          _lastTry = result;
          _reward = result.reward;
        });
      }
      ref.invalidate(bonusQuizzesProvider);
      await _load();
    } catch (e) {
      if (!mounted) return;
      _say(friendlyError(e));
      // It may have closed, or the tries run out: show it as it is now.
      unawaited(_load());
    } finally {
      if (mounted) setState(() => _starting = false);
    }
  }

  Future<void> _claim() async {
    final reward = _reward;
    if (!reward.claimable || _claiming) return;
    setState(() {
      _claiming = true;
      _claimNote = null;
    });
    try {
      BonusClaim? out;
      final pending = _pendingTicket;
      if (!reward.needsAd) {
        out = await _repo.claimQuizReward(widget.quizId);
      } else if (pending != null) {
        out = await _confirm(pending);
      } else {
        final ticket = await _repo.quizRewardTicket(widget.quizId);
        if (!mounted) return;
        final shown = await showRewardedAd(
          ref.read(adsProvider),
          ticket: ticket,
        );
        if (!mounted) return;
        switch (shown) {
          case RewardedOutcome.rewarded:
            out = await _confirm(ticket);
          case RewardedOutcome.closedEarly:
            _claimNote = 'Watch the ad to the end to claim your reward.';
          case RewardedOutcome.unavailable:
            if (reward.noAdFallback) {
              out = await _repo.claimQuizReward(widget.quizId, noAd: true);
            } else {
              _claimNote =
                  'No ad is available right now. Try again in a little while.';
            }
        }
      }
      if (out != null && out.claimed && mounted) _claimed(out.amount);
    } catch (e) {
      _claimNote = friendlyError(e);
    } finally {
      if (mounted) setState(() => _claiming = false);
    }
  }

  /// Claims with the watched ad's ticket; under server-side verification
  /// the reward is paid once AdMob's callback reaches the server, so this
  /// asks a few times.
  Future<BonusClaim?> _confirm(String ticket) async {
    for (var attempt = 0; attempt < 6; attempt++) {
      if (attempt > 0) await Future<void>.delayed(const Duration(seconds: 2));
      if (!mounted) return null;
      final out = await _repo.claimQuizReward(widget.quizId, ticket: ticket);
      if (out.claimed) {
        _pendingTicket = null;
        return out;
      }
    }
    _pendingTicket = ticket;
    _claimNote =
        'Google is still confirming the ad. Your reward will be added '
        'within a few minutes: check again shortly.';
    return null;
  }

  void _claimed(int amount) {
    final paid = amount > 0 ? amount : _reward.amount;
    final title = _detail?.quiz.title ?? widget.title ?? 'a bonus quiz';
    setState(() => _reward = _reward.withState('claimed'));
    ref.invalidate(portfolioProvider);
    ref.invalidate(bonusQuizzesProvider);
    unawaited(
      ref
          .read(notificationsProvider.notifier)
          .push(
            kind: AppNotificationKind.info,
            title: 'Bonus added: ${quizRupees(paid)}',
            body: 'For passing $title. It’s in your cash balance.',
          ),
    );
    _say('${quizRupees(paid)} added to your cash balance.');
  }

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final detail = _detail;
    final title = detail?.quiz.title ?? widget.title;
    final actions = detail == null ? null : _actions(detail.quiz);
    return Scaffold(
      appBar: AppBar(
        title: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            const Text(
              'Bonus quiz',
              style: TextStyle(fontWeight: FontWeight.w700, fontSize: 16),
            ),
            if (title != null)
              Text(
                title,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: TextStyle(
                  fontSize: 12,
                  color: scheme.onSurface.withValues(alpha: 0.6),
                ),
              ),
          ],
        ),
      ),
      body: _body(),
      bottomNavigationBar: actions == null
          ? null
          : SafeArea(
              top: false,
              child: Padding(
                padding: const EdgeInsets.fromLTRB(
                  AppSpace.lg,
                  AppSpace.xs,
                  AppSpace.lg,
                  AppSpace.sm,
                ),
                child: actions,
              ),
            ),
    );
  }

  Widget _body() {
    if (_loading) return const Center(child: CircularProgressIndicator());
    final detail = _detail;
    if (detail == null) {
      return SafeArea(
        child: ErrorRetryView(error: _loadError, onRetry: _retryLoad),
      );
    }
    final quiz = detail.quiz;
    final me = quiz.me;
    final review = detail.review;
    final lastTry = _lastTry;
    const gap = SizedBox(height: AppSpace.sm);
    return RefreshIndicator(
      onRefresh: _load,
      child: ListView(
        physics: const AlwaysScrollableScrollPhysics(),
        padding: const EdgeInsets.fromLTRB(
          AppSpace.lg,
          AppSpace.sm,
          AppSpace.lg,
          AppSpace.xl,
        ),
        children: [
          _Header(
            quiz: quiz,
            offset: detail.offset,
            onCountdownDone: _countdownDone,
          ),
          if (lastTry != null) ...[gap, _LastTry(result: lastTry)],
          if (_reward.claimable) ...[
            gap,
            _ClaimPanel(reward: _reward, note: _claimNote),
          ],
          gap,
          _Rewards(quiz: quiz, reward: _reward),
          gap,
          _Rules(quiz: quiz),
          gap,
          _Scoring(quiz: quiz),
          if (me != null && me.attempts > 0) ...[
            gap,
            _Standing(quiz: quiz, me: me),
          ],
          gap,
          _Leaders(detail: detail),
          if (review != null && review.isNotEmpty) ...[
            const SizedBox(height: AppSpace.md),
            _Review(items: review, tookPart: (me?.attempts ?? 0) > 0),
          ],
        ],
      ),
    );
  }

  Widget? _actions(BonusQuiz quiz) {
    final gold = context.market.gold;
    final primary = FilledButton.styleFrom(
      backgroundColor: gold,
      foregroundColor: _inkOn(gold),
      minimumSize: const Size.fromHeight(50),
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(AppRadius.sm),
      ),
      // From the theme's label style: a bare TextStyle drops the app font.
      textStyle: Theme.of(context).textTheme.labelLarge?.copyWith(
        fontWeight: FontWeight.w800,
        fontSize: 14.5,
      ),
    );
    const busy = SizedBox(
      width: 20,
      height: 20,
      child: CircularProgressIndicator(strokeWidth: 2.4),
    );
    final me = quiz.me;
    final open = quiz.openTry;
    // The next try, if there's one to take.
    final String? playLabel = !quiz.isLive
        ? null
        : open != null
        ? 'Go back to your try'
        : quiz.attemptsLeft <= 0
        ? null
        : (me?.attempts ?? 0) == 0
        ? 'Start the quiz'
        : quiz.passed
        ? 'Try again for a better score'
        : quiz.attemptsLeft == 1
        ? 'Try again (last try)'
        : 'Try again (${quiz.attemptsLeft} tries left)';
    final withAd =
        open == null && (me?.attempts ?? 0) > 0 && _reward.retryWithAd;

    if (_reward.claimable) {
      final checking = _pendingTicket != null;
      return Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          FilledButton.icon(
            style: primary,
            onPressed: _claiming || _starting ? null : _claim,
            icon: _claiming
                ? busy
                : Icon(
                    checking
                        ? Icons.refresh_rounded
                        : _reward.needsAd
                        ? Icons.ondemand_video_rounded
                        : Icons.redeem_rounded,
                  ),
            label: Text(
              checking
                  ? 'Check again'
                  : _reward.needsAd
                  ? 'Watch an ad to claim ${quizRupees(_reward.amount)}'
                  : 'Claim ${quizRupees(_reward.amount)}',
            ),
          ),
          if (playLabel != null) ...[
            const SizedBox(height: AppSpace.xxs),
            TextButton(
              onPressed: _claiming || _starting ? null : _play,
              child: Text(playLabel),
            ),
          ],
        ],
      );
    }
    if (playLabel != null) {
      return FilledButton.icon(
        style: primary,
        onPressed: _starting ? null : _play,
        icon: _starting
            ? busy
            : Icon(
                withAd
                    ? Icons.ondemand_video_rounded
                    : open != null
                    ? Icons.timer_outlined
                    : Icons.play_arrow_rounded,
              ),
        label: Text(withAd ? '$playLabel · after an ad' : playLabel),
      );
    }
    if (quiz.isUpcoming) {
      return FilledButton(
        style: primary,
        onPressed: null,
        child: ServerCountdown(
          target: quiz.startsAt,
          offset: _detail?.offset ?? Duration.zero,
          builder: (_, left) => Text(
            left > Duration.zero
                ? 'Opens in ${countdownText(left)}'
                : 'Opening…',
          ),
        ),
      );
    }
    return null;
  }
}

/// A card with a heading, as the page's sections are laid out.
class _Section extends StatelessWidget {
  const _Section({required this.title, required this.child, this.trailing});
  final String title;
  final Widget child;
  final Widget? trailing;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return Container(
      padding: const EdgeInsets.all(AppSpace.md),
      decoration: BoxDecoration(
        color: scheme.surfaceContainerHighest.withValues(alpha: 0.3),
        borderRadius: BorderRadius.circular(AppRadius.md),
        border: Border.all(color: scheme.outlineVariant.withValues(alpha: 0.3)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Expanded(
                child: Text(
                  title,
                  style: const TextStyle(
                    fontSize: 14.5,
                    fontWeight: FontWeight.w800,
                  ),
                ),
              ),
              ?trailing,
            ],
          ),
          const SizedBox(height: AppSpace.xs),
          child,
        ],
      ),
    );
  }
}

/// A line of a section: an icon, then text that wraps.
class _Line extends StatelessWidget {
  const _Line({required this.icon, required this.text, this.color});
  final IconData icon;
  final String text;
  final Color? color;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return Padding(
      padding: const EdgeInsets.only(top: 6),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Icon(
            icon,
            size: 16,
            color: color ?? scheme.onSurface.withValues(alpha: 0.6),
          ),
          const SizedBox(width: AppSpace.xs),
          Expanded(
            child: Text(
              text,
              style: TextStyle(
                fontSize: 13,
                height: 1.4,
                color: scheme.onSurface.withValues(alpha: 0.85),
              ),
            ),
          ),
        ],
      ),
    );
  }
}

class _Header extends StatelessWidget {
  const _Header({
    required this.quiz,
    required this.offset,
    required this.onCountdownDone,
  });

  final BonusQuiz quiz;
  final Duration offset;
  final void Function(DateTime target) onCountdownDone;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final market = context.market;
    final gold = market.gold;
    final (String status, Color statusColor) = switch (quiz.status) {
      'live' => ('LIVE', market.up),
      'upcoming' => ('COMING UP', market.info),
      'ended' => ('CLOSED · RESULTS SOON', market.warning),
      _ => ('ENDED', scheme.onSurface.withValues(alpha: 0.6)),
    };
    final target = quiz.isUpcoming ? quiz.startsAt : quiz.endsAt;
    final window = quiz.isUpcoming
        ? 'Open ${quizWhen(quiz.startsAt)} to ${quizWhen(quiz.endsAt)}'
        : quiz.isLive
        ? 'Closes ${quizWhen(quiz.endsAt)}'
        : null;
    return Container(
      padding: const EdgeInsets.all(AppSpace.md),
      decoration: BoxDecoration(
        gradient: LinearGradient(
          colors: [
            gold.withValues(alpha: 0.16),
            scheme.surfaceContainerHighest.withValues(alpha: 0.35),
          ],
          begin: Alignment.topLeft,
          end: Alignment.bottomRight,
        ),
        borderRadius: BorderRadius.circular(AppRadius.md),
        border: Border.all(color: gold.withValues(alpha: 0.3)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Container(
                width: 40,
                height: 40,
                alignment: Alignment.center,
                decoration: BoxDecoration(
                  color: gold.withValues(alpha: 0.2),
                  borderRadius: BorderRadius.circular(AppRadius.sm),
                ),
                child: Icon(Icons.emoji_events_rounded, color: gold, size: 22),
              ),
              const SizedBox(width: AppSpace.sm),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    QuizStatusPill(label: status, color: statusColor),
                    const SizedBox(height: 4),
                    Text(
                      quiz.title,
                      style: const TextStyle(
                        fontSize: 17,
                        fontWeight: FontWeight.w800,
                        height: 1.25,
                      ),
                    ),
                  ],
                ),
              ),
            ],
          ),
          if (quiz.description.trim().isNotEmpty) ...[
            const SizedBox(height: AppSpace.sm),
            Text(
              quiz.description.trim(),
              style: TextStyle(
                fontSize: 13,
                height: 1.45,
                color: scheme.onSurface.withValues(alpha: 0.8),
              ),
            ),
          ],
          const SizedBox(height: AppSpace.sm),
          Row(
            children: [
              Icon(
                Icons.schedule_rounded,
                size: 16,
                color: scheme.onSurface.withValues(alpha: 0.7),
              ),
              const SizedBox(width: 6),
              Expanded(
                child: QuizWhenText(
                  quiz: quiz,
                  offset: offset,
                  onCountdownDone: () => onCountdownDone(target),
                  style: const TextStyle(
                    fontSize: 13,
                    fontWeight: FontWeight.w700,
                  ),
                ),
              ),
            ],
          ),
          if (window != null)
            Padding(
              padding: const EdgeInsets.only(left: 22, top: 2),
              child: Text(
                window,
                style: TextStyle(
                  fontSize: 12,
                  color: scheme.onSurface.withValues(alpha: 0.6),
                ),
              ),
            ),
        ],
      ),
    );
  }
}

/// How the try just handed in went.
class _LastTry extends StatelessWidget {
  const _LastTry({required this.result});
  final TryResult result;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final market = context.market;
    final r = result;
    final left = r.me.attemptsLeft;
    final tries = left <= 0
        ? 'That was your last try.'
        : left == 1
        ? 'You have 1 try left.'
        : 'You have $left tries left.';
    final (String title, String body, Color color, IconData icon) = r.timedOut
        ? (
            'Time ran out',
            'That try was handed in after its time was up, so it counts '
                'as all wrong.',
            market.warning,
            Icons.timer_off_outlined,
          )
        : r.passed
        ? (
            '${r.right} of ${r.total} right: you passed!',
            'You needed ${r.passMark}. The answers come out when the quiz '
                'ends.',
            market.up,
            Icons.emoji_events_rounded,
          )
        : (
            '${r.right} of ${r.total} right',
            'You need ${r.passMark} to pass. $tries',
            market.warning,
            Icons.replay_rounded,
          );
    return Container(
      padding: const EdgeInsets.all(AppSpace.md),
      decoration: BoxDecoration(
        color: color.withValues(alpha: 0.1),
        borderRadius: BorderRadius.circular(AppRadius.md),
        border: Border.all(color: color.withValues(alpha: 0.4)),
      ),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Icon(icon, color: color, size: 20),
          const SizedBox(width: AppSpace.xs),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  title,
                  style: const TextStyle(
                    fontSize: 15,
                    fontWeight: FontWeight.w800,
                  ),
                ),
                const SizedBox(height: 4),
                Text(
                  body,
                  style: TextStyle(
                    fontSize: 13,
                    height: 1.45,
                    color: scheme.onSurface.withValues(alpha: 0.8),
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

/// The reward earned and waiting to be claimed.
class _ClaimPanel extends StatelessWidget {
  const _ClaimPanel({required this.reward, this.note});
  final LessonBonus reward;
  final String? note;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final market = context.market;
    final gold = market.gold;
    final text = note;
    return Container(
      padding: const EdgeInsets.all(AppSpace.md),
      decoration: BoxDecoration(
        color: gold.withValues(alpha: 0.12),
        borderRadius: BorderRadius.circular(AppRadius.md),
        border: Border.all(color: gold.withValues(alpha: 0.5)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Icon(Icons.redeem_rounded, color: gold, size: 20),
              const SizedBox(width: AppSpace.xs),
              Expanded(
                child: Text(
                  'You’ve earned ${quizRupees(reward.amount)}',
                  style: const TextStyle(
                    fontSize: 15,
                    fontWeight: FontWeight.w800,
                  ),
                ),
              ),
            ],
          ),
          const SizedBox(height: 4),
          Text(
            reward.needsAd
                ? 'Watch a short ad to add it to your cash balance.'
                : 'Claim it to add it to your cash balance.',
            style: TextStyle(
              fontSize: 13,
              height: 1.45,
              color: scheme.onSurface.withValues(alpha: 0.8),
            ),
          ),
          if (text != null) ...[
            const SizedBox(height: AppSpace.xs),
            Text(
              text,
              style: TextStyle(
                fontSize: 12.5,
                fontWeight: FontWeight.w700,
                color: market.warning,
              ),
            ),
          ],
        ],
      ),
    );
  }
}

/// What passing earns, and the prizes for the top three.
class _Rewards extends StatelessWidget {
  const _Rewards({required this.quiz, required this.reward});
  final BonusQuiz quiz;
  final LessonBonus reward;

  @override
  Widget build(BuildContext context) {
    final market = context.market;
    final pass =
        'Get at least ${quiz.passMark} of ${quiz.questions} right in one try';
    final String rewardText;
    if (reward.claimed) {
      rewardText =
          '$pass. Your ${quizRupees(reward.amount)} reward is in '
          'your cash balance.';
    } else if (reward.claimable) {
      rewardText =
          '$pass. You did: your ${quizRupees(reward.amount)} '
          'reward is waiting.';
    } else if (reward.amount > 0) {
      rewardText =
          '$pass to earn ${quizRupees(reward.amount)}'
          '${reward.needsAd ? ', claimed after a short ad' : ''}.';
    } else {
      rewardText = '$pass to pass.';
    }
    return _Section(
      title: 'What you can win',
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          _Line(
            icon: reward.claimed
                ? Icons.check_circle_rounded
                : Icons.workspace_premium_rounded,
            color: reward.claimed ? market.up : market.gold,
            text: rewardText,
          ),
          if (quiz.hasPrizes) ...[
            const SizedBox(height: AppSpace.sm),
            Row(
              children: [
                for (var i = 0; i < 3; i++) ...[
                  if (i > 0) const SizedBox(width: AppSpace.xs),
                  Expanded(
                    child: _PrizeBox(place: i + 1, amount: quiz.prizes[i]),
                  ),
                ],
              ],
            ),
            const _Line(
              icon: Icons.emoji_events_outlined,
              text:
                  'Prizes go straight into the cash balance of the top three '
                  'when the quiz ends, with a note in your inbox. No ad '
                  'needed.',
            ),
          ],
        ],
      ),
    );
  }
}

/// The 1st, 2nd and 3rd place colours.
Color _placeColor(BuildContext context, int place) => switch (place) {
  1 => context.market.gold,
  2 => const Color(0xFF94A3B8),
  3 => const Color(0xFFCD7F32),
  _ => Theme.of(context).colorScheme.onSurface.withValues(alpha: 0.6),
};

class _PrizeBox extends StatelessWidget {
  const _PrizeBox({required this.place, required this.amount});
  final int place;
  final int amount;

  @override
  Widget build(BuildContext context) {
    final color = _placeColor(context, place);
    return Container(
      padding: const EdgeInsets.symmetric(vertical: 10, horizontal: 6),
      decoration: BoxDecoration(
        color: color.withValues(alpha: 0.12),
        borderRadius: BorderRadius.circular(AppRadius.sm),
        border: Border.all(color: color.withValues(alpha: 0.45)),
      ),
      child: Column(
        children: [
          Text(
            ordinal(place),
            style: TextStyle(
              fontSize: 12,
              fontWeight: FontWeight.w800,
              color: color,
            ),
          ),
          const SizedBox(height: 2),
          FittedBox(
            fit: BoxFit.scaleDown,
            child: Text(
              amount > 0 ? quizRupees(amount) : '—',
              style: const TextStyle(fontSize: 14, fontWeight: FontWeight.w800),
            ),
          ),
        ],
      ),
    );
  }
}

class _Rules extends StatelessWidget {
  const _Rules({required this.quiz});
  final BonusQuiz quiz;

  @override
  Widget build(BuildContext context) {
    final n = quiz.questions;
    return _Section(
      title: 'How it works',
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          _Line(
            icon: Icons.quiz_outlined,
            text:
                '${n == 1 ? '1 question' : '$n questions'}, '
                '${quizDuration(quiz.timeLimitSec * 1000)} for each try. The '
                'clock keeps running if you leave.',
          ),
          _Line(
            icon: Icons.replay_rounded,
            text: quiz.maxAttempts == 1
                ? 'One try.'
                : '${quiz.maxAttempts} tries. Your best one counts.',
          ),
          _Line(
            icon: Icons.flag_outlined,
            text:
                'Pass mark: ${quiz.passMark} of $n right '
                '(${quiz.passPercent}%).',
          ),
          const _Line(
            icon: Icons.visibility_off_outlined,
            text:
                'While the quiz is open you see how many you got right, not '
                'which. The answers come out when it ends.',
          ),
        ],
      ),
    );
  }
}

/// How the top three are picked, with this quiz's weights.
class _Scoring extends StatelessWidget {
  const _Scoring({required this.quiz});
  final BonusQuiz quiz;

  @override
  Widget build(BuildContext context) {
    final market = context.market;
    final s = quiz.scoring;
    return _Section(
      title: quiz.hasPrizes ? 'How the top 3 are picked' : 'How you’re ranked',
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          _Line(
            icon: Icons.add_circle_outline_rounded,
            color: market.up,
            text:
                '${s.pointsRight} points for each right answer in your '
                'best try.',
          ),
          if (s.penaltyWrong > 0)
            _Line(
              icon: Icons.remove_circle_outline_rounded,
              color: market.down,
              text:
                  '${s.penaltyWrong} off for each wrong or skipped answer, '
                  'in every try.',
            ),
          if (s.penaltyRetry > 0)
            _Line(
              icon: Icons.remove_circle_outline_rounded,
              color: market.down,
              text: '${s.penaltyRetry} off for each try after your first.',
            ),
          if (s.speedBonus > 0)
            _Line(
              icon: Icons.speed_rounded,
              color: market.up,
              text:
                  'Up to ${s.speedBonus} more for speed: the quicker your '
                  'best try, the more (scaled by its right answers).',
            ),
          const _Line(
            icon: Icons.info_outline_rounded,
            text:
                'Only those who pass are ranked. A tie goes to whoever '
                'handed in their best try first, then to fewer tries.',
          ),
        ],
      ),
    );
  }
}

class _Standing extends StatelessWidget {
  const _Standing({required this.quiz, required this.me});
  final BonusQuiz quiz;
  final MyStanding me;

  @override
  Widget build(BuildContext context) {
    final market = context.market;
    final rank = me.rank;
    final prize = me.prize;
    final String place;
    if (!me.passed) {
      place = 'Pass to be ranked';
    } else if (rank == null) {
      place = '—';
    } else {
      place = quiz.isLive ? '${ordinal(rank)} so far' : ordinal(rank);
    }
    return _Section(
      title: 'Your standing',
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          const SizedBox(height: 4),
          Wrap(
            spacing: AppSpace.lg,
            runSpacing: AppSpace.sm,
            children: [
              _Stat(
                label: 'Tries',
                value: '${me.attempts} of ${quiz.maxAttempts}',
              ),
              _Stat(
                label: 'Best try',
                value: '${me.bestRight} of ${quiz.questions} right',
              ),
              if (me.bestDurationMs > 0)
                _Stat(
                  label: 'Time taken',
                  value: quizDuration(me.bestDurationMs),
                ),
              _Stat(label: 'Score', value: '${me.score}'),
              _Stat(label: 'Rank', value: place),
            ],
          ),
          if (prize != null && prize > 0 && rank != null)
            _Line(
              icon: Icons.emoji_events_rounded,
              color: market.gold,
              text:
                  'You won ${quizRupees(prize)} for ${ordinal(rank)} '
                  'place. It’s in your cash balance.',
            )
          else if (me.passed && quiz.isLive && quiz.hasPrizes)
            const _Line(
              icon: Icons.hourglass_top_rounded,
              text: 'Places are final when the quiz ends.',
            ),
        ],
      ),
    );
  }
}

class _Stat extends StatelessWidget {
  const _Stat({required this.label, required this.value});
  final String label;
  final String value;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      mainAxisSize: MainAxisSize.min,
      children: [
        Text(
          label.toUpperCase(),
          style: TextStyle(
            fontSize: 10,
            fontWeight: FontWeight.w800,
            letterSpacing: 0.5,
            color: scheme.onSurface.withValues(alpha: 0.55),
          ),
        ),
        const SizedBox(height: 2),
        Text(
          value,
          style: const TextStyle(fontSize: 14, fontWeight: FontWeight.w800),
        ),
      ],
    );
  }
}

class _Leaders extends StatelessWidget {
  const _Leaders({required this.detail});
  final BonusQuizDetail detail;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final quiz = detail.quiz;
    final leaders = detail.leaders;
    final passers = detail.passers;
    final me = quiz.me;
    final myRank = me?.rank;
    final meListed = leaders.any((l) => l.me);
    final String sub;
    if (quiz.isUpcoming) {
      sub = 'The leaders show here once the quiz opens.';
    } else if (passers == 0) {
      sub = quiz.isLive
          ? 'No one has passed yet. Be the first!'
          : 'No one passed this quiz.';
    } else {
      sub = quiz.isLive
          ? '$passers passed so far. Places are final when it ends.'
          : '$passers passed.';
    }
    return _Section(
      title: 'Leaderboard',
      trailing: quiz.isFinished
          ? QuizStatusPill(label: 'FINAL', color: context.market.up)
          : quiz.isLive
          ? QuizStatusPill(label: 'LIVE', color: context.market.up)
          : null,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(
            sub,
            style: TextStyle(
              fontSize: 12.5,
              color: scheme.onSurface.withValues(alpha: 0.65),
            ),
          ),
          for (final row in leaders) ...[
            const SizedBox(height: AppSpace.xs),
            _LeaderTile(row: row, questions: quiz.questions),
          ],
          if (!meListed && me != null && me.passed && myRank != null) ...[
            const SizedBox(height: AppSpace.xs),
            _LeaderTile(
              row: LeaderRow(
                rank: myRank,
                name: null,
                score: me.score,
                bestRight: me.bestRight,
                bestDurationMs: me.bestDurationMs,
                attempts: me.attempts,
                prize: me.prize,
                me: true,
              ),
              questions: quiz.questions,
            ),
          ],
        ],
      ),
    );
  }
}

class _LeaderTile extends StatelessWidget {
  const _LeaderTile({required this.row, required this.questions});
  final LeaderRow row;
  final int questions;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final market = context.market;
    final color = _placeColor(context, row.rank);
    final prize = row.prize;
    final name = row.me ? 'You' : (row.name ?? 'A trader');
    final tries = row.attempts == 1 ? '1 try' : '${row.attempts} tries';
    return Container(
      padding: const EdgeInsets.fromLTRB(10, 8, 12, 8),
      decoration: BoxDecoration(
        color: row.me
            ? market.gold.withValues(alpha: 0.1)
            : scheme.surface.withValues(alpha: 0.5),
        borderRadius: BorderRadius.circular(AppRadius.sm),
        border: Border.all(
          color: row.me
              ? market.gold.withValues(alpha: 0.5)
              : scheme.outlineVariant.withValues(alpha: 0.3),
        ),
      ),
      child: Row(
        children: [
          Container(
            width: 30,
            height: 30,
            alignment: Alignment.center,
            decoration: BoxDecoration(
              shape: BoxShape.circle,
              color: color.withValues(alpha: row.rank <= 3 ? 0.2 : 0.1),
              border: Border.all(color: color.withValues(alpha: 0.6)),
            ),
            child: Text(
              '${row.rank}',
              style: TextStyle(
                fontSize: 12.5,
                fontWeight: FontWeight.w800,
                color: row.rank <= 3 ? color : scheme.onSurface,
              ),
            ),
          ),
          const SizedBox(width: AppSpace.sm),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  name,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: const TextStyle(
                    fontSize: 13.5,
                    fontWeight: FontWeight.w800,
                  ),
                ),
                Text(
                  '${row.bestRight}/$questions right · '
                  '${quizDuration(row.bestDurationMs)} · $tries',
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(
                    fontSize: 11.5,
                    color: scheme.onSurface.withValues(alpha: 0.6),
                  ),
                ),
              ],
            ),
          ),
          const SizedBox(width: AppSpace.xs),
          Column(
            crossAxisAlignment: CrossAxisAlignment.end,
            children: [
              Text(
                '${row.score}',
                style: const TextStyle(
                  fontSize: 14,
                  fontWeight: FontWeight.w800,
                  fontFeatures: [FontFeature.tabularFigures()],
                ),
              ),
              Text(
                prize != null && prize > 0 ? quizRupees(prize) : 'points',
                style: TextStyle(
                  fontSize: 11,
                  fontWeight: prize != null && prize > 0
                      ? FontWeight.w800
                      : FontWeight.w500,
                  color: prize != null && prize > 0
                      ? market.gold
                      : scheme.onSurface.withValues(alpha: 0.55),
                ),
              ),
            ],
          ),
        ],
      ),
    );
  }
}

/// Once the quiz is over: the person's best try, the answers and why.
class _Review extends StatelessWidget {
  const _Review({required this.items, required this.tookPart});
  final List<ReviewItem> items;

  /// They took the quiz (else there's no try to mark: just the answers).
  final bool tookPart;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final right = items.where((i) => i.chosen == i.answer).length;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Padding(
          padding: const EdgeInsets.symmetric(horizontal: 4),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              const Text(
                'The answers',
                style: TextStyle(fontSize: 15, fontWeight: FontWeight.w800),
              ),
              const SizedBox(height: 2),
              Text(
                tookPart
                    ? 'Your best try: $right of ${items.length} right.'
                    : 'You didn’t take this quiz. Here’s how it went.',
                style: TextStyle(
                  fontSize: 12,
                  color: scheme.onSurface.withValues(alpha: 0.6),
                ),
              ),
            ],
          ),
        ),
        for (var i = 0; i < items.length; i++) ...[
          const SizedBox(height: AppSpace.sm),
          _ReviewCard(
            number: i + 1,
            total: items.length,
            item: items[i],
            marked: tookPart,
          ),
        ],
      ],
    );
  }
}

class _ReviewCard extends StatelessWidget {
  const _ReviewCard({
    required this.number,
    required this.total,
    required this.item,
    required this.marked,
  });

  final int number;
  final int total;
  final ReviewItem item;

  /// Marks the person's choice right or wrong (they took the quiz).
  final bool marked;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final market = context.market;
    final right = item.chosen == item.answer;
    final skipped = item.chosen < 0;
    final Color? markColor = marked ? (right ? market.up : market.down) : null;
    return Container(
      padding: const EdgeInsets.fromLTRB(
        AppSpace.md,
        AppSpace.sm,
        AppSpace.md,
        AppSpace.sm,
      ),
      decoration: BoxDecoration(
        color: scheme.surfaceContainerHighest.withValues(alpha: 0.3),
        borderRadius: BorderRadius.circular(AppRadius.md),
        border: Border.all(
          color:
              markColor?.withValues(alpha: 0.4) ??
              scheme.outlineVariant.withValues(alpha: 0.3),
        ),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            !marked
                ? 'QUESTION $number OF $total'
                : skipped
                ? 'QUESTION $number OF $total · SKIPPED'
                : right
                ? 'QUESTION $number OF $total · RIGHT'
                : 'QUESTION $number OF $total · WRONG',
            style: TextStyle(
              fontSize: 10.5,
              fontWeight: FontWeight.w800,
              letterSpacing: 0.6,
              color: markColor ?? market.gold,
            ),
          ),
          const SizedBox(height: 6),
          Text(
            item.question,
            style: const TextStyle(
              fontSize: 15,
              fontWeight: FontWeight.w800,
              height: 1.35,
            ),
          ),
          const SizedBox(height: AppSpace.xs),
          for (var o = 0; o < item.options.length; o++)
            _ReviewOption(
              text: item.options[o],
              isAnswer: o == item.answer,
              isChosen: marked && o == item.chosen,
            ),
          if (item.why.trim().isNotEmpty)
            Container(
              margin: const EdgeInsets.only(top: AppSpace.xxs),
              padding: const EdgeInsets.fromLTRB(12, 10, 12, 10),
              decoration: BoxDecoration(
                color: market.up.withValues(alpha: 0.1),
                borderRadius: BorderRadius.circular(AppRadius.xs),
                border: Border.all(color: market.up.withValues(alpha: 0.3)),
              ),
              child: Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Icon(
                    Icons.lightbulb_outline_rounded,
                    size: 16,
                    color: market.up,
                  ),
                  const SizedBox(width: AppSpace.xs),
                  Expanded(
                    child: Text(
                      item.why.trim(),
                      style: TextStyle(
                        fontSize: 12.5,
                        height: 1.45,
                        color: scheme.onSurface.withValues(alpha: 0.85),
                      ),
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

class _ReviewOption extends StatelessWidget {
  const _ReviewOption({
    required this.text,
    required this.isAnswer,
    required this.isChosen,
  });

  final String text;
  final bool isAnswer;
  final bool isChosen;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final market = context.market;
    final Color? color = isAnswer
        ? market.up
        : isChosen
        ? market.down
        : null;
    return Container(
      margin: const EdgeInsets.only(bottom: 6),
      padding: const EdgeInsets.fromLTRB(12, 9, 12, 9),
      decoration: BoxDecoration(
        color:
            color?.withValues(alpha: 0.12) ??
            scheme.surface.withValues(alpha: 0.5),
        borderRadius: BorderRadius.circular(AppRadius.sm),
        border: Border.all(
          color:
              color?.withValues(alpha: 0.5) ??
              scheme.outlineVariant.withValues(alpha: 0.35),
        ),
      ),
      child: Row(
        children: [
          Expanded(
            child: Text(
              text,
              style: const TextStyle(
                fontSize: 13,
                fontWeight: FontWeight.w600,
                height: 1.35,
              ),
            ),
          ),
          if (isAnswer || isChosen) ...[
            const SizedBox(width: AppSpace.xs),
            Semantics(
              label: isAnswer
                  ? (isChosen ? 'Your answer, right' : 'The right answer')
                  : 'Your answer',
              child: Icon(
                isAnswer ? Icons.check_circle_rounded : Icons.cancel_rounded,
                size: 18,
                color: color,
              ),
            ),
          ],
        ],
      ),
    );
  }
}
