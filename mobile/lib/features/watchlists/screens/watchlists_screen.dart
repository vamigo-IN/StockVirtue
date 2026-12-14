import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../../core/design/tokens.dart';
import '../../../core/error_mapper.dart';
import '../../../data/models/watchlist.dart';
import '../../../widgets/error_retry_view.dart';
import '../../../widgets/ui/stock_logo.dart';
import '../watchlists_providers.dart';
import '../watchlists_repository.dart';
import '../widgets/create_watchlist_dialog.dart';
import 'watchlist_detail_screen.dart';

/// Opens [WatchlistsScreen].
void openWatchlists(BuildContext context) => Navigator.of(
  context,
).push(MaterialPageRoute<void>(builder: (_) => const WatchlistsScreen()));

/// Every watchlist the person keeps, with a new one a tap away. Opened from
/// the bookmark button at the top of Home and from Profile.
class WatchlistsScreen extends ConsumerWidget {
  const WatchlistsScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final lists = ref.watch(watchlistsListProvider);
    return Scaffold(
      appBar: AppBar(
        title: const Text('My watchlists'),
        actions: [
          IconButton(
            tooltip: 'New watchlist',
            icon: const Icon(Icons.add_rounded),
            onPressed: () => createWatchlist(context, ref),
          ),
        ],
      ),
      body: RefreshIndicator(
        onRefresh: () => ref.refresh(watchlistsListProvider.future),
        child: lists.when(
          loading: () => const Center(child: CircularProgressIndicator()),
          error: (e, _) => ListView(
            physics: const AlwaysScrollableScrollPhysics(),
            children: [
              const SizedBox(height: 80),
              ErrorRetryView(
                error: e,
                errorContext: 'watchlist',
                onRetry: () => ref.invalidate(watchlistsListProvider),
              ),
            ],
          ),
          data: (watchlists) => ListView(
            physics: const AlwaysScrollableScrollPhysics(),
            padding: const EdgeInsets.fromLTRB(
              AppSpace.md,
              AppSpace.xs,
              AppSpace.md,
              AppSpace.xxl,
            ),
            children: [
              if (watchlists.isEmpty)
                _EmptyCard(onTap: () => createWatchlist(context, ref))
              else ...[
                for (final w in watchlists) ...[
                  _WatchlistCard(watchlist: w),
                  const SizedBox(height: AppSpace.sm),
                ],
                _NewListButton(onTap: () => createWatchlist(context, ref)),
              ],
            ],
          ),
        ),
      ),
    );
  }
}

/// Asks for a name and creates the watchlist.
Future<void> createWatchlist(BuildContext context, WidgetRef ref) async {
  final name = await showCreateWatchlistDialog(context);
  if (name == null || name.isEmpty) return;
  try {
    await ref.read(watchlistsRepositoryProvider).create(name);
    ref.invalidate(watchlistsListProvider);
  } catch (e) {
    if (!context.mounted) return;
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(
        content: Text(friendlyError(e)),
        backgroundColor: Colors.redAccent,
      ),
    );
  }
}

class _WatchlistCard extends StatelessWidget {
  const _WatchlistCard({required this.watchlist});
  final Watchlist watchlist;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final scheme = theme.colorScheme;
    final count = watchlist.items.length;
    return Material(
      color: theme.brightness == Brightness.dark
          ? scheme.surfaceContainer
          : scheme.surface,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(AppRadius.md),
        side: BorderSide(color: context.market.cardBorder),
      ),
      clipBehavior: Clip.antiAlias,
      child: InkWell(
        onTap: () => Navigator.of(context).push(
          MaterialPageRoute<void>(
            builder: (_) => WatchlistDetailScreen(watchlistId: watchlist.id),
          ),
        ),
        child: Padding(
          padding: const EdgeInsets.fromLTRB(16, 14, 10, 14),
          child: Row(
            children: [
              if (count == 0)
                Container(
                  width: 40,
                  height: 40,
                  alignment: Alignment.center,
                  decoration: BoxDecoration(
                    color: scheme.primary.withValues(alpha: 0.14),
                    borderRadius: BorderRadius.circular(AppRadius.sm),
                  ),
                  child: Icon(
                    Icons.bookmark_rounded,
                    color: scheme.primary,
                    size: 20,
                  ),
                )
              else
                LogoStack(items: watchlist.items.take(4).toList()),
              const SizedBox(width: 14),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      watchlist.name,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: theme.textTheme.titleMedium?.copyWith(
                        fontWeight: FontWeight.w700,
                      ),
                    ),
                    const SizedBox(height: 2),
                    Text(
                      count == 0
                          ? 'No stocks yet'
                          : '$count stock${count == 1 ? '' : 's'}',
                      style: theme.textTheme.bodySmall,
                    ),
                  ],
                ),
              ),
              Icon(Icons.chevron_right_rounded, color: scheme.onSurfaceVariant),
            ],
          ),
        ),
      ),
    );
  }
}

/// The first few stocks' logos, overlapped like avatars in a group chat.
class LogoStack extends StatelessWidget {
  const LogoStack({super.key, required this.items, this.size = 32});
  final List<WatchlistItem> items;
  final double size;

  @override
  Widget build(BuildContext context) {
    final ring = Theme.of(context).colorScheme.surface;
    final step = size * 0.62;
    return SizedBox(
      width: size + step * (items.length - 1),
      height: size,
      child: Stack(
        children: [
          for (var i = 0; i < items.length; i++)
            Positioned(
              left: step * i,
              child: Container(
                decoration: BoxDecoration(
                  color: ring,
                  borderRadius: BorderRadius.circular(size * 0.34),
                ),
                padding: const EdgeInsets.all(1.5),
                child: StockLogo(
                  symbol: items[i].symbol,
                  exchange: items[i].exchange,
                  size: size - 3,
                ),
              ),
            ),
        ],
      ),
    );
  }
}

class _NewListButton extends StatelessWidget {
  const _NewListButton({required this.onTap});
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.only(top: AppSpace.xs),
      child: OutlinedButton.icon(
        onPressed: onTap,
        style: OutlinedButton.styleFrom(minimumSize: const Size.fromHeight(48)),
        icon: const Icon(Icons.add_rounded),
        label: const Text('New watchlist'),
      ),
    );
  }
}

class _EmptyCard extends StatelessWidget {
  const _EmptyCard({required this.onTap});
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final scheme = theme.colorScheme;
    return Padding(
      padding: const EdgeInsets.only(top: AppSpace.xl),
      child: Column(
        children: [
          Container(
            width: 64,
            height: 64,
            alignment: Alignment.center,
            decoration: BoxDecoration(
              color: scheme.primary.withValues(alpha: 0.12),
              borderRadius: BorderRadius.circular(AppRadius.lg),
            ),
            child: Icon(
              Icons.bookmark_add_outlined,
              color: scheme.primary,
              size: 30,
            ),
          ),
          const SizedBox(height: AppSpace.md),
          Text(
            'Create your first watchlist',
            style: theme.textTheme.titleMedium?.copyWith(
              fontWeight: FontWeight.w700,
            ),
          ),
          const SizedBox(height: 4),
          Text(
            'Group the stocks you want to keep an eye on.',
            textAlign: TextAlign.center,
            style: theme.textTheme.bodyMedium?.copyWith(
              color: scheme.onSurfaceVariant,
            ),
          ),
          const SizedBox(height: AppSpace.lg),
          FilledButton.icon(
            onPressed: onTap,
            icon: const Icon(Icons.add_rounded),
            label: const Text('New watchlist'),
          ),
        ],
      ),
    );
  }
}
