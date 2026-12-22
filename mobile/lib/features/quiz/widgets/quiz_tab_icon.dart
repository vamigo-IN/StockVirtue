import 'dart:async';
import 'dart:math' as math;

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../challenge/challenge_repository.dart';

/// The Quiz tab's button, in the middle of the bar: a gold coin with the
/// quiz mark. While something waits there (the day's question unanswered,
/// or a bonus to redeem) it carries a badge and sends out a short pulse
/// every few seconds; nothing moves in between, and nothing at all when the
/// phone asks for fewer animations.
class QuizTabIcon extends ConsumerStatefulWidget {
  const QuizTabIcon({super.key, required this.selected});
  final bool selected;

  /// Between two pulses.
  static const every = Duration(seconds: 10);

  @override
  ConsumerState<QuizTabIcon> createState() => _QuizTabIconState();
}

class _QuizTabIconState extends ConsumerState<QuizTabIcon>
    with SingleTickerProviderStateMixin {
  late final AnimationController _pulse = AnimationController(
    vsync: this,
    duration: const Duration(milliseconds: 1300),
  );
  Timer? _timer;
  bool _calling = false;

  /// Starts or stops the pulses to match what waits.
  void _sync(bool calling) {
    if (calling == _calling) return;
    _calling = calling;
    _timer?.cancel();
    _timer = null;
    if (!calling) {
      _pulse.stop();
      _pulse.value = 0;
      return;
    }
    _pulse.forward(from: 0);
    _timer = Timer.periodic(QuizTabIcon.every, (_) {
      if (mounted) _pulse.forward(from: 0);
    });
  }

  @override
  void dispose() {
    _timer?.cancel();
    _pulse.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final c = ref.watch(challengeProvider).value;
    final bonus = (c?.wallet.waiting ?? 0) > 0;
    final question = c?.unanswered ?? false;
    final calling =
        (bonus || question) &&
        !widget.selected &&
        !MediaQuery.disableAnimationsOf(context);
    if (calling != _calling) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted) _sync(calling);
      });
    }
    final scheme = Theme.of(context).colorScheme;
    return Semantics(
      label: bonus
          ? 'A bonus is waiting'
          : question
          ? 'Today’s question is waiting'
          : null,
      child: SizedBox(
        width: 40,
        height: 32,
        child: AnimatedBuilder(
          animation: _pulse,
          builder: (context, _) {
            final t = _pulse.value;
            // Up and back once, early in the pulse.
            final pop = t == 0 ? 0.0 : math.sin(math.pi * math.min(1, t * 2.2));
            return Stack(
              clipBehavior: Clip.none,
              alignment: Alignment.center,
              children: [
                if (t > 0 && t < 1)
                  // A ring that widens and fades.
                  Container(
                    width: 30 + 22 * t,
                    height: 30 + 22 * t,
                    decoration: BoxDecoration(
                      shape: BoxShape.circle,
                      border: Border.all(
                        color: _Coin.gold.withValues(alpha: (1 - t) * 0.7),
                        width: 2,
                      ),
                    ),
                  ),
                Transform.scale(
                  scale: 1 + 0.14 * pop,
                  child: _Coin(selected: widget.selected, turn: pop),
                ),
                if (bonus || question)
                  Positioned(
                    right: 0,
                    top: -2,
                    child: bonus
                        ? _BonusBadge(border: scheme.surface)
                        : _Dot(border: scheme.surface),
                  ),
              ],
            );
          },
        ),
      ),
    );
  }
}

class _Coin extends StatelessWidget {
  const _Coin({required this.selected, required this.turn});
  final bool selected;

  /// How far into a pulse (0 to 1): the shine sweeps across.
  final double turn;

  static const gold = Color(0xFFFFB020);
  static const deep = Color(0xFFF07B12);

  @override
  Widget build(BuildContext context) => Container(
    width: 30,
    height: 30,
    alignment: Alignment.center,
    decoration: BoxDecoration(
      shape: BoxShape.circle,
      gradient: LinearGradient(
        begin: Alignment(-1 + 2 * turn, -1),
        end: Alignment(1 + 2 * turn, 1),
        colors: const [Color(0xFFFFD866), gold, deep],
        stops: const [0, 0.45, 1],
      ),
      border: Border.all(
        color: selected ? Colors.white : Colors.white.withValues(alpha: 0.35),
        width: selected ? 2 : 1,
      ),
      boxShadow: [
        BoxShadow(
          color: deep.withValues(alpha: selected ? 0.55 : 0.3),
          blurRadius: selected ? 10 : 6,
          offset: const Offset(0, 2),
        ),
      ],
    ),
    child: Icon(
      selected ? Icons.quiz_rounded : Icons.quiz_outlined,
      size: 17,
      color: const Color(0xFF3A2200),
    ),
  );
}

/// A bonus waits: a small coin.
class _BonusBadge extends StatelessWidget {
  const _BonusBadge({required this.border});
  final Color border;

  @override
  Widget build(BuildContext context) => Container(
    width: 15,
    height: 15,
    alignment: Alignment.center,
    decoration: BoxDecoration(
      color: const Color(0xFF22B573),
      shape: BoxShape.circle,
      border: Border.all(color: border, width: 1.5),
    ),
    child: const Text(
      '₹',
      style: TextStyle(
        color: Colors.white,
        fontSize: 8.5,
        height: 1,
        fontWeight: FontWeight.w900,
      ),
    ),
  );
}

/// The day's question waits: a dot.
class _Dot extends StatelessWidget {
  const _Dot({required this.border});
  final Color border;

  @override
  Widget build(BuildContext context) => Container(
    width: 11,
    height: 11,
    decoration: BoxDecoration(
      color: Theme.of(context).colorScheme.error,
      shape: BoxShape.circle,
      border: Border.all(color: border, width: 1.5),
    ),
  );
}
