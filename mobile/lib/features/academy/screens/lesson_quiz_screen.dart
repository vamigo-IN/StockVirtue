import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../../core/design/tokens.dart';
import '../../../core/error_mapper.dart';
import '../../../core/money_format.dart';
import '../../../widgets/error_retry_view.dart';
import '../../ads/ads_providers.dart';
import '../../ads/rewarded_ads.dart';
import '../../notifications/notifications_provider.dart';
import '../../portfolio/portfolio_providers.dart';
import '../learn_models.dart';
import '../learn_repository.dart';
import '../lesson_definitions.dart';
import '../lesson_progress.dart';
import 'lesson_screen.dart';

String _rupees(int amount) => formatInr(amount.toDouble(), decimals: 0);

/// A lesson's quick quiz. The server serves and grades it: every answer
/// right passes, completes the lesson and earns its bonus, which is claimed
/// once (after a rewarded ad when the admin turns that on) and lands in the
/// cash balance. A wrong answer is marked, but the right one stays hidden
/// until the pass, so a retry is still a test; the retry comes at once, or
/// after a rewarded ad when the admin asks for one.
///
/// Against a server without quizzes, the lesson's own questions are graded
/// here and the lesson completed as before (no bonus).
///
/// No banner ads here: Answer and Next buttons sit where a banner would go.
class LessonQuizScreen extends ConsumerStatefulWidget {
  const LessonQuizScreen({super.key, required this.lesson});
  final Lesson lesson;

  @override
  ConsumerState<LessonQuizScreen> createState() => _LessonQuizScreenState();
}

class _LessonQuizScreenState extends ConsumerState<LessonQuizScreen> {
  late final LearnRepository _repo;
  late final LessonProgressNotifier _progress;

  bool _loading = true;
  Object? _loadError;

  /// Graded on the phone (a server without quizzes).
  bool _local = false;
  List<LessonQuiz> _localCards = const [];
  List<QuizQuestion> _questions = const [];
  LessonBonus _bonus = LessonBonus.none;
  List<int?> _answers = const [];

  /// After a failed attempt: which answers were right.
  List<bool>? _marks;

  /// Questions answered right in an earlier attempt: kept, and locked.
  Set<int> _kept = const {};

  /// The passing attempt: every right answer, and why.
  QuizResult? _pass;

  /// Passed before, with the bonus still to claim: just the claim.
  bool _passedEarlier = false;

  bool _submitting = false;
  bool _retrying = false;
  bool _claiming = false;
  String? _claimNote;

  /// An ad was watched but AdMob's confirmation hadn't reached the server.
  String? _pendingTicket;

  /// The result panel and the question cards, to scroll them into view: the
  /// result shows up below the questions, often below the fold.
  final _resultKey = GlobalKey();
  List<GlobalKey> _questionKeys = const [];

  String get _lessonId => widget.lesson.id;

  @override
  void initState() {
    super.initState();
    _repo = ref.read(learnRepositoryProvider);
    _progress = ref.read(lessonProgressProvider.notifier);
    unawaited(_load());
  }

  Future<void> _load() async {
    try {
      final quiz = await _repo.quiz(_lessonId);
      if (!mounted) return;
      // The quiz was taken off the lesson (admin console) after it was
      // passed: the bonus earned on it can still be claimed.
      final unclaimed = quiz == null
          ? ref.read(academyBonusesProvider).value?.unclaimed(_lessonId)
          : null;
      setState(() {
        if (quiz == null) {
          _local = true;
          _localCards = [
            for (final c in widget.lesson.cards)
              if (c is LessonQuiz) c,
          ];
          _questions = [
            for (final c in _localCards)
              QuizQuestion(question: c.question, options: c.options),
          ];
          if (_localCards.isEmpty && unclaimed != null) {
            _local = false;
            _bonus = unclaimed;
            _passedEarlier = true;
            _pass = const QuizResult(
              passed: true,
              score: 0,
              total: 0,
              marks: [],
            );
          }
        } else {
          _questions = quiz.questions;
          _bonus = quiz.bonus;
          if (quiz.bonus.claimable) {
            _passedEarlier = true;
            _pass = QuizResult(
              passed: true,
              score: quiz.questions.length,
              total: quiz.questions.length,
              marks: const [],
            );
          }
        }
        _answers = List<int?>.filled(_questions.length, null);
        _questionKeys = [for (final _ in _questions) GlobalKey()];
        _loading = false;
      });
      if (_bonus.mayShowAd) warmRewardedAd(ref.read(adsProvider));
    } catch (e) {
      if (mounted) {
        setState(() {
          _loading = false;
          _loadError = e;
        });
      }
    }
  }

  void _reload() {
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

  /// Scrolls [key]'s widget into view after this frame: the result once
  /// graded (just enough to show it under the last question), or the first
  /// question to answer again (to the top).
  void _reveal(GlobalKey key, {bool atTop = false}) {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      final target = key.currentContext;
      if (!mounted || target == null) return;
      unawaited(
        Scrollable.ensureVisible(
          target,
          duration: AppMotion.medium,
          curve: Curves.easeOutCubic,
          alignmentPolicy: atTop
              ? ScrollPositionAlignmentPolicy.keepVisibleAtStart
              : ScrollPositionAlignmentPolicy.keepVisibleAtEnd,
        ),
      );
    });
  }

  Future<void> _check() async {
    if (_answers.contains(null) || _submitting) return;
    final answers = [for (final a in _answers) a!];
    if (_local) {
      _gradeHere(answers);
      return;
    }
    setState(() => _submitting = true);
    try {
      final result = await _repo.submitQuiz(_lessonId, answers);
      if (!mounted) return;
      if (result.passed) {
        await _passed(result);
      } else {
        setState(() {
          _marks = [
            for (var i = 0; i < _questions.length; i++)
              i < result.marks.length && result.marks[i].correct,
          ];
          _bonus = result.bonus;
        });
        _reveal(_resultKey);
      }
    } catch (e) {
      if (mounted) _say(friendlyError(e));
    } finally {
      if (mounted) setState(() => _submitting = false);
    }
  }

  /// A server without quizzes: grade here and complete the lesson the old
  /// way (it records the attempt for the quiz badge).
  void _gradeHere(List<int> answers) {
    final right = [
      for (var i = 0; i < _localCards.length; i++)
        answers[i] == _localCards[i].correctIndex,
    ];
    if (right.contains(false)) {
      setState(() => _marks = right);
      _reveal(_resultKey);
      return;
    }
    final firstTime = !_isDone();
    unawaited(
      _progress.markCompleted(
        _lessonId,
        score: right.length,
        total: right.length,
      ),
    );
    if (firstTime) _notifyLessonDone(null);
    _reveal(_resultKey);
    setState(() {
      _pass = QuizResult(
        passed: true,
        score: right.length,
        total: right.length,
        marks: [
          for (final c in _localCards)
            QuestionMark(
              correct: true,
              answer: c.correctIndex,
              why: c.explanation,
            ),
        ],
      );
    });
  }

  bool _isDone() =>
      (ref.read(lessonProgressProvider).value ?? const {}).contains(_lessonId);

  Future<void> _passed(QuizResult result) async {
    final firstTime = !_isDone();
    final completed = result.completedLessons;
    if (completed != null) await _progress.applyServer(completed);
    if (!mounted) return;
    ref.invalidate(academyBonusesProvider);
    if (firstTime) _notifyLessonDone(result.bonus);
    setState(() {
      _pass = result;
      _bonus = result.bonus;
      _marks = null;
    });
    _reveal(_resultKey);
  }

  void _notifyLessonDone(LessonBonus? bonus) {
    final claim = bonus != null && bonus.claimable;
    unawaited(
      ref
          .read(notificationsProvider.notifier)
          .push(
            kind: AppNotificationKind.info,
            title: 'Lesson done — ${widget.lesson.title}',
            body: claim
                ? 'You earned a ${_rupees(bonus.amount)} bonus: claim it from '
                      'the lesson in the Academy.'
                : 'Tap Academy in your profile to pick the next one.',
          ),
    );
  }

  Future<void> _retry() async {
    final marks = _marks;
    if (marks == null || _retrying) return;
    if (!_local && _bonus.retryWithAd) {
      setState(() => _retrying = true);
      final outcome = await showRewardedAd(ref.read(adsProvider));
      if (!mounted) return;
      setState(() => _retrying = false);
      if (outcome == RewardedOutcome.closedEarly) {
        _say('Watch the ad to the end to try again.');
        return;
      }
      // No ad to show right now: the retry isn't held back for that.
    }
    setState(() {
      _kept = {
        for (var i = 0; i < marks.length; i++)
          if (marks[i]) i,
      };
      for (var i = 0; i < marks.length; i++) {
        if (!marks[i]) _answers[i] = null;
      }
      _marks = null;
    });
    final first = marks.indexOf(false);
    if (first >= 0 && first < _questionKeys.length) {
      _reveal(_questionKeys[first], atTop: true);
    }
  }

  void _readAgain() {
    Navigator.of(context).pushReplacement(
      MaterialPageRoute(builder: (_) => LessonScreen(lesson: widget.lesson)),
    );
  }

  Future<void> _claim() async {
    final bonus = _bonus;
    if (!bonus.claimable || _claiming) return;
    setState(() {
      _claiming = true;
      _claimNote = null;
    });
    try {
      BonusClaim? out;
      final pending = _pendingTicket;
      if (!bonus.needsAd) {
        out = await _repo.claimBonus(_lessonId);
      } else if (pending != null) {
        out = await _confirm(pending);
      } else {
        final ticket = await _repo.bonusTicket(_lessonId);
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
            _claimNote = 'Watch the ad to the end to claim your bonus.';
          case RewardedOutcome.unavailable:
            if (bonus.noAdFallback) {
              out = await _repo.claimBonus(_lessonId, noAd: true);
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

  /// Claims with the watched ad's ticket. Under server-side verification
  /// the bonus is paid once AdMob's callback reaches the server, usually
  /// within seconds, so this asks a few times.
  Future<BonusClaim?> _confirm(String ticket) async {
    for (var attempt = 0; attempt < 6; attempt++) {
      if (attempt > 0) await Future<void>.delayed(const Duration(seconds: 2));
      if (!mounted) return null;
      final out = await _repo.claimBonus(_lessonId, ticket: ticket);
      if (out.claimed) {
        _pendingTicket = null;
        return out;
      }
    }
    _pendingTicket = ticket;
    _claimNote =
        'Google is still confirming the ad. Your bonus will be '
        'added within a few minutes: check again shortly.';
    return null;
  }

  void _claimed(int amount) {
    final paid = amount > 0 ? amount : _bonus.amount;
    setState(() => _bonus = _bonus.withState('claimed'));
    ref.invalidate(portfolioProvider);
    ref.invalidate(academyBonusesProvider);
    unawaited(
      ref
          .read(notificationsProvider.notifier)
          .push(
            kind: AppNotificationKind.info,
            title: 'Bonus added: ${_rupees(paid)}',
            body:
                'For passing ${widget.lesson.title}. It’s in your cash '
                'balance.',
          ),
    );
    _say('${_rupees(paid)} added to your cash balance.');
  }

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final lesson = widget.lesson;
    return Scaffold(
      appBar: AppBar(
        title: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            const Text(
              'Quick quiz',
              style: TextStyle(fontWeight: FontWeight.w700, fontSize: 16),
            ),
            Text(
              lesson.title,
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
      body: _body(context),
      bottomNavigationBar: _loading || _loadError != null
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
                child: _actions(),
              ),
            ),
    );
  }

  Widget _body(BuildContext context) {
    final lesson = widget.lesson;
    if (_loading) {
      return Center(child: CircularProgressIndicator(color: lesson.tint));
    }
    final error = _loadError;
    if (error != null) {
      return SafeArea(
        child: ErrorRetryView(error: error, onRetry: _reload),
      );
    }
    if (_questions.isEmpty && _pass == null) {
      // The lesson lost its quiz since the Academy's list was loaded.
      return const _NoQuiz();
    }
    final pass = _pass;
    final marks = _marks;
    // A short quiz, built whole (not a lazy list), so the result and the
    // questions can be scrolled to.
    return SingleChildScrollView(
      padding: const EdgeInsets.fromLTRB(
        AppSpace.lg,
        AppSpace.sm,
        AppSpace.lg,
        AppSpace.xl,
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          _Intro(
            lesson: lesson,
            count: _questions.length,
            bonus: _local ? null : _bonus,
          ),
          const SizedBox(height: AppSpace.md),
          if (!_passedEarlier)
            for (var i = 0; i < _questions.length; i++) ...[
              _QuestionCard(
                key: i < _questionKeys.length ? _questionKeys[i] : null,
                number: i + 1,
                total: _questions.length,
                question: _questions[i],
                tint: lesson.tint,
                selected: _answers[i],
                mark: pass != null
                    ? true
                    : marks != null
                    ? marks[i]
                    : _kept.contains(i)
                    ? true
                    : null,
                why: pass != null && i < pass.marks.length
                    ? pass.marks[i].why
                    : null,
                onSelect: pass != null || marks != null || _kept.contains(i)
                    ? null
                    : (option) => setState(() => _answers[i] = option),
              ),
              const SizedBox(height: AppSpace.sm),
            ],
          if (pass != null)
            _ResultPanel.passed(
              key: _resultKey,
              bonus: _local ? null : _bonus,
              note: _claimNote,
              earlier: _passedEarlier,
            )
          else if (marks != null)
            _ResultPanel.failed(
              key: _resultKey,
              right: marks.where((m) => m).length,
              total: marks.length,
            ),
        ],
      ),
    );
  }

  Widget _actions() {
    final tint = widget.lesson.tint;
    final primary = FilledButton.styleFrom(
      backgroundColor: tint,
      foregroundColor: Colors.black,
      minimumSize: const Size.fromHeight(50),
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(AppRadius.sm),
      ),
      textStyle: const TextStyle(fontWeight: FontWeight.w800, fontSize: 14.5),
    );
    const busy = SizedBox(
      width: 20,
      height: 20,
      child: CircularProgressIndicator(strokeWidth: 2.4),
    );
    void close() => Navigator.of(context).pop();

    if (_questions.isEmpty && _pass == null) {
      return FilledButton(
        style: primary,
        onPressed: close,
        child: const Text('Back to Academy'),
      );
    }

    if (_pass != null) {
      final claimable = !_local && _bonus.claimable;
      if (!claimable) {
        return FilledButton(
          style: primary,
          onPressed: close,
          child: const Text('Back to Academy'),
        );
      }
      final checking = _pendingTicket != null;
      return Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          FilledButton.icon(
            style: primary,
            onPressed: _claiming ? null : _claim,
            icon: _claiming
                ? busy
                : Icon(
                    checking
                        ? Icons.refresh_rounded
                        : _bonus.needsAd
                        ? Icons.ondemand_video_rounded
                        : Icons.redeem_rounded,
                  ),
            label: Text(
              checking
                  ? 'Check again'
                  : _bonus.needsAd
                  ? 'Watch an ad to claim ${_rupees(_bonus.amount)}'
                  : 'Claim ${_rupees(_bonus.amount)}',
            ),
          ),
          const SizedBox(height: AppSpace.xxs),
          TextButton(
            onPressed: _claiming ? null : close,
            child: const Text('Back to Academy'),
          ),
        ],
      );
    }

    if (_marks != null) {
      final withAd = !_local && _bonus.retryWithAd;
      return Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          FilledButton.icon(
            style: primary,
            onPressed: _retrying ? null : _retry,
            icon: _retrying
                ? busy
                : Icon(
                    withAd
                        ? Icons.ondemand_video_rounded
                        : Icons.replay_rounded,
                  ),
            label: Text(withAd ? 'Watch an ad to try again' : 'Try again'),
          ),
          const SizedBox(height: AppSpace.xxs),
          TextButton(
            onPressed: _retrying ? null : _readAgain,
            child: const Text('Read the lesson again'),
          ),
        ],
      );
    }

    final ready = _answers.isNotEmpty && !_answers.contains(null);
    return FilledButton(
      style: primary,
      onPressed: ready && !_submitting ? _check : null,
      child: _submitting
          ? busy
          : Text(ready ? 'Check answers' : 'Answer every question'),
    );
  }
}

/// The lesson has no quiz now (it was taken off in the admin console).
class _NoQuiz extends StatelessWidget {
  const _NoQuiz();

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return SafeArea(
      child: Center(
        child: Padding(
          padding: const EdgeInsets.all(AppSpace.xl),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Icon(
                Icons.quiz_outlined,
                size: 40,
                color: scheme.onSurface.withValues(alpha: 0.5),
              ),
              const SizedBox(height: AppSpace.sm),
              const Text(
                'This lesson has no quiz right now',
                textAlign: TextAlign.center,
                style: TextStyle(fontSize: 16, fontWeight: FontWeight.w800),
              ),
              const SizedBox(height: 6),
              Text(
                'The lesson was changed after the Academy loaded. Pull down '
                'on the Academy to see the latest lessons.',
                textAlign: TextAlign.center,
                style: TextStyle(
                  fontSize: 13,
                  height: 1.45,
                  color: scheme.onSurface.withValues(alpha: 0.7),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _Intro extends StatelessWidget {
  const _Intro({required this.lesson, required this.count, this.bonus});
  final Lesson lesson;
  final int count;

  /// Null: no bonus here (a server without them).
  final LessonBonus? bonus;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final market = context.market;
    final b = bonus;
    final (String? chip, Color chipColor) = switch (b) {
      LessonBonus(onOffer: true) => (
        'Pass to earn a ${_rupees(b.amount)} bonus',
        market.gold,
      ),
      LessonBonus(claimable: true) => (
        '${_rupees(b.amount)} bonus earned',
        market.gold,
      ),
      LessonBonus(claimed: true) => (
        '${_rupees(b.amount)} bonus claimed',
        market.up,
      ),
      _ => (null, market.gold),
    };
    return Container(
      padding: const EdgeInsets.all(AppSpace.md),
      decoration: BoxDecoration(
        gradient: LinearGradient(
          colors: [
            lesson.tint.withValues(alpha: 0.16),
            scheme.surfaceContainerHighest.withValues(alpha: 0.35),
          ],
          begin: Alignment.topLeft,
          end: Alignment.bottomRight,
        ),
        borderRadius: BorderRadius.circular(AppRadius.md),
        border: Border.all(color: lesson.tint.withValues(alpha: 0.3)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Container(
                width: 40,
                height: 40,
                alignment: Alignment.center,
                decoration: BoxDecoration(
                  color: lesson.tint.withValues(alpha: 0.2),
                  borderRadius: BorderRadius.circular(AppRadius.sm),
                ),
                child: Icon(Icons.quiz_rounded, color: lesson.tint, size: 20),
              ),
              const SizedBox(width: AppSpace.sm),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      count == 0
                          ? 'Quick quiz'
                          : count == 1
                          ? '1 question'
                          : '$count questions',
                      style: const TextStyle(
                        fontSize: 16,
                        fontWeight: FontWeight.w800,
                      ),
                    ),
                    const SizedBox(height: 2),
                    Text(
                      'Get every answer right to complete the lesson.',
                      style: TextStyle(
                        fontSize: 12.5,
                        color: scheme.onSurface.withValues(alpha: 0.7),
                      ),
                    ),
                  ],
                ),
              ),
            ],
          ),
          if (chip != null) ...[
            const SizedBox(height: AppSpace.sm),
            Container(
              padding: const EdgeInsets.symmetric(
                horizontal: AppSpace.sm,
                vertical: 6,
              ),
              decoration: BoxDecoration(
                color: chipColor.withValues(alpha: 0.14),
                borderRadius: BorderRadius.circular(AppRadius.pill),
                border: Border.all(color: chipColor.withValues(alpha: 0.45)),
              ),
              child: Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Icon(
                    b!.claimed
                        ? Icons.check_circle_rounded
                        : Icons.workspace_premium_rounded,
                    size: 16,
                    color: chipColor,
                  ),
                  const SizedBox(width: 6),
                  // Wraps rather than overflows (large text, a big bonus).
                  Flexible(
                    child: Text(
                      chip,
                      style: TextStyle(
                        fontSize: 12.5,
                        fontWeight: FontWeight.w800,
                        color: chipColor,
                      ),
                    ),
                  ),
                ],
              ),
            ),
          ],
        ],
      ),
    );
  }
}

enum _OptionLook { idle, chosen, right, wrong }

class _QuestionCard extends StatelessWidget {
  const _QuestionCard({
    super.key,
    required this.number,
    required this.total,
    required this.question,
    required this.tint,
    required this.selected,
    required this.mark,
    required this.why,
    required this.onSelect,
  });

  final int number;
  final int total;
  final QuizQuestion question;
  final Color tint;
  final int? selected;

  /// null: not graded yet · true: answered right · false: answered wrong.
  final bool? mark;

  /// Why the answer is right (with a pass).
  final String? why;

  /// Null once the question is graded or locked.
  final ValueChanged<int>? onSelect;

  _OptionLook _look(int option) {
    if (selected != option) return _OptionLook.idle;
    return switch (mark) {
      null => _OptionLook.chosen,
      true => _OptionLook.right,
      false => _OptionLook.wrong,
    };
  }

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final market = context.market;
    final whyText = why;
    return Container(
      padding: const EdgeInsets.fromLTRB(
        AppSpace.md,
        AppSpace.sm,
        AppSpace.md,
        AppSpace.xs,
      ),
      decoration: BoxDecoration(
        color: scheme.surfaceContainerHighest.withValues(alpha: 0.3),
        borderRadius: BorderRadius.circular(AppRadius.md),
        border: Border.all(
          color: switch (mark) {
            true => market.up.withValues(alpha: 0.45),
            false => market.down.withValues(alpha: 0.45),
            null => scheme.outlineVariant.withValues(alpha: 0.3),
          },
        ),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            'QUESTION $number OF $total',
            style: TextStyle(
              fontSize: 10.5,
              fontWeight: FontWeight.w800,
              letterSpacing: 0.6,
              color: tint,
            ),
          ),
          const SizedBox(height: 6),
          Text(
            question.question,
            style: const TextStyle(
              fontSize: 16,
              fontWeight: FontWeight.w800,
              height: 1.35,
            ),
          ),
          const SizedBox(height: AppSpace.sm),
          for (var i = 0; i < question.options.length; i++)
            Padding(
              padding: const EdgeInsets.only(bottom: AppSpace.xs),
              child: _Option(
                text: question.options[i],
                look: _look(i),
                tint: tint,
                onTap: onSelect == null ? null : () => onSelect!(i),
              ),
            ),
          if (mark == false)
            Padding(
              padding: const EdgeInsets.only(bottom: AppSpace.xs),
              child: Text(
                'Not this one. Have another look.',
                style: TextStyle(
                  fontSize: 12,
                  fontWeight: FontWeight.w700,
                  color: market.down,
                ),
              ),
            ),
          if (whyText != null && whyText.isNotEmpty)
            Container(
              margin: const EdgeInsets.only(bottom: AppSpace.xs),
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
                      whyText,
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

class _Option extends StatelessWidget {
  const _Option({
    required this.text,
    required this.look,
    required this.tint,
    required this.onTap,
  });

  final String text;
  final _OptionLook look;
  final Color tint;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final market = context.market;
    final (
      Color bg,
      Color border,
      IconData? icon,
      Color iconColor,
    ) = switch (look) {
      _OptionLook.idle => (
        scheme.surface.withValues(alpha: 0.5),
        scheme.outlineVariant.withValues(alpha: 0.4),
        null,
        scheme.onSurface,
      ),
      _OptionLook.chosen => (
        tint.withValues(alpha: 0.14),
        tint.withValues(alpha: 0.7),
        Icons.radio_button_checked_rounded,
        tint,
      ),
      _OptionLook.right => (
        market.up.withValues(alpha: 0.14),
        market.up.withValues(alpha: 0.55),
        Icons.check_circle_rounded,
        market.up,
      ),
      _OptionLook.wrong => (
        market.down.withValues(alpha: 0.14),
        market.down.withValues(alpha: 0.55),
        Icons.cancel_rounded,
        market.down,
      ),
    };
    return Semantics(
      selected: look != _OptionLook.idle,
      button: onTap != null,
      child: InkWell(
        borderRadius: BorderRadius.circular(AppRadius.sm),
        onTap: onTap,
        child: AnimatedContainer(
          duration: AppMotion.fast,
          padding: const EdgeInsets.fromLTRB(14, 12, 14, 12),
          decoration: BoxDecoration(
            color: bg,
            borderRadius: BorderRadius.circular(AppRadius.sm),
            border: Border.all(color: border),
          ),
          child: Row(
            children: [
              Expanded(
                child: Text(
                  text,
                  style: const TextStyle(
                    fontSize: 13.5,
                    fontWeight: FontWeight.w600,
                    height: 1.4,
                  ),
                ),
              ),
              if (icon != null) ...[
                const SizedBox(width: AppSpace.xs),
                Icon(icon, size: 18, color: iconColor),
              ],
            ],
          ),
        ),
      ),
    );
  }
}

/// Under the questions once graded: how it went, and the bonus.
class _ResultPanel extends StatelessWidget {
  const _ResultPanel.failed({
    super.key,
    required this.right,
    required this.total,
  }) : passed = false,
       earlier = false,
       bonus = null,
       note = null;

  const _ResultPanel.passed({
    super.key,
    this.bonus,
    this.note,
    this.earlier = false,
  }) : passed = true,
       right = 0,
       total = 0;

  final bool passed;

  /// Passed in an earlier visit.
  final bool earlier;
  final int right;
  final int total;
  final LessonBonus? bonus;
  final String? note;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final market = context.market;
    final color = passed ? market.up : market.warning;
    final b = bonus;
    final String title;
    final String body;
    if (!passed) {
      title = '$right of $total right';
      body =
          'Fix the answers marked in red to pass. The right answers and '
          'why show once you pass.';
    } else {
      title = earlier ? 'You passed this quiz.' : 'All right! Lesson complete.';
      body = switch (b) {
        LessonBonus(claimable: true, needsAd: true) =>
          'You’ve earned a ${_rupees(b.amount)} bonus. Watch a short ad to '
              'add it to your cash balance.',
        LessonBonus(claimable: true) =>
          'You’ve earned a ${_rupees(b.amount)} bonus. Claim it to add it '
              'to your cash balance.',
        LessonBonus(claimed: true) =>
          'Your ${_rupees(b.amount)} bonus for this lesson is in your cash '
              'balance.',
        _ => 'On to the next lesson.',
      };
    }
    final noteText = note;
    return Container(
      margin: const EdgeInsets.only(top: AppSpace.xs),
      padding: const EdgeInsets.all(AppSpace.md),
      decoration: BoxDecoration(
        color: color.withValues(alpha: 0.1),
        borderRadius: BorderRadius.circular(AppRadius.md),
        border: Border.all(color: color.withValues(alpha: 0.4)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Icon(
                passed ? Icons.emoji_events_rounded : Icons.replay_rounded,
                color: color,
                size: 20,
              ),
              const SizedBox(width: AppSpace.xs),
              Expanded(
                child: Text(
                  title,
                  style: const TextStyle(
                    fontSize: 15,
                    fontWeight: FontWeight.w800,
                  ),
                ),
              ),
            ],
          ),
          const SizedBox(height: 6),
          Text(
            body,
            style: TextStyle(
              fontSize: 13,
              height: 1.45,
              color: scheme.onSurface.withValues(alpha: 0.8),
            ),
          ),
          if (noteText != null) ...[
            const SizedBox(height: AppSpace.xs),
            Text(
              noteText,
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
