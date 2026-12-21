import 'package:material_ui/material_ui.dart';

import '../../../core/design/tokens.dart';
import '../../../data/models/challenge.dart';
import '../../market/market_calendar_text.dart';
import '../challenge_text.dart';

/// Pieces the Home card and the challenge's screen share.

Color challengeColor(BuildContext context, ChallengeChoice c) =>
    c == ChallengeChoice.higher ? context.market.up : context.market.down;

IconData challengeIcon(ChallengeChoice c) => c == ChallengeChoice.higher
    ? Icons.trending_up_rounded
    : Icons.trending_down_rounded;

/// The two answers. One tap answers; tapping the other one changes it.
class ChallengeChoices extends StatefulWidget {
  const ChallengeChoices({
    super.key,
    required this.chosen,
    required this.onChoose,
  });

  final ChallengeChoice? chosen;

  /// Never throws: what went wrong is said by whoever asked.
  final Future<void> Function(ChallengeChoice choice) onChoose;

  @override
  State<ChallengeChoices> createState() => _ChallengeChoicesState();
}

class _ChallengeChoicesState extends State<ChallengeChoices> {
  ChallengeChoice? _sending;

  Future<void> _choose(ChallengeChoice c) async {
    if (_sending != null || c == widget.chosen) return;
    setState(() => _sending = c);
    await widget.onChoose(c);
    if (mounted) setState(() => _sending = null);
  }

  @override
  Widget build(BuildContext context) => Row(
    children: [
      for (final c in ChallengeChoice.values) ...[
        if (c != ChallengeChoice.values.first) const SizedBox(width: 10),
        Expanded(
          child: _ChoiceButton(
            choice: c,
            chosen: widget.chosen == c,
            sending: _sending == c,
            onTap: _sending == null ? () => _choose(c) : null,
          ),
        ),
      ],
    ],
  );
}

class _ChoiceButton extends StatelessWidget {
  const _ChoiceButton({
    required this.choice,
    required this.chosen,
    required this.sending,
    required this.onTap,
  });

  final ChallengeChoice choice;
  final bool chosen;
  final bool sending;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final color = challengeColor(context, choice);
    final label = choice == ChallengeChoice.higher ? 'Higher' : 'Lower';
    final on = chosen
        ? (Theme.of(context).brightness == Brightness.dark
              ? const Color(0xFF08110D)
              : Colors.white)
        : color;
    return Semantics(
      button: true,
      selected: chosen,
      enabled: onTap != null,
      label: chosen ? '$label, your answer' : label,
      onTap: onTap,
      excludeSemantics: true,
      child: Material(
        color: chosen ? color : color.withValues(alpha: 0.12),
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(AppRadius.sm),
          side: BorderSide(color: color.withValues(alpha: chosen ? 1 : 0.4)),
        ),
        clipBehavior: Clip.antiAlias,
        child: InkWell(
          onTap: onTap,
          child: SizedBox(
            height: 46,
            child: Center(
              child: sending
                  ? SizedBox(
                      width: 18,
                      height: 18,
                      child: CircularProgressIndicator(
                        strokeWidth: 2.2,
                        color: on,
                      ),
                    )
                  : Row(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        Icon(
                          chosen ? Icons.check_rounded : challengeIcon(choice),
                          size: 20,
                          color: on,
                        ),
                        const SizedBox(width: 6),
                        Text(
                          label,
                          style: TextStyle(
                            color: on,
                            fontWeight: FontWeight.w800,
                            fontSize: 14.5,
                          ),
                        ),
                      ],
                    ),
            ),
          ),
        ),
      ),
    );
  }
}

/// How everyone answered: a bar in two colours with its percentages.
class ChallengeSplitBar extends StatelessWidget {
  const ChallengeSplitBar({super.key, required this.split});
  final ChallengeSplit split;

  @override
  Widget build(BuildContext context) {
    final m = context.market;
    final t = Theme.of(context).textTheme;
    final label = t.labelMedium?.copyWith(
      fontWeight: FontWeight.w800,
      fontFeatures: const [FontFeature.tabularFigures()],
    );
    return Semantics(
      label: challengeSplitText(split),
      excludeSemantics: true,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              Text(
                '${split.higherPct}% higher',
                style: label?.copyWith(color: m.up),
              ),
              const Spacer(),
              Text(
                '${split.lowerPct}% lower',
                style: label?.copyWith(color: m.down),
              ),
            ],
          ),
          const SizedBox(height: 6),
          ClipRRect(
            borderRadius: BorderRadius.circular(AppRadius.pill),
            child: SizedBox(
              height: 8,
              child: Row(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Expanded(
                    // Never quite nothing: one person counts too.
                    flex: split.higher * 100 + split.total,
                    child: ColoredBox(color: m.up),
                  ),
                  const SizedBox(width: 2),
                  Expanded(
                    flex: split.lower * 100 + split.total,
                    child: ColoredBox(color: m.down),
                  ),
                ],
              ),
            ),
          ),
        ],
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
