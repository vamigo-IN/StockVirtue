import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../../core/design/tokens.dart';
import '../../../core/error_mapper.dart';
import '../bonus_quiz_format.dart';
import '../bonus_quiz_models.dart';
import '../learn_models.dart';
import '../learn_repository.dart';

/// Answers chosen in a try not handed in yet, by try: going back to a
/// running try from the quiz's page picks them up again (while the app
/// runs; the server keeps only the time).
final _drafts = <String, List<int?>>{};

/// One try at a bonus quiz: every question on one page and a countdown by
/// the server's clock. It's handed in when the person is done, or by itself
/// when the time is up; skipped questions count as wrong. The reply says
/// how many answers were right, and this screen closes with it
/// ([Navigator.pop] with the [TryResult]). Leaving first keeps the try
/// running: the server keeps the time.
///
/// No ads here: an ad mid-try would eat into the time.
class BonusQuizPlayScreen extends ConsumerStatefulWidget {
  const BonusQuizPlayScreen({
    super.key,
    required this.quiz,
    required this.started,
  });

  final BonusQuiz quiz;
  final StartedTry started;

  @override
  ConsumerState<BonusQuizPlayScreen> createState() =>
      _BonusQuizPlayScreenState();
}

class _BonusQuizPlayScreenState extends ConsumerState<BonusQuizPlayScreen> {
  late final LearnRepository _repo;
  late final List<int?> _answers;

  bool _submitting = false;
  bool _handedIn = false;
  bool _timeUp = false;

  /// One of this screen's dialogs is showing (closed when the time is up).
  bool _dialogOpen = false;

  StartedTry get _try => widget.started;

  @override
  void initState() {
    super.initState();
    _repo = ref.read(learnRepositoryProvider);
    final count = _try.questions.length;
    final kept = _drafts[_try.attemptId];
    _answers = kept != null && kept.length == count
        ? kept
        : List<int?>.filled(count, null);
    _drafts[_try.attemptId] = _answers;
  }

  int get _answered => _answers.where((a) => a != null).length;

  void _say(String text) {
    ScaffoldMessenger.of(context)
      ..hideCurrentSnackBar()
      ..showSnackBar(SnackBar(content: Text(text)));
  }

  Future<bool> _ask({
    required String title,
    required String body,
    required String stay,
    required String go,
  }) async {
    _dialogOpen = true;
    final answer = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(title),
        content: Text(body),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(ctx).pop(false),
            child: Text(stay),
          ),
          FilledButton(
            onPressed: () => Navigator.of(ctx).pop(true),
            child: Text(go),
          ),
        ],
      ),
    );
    _dialogOpen = false;
    return answer == true;
  }

  /// Closes a dialog of this screen's that's still showing.
  void _closeDialog() {
    if (!_dialogOpen) return;
    _dialogOpen = false;
    Navigator.of(context, rootNavigator: true).pop(false);
  }

  Future<void> _handIn() async {
    if (_submitting || _handedIn) return;
    final skipped = _answers.length - _answered;
    if (!_timeUp && skipped > 0) {
      final go = await _ask(
        title: 'Hand in now?',
        body: skipped == 1
            ? 'One question has no answer: it counts as wrong.'
            : '$skipped questions have no answer: they count as wrong.',
        stay: 'Keep going',
        go: 'Hand in',
      );
      if (!go || !mounted) return;
    }
    await _send();
  }

  Future<void> _send() async {
    if (_submitting || _handedIn) return;
    setState(() => _submitting = true);
    try {
      final result = await _repo.submitBonusTry(
        widget.quiz.id,
        _try.attemptId,
        [for (final a in _answers) a ?? -1],
      );
      _drafts.remove(_try.attemptId);
      if (!mounted) return;
      _handedIn = true;
      _closeDialog();
      Navigator.of(context).pop(result);
    } catch (e) {
      if (!mounted) return;
      setState(() => _submitting = false);
      _say(friendlyError(e));
    }
  }

  void _onTimeUp() {
    if (_handedIn || !mounted) return;
    setState(() => _timeUp = true);
    _closeDialog();
    unawaited(_send());
  }

  Future<void> _leave() async {
    if (_submitting) return;
    final go = await _ask(
      title: 'Leave this try?',
      body:
          'The clock keeps running while you’re away. Come back to it from '
          'the quiz’s page and hand it in before the time is up: a try '
          'that isn’t handed in counts as all wrong.',
      stay: 'Stay',
      go: 'Leave',
    );
    if (go && mounted && !_handedIn) Navigator.of(context).pop();
  }

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final quiz = widget.quiz;
    final gold = context.market.gold;
    final total = _try.questions.length;
    return PopScope(
      canPop: _handedIn,
      onPopInvokedWithResult: (didPop, _) {
        if (!didPop) unawaited(_leave());
      },
      child: Scaffold(
        appBar: AppBar(
          title: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(
                quiz.title,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: const TextStyle(
                  fontWeight: FontWeight.w700,
                  fontSize: 16,
                ),
              ),
              Text(
                quiz.maxAttempts > 1
                    ? 'Try ${_try.number} of ${quiz.maxAttempts}'
                    : 'Your one try',
                style: TextStyle(
                  fontSize: 12,
                  color: scheme.onSurface.withValues(alpha: 0.6),
                ),
              ),
            ],
          ),
          actions: [
            Padding(
              padding: const EdgeInsets.only(right: AppSpace.md),
              child: Center(
                child: ServerCountdown(
                  target: _try.deadline,
                  offset: _try.offset,
                  onDone: _onTimeUp,
                  builder: (context, left) => _Clock(left: left),
                ),
              ),
            ),
          ],
        ),
        body: ListView(
          padding: const EdgeInsets.fromLTRB(
            AppSpace.lg,
            AppSpace.sm,
            AppSpace.lg,
            AppSpace.xl,
          ),
          children: [
            Text(
              'Answer what you can: a skipped question counts as wrong. '
              'When you hand in you’ll see how many you got right; the '
              'answers come out when the quiz ends.',
              style: TextStyle(
                fontSize: 12.5,
                height: 1.45,
                color: scheme.onSurface.withValues(alpha: 0.7),
              ),
            ),
            const SizedBox(height: AppSpace.md),
            for (var i = 0; i < total; i++) ...[
              _PlayQuestion(
                number: i + 1,
                total: total,
                question: _try.questions[i],
                tint: gold,
                selected: _answers[i],
                onSelect: _submitting || _timeUp
                    ? null
                    : (option) => setState(() => _answers[i] = option),
              ),
              const SizedBox(height: AppSpace.sm),
            ],
          ],
        ),
        bottomNavigationBar: SafeArea(
          top: false,
          child: Padding(
            padding: const EdgeInsets.fromLTRB(
              AppSpace.lg,
              AppSpace.xs,
              AppSpace.lg,
              AppSpace.sm,
            ),
            child: Row(
              children: [
                Expanded(
                  child: Text(
                    _timeUp && !_submitting
                        ? 'Time’s up. Hand in your answers.'
                        : '$_answered of $total answered',
                    style: TextStyle(
                      fontSize: 13,
                      fontWeight: FontWeight.w700,
                      color: scheme.onSurface.withValues(alpha: 0.7),
                    ),
                  ),
                ),
                const SizedBox(width: AppSpace.sm),
                FilledButton(
                  onPressed: _submitting ? null : _handIn,
                  style: FilledButton.styleFrom(
                    backgroundColor: gold,
                    foregroundColor: _inkOn(gold),
                    minimumSize: const Size(140, 48),
                    shape: RoundedRectangleBorder(
                      borderRadius: BorderRadius.circular(AppRadius.sm),
                    ),
                    // From the theme's label style: a bare TextStyle drops
                    // the app font.
                    textStyle: Theme.of(context).textTheme.labelLarge?.copyWith(
                      fontWeight: FontWeight.w800,
                      fontSize: 14.5,
                    ),
                  ),
                  child: _submitting
                      ? const SizedBox(
                          width: 20,
                          height: 20,
                          child: CircularProgressIndicator(strokeWidth: 2.4),
                        )
                      : const Text('Hand in'),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

/// Readable text on [color]: white on a dark one, deep brown on a light one.
Color _inkOn(Color color) =>
    ThemeData.estimateBrightnessForColor(color) == Brightness.dark
    ? Colors.white
    : const Color(0xFF2A1A00);

/// The time left in the try; amber in the last 30 seconds, red in the last
/// ten.
class _Clock extends StatelessWidget {
  const _Clock({required this.left});
  final Duration left;

  @override
  Widget build(BuildContext context) {
    final market = context.market;
    final scheme = Theme.of(context).colorScheme;
    final color = left <= const Duration(seconds: 10)
        ? market.down
        : left <= const Duration(seconds: 30)
        ? market.warning
        : scheme.onSurface;
    return Semantics(
      label: 'Time left ${countdownText(left)}',
      child: Container(
        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
        decoration: BoxDecoration(
          color: color.withValues(alpha: 0.1),
          borderRadius: BorderRadius.circular(AppRadius.pill),
          border: Border.all(color: color.withValues(alpha: 0.4)),
        ),
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(Icons.timer_outlined, size: 16, color: color),
            const SizedBox(width: 4),
            Text(
              countdownText(left),
              style: TextStyle(
                fontSize: 14,
                fontWeight: FontWeight.w800,
                color: color,
                fontFeatures: const [FontFeature.tabularFigures()],
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _PlayQuestion extends StatelessWidget {
  const _PlayQuestion({
    required this.number,
    required this.total,
    required this.question,
    required this.tint,
    required this.selected,
    required this.onSelect,
  });

  final int number;
  final int total;
  final QuizQuestion question;
  final Color tint;
  final int? selected;

  /// Null once the time is up or the try is being handed in.
  final ValueChanged<int>? onSelect;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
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
          color: selected == null
              ? scheme.outlineVariant.withValues(alpha: 0.3)
              : tint.withValues(alpha: 0.45),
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
              child: _PlayOption(
                text: question.options[i],
                chosen: selected == i,
                tint: tint,
                onTap: onSelect == null ? null : () => onSelect!(i),
              ),
            ),
        ],
      ),
    );
  }
}

class _PlayOption extends StatelessWidget {
  const _PlayOption({
    required this.text,
    required this.chosen,
    required this.tint,
    required this.onTap,
  });

  final String text;
  final bool chosen;
  final Color tint;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return Semantics(
      selected: chosen,
      button: onTap != null,
      child: InkWell(
        borderRadius: BorderRadius.circular(AppRadius.sm),
        onTap: onTap,
        child: AnimatedContainer(
          duration: AppMotion.fast,
          padding: const EdgeInsets.fromLTRB(14, 12, 14, 12),
          decoration: BoxDecoration(
            color: chosen
                ? tint.withValues(alpha: 0.14)
                : scheme.surface.withValues(alpha: 0.5),
            borderRadius: BorderRadius.circular(AppRadius.sm),
            border: Border.all(
              color: chosen
                  ? tint.withValues(alpha: 0.7)
                  : scheme.outlineVariant.withValues(alpha: 0.4),
            ),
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
              if (chosen) ...[
                const SizedBox(width: AppSpace.xs),
                Icon(Icons.radio_button_checked_rounded, size: 18, color: tint),
              ],
            ],
          ),
        ),
      ),
    );
  }
}
