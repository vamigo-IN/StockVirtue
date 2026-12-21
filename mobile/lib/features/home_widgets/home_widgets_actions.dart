import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/design/tokens.dart';
import '../../core/error_mapper.dart';
import '../../data/models/watchlist.dart';
import '../../widgets/error_retry_view.dart';
import '../market/screens/stock_search_screen.dart';
import '../watchlists/screens/watchlist_detail_screen.dart';
import '../watchlists/watchlists_providers.dart';
import '../watchlists/watchlists_repository.dart';
import '../watchlists/widgets/create_watchlist_dialog.dart';
import 'home_widgets.dart';
import 'home_widgets_native.dart';
import 'widget_listing.dart';

/// What each kind is called, in the app as in the phone's widget list
/// (android/app/src/main/res/values/strings.xml).
String homeWidgetTitle(HomeWidgetKind kind) => switch (kind) {
  HomeWidgetKind.stock => 'Stock or index',
  HomeWidgetKind.list => 'Your list',
  HomeWidgetKind.market => 'Market and my day',
};

/// Places a widget with [place]; where the phone can't, says how to add it
/// from the home screen. Once the launcher has put it there (after the
/// person said yes to it), says so, wherever the app is by then.
Future<void> placeHomeWidget(
  BuildContext context,
  HomeWidgetsController widgets,
  HomeWidgetKind kind,
  Future<bool> Function() place,
) async {
  final messenger = ScaffoldMessenger.maybeOf(context);
  final before = await widgets.placedIds() ?? const <int>{};
  final asked = await place();
  if (!asked) {
    if (context.mounted) await showAddWidgetByHand(context, kind);
    return;
  }
  unawaited(
    widgets.placedAfter(kind, before).then((placed) {
      if (placed == null || messenger == null || !messenger.mounted) return;
      messenger.showSnackBar(SnackBar(content: Text(widgetAddedText(placed))));
    }),
  );
}

/// "TCS widget added to your home screen", by what the widget shows.
String widgetAddedText(PlacedWidget widget) {
  final name = switch (widget.kind) {
    HomeWidgetKind.stock => widget.listing?['label'],
    HomeWidgetKind.list => widget.config?['title'],
    HomeWidgetKind.market => null,
  };
  final what = name is String && name.isNotEmpty
      ? name
      : homeWidgetTitle(widget.kind);
  return '$what widget added to your home screen';
}

/// How to add a widget where the phone can't place one for the app.
Future<void> showAddWidgetByHand(
  BuildContext context,
  HomeWidgetKind kind,
) => showDialog<void>(
  context: context,
  builder: (context) => AlertDialog(
    title: const Text('Add it from your home screen'),
    content: Text(
      'Touch and hold an empty spot on your home screen and tap '
      'Widgets. Find StockVirtue, then drag “${homeWidgetTitle(kind)}” '
      'onto the screen.'
      '${kind == HomeWidgetKind.market ? '' : ' Tap it there to choose what it shows.'}',
    ),
    actions: [
      FilledButton(
        onPressed: () => Navigator.of(context).pop(),
        child: const Text('OK'),
      ),
    ],
  ),
);

/// The stock or index a widget shows, from the search.
Future<Map<String, Object?>?> chooseWidgetStock(BuildContext context) async {
  final pick = await Navigator.of(context).push<StockPick>(
    MaterialPageRoute(builder: (_) => const StockSearchScreen(pick: true)),
  );
  if (pick == null) return null;
  return widgetListing(
    symbol: pick.symbol,
    tradingsymbol: pick.tradingsymbol,
    symboltoken: pick.symboltoken,
    exchange: pick.exchange,
  );
}

/// The watchlist a list widget shows: one of the person's, or a new one.
Future<Watchlist?> chooseWidgetList(BuildContext context) =>
    showModalBottomSheet<Watchlist>(
      context: context,
      showDragHandle: true,
      isScrollControlled: true,
      builder: (_) => const _ListChooser(),
    );

/// After a widget was set to an empty list: its page, to add stocks to it.
void openNewWidgetList(BuildContext context, Watchlist list) {
  Navigator.of(context).push(
    MaterialPageRoute<void>(
      builder: (_) => WatchlistDetailScreen(watchlistId: list.id),
    ),
  );
  ScaffoldMessenger.of(context).showSnackBar(
    SnackBar(
      content: Text('Add stocks to “${list.name}”: the widget shows them.'),
    ),
  );
}

/// The "Add to home screen" flow for a list widget.
Future<void> addListWidget(BuildContext context, WidgetRef ref) async {
  final widgets = ref.read(homeWidgetsControllerProvider);
  final list = await chooseWidgetList(context);
  if (list == null || !context.mounted) return;
  await placeHomeWidget(
    context,
    widgets,
    HomeWidgetKind.list,
    () => widgets.addList(list),
  );
  if (list.items.isEmpty && context.mounted) openNewWidgetList(context, list);
}

class _ListChooser extends ConsumerStatefulWidget {
  const _ListChooser();

  @override
  ConsumerState<_ListChooser> createState() => _ListChooserState();
}

class _ListChooserState extends ConsumerState<_ListChooser> {
  bool _creating = false;

  Future<void> _create() async {
    final name = await showCreateWatchlistDialog(context);
    if (name == null || name.isEmpty || !mounted) return;
    setState(() => _creating = true);
    try {
      final list = await ref.read(watchlistsRepositoryProvider).create(name);
      ref.invalidate(watchlistsListProvider);
      if (mounted) Navigator.of(context).pop(list);
    } catch (e) {
      if (!mounted) return;
      setState(() => _creating = false);
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(friendlyError(e, context: 'watchlist')),
          backgroundColor: Theme.of(context).colorScheme.error,
        ),
      );
    }
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final lists = ref.watch(watchlistsListProvider);
    return SafeArea(
      child: ConstrainedBox(
        constraints: BoxConstraints(
          maxHeight: MediaQuery.sizeOf(context).height * 0.75,
        ),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(20, 0, 20, 4),
              child: Text(
                'Which list should the widget show?',
                style: theme.textTheme.titleMedium?.copyWith(
                  fontWeight: FontWeight.w700,
                ),
              ),
            ),
            Padding(
              padding: const EdgeInsets.fromLTRB(20, 0, 20, AppSpace.sm),
              child: Text(
                'It follows the list: stocks you add or take out show there too.',
                style: theme.textTheme.bodySmall,
              ),
            ),
            Flexible(
              child: lists.when(
                loading: () => const Padding(
                  padding: EdgeInsets.all(AppSpace.xl),
                  child: Center(child: CircularProgressIndicator()),
                ),
                error: (e, _) => ErrorRetryView(
                  error: e,
                  errorContext: 'watchlist',
                  onRetry: () => ref.invalidate(watchlistsListProvider),
                ),
                data: (all) => ListView(
                  shrinkWrap: true,
                  children: [
                    for (final list in all)
                      ListTile(
                        leading: const Icon(Icons.bookmark_outline_rounded),
                        title: Text(
                          list.name,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                        ),
                        subtitle: Text(
                          list.items.isEmpty
                              ? 'No stocks yet'
                              : '${list.items.length} stock${list.items.length == 1 ? '' : 's'}',
                        ),
                        onTap: () => Navigator.of(context).pop(list),
                      ),
                    ListTile(
                      leading: _creating
                          ? const SizedBox(
                              width: 24,
                              height: 24,
                              child: Padding(
                                padding: EdgeInsets.all(2),
                                child: CircularProgressIndicator(
                                  strokeWidth: 2,
                                ),
                              ),
                            )
                          : Icon(
                              Icons.add_rounded,
                              color: theme.colorScheme.primary,
                            ),
                      title: Text(
                        'New list',
                        style: TextStyle(
                          color: theme.colorScheme.primary,
                          fontWeight: FontWeight.w600,
                        ),
                      ),
                      onTap: _creating ? null : _create,
                    ),
                    const SizedBox(height: AppSpace.sm),
                  ],
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }
}
