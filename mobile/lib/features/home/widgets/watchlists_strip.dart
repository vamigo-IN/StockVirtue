import 'package:material_ui/material_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/error_mapper.dart';
import '../../../data/models/watchlist.dart';
import '../../../widgets/ui/stock_logo.dart';
import '../../watchlists/screens/watchlist_detail_screen.dart';
import '../../watchlists/watchlists_providers.dart';
import '../../watchlists/watchlists_repository.dart';
import '../../watchlists/widgets/create_watchlist_dialog.dart';

class WatchlistsStrip extends ConsumerWidget {
  const WatchlistsStrip({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final lists = ref.watch(watchlistsListProvider);
    return lists.when(
      loading: () => const SizedBox(height: 96),
      error: (e, _) => Padding(
        padding: const EdgeInsets.symmetric(horizontal: 16),
        child: Text(
          friendlyError(e, context: 'watchlist'),
          style: TextStyle(
            color: Theme.of(context)
                .colorScheme
                .onSurface
                .withValues(alpha: 0.6),
          ),
        ),
      ),
      data: (watchlists) {
        if (watchlists.isEmpty) {
          return Padding(
            padding: const EdgeInsets.symmetric(horizontal: 16),
            child: _EmptyTile(
              onTap: () => _createWatchlist(context, ref),
            ),
          );
        }
        return SizedBox(
          height: 96,
          child: ListView.separated(
            padding: const EdgeInsets.symmetric(horizontal: 16),
            scrollDirection: Axis.horizontal,
            itemCount: watchlists.length + 1,
            separatorBuilder: (_, _) => const SizedBox(width: 10),
            itemBuilder: (_, i) {
              if (i == watchlists.length) {
                return _AddTile(
                  onTap: () => _createWatchlist(context, ref),
                );
              }
              return _WatchlistTile(watchlist: watchlists[i]);
            },
          ),
        );
      },
    );
  }

  Future<void> _createWatchlist(BuildContext context, WidgetRef ref) async {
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
}

class _WatchlistTile extends StatelessWidget {
  const _WatchlistTile({required this.watchlist});
  final Watchlist watchlist;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final count = watchlist.items.length;
    return InkWell(
      borderRadius: BorderRadius.circular(14),
      onTap: () => Navigator.of(context).push(
        MaterialPageRoute(
          builder: (_) => WatchlistDetailScreen(watchlistId: watchlist.id),
        ),
      ),
      child: Ink(
        width: 172,
        padding: const EdgeInsets.fromLTRB(14, 12, 14, 12),
        decoration: BoxDecoration(
          color: scheme.surfaceContainerHighest.withValues(alpha: 0.45),
          borderRadius: BorderRadius.circular(14),
          border: Border.all(
            color: scheme.outlineVariant.withValues(alpha: 0.3),
          ),
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          mainAxisAlignment: MainAxisAlignment.spaceBetween,
          children: [
            Row(
              children: [
                if (watchlist.items.isEmpty)
                  Container(
                    width: 28,
                    height: 28,
                    alignment: Alignment.center,
                    decoration: BoxDecoration(
                      color: scheme.primary.withValues(alpha: 0.18),
                      borderRadius: BorderRadius.circular(8),
                    ),
                    child: Icon(
                      Icons.bookmark_rounded,
                      color: scheme.primary,
                      size: 16,
                    ),
                  )
                else
                  _LogoStack(items: watchlist.items.take(3).toList()),
                const Spacer(),
                Icon(
                  Icons.arrow_outward,
                  size: 14,
                  color: scheme.onSurface.withValues(alpha: 0.5),
                ),
              ],
            ),
            Text(
              watchlist.name,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: const TextStyle(
                fontWeight: FontWeight.w700,
                fontSize: 14,
              ),
            ),
            Text(
              count == 0
                  ? 'No stocks'
                  : '$count stock${count == 1 ? '' : 's'}',
              style: TextStyle(
                fontSize: 11,
                color: scheme.onSurface.withValues(alpha: 0.55),
                fontWeight: FontWeight.w500,
              ),
            ),
          ],
        ),
      ),
    );
  }
}

/// The first few holdings' logos, overlapped like avatars in a group chat.
class _LogoStack extends StatelessWidget {
  const _LogoStack({required this.items});
  final List<WatchlistItem> items;

  static const _size = 28.0;
  static const _step = 18.0;

  @override
  Widget build(BuildContext context) {
    final ring = Theme.of(context).colorScheme.surface;
    return SizedBox(
      width: _size + _step * (items.length - 1),
      height: _size,
      child: Stack(
        children: [
          for (var i = 0; i < items.length; i++)
            Positioned(
              left: _step * i,
              child: Container(
                decoration: BoxDecoration(
                  color: ring,
                  borderRadius: BorderRadius.circular(_size * 0.34),
                ),
                padding: const EdgeInsets.all(1.5),
                child: StockLogo(
                  symbol: items[i].symbol,
                  exchange: items[i].exchange,
                  size: _size - 3,
                ),
              ),
            ),
        ],
      ),
    );
  }
}

class _AddTile extends StatelessWidget {
  const _AddTile({required this.onTap});
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return InkWell(
      borderRadius: BorderRadius.circular(14),
      onTap: onTap,
      child: Ink(
        width: 132,
        decoration: BoxDecoration(
          borderRadius: BorderRadius.circular(14),
          border: Border.all(
            color: scheme.outlineVariant.withValues(alpha: 0.4),
            style: BorderStyle.solid,
          ),
        ),
        child: Center(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Icon(
                Icons.add_circle_outline,
                color: scheme.primary,
                size: 22,
              ),
              const SizedBox(height: 6),
              Text(
                'New list',
                style: TextStyle(
                  color: scheme.primary,
                  fontWeight: FontWeight.w600,
                  fontSize: 12,
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _EmptyTile extends StatelessWidget {
  const _EmptyTile({required this.onTap});
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return InkWell(
      borderRadius: BorderRadius.circular(14),
      onTap: onTap,
      child: Ink(
        padding: const EdgeInsets.all(16),
        decoration: BoxDecoration(
          color: scheme.surfaceContainerHighest.withValues(alpha: 0.35),
          borderRadius: BorderRadius.circular(14),
          border: Border.all(
            color: scheme.outlineVariant.withValues(alpha: 0.35),
          ),
        ),
        child: Row(
          children: [
            Container(
              width: 36,
              height: 36,
              alignment: Alignment.center,
              decoration: BoxDecoration(
                color: scheme.primary.withValues(alpha: 0.15),
                borderRadius: BorderRadius.circular(10),
              ),
              child: Icon(
                Icons.bookmark_add_outlined,
                color: scheme.primary,
                size: 18,
              ),
            ),
            const SizedBox(width: 12),
            const Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    'Create your first watchlist',
                    style: TextStyle(fontWeight: FontWeight.w700),
                  ),
                  SizedBox(height: 2),
                  Text(
                    'Group stocks you want to track',
                    style: TextStyle(fontSize: 12),
                  ),
                ],
              ),
            ),
            Icon(
              Icons.arrow_forward_ios,
              size: 14,
              color: scheme.onSurface.withValues(alpha: 0.6),
            ),
          ],
        ),
      ),
    );
  }
}
