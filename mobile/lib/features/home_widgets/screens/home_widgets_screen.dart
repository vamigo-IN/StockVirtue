import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../../core/design/tokens.dart';
import '../../../widgets/ui/market_widgets.dart';
import '../home_widgets.dart';
import '../home_widgets_actions.dart';
import '../home_widgets_native.dart';
import '../widgets/widget_previews.dart';

/// Opens [HomeWidgetsScreen].
void openHomeWidgets(BuildContext context) => Navigator.of(
  context,
).push(MaterialPageRoute<void>(builder: (_) => const HomeWidgetsScreen()));

/// The home-screen widgets: the three kinds to add, and the ones on the
/// phone's home screen to change. Opened from Profile, and by a widget that
/// was placed from the home screen and tapped to choose what it shows.
class HomeWidgetsScreen extends ConsumerStatefulWidget {
  const HomeWidgetsScreen({super.key, this.choose});

  /// A placed widget to choose what it shows, at once.
  final ({int id, HomeWidgetKind kind})? choose;

  @override
  ConsumerState<HomeWidgetsScreen> createState() => _HomeWidgetsScreenState();
}

class _HomeWidgetsScreenState extends ConsumerState<HomeWidgetsScreen> {
  late final AppLifecycleListener _lifecycle;

  // Read once while mounted: never ref in dispose().
  late final HomeWidgetsController _widgets;

  @override
  void initState() {
    super.initState();
    _widgets = ref.read(homeWidgetsControllerProvider);
    // Widgets placed or taken away on the home screen meanwhile.
    _lifecycle = AppLifecycleListener(onResume: _reload);
    _reload();
    final choose = widget.choose;
    if (choose != null) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted) _change(PlacedWidget(id: choose.id, kind: choose.kind));
      });
    }
  }

  @override
  void dispose() {
    _lifecycle.dispose();
    super.dispose();
  }

  void _reload() => ref.read(homeWidgetsStateProvider.notifier).reload();

  Future<void> _add(HomeWidgetKind kind) async {
    switch (kind) {
      case HomeWidgetKind.stock:
        final listing = await chooseWidgetStock(context);
        if (listing == null || !mounted) return;
        await placeHomeWidget(
          context,
          _widgets,
          kind,
          () => _widgets.addStock(listing),
        );
      case HomeWidgetKind.list:
        await addListWidget(context, ref);
      case HomeWidgetKind.market:
        await placeHomeWidget(context, _widgets, kind, _widgets.addMarket);
    }
  }

  /// Sets what a placed widget shows.
  Future<void> _change(PlacedWidget placed) async {
    var done = false;
    switch (placed.kind) {
      case HomeWidgetKind.stock:
        final listing = await chooseWidgetStock(context);
        if (listing == null || !mounted) return;
        done = await _widgets.setStock(placed.id, listing);
      case HomeWidgetKind.list:
        final list = await chooseWidgetList(context);
        if (list == null || !mounted) return;
        done = await _widgets.setList(placed.id, list);
        if (done && list.items.isEmpty && mounted) {
          openNewWidgetList(context, list);
          return;
        }
      case HomeWidgetKind.market:
        return;
    }
    if (!mounted) return;
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(
        content: Text(
          done
              ? 'Done. Your widget shows it now.'
              : 'That widget is no longer on your home screen.',
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final state = ref.watch(homeWidgetsStateProvider);
    final placed = state?.widgets ?? const <PlacedWidget>[];
    return Scaffold(
      appBar: AppBar(title: const Text('Home-screen widgets')),
      body: ListView(
        padding: const EdgeInsets.fromLTRB(
          AppSpace.md,
          AppSpace.xs,
          AppSpace.md,
          AppSpace.xxl,
        ),
        children: [
          Text(
            'Prices on your phone’s home screen, without opening the app.',
            style: theme.textTheme.bodyMedium?.copyWith(
              color: theme.colorScheme.onSurfaceVariant,
            ),
          ),
          const SizedBox(height: AppSpace.md),
          for (final kind in HomeWidgetKind.values) ...[
            _KindCard(kind: kind, onAdd: () => _add(kind)),
            const SizedBox(height: AppSpace.sm),
          ],
          if (state != null && !state.canPin) ...[
            const SizedBox(height: AppSpace.xs),
            const InfoBanner(
              icon: Icons.touch_app_outlined,
              title: 'Your home screen adds them itself',
              message:
                  'Touch and hold an empty spot on your home screen, tap '
                  'Widgets, and find StockVirtue.',
            ),
          ],
          if (placed.isNotEmpty) ...[
            const SectionHeader(
              title: 'On your home screen',
              padding: EdgeInsets.fromLTRB(4, 20, 4, 8),
            ),
            for (final widget in placed)
              _PlacedTile(
                placed: widget,
                onChange: () => _change(widget),
                onHide: (hide) => _widgets.setHidden(widget.id, hide),
              ),
          ],
          const SizedBox(height: AppSpace.lg),
          Text(
            'While the market is open, prices and “My day” refresh every '
            'minute while your screen is on (about every 15 minutes while '
            'it’s off), once after it closes, and each time you leave the '
            'app. Tap ↻ on a widget for the latest. “My day” is your own '
            'account, never a tournament’s.',
            style: theme.textTheme.bodySmall?.copyWith(
              color: theme.colorScheme.onSurfaceVariant,
            ),
          ),
        ],
      ),
    );
  }
}

class _KindCard extends StatelessWidget {
  const _KindCard({required this.kind, required this.onAdd});

  final HomeWidgetKind kind;
  final VoidCallback onAdd;

  String get _about => switch (kind) {
    HomeWidgetKind.stock => 'One price, with its change for the day.',
    HomeWidgetKind.list => 'The prices in one of your watchlists.',
    HomeWidgetKind.market =>
      'Nifty 50, Sensex, and what your practice account made today.',
  };

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final scheme = theme.colorScheme;
    return AppCard(
      padding: EdgeInsets.zero,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          // A strip of "home screen" behind the widget.
          Container(
            padding: const EdgeInsets.symmetric(
              horizontal: AppSpace.lg,
              vertical: AppSpace.md,
            ),
            decoration: BoxDecoration(
              borderRadius: const BorderRadius.vertical(
                top: Radius.circular(AppRadius.lg),
              ),
              gradient: LinearGradient(
                begin: Alignment.topLeft,
                end: Alignment.bottomRight,
                colors: [
                  scheme.primary.withValues(alpha: 0.16),
                  scheme.secondary.withValues(alpha: 0.12),
                ],
              ),
            ),
            child: Center(child: HomeWidgetPreview(kind: kind)),
          ),
          Padding(
            padding: const EdgeInsets.fromLTRB(
              AppSpace.md,
              AppSpace.sm,
              AppSpace.sm,
              AppSpace.sm,
            ),
            child: Row(
              children: [
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        homeWidgetTitle(kind),
                        style: theme.textTheme.titleSmall?.copyWith(
                          fontWeight: FontWeight.w700,
                        ),
                      ),
                      const SizedBox(height: 2),
                      Text(_about, style: theme.textTheme.bodySmall),
                    ],
                  ),
                ),
                const SizedBox(width: AppSpace.sm),
                FilledButton.tonalIcon(
                  key: ValueKey('add-widget-${kind.id}'),
                  onPressed: onAdd,
                  icon: const Icon(Icons.add_rounded, size: 18),
                  label: const Text('Add'),
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

class _PlacedTile extends StatelessWidget {
  const _PlacedTile({
    required this.placed,
    required this.onChange,
    required this.onHide,
  });

  final PlacedWidget placed;
  final VoidCallback onChange;
  final ValueChanged<bool> onHide;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final listing = placed.listing;
    final label = listing?['label'];
    final detail = listing?['detail'];
    final (icon, title) = switch (placed.kind) {
      HomeWidgetKind.stock => (
        Icons.show_chart_rounded,
        listing == null
            ? 'Not chosen yet'
            : label is String && label.isNotEmpty
            ? label
            : homeWidgetTitle(HomeWidgetKind.stock),
      ),
      HomeWidgetKind.list => (
        Icons.list_alt_rounded,
        placed.listId == null
            ? 'Not chosen yet'
            : (placed.config?['title'] as String?) ?? 'Your list',
      ),
      HomeWidgetKind.market => (
        Icons.speed_rounded,
        homeWidgetTitle(HomeWidgetKind.market),
      ),
    };
    final unset =
        (placed.kind == HomeWidgetKind.stock && listing == null) ||
        (placed.kind == HomeWidgetKind.list && placed.listId == null);
    final market = placed.kind == HomeWidgetKind.market;
    final card = AppCard(
      padding: const EdgeInsets.fromLTRB(AppSpace.md, 6, 6, 6),
      // The market widget's whole row works its switch, as a settings row
      // does (a screen reader already read it as one).
      onTap: market ? () => onHide(!placed.hides) : null,
      child: Row(
        children: [
          Icon(icon, color: theme.colorScheme.primary, size: 20),
          const SizedBox(width: AppSpace.sm),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  title,
                  maxLines: 2,
                  overflow: TextOverflow.ellipsis,
                  style: theme.textTheme.bodyMedium?.copyWith(
                    fontWeight: FontWeight.w600,
                  ),
                ),
                // A contract's expiry and strike, or "BSE", where the
                // kind would go: what tells it apart.
                Text(
                  switch (placed.kind) {
                    HomeWidgetKind.market => 'Hide my amounts',
                    HomeWidgetKind.stock
                        when detail is String && detail.isNotEmpty =>
                      detail,
                    _ => homeWidgetTitle(placed.kind),
                  },
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: theme.textTheme.bodySmall,
                ),
              ],
            ),
          ),
          if (market)
            Switch(
              key: ValueKey('hide-widget-${placed.id}'),
              value: placed.hides,
              onChanged: onHide,
            )
          else
            TextButton(
              key: ValueKey('change-widget-${placed.id}'),
              onPressed: onChange,
              child: Text(unset ? 'Choose' : 'Change'),
            ),
        ],
      ),
    );
    return Padding(
      padding: const EdgeInsets.only(bottom: AppSpace.xs),
      child: market ? MergeSemantics(child: card) : card,
    );
  }
}
