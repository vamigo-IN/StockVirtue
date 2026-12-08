import 'dart:math' as math;

import 'package:material_ui/material_ui.dart';

/// The sign-in screens' shared look: the live backdrop, the glass card, the
/// buttons, the password meter and the email typo check.

/// Full-screen animated backdrop: two drifting glow orbs over a soft
/// gradient, with a faint oscillating candlestick strip along the bottom —
/// a quiet nod to the live markets behind the sign-in. [ambient] runs 0→1
/// in a loop; a stopped animation gives a still backdrop.
class AuthBackdrop extends StatelessWidget {
  const AuthBackdrop({super.key, required this.ambient});
  final Animation<double> ambient;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return AnimatedBuilder(
      animation: ambient,
      builder: (context, _) {
        final t = ambient.value * 2 * math.pi;
        return DecoratedBox(
          decoration: BoxDecoration(
            gradient: LinearGradient(
              begin: Alignment.topLeft,
              end: Alignment.bottomRight,
              colors: [
                Color.alphaBlend(
                  scheme.primary.withValues(alpha: 0.06),
                  scheme.surface,
                ),
                scheme.surface,
                Color.alphaBlend(
                  scheme.tertiary.withValues(alpha: 0.06),
                  scheme.surface,
                ),
              ],
            ),
          ),
          child: Stack(
            children: [
              _orb(
                align: Alignment(0.7 * math.sin(t), -0.75 + 0.12 * math.cos(t)),
                color: scheme.primary,
                size: 320,
              ),
              _orb(
                align: Alignment(
                  -0.7 * math.cos(t * 0.8),
                  0.5 + 0.15 * math.sin(t),
                ),
                color: scheme.tertiary,
                size: 280,
              ),
              Positioned(
                left: 0,
                right: 0,
                bottom: 0,
                height: 150,
                child: CustomPaint(
                  painter: _CandlesPainter(
                    phase: t,
                    up: scheme.primary.withValues(alpha: 0.14),
                    down: scheme.tertiary.withValues(alpha: 0.12),
                  ),
                ),
              ),
            ],
          ),
        );
      },
    );
  }

  Widget _orb({
    required Alignment align,
    required Color color,
    required double size,
  }) {
    return Align(
      alignment: align,
      child: IgnorePointer(
        child: Container(
          width: size,
          height: size,
          decoration: BoxDecoration(
            shape: BoxShape.circle,
            gradient: RadialGradient(
              colors: [
                color.withValues(alpha: 0.20),
                color.withValues(alpha: 0.0),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

/// A subtle row of candlesticks whose heights breathe with [phase].
class _CandlesPainter extends CustomPainter {
  _CandlesPainter({required this.phase, required this.up, required this.down});
  final double phase;
  final Color up;
  final Color down;

  @override
  void paint(Canvas canvas, Size size) {
    const count = 16;
    final slot = size.width / count;
    final bodyW = slot * 0.38;
    for (var i = 0; i < count; i++) {
      final cx = slot * (i + 0.5);
      // Deterministic per-candle oscillation.
      final wave = math.sin(phase + i * 0.7);
      final wave2 = math.cos(phase * 0.6 + i * 1.3);
      final h = 26 + 34 * (0.5 + 0.5 * wave);
      final mid = size.height - 30 - 18 * (0.5 + 0.5 * wave2);
      final color = wave >= 0 ? up : down;
      canvas.drawLine(
        Offset(cx, mid - h / 2 - 8),
        Offset(cx, mid + h / 2 + 8),
        Paint()
          ..color = color
          ..strokeWidth = 1.4,
      );
      canvas.drawRRect(
        RRect.fromRectAndRadius(
          Rect.fromCenter(center: Offset(cx, mid), width: bodyW, height: h),
          const Radius.circular(2),
        ),
        Paint()..color = color,
      );
    }
  }

  @override
  bool shouldRepaint(_CandlesPainter old) => old.phase != phase;
}

/// The SV logo with a soft primary halo. Its tile carries its own rounded
/// shape and neon glow on a transparent canvas, so it is never clipped
/// (clipping would cut into the glow).
class AuthLogo extends StatelessWidget {
  const AuthLogo({super.key, required this.size});
  final double size;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return Container(
      decoration: BoxDecoration(
        borderRadius: BorderRadius.circular(size * 0.27),
        boxShadow: [
          BoxShadow(
            color: scheme.primary.withValues(alpha: 0.28),
            blurRadius: 48,
            spreadRadius: -14,
          ),
        ],
      ),
      child: Image.asset(
        'assets/brand/logo.png',
        width: size,
        height: size,
        filterQuality: FilterQuality.medium,
        semanticLabel: 'StockVirtue',
      ),
    );
  }
}

/// Translucent, softly glowing card that floats the form above the backdrop.
class AuthCard extends StatelessWidget {
  const AuthCard({super.key, required this.child});
  final Widget child;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final scheme = theme.colorScheme;
    final dark = theme.brightness == Brightness.dark;
    return Container(
      padding: const EdgeInsets.fromLTRB(18, 18, 18, 18),
      decoration: BoxDecoration(
        color: scheme.surface.withValues(alpha: dark ? 0.72 : 0.88),
        borderRadius: BorderRadius.circular(24),
        border: Border.all(
          color: scheme.primary.withValues(alpha: dark ? 0.22 : 0.16),
        ),
        boxShadow: [
          BoxShadow(
            color: Colors.black.withValues(alpha: dark ? 0.4 : 0.08),
            blurRadius: 30,
            spreadRadius: -6,
            offset: const Offset(0, 14),
          ),
        ],
      ),
      child: child,
    );
  }
}

/// A small tag on a sign-in button's top edge: "Last used". Opaque, so it
/// reads the same over the filled button, the outlined one and the card.
class AuthBadge extends StatelessWidget {
  const AuthBadge({super.key, required this.label});
  final String label;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final scheme = theme.colorScheme;
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
      decoration: BoxDecoration(
        color: Color.alphaBlend(
          scheme.primary.withValues(alpha: 0.16),
          scheme.surface,
        ),
        borderRadius: BorderRadius.circular(999),
        border: Border.all(color: scheme.primary.withValues(alpha: 0.55)),
      ),
      child: Text(
        label,
        style: theme.textTheme.labelSmall?.copyWith(
          color: scheme.primary,
          fontSize: 10.5,
          height: 1.0,
          fontWeight: FontWeight.w800,
          letterSpacing: 0.3,
        ),
      ),
    );
  }
}

/// [child] with [tag] (if any) sitting on its top edge, towards the end,
/// read out with it. The label underneath keeps the whole width.
class _Tagged extends StatelessWidget {
  const _Tagged({required this.child, this.tag});
  final Widget child;
  final String? tag;

  @override
  Widget build(BuildContext context) {
    final tag = this.tag;
    if (tag == null) return child;
    return MergeSemantics(
      child: Stack(
        clipBehavior: Clip.none,
        children: [
          child,
          PositionedDirectional(top: -9, end: 14, child: AuthBadge(label: tag)),
        ],
      ),
    );
  }
}

/// The main button: brand gradient and glow. While its own request runs it
/// keeps that look, with a spinner, and takes no taps.
class AuthPrimaryButton extends StatelessWidget {
  const AuthPrimaryButton({
    super.key,
    required this.label,
    required this.onPressed,
    this.loading = false,
    this.icon,
    this.badge,
  });
  final String label;
  final VoidCallback? onPressed;
  final bool loading;
  final IconData? icon;

  /// A short tag on the button's top edge ("Last used").
  final String? badge;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final scheme = theme.colorScheme;
    final dark = theme.brightness == Brightness.dark;
    final lit = onPressed != null || loading;
    final end = Color.lerp(
      scheme.primary,
      dark ? Colors.white : Colors.black,
      dark ? 0.18 : 0.12,
    )!;
    final text = Text(label, textAlign: TextAlign.center);
    final button = DecoratedBox(
      decoration: BoxDecoration(
        borderRadius: BorderRadius.circular(14),
        gradient: lit
            ? LinearGradient(
                colors: [scheme.primary, end],
                begin: Alignment.centerLeft,
                end: Alignment.centerRight,
              )
            : null,
        boxShadow: lit
            ? [
                BoxShadow(
                  color: scheme.primary.withValues(alpha: dark ? 0.35 : 0.3),
                  blurRadius: 22,
                  spreadRadius: -6,
                  offset: const Offset(0, 8),
                ),
              ]
            : null,
      ),
      child: FilledButton(
        onPressed: loading ? null : onPressed,
        style: FilledButton.styleFrom(
          backgroundColor: lit ? Colors.transparent : null,
          foregroundColor: scheme.onPrimary,
          disabledBackgroundColor: loading ? Colors.transparent : null,
          disabledForegroundColor: loading ? scheme.onPrimary : null,
          shadowColor: Colors.transparent,
          minimumSize: const Size.fromHeight(54),
          padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(14),
          ),
          // From the theme, so it keeps the app's font.
          textStyle: theme.textTheme.labelLarge?.copyWith(
            fontWeight: FontWeight.w800,
            fontSize: 15.5,
            letterSpacing: 0.2,
          ),
        ),
        child: loading
            ? SizedBox(
                height: 22,
                width: 22,
                child: CircularProgressIndicator(
                  strokeWidth: 2.4,
                  color: scheme.onPrimary,
                  semanticsLabel: 'Working',
                ),
              )
            : _ButtonFace(icon: icon, label: text),
      ),
    );
    return _Tagged(tag: badge, child: button);
  }
}

/// Another way in (email, phone): an outlined button with an icon, a
/// spinner of its own and an optional tag ("Last used").
class AuthOptionButton extends StatelessWidget {
  const AuthOptionButton({
    super.key,
    required this.icon,
    required this.label,
    required this.onPressed,
    this.loading = false,
    this.badge,
  });
  final IconData icon;
  final String label;
  final VoidCallback? onPressed;
  final bool loading;
  final String? badge;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final scheme = theme.colorScheme;
    final button = OutlinedButton(
      onPressed: onPressed,
      style: OutlinedButton.styleFrom(
        minimumSize: const Size.fromHeight(52),
        padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14)),
        backgroundColor: scheme.surface.withValues(alpha: 0.35),
        side: BorderSide(color: scheme.outlineVariant.withValues(alpha: 0.8)),
        // From the theme, so it keeps the app's font.
        textStyle: theme.textTheme.labelLarge?.copyWith(
          fontWeight: FontWeight.w700,
          fontSize: 14.5,
        ),
      ),
      child: _ButtonFace(
        icon: loading ? null : icon,
        leading: loading
            ? const SizedBox(
                width: 18,
                height: 18,
                child: CircularProgressIndicator(strokeWidth: 2),
              )
            : null,
        // Wraps (and the button grows) at large text sizes, never cut short.
        label: Text(label, textAlign: TextAlign.center),
      ),
    );
    return _Tagged(tag: badge, child: button);
  }
}

/// Icon and label centred on the button.
class _ButtonFace extends StatelessWidget {
  const _ButtonFace({required this.label, this.icon, this.leading});
  final Widget label;
  final IconData? icon;
  final Widget? leading;

  @override
  Widget build(BuildContext context) {
    final lead = leading ?? (icon == null ? null : Icon(icon, size: 20));
    return Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        if (lead != null) ...[lead, const SizedBox(width: 10)],
        Flexible(child: label),
      ],
    );
  }
}

/// A problem, in words, announced to screen readers when it appears.
class AuthErrorNote extends StatelessWidget {
  const AuthErrorNote({super.key, required this.message});
  final String message;

  @override
  Widget build(BuildContext context) {
    return Semantics(
      liveRegion: true,
      child: Container(
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
        decoration: BoxDecoration(
          color: Colors.redAccent.withValues(alpha: 0.1),
          borderRadius: BorderRadius.circular(10),
          border: Border.all(color: Colors.redAccent.withValues(alpha: 0.3)),
        ),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            const Icon(Icons.error_outline, color: Colors.redAccent, size: 18),
            const SizedBox(width: 8),
            Expanded(
              child: Text(
                message,
                style: Theme.of(context).textTheme.bodySmall?.copyWith(
                  color: Colors.redAccent,
                  fontSize: 12.5,
                  height: 1.35,
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

/// How strong a new password is, 0–5: 0 nothing typed; 1 too short; 2–4
/// weak, fair, good; 5 strong. The only rule the server sets is six
/// characters; the rest is advice.
int passwordScore(String p) {
  if (p.isEmpty) return 0;
  if (p.length < 6) return 1;
  var s = 2;
  if (p.length >= 10) s++;
  if (RegExp(r'[a-z]').hasMatch(p) && RegExp(r'[A-Z]').hasMatch(p)) s++;
  if (RegExp(r'\d').hasMatch(p)) s++;
  if (RegExp(r'[^A-Za-z0-9]').hasMatch(p)) s++;
  return s.clamp(2, 5);
}

/// Four bars and a word under a new password.
class PasswordStrengthMeter extends StatelessWidget {
  const PasswordStrengthMeter({super.key, required this.password});
  final String password;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final scheme = theme.colorScheme;
    final s = passwordScore(password);
    // The rule, muted until something too short is typed; then a verdict.
    final (label, color) = switch (s) {
      0 => ('At least 6 characters', scheme.onSurface.withValues(alpha: 0.55)),
      1 => ('At least 6 characters', scheme.error),
      2 => ('Weak: add a number or symbol', scheme.error),
      3 => ('Fair', scheme.tertiary),
      4 => ('Good', scheme.primary),
      _ => ('Strong', scheme.primary),
    };
    final filled = s <= 1 ? s : s - 1;
    return Semantics(
      label: s == 0 ? 'Password: $label' : 'Password strength: $label',
      excludeSemantics: true,
      child: Row(
        children: [
          // A short meter; the words get the rest of the line (two lines at
          // large text sizes).
          SizedBox(
            width: 112,
            child: Row(
              children: [
                for (var i = 0; i < 4; i++) ...[
                  if (i > 0) const SizedBox(width: 4),
                  Expanded(
                    child: AnimatedContainer(
                      duration: const Duration(milliseconds: 200),
                      height: 4,
                      decoration: BoxDecoration(
                        color: i < filled
                            ? color
                            : scheme.onSurface.withValues(alpha: 0.12),
                        borderRadius: BorderRadius.circular(2),
                      ),
                    ),
                  ),
                ],
              ],
            ),
          ),
          const SizedBox(width: 10),
          Expanded(
            child: Text(
              label,
              maxLines: 2,
              overflow: TextOverflow.ellipsis,
              style: theme.textTheme.labelSmall?.copyWith(
                color: color,
                fontWeight: FontWeight.w700,
              ),
            ),
          ),
        ],
      ),
    );
  }
}

/// Mail domains people in India use most, which typos usually aim at.
const _commonDomains = [
  'gmail.com',
  'yahoo.com',
  'yahoo.co.in',
  'yahoo.in',
  'outlook.com',
  'hotmail.com',
  'icloud.com',
  'rediffmail.com',
];

/// Real domains that sit one or two letters from a common one: never
/// "corrected".
const _realNearMisses = {
  'ymail.com',
  'mail.com',
  'gmx.com',
  'email.com',
  'outlook.in',
  'hotmail.co.in',
  'live.com',
  'live.in',
  'me.com',
  'mac.com',
};

/// "name@gmial.com" → "name@gmail.com": the address with its domain
/// corrected when it is a near miss of a common one, otherwise null.
String? emailTypoFix(String email) {
  final at = email.lastIndexOf('@');
  if (at <= 0 || at == email.length - 1) return null;
  final domain = email.substring(at + 1).toLowerCase();
  if (_commonDomains.contains(domain) || _realNearMisses.contains(domain)) {
    return null;
  }
  // A dot is needed: "gmail" alone is still being typed.
  if (!domain.contains('.') || domain.length < 5) return null;
  String? best;
  var bestDistance = 3;
  for (final d in _commonDomains) {
    final dist = _editDistance(domain, d);
    if (dist < bestDistance) {
      bestDistance = dist;
      best = d;
    }
  }
  if (best == null) return null;
  // One slip for short domains, two for long ones.
  if (bestDistance > (best.length >= 9 ? 2 : 1)) return null;
  return '${email.substring(0, at)}@$best';
}

/// Edits (insert, delete, change, or swap two neighbours) from [a] to [b].
int _editDistance(String a, String b) {
  final rows = a.length + 1;
  final cols = b.length + 1;
  final d = List.generate(rows, (_) => List<int>.filled(cols, 0));
  for (var i = 0; i < rows; i++) {
    d[i][0] = i;
  }
  for (var j = 0; j < cols; j++) {
    d[0][j] = j;
  }
  for (var i = 1; i < rows; i++) {
    for (var j = 1; j < cols; j++) {
      final cost = a[i - 1] == b[j - 1] ? 0 : 1;
      var v = math.min(
        math.min(d[i - 1][j] + 1, d[i][j - 1] + 1),
        d[i - 1][j - 1] + cost,
      );
      if (i > 1 && j > 1 && a[i - 1] == b[j - 2] && a[i - 2] == b[j - 1]) {
        v = math.min(v, d[i - 2][j - 2] + 1);
      }
      d[i][j] = v;
    }
  }
  return d[a.length][b.length];
}
