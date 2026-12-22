import 'dart:math' as math;

import 'package:material_ui/material_ui.dart';

/// A burst of coins and a little confetti from [context]'s widget (or
/// [origin], in global coordinates), over everything, for a right answer or
/// a redeemed bonus. It ignores touches and removes itself when done.
/// Nothing at all when the phone asks for fewer animations.
void showCoinBurst(BuildContext context, {Offset? origin, int coins = 22}) {
  if (MediaQuery.disableAnimationsOf(context)) return;
  final overlay = Overlay.maybeOf(context, rootOverlay: true);
  if (overlay == null) return;
  var from = origin;
  if (from == null) {
    final box = context.findRenderObject();
    if (box is RenderBox && box.hasSize && box.attached) {
      from = box.localToGlobal(box.size.center(Offset.zero));
    }
  }
  final size = MediaQuery.sizeOf(context);
  late final OverlayEntry entry;
  entry = OverlayEntry(
    builder: (_) => IgnorePointer(
      child: CoinBurst(
        origin: from ?? Offset(size.width / 2, size.height / 2),
        coins: coins,
        onDone: entry.remove,
      ),
    ),
  );
  overlay.insert(entry);
}

/// The burst itself; [showCoinBurst] puts it over the screen.
class CoinBurst extends StatefulWidget {
  const CoinBurst({
    super.key,
    required this.origin,
    this.coins = 22,
    this.onDone,
    this.seed,
  });

  /// Where it starts, in the coordinates of where it's laid out.
  final Offset origin;
  final int coins;
  final VoidCallback? onDone;

  /// A fixed seed draws the same burst every time (tests).
  final int? seed;

  @override
  State<CoinBurst> createState() => _CoinBurstState();
}

class _CoinBurstState extends State<CoinBurst>
    with SingleTickerProviderStateMixin {
  static const _length = Duration(milliseconds: 1700);

  late final AnimationController _run = AnimationController(
    vsync: this,
    duration: _length,
  );
  late final List<_Bit> _bits;

  @override
  void initState() {
    super.initState();
    final r = math.Random(widget.seed);
    const confetti = [
      Color(0xFF22D38A),
      Color(0xFF4F8BFF),
      Color(0xFFFF6B8B),
      Color(0xFFFFC233),
    ];
    _bits = [
      for (var i = 0; i < widget.coins + widget.coins ~/ 2; i++)
        _Bit(
          coin: i < widget.coins,
          // Upwards, fanned out to both sides.
          angle: -math.pi / 2 + (r.nextDouble() * 2 - 1) * 1.15,
          speed: 420 + r.nextDouble() * 420,
          size: i < widget.coins
              ? 13 + r.nextDouble() * 7
              : 6 + r.nextDouble() * 5,
          spin: (r.nextDouble() * 2 - 1) * 9,
          delay: r.nextDouble() * 0.12,
          color: confetti[i % confetti.length],
        ),
    ];
    _run.forward().whenComplete(() => widget.onDone?.call());
  }

  @override
  void dispose() {
    _run.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => SizedBox.expand(
    child: RepaintBoundary(
      child: CustomPaint(
        painter: _BurstPainter(
          run: _run,
          origin: widget.origin,
          bits: _bits,
          seconds: _length.inMilliseconds / 1000,
        ),
      ),
    ),
  );
}

class _Bit {
  const _Bit({
    required this.coin,
    required this.angle,
    required this.speed,
    required this.size,
    required this.spin,
    required this.delay,
    required this.color,
  });

  final bool coin;
  final double angle;
  final double speed;
  final double size;
  final double spin;

  /// A share of the whole run before it sets off.
  final double delay;
  final Color color;
}

class _BurstPainter extends CustomPainter {
  _BurstPainter({
    required this.run,
    required this.origin,
    required this.bits,
    required this.seconds,
  }) : super(repaint: run);

  final Animation<double> run;
  final Offset origin;
  final List<_Bit> bits;
  final double seconds;

  static const _gravity = 1500.0;
  static const _gold = Color(0xFFFFC233);
  static const _rim = Color(0xFFE09A12);
  static const _shine = Color(0xFFFFE7A3);

  @override
  void paint(Canvas canvas, Size size) {
    final whole = run.value;
    for (final b in bits) {
      final share = ((whole - b.delay) / (1 - b.delay)).clamp(0.0, 1.0);
      if (share <= 0) continue;
      final t = share * seconds;
      final at =
          origin +
          Offset(
            math.cos(b.angle) * b.speed * t,
            math.sin(b.angle) * b.speed * t + _gravity * t * t / 2,
          );
      final fade = share < 0.65 ? 1.0 : 1 - (share - 0.65) / 0.35;
      // Grows in over the first moment.
      final grow = math.min(1.0, share * 6);
      canvas.save();
      canvas.translate(at.dx, at.dy);
      if (b.coin) {
        _coin(canvas, b, t, fade, grow);
      } else {
        canvas.rotate(b.spin * t);
        final paint = Paint()..color = b.color.withValues(alpha: fade);
        canvas.drawRRect(
          RRect.fromRectAndRadius(
            Rect.fromCenter(
              center: Offset.zero,
              width: b.size * grow,
              height: b.size * 0.5 * grow,
            ),
            const Radius.circular(1.5),
          ),
          paint,
        );
      }
      canvas.restore();
    }
  }

  /// A coin turning on its edge as it flies.
  void _coin(Canvas canvas, _Bit b, double t, double fade, double grow) {
    final r = b.size / 2 * grow;
    final turn = math.cos(b.spin * t).abs().clamp(0.18, 1.0);
    canvas.scale(turn, 1);
    canvas.drawCircle(
      Offset.zero,
      r,
      Paint()..color = _rim.withValues(alpha: fade),
    );
    canvas.drawCircle(
      Offset.zero,
      r * 0.8,
      Paint()..color = _gold.withValues(alpha: fade),
    );
    canvas.drawCircle(
      Offset(-r * 0.25, -r * 0.25),
      r * 0.28,
      Paint()..color = _shine.withValues(alpha: fade * 0.9),
    );
  }

  @override
  bool shouldRepaint(_BurstPainter old) =>
      old.origin != origin || old.bits != bits;
}
