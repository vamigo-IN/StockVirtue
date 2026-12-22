import 'package:material_ui/material_ui.dart';

import '../../../core/design/tokens.dart';
import '../../../data/models/challenge.dart';
import '../../market/market_calendar_text.dart';
import '../challenge_text.dart';

/// Pieces the Quiz tab, Home's card and the tests share.

/// A question's answers, one under the other. With [onChoose], one tap
/// answers and tapping another changes it; without, they're read-only, and
/// [answer] (the right one, once settled) shows in green, a wrong [pick] in
/// red.
class ChallengeOptions extends StatefulWidget {
  const ChallengeOptions({
    super.key,
    required this.options,
    this.pick,
    this.answer,
    this.onChoose,
  });

  final List<String> options;
  final int? pick;
  final int? answer;

  /// Never throws: what went wrong is said by whoever asked.
  final Future<void> Function(int pick)? onChoose;

  @override
  State<ChallengeOptions> createState() => _ChallengeOptionsState();
}

class _ChallengeOptionsState extends State<ChallengeOptions> {
  int? _sending;

  Future<void> _choose(int i) async {
    final choose = widget.onChoose;
    if (choose == null || _sending != null || i == widget.pick) return;
    setState(() => _sending = i);
    await choose(i);
    if (mounted) setState(() => _sending = null);
  }

  @override
  Widget build(BuildContext context) => Column(
    crossAxisAlignment: CrossAxisAlignment.stretch,
    children: [
      for (final (i, text) in widget.options.indexed) ...[
        if (i > 0) const SizedBox(height: 8),
        _Option(
          index: i,
          text: text,
          look: _lookOf(i),
          sending: _sending == i,
          onTap: widget.onChoose != null && _sending == null
              ? () => _choose(i)
              : null,
        ),
      ],
    ],
  );

  _Look _lookOf(int i) {
    final answer = widget.answer;
    if (answer != null) {
      if (i == answer) return _Look.right;
      return i == widget.pick ? _Look.wrong : _Look.muted;
    }
    if (widget.onChoose == null) {
      return i == widget.pick ? _Look.picked : _Look.muted;
    }
    return i == widget.pick ? _Look.picked : _Look.plain;
  }
}

enum _Look { plain, picked, right, wrong, muted }

class _Option extends StatelessWidget {
  const _Option({
    required this.index,
    required this.text,
    required this.look,
    required this.sending,
    required this.onTap,
  });

  final int index;
  final String text;
  final _Look look;
  final bool sending;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final m = context.market;
    // Blue for the answer given, so only a right answer is ever green (the
    // app's primary colour is green too).
    final accent = switch (look) {
      _Look.right => m.up,
      _Look.wrong => m.down,
      _Look.picked => m.info,
      _Look.plain || _Look.muted => scheme.onSurfaceVariant,
    };
    final strong = look == _Look.picked || look == _Look.right;
    final tinted = look != _Look.plain && look != _Look.muted;
    final letterOn = strong ? Colors.white : accent;
    final words = switch (look) {
      _Look.picked => 'your answer',
      _Look.right => 'the right answer',
      _Look.wrong => 'your answer, not right',
      _ => null,
    };
    final trailing = sending
        ? SizedBox(
            width: 18,
            height: 18,
            child: CircularProgressIndicator(strokeWidth: 2.2, color: accent),
          )
        : switch (look) {
            _Look.picked ||
            _Look.right => Icon(Icons.check_circle_rounded, color: accent),
            _Look.wrong => Icon(Icons.cancel_rounded, color: accent),
            _ => null,
          };
    return Semantics(
      button: onTap != null,
      selected: look == _Look.picked,
      enabled: onTap != null,
      label:
          'Answer ${optionLetter(index)}: $text'
          '${words == null ? '' : ', $words'}',
      onTap: onTap,
      excludeSemantics: true,
      child: AnimatedContainer(
        duration: AppMotion.fast,
        curve: AppMotion.emphasized,
        decoration: BoxDecoration(
          color: tinted
              ? accent.withValues(alpha: 0.10)
              : scheme.surfaceContainerHighest.withValues(alpha: 0.35),
          borderRadius: BorderRadius.circular(AppRadius.sm),
          border: Border.all(
            color: tinted ? accent.withValues(alpha: 0.75) : m.cardBorder,
            width: tinted ? 1.4 : 1,
          ),
        ),
        child: Material(
          type: MaterialType.transparency,
          child: InkWell(
            onTap: onTap,
            borderRadius: BorderRadius.circular(AppRadius.sm),
            child: Padding(
              padding: const EdgeInsets.fromLTRB(10, 10, 12, 10),
              child: Row(
                children: [
                  AnimatedContainer(
                    duration: AppMotion.fast,
                    width: 28,
                    height: 28,
                    alignment: Alignment.center,
                    decoration: BoxDecoration(
                      color: strong ? accent : Colors.transparent,
                      shape: BoxShape.circle,
                      border: Border.all(
                        color: accent.withValues(alpha: strong ? 1 : 0.5),
                        width: 1.4,
                      ),
                    ),
                    child: Text(
                      optionLetter(index),
                      style: TextStyle(
                        color: letterOn,
                        fontSize: 13,
                        fontWeight: FontWeight.w800,
                      ),
                    ),
                  ),
                  const SizedBox(width: 12),
                  Expanded(
                    child: Text(
                      text,
                      style: TextStyle(
                        fontSize: 14,
                        height: 1.3,
                        fontWeight: strong ? FontWeight.w700 : FontWeight.w500,
                        color: look == _Look.muted
                            ? scheme.onSurface.withValues(alpha: 0.6)
                            : scheme.onSurface,
                      ),
                    ),
                  ),
                  if (trailing != null) ...[const SizedBox(width: 8), trailing],
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}

/// The streak: a flame and its number of days.
class StreakChip extends StatelessWidget {
  const StreakChip({super.key, required this.days});
  final int days;

  @override
  Widget build(BuildContext context) {
    final color = context.market.warning;
    return Semantics(
      label: 'Streak: ${challengeDays(days)}',
      excludeSemantics: true,
      child: Container(
        padding: const EdgeInsets.fromLTRB(6, 3, 8, 3),
        decoration: BoxDecoration(
          color: color.withValues(alpha: 0.14),
          borderRadius: BorderRadius.circular(AppRadius.pill),
        ),
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(Icons.local_fire_department_rounded, size: 15, color: color),
            const SizedBox(width: 3),
            Text(
              '$days',
              style: TextStyle(
                color: color,
                fontSize: 12.5,
                height: 1.1,
                fontWeight: FontWeight.w800,
                fontFeatures: const [FontFeature.tabularFigures()],
              ),
            ),
          ],
        ),
      ),
    );
  }
}

/// The last question days: right, wrong, missed, waiting or still open.
class ChallengeStrip extends StatelessWidget {
  const ChallengeStrip({super.key, required this.days});
  final List<ChallengeStripDay> days;

  /// Places in the row, so the first few days sit as close as a full week.
  static const _places = 7;

  @override
  Widget build(BuildContext context) {
    final m = context.market;
    final scheme = Theme.of(context).colorScheme;
    final grey = scheme.onSurface.withValues(alpha: 0.45);
    (IconData, Color, String) look(ChallengeMark mark) => switch (mark) {
      ChallengeMark.right => (Icons.check_rounded, m.up, 'right'),
      ChallengeMark.wrong => (Icons.close_rounded, m.down, 'wrong'),
      ChallengeMark.missed => (Icons.remove_rounded, grey, 'not answered'),
      ChallengeMark.answered => (
        Icons.hourglass_top_rounded,
        m.info,
        'answered, no result yet',
      ),
      ChallengeMark.open => (
        Icons.question_mark_rounded,
        m.warning,
        'not answered yet',
      ),
      ChallengeMark.cancelled => (Icons.block_rounded, grey, 'called off'),
    };

    Widget one(ChallengeStripDay d) {
      final (icon, color, word) = look(d.mark);
      return Semantics(
        label: '${weekdayName(d.day)}: $word',
        excludeSemantics: true,
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Container(
              width: 32,
              height: 32,
              alignment: Alignment.center,
              decoration: BoxDecoration(
                color: color.withValues(alpha: 0.14),
                shape: BoxShape.circle,
                border: d.mark == ChallengeMark.open
                    ? Border.all(color: color, width: 1.4)
                    : null,
              ),
              child: Icon(icon, size: 18, color: color),
            ),
            const SizedBox(height: 5),
            Text(
              weekdayTag(d.day),
              maxLines: 1,
              style: TextStyle(
                fontSize: 10,
                fontWeight: FontWeight.w700,
                color: scheme.onSurface.withValues(alpha: 0.6),
              ),
            ),
          ],
        ),
      );
    }

    return Row(
      children: [
        for (final d in days) Expanded(child: one(d)),
        if (days.length < _places) Spacer(flex: _places - days.length),
      ],
    );
  }
}
