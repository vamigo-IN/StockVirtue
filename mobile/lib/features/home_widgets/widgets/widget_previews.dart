import 'package:material_ui/material_ui.dart';

import '../../../core/design/tokens.dart';
import '../home_widgets_native.dart';

/// What each widget looks like on a home screen, with sample prices: drawn
/// as the Android side draws it (res/layout/widget_*.xml).
class HomeWidgetPreview extends StatelessWidget {
  const HomeWidgetPreview({super.key, required this.kind});

  final HomeWidgetKind kind;

  @override
  Widget build(BuildContext context) {
    final (width, height, child) = switch (kind) {
      HomeWidgetKind.stock => (150.0, 92.0, const _StockSample()),
      HomeWidgetKind.list => (300.0, 162.0, const _ListSample()),
      HomeWidgetKind.market => (300.0, 92.0, const _MarketSample()),
    };
    final scheme = Theme.of(context).colorScheme;
    // The text inside keeps the widget's own size, as on the home screen.
    return ExcludeSemantics(
      child: MediaQuery.withNoTextScaling(
        child: FittedBox(
          fit: BoxFit.scaleDown,
          child: Container(
            width: width,
            height: height,
            decoration: BoxDecoration(
              color: Theme.of(context).brightness == Brightness.dark
                  ? scheme.surfaceContainer
                  : scheme.surface,
              borderRadius: BorderRadius.circular(AppRadius.lg),
              border: Border.all(color: context.market.cardBorder),
              boxShadow: [
                BoxShadow(
                  color: Colors.black.withValues(alpha: 0.12),
                  blurRadius: 14,
                  offset: const Offset(0, 4),
                ),
              ],
            ),
            child: child,
          ),
        ),
      ),
    );
  }
}

TextStyle _text(
  BuildContext context,
  double size, {
  FontWeight weight = FontWeight.w500,
  Color? color,
}) => TextStyle(
  fontSize: size,
  fontWeight: weight,
  height: 1.15,
  color: color ?? Theme.of(context).colorScheme.onSurface,
  fontFeatures: const [FontFeature.tabularFigures()],
);

Color _soft(BuildContext context) =>
    Theme.of(context).colorScheme.onSurfaceVariant;

class _StockSample extends StatelessWidget {
  const _StockSample();

  @override
  Widget build(BuildContext context) {
    return Stack(
      children: [
        Padding(
          padding: const EdgeInsets.symmetric(horizontal: 14),
          child: Column(
            mainAxisAlignment: MainAxisAlignment.center,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text('RELIANCE', style: _text(context, 13)),
              const SizedBox(height: 3),
              Text(
                '₹1,284.50',
                style: _text(context, 20, weight: FontWeight.w700),
              ),
              const SizedBox(height: 2),
              Row(
                children: [
                  Expanded(
                    child: Text(
                      '+0.97%',
                      style: _text(context, 12, color: context.market.up),
                    ),
                  ),
                  Text(
                    '2:45 PM',
                    style: _text(context, 11, color: _soft(context)),
                  ),
                ],
              ),
            ],
          ),
        ),
        Positioned(
          top: 11,
          right: 11,
          child: Icon(Icons.refresh_rounded, size: 18, color: _soft(context)),
        ),
      ],
    );
  }
}

class _ListSample extends StatelessWidget {
  const _ListSample();

  static const _rows = [
    ('HDFCBANK', '1,642.30', '+0.84%', true),
    ('INFY', '1,498.75', '-0.32%', false),
    ('SBIN', '842.10', '+1.12%', true),
  ];

  @override
  Widget build(BuildContext context) {
    final m = context.market;
    return Column(
      children: [
        SizedBox(
          height: 40,
          child: Padding(
            padding: const EdgeInsets.only(left: 16, right: 12),
            child: Row(
              children: [
                Expanded(
                  child: Text('My favourites', style: _text(context, 15)),
                ),
                Text(
                  '2:45 PM',
                  style: _text(context, 11, color: _soft(context)),
                ),
                const SizedBox(width: 12),
                Icon(Icons.refresh_rounded, size: 18, color: _soft(context)),
              ],
            ),
          ),
        ),
        for (final (label, price, change, up) in _rows) ...[
          Divider(height: 1, thickness: 1, color: m.cardBorder),
          SizedBox(
            height: 38,
            child: Padding(
              padding: const EdgeInsets.only(left: 16, right: 12),
              child: Row(
                children: [
                  Expanded(child: Text(label, style: _text(context, 14))),
                  Text(price, style: _text(context, 14)),
                  const SizedBox(width: 10),
                  Container(
                    width: 68,
                    height: 22,
                    alignment: Alignment.center,
                    decoration: BoxDecoration(
                      color: up ? m.upSoft : m.downSoft,
                      borderRadius: BorderRadius.circular(6),
                    ),
                    child: Text(
                      change,
                      style: _text(context, 12, color: up ? m.up : m.down),
                    ),
                  ),
                ],
              ),
            ),
          ),
        ],
      ],
    );
  }
}

class _MarketSample extends StatelessWidget {
  const _MarketSample();

  @override
  Widget build(BuildContext context) {
    final up = context.market.up;
    Widget column(String label, String value, String change) => Expanded(
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 4),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(label, style: _text(context, 11, color: _soft(context))),
            const SizedBox(height: 3),
            Text(value, style: _text(context, 15, weight: FontWeight.w700)),
            const SizedBox(height: 3),
            Text(change, style: _text(context, 12, color: up)),
          ],
        ),
      ),
    );
    return Column(
      mainAxisAlignment: MainAxisAlignment.center,
      children: [
        Padding(
          padding: const EdgeInsets.symmetric(horizontal: 10),
          child: Row(
            children: [
              column('Nifty 50', '24,812.30', '+0.42%'),
              column('Sensex', '81,224.75', '+0.38%'),
              column('My day', '+₹1,240', '+0.12%'),
            ],
          ),
        ),
        const SizedBox(height: 6),
        Padding(
          padding: const EdgeInsets.only(left: 14, right: 12),
          child: Row(
            children: [
              Expanded(
                child: Text(
                  '2:45 PM',
                  style: _text(context, 11, color: _soft(context)),
                ),
              ),
              Icon(
                Icons.visibility_off_outlined,
                size: 18,
                color: _soft(context),
              ),
              const SizedBox(width: 20),
              Icon(Icons.refresh_rounded, size: 18, color: _soft(context)),
            ],
          ),
        ),
      ],
    );
  }
}
