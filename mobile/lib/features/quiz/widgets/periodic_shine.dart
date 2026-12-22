import 'dart:async';

import 'package:material_ui/material_ui.dart';

/// A light that sweeps across [child] once every [every]: nothing moves in
/// between, nor in a tab that isn't showing, and nothing at all when the
/// phone asks for fewer animations.
class PeriodicShine extends StatefulWidget {
  const PeriodicShine({
    super.key,
    required this.child,
    this.every = const Duration(seconds: 6),
    this.radius = 12,
    this.enabled = true,
  });

  final Widget child;
  final Duration every;
  final double radius;
  final bool enabled;

  @override
  State<PeriodicShine> createState() => _PeriodicShineState();
}

class _PeriodicShineState extends State<PeriodicShine>
    with SingleTickerProviderStateMixin {
  late final AnimationController _sweep = AnimationController(
    vsync: this,
    duration: const Duration(milliseconds: 900),
  );
  Timer? _timer;

  void _sync() {
    final on =
        widget.enabled &&
        !MediaQuery.disableAnimationsOf(context) &&
        Visibility.of(context);
    if (on == (_timer != null)) return;
    _timer?.cancel();
    _timer = null;
    if (!on) {
      _sweep.stop();
      _sweep.value = 0;
      return;
    }
    // The first soon after it shows, then every few seconds.
    _timer = Timer(const Duration(milliseconds: 700), () {
      if (!mounted) return;
      _sweep.forward(from: 0);
      _timer = Timer.periodic(widget.every, (_) {
        if (mounted) _sweep.forward(from: 0);
      });
    });
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    _sync();
  }

  @override
  void didUpdateWidget(PeriodicShine old) {
    super.didUpdateWidget(old);
    if (old.enabled != widget.enabled) _sync();
  }

  @override
  void dispose() {
    _timer?.cancel();
    _sweep.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => Stack(
    children: [
      widget.child,
      Positioned.fill(
        child: IgnorePointer(
          child: AnimatedBuilder(
            animation: _sweep,
            builder: (context, _) {
              final t = _sweep.value;
              if (t == 0 || t == 1) return const SizedBox.shrink();
              return ClipRRect(
                borderRadius: BorderRadius.circular(widget.radius),
                child: Align(
                  alignment: Alignment(-1.8 + 3.6 * t, 0),
                  child: FractionallySizedBox(
                    widthFactor: 0.32,
                    heightFactor: 1,
                    child: Transform(
                      transform: Matrix4.skewX(-0.35),
                      child: DecoratedBox(
                        decoration: BoxDecoration(
                          gradient: LinearGradient(
                            colors: [
                              Colors.white.withValues(alpha: 0),
                              Colors.white.withValues(alpha: 0.38),
                              Colors.white.withValues(alpha: 0),
                            ],
                          ),
                        ),
                      ),
                    ),
                  ),
                ),
              );
            },
          ),
        ),
      ),
    ],
  );
}
