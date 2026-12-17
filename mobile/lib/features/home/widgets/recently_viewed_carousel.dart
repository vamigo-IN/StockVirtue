import 'package:material_ui/material_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/company_names.dart';
import '../../../core/design/tokens.dart';
import '../../../core/money_format.dart';
import '../../../data/models/tick.dart';
import '../../../widgets/fno_badge.dart';
import '../../../widgets/price_flash.dart';
import '../../../widgets/ui/market_widgets.dart';
import '../../../widgets/ui/stock_logo.dart';
import '../../market/market_repository.dart';
import '../../symbol/screens/symbol_detail_screen.dart';
import '../../ticks/ticks_providers.dart';
import '../recently_viewed_storage.dart';

/// "Recently viewed" carousel. Hidden entirely when the local list is empty
/// (i.e. first-time users see no clutter). Each card shows its price and the
/// day's change: from the server's batch quote (recentQuotesProvider), moved
/// by a live tick while another screen streams that instrument. Contracts go
/// by their readable name with a Call/Put/Future badge. A long press removes
/// a card; "Clear" empties the list.
///
/// [excludeKey] (format `EXCHANGE:TOKEN`) hides one entry — used on the
/// symbol-detail screen so the user isn't shown the stock they're already
/// looking at.
class RecentlyViewedCarousel extends ConsumerWidget {
  const RecentlyViewedCarousel({
    super.key,
    this.excludeKey,
    this.headerTopPadding = 20,
  });
  final String? excludeKey;

  /// Gap above the section title — screens that already space their
  /// sections pass 0.
  final double headerTopPadding;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final async = ref.watch(recentlyViewedProvider);
    return async.maybeWhen(
      data: (all) {
        final entries = excludeKey == null
            ? all
            : all.where((e) => e.key != excludeKey).toList();
        if (entries.isEmpty) return const SizedBox.shrink();
        final quotes = ref.watch(recentQuotesProvider).value ?? const {};
        return Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            SectionHeader(
              title: 'Recently viewed',
              padding: EdgeInsets.fromLTRB(16, headerTopPadding, 8, 10),
              actionLabel: 'Clear',
              onAction: () => _confirmClear(context, ref),
            ),
            SizedBox(
              height: 118,
              // The cards are drawn (Ink) on this, not on the page, where
              // their boxes stayed behind when a section above arrived.
              child: Material(
                type: MaterialType.transparency,
                child: ListView.separated(
                  padding: const EdgeInsets.symmetric(horizontal: 16),
                  scrollDirection: Axis.horizontal,
                  itemCount: entries.length,
                  separatorBuilder: (_, _) => const SizedBox(width: 10),
                  itemBuilder: (_, i) => _RecentCard(
                    key: ValueKey(entries[i].key),
                    entry: entries[i],
                    quote: quotes[entries[i].key],
                  ),
                ),
              ),
            ),
          ],
        );
      },
      orElse: () => const SizedBox.shrink(),
    );
  }

  Future<void> _confirmClear(BuildContext context, WidgetRef ref) async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Clear recently viewed?'),
        content: const Text(
          'The list of stocks and contracts you opened is removed from this '
          'phone.',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx, false),
            child: const Text('Cancel'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(ctx, true),
            child: const Text('Clear'),
          ),
        ],
      ),
    );
    if (ok == true) await ref.read(recentlyViewedProvider.notifier).clear();
  }
}

class _RecentCard extends ConsumerWidget {
  const _RecentCard({super.key, required this.entry, required this.quote});
  final RecentSymbol entry;
  final FeedQuote? quote;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final tick = ref.watch(
      latestTicksProvider.select<Tick?>((m) => m[entry.key]),
    );
    final scheme = Theme.of(context).colorScheme;
    final market = context.market;
    final contract = isFnoExchange(entry.exchange);
    final name = contract
        ? prettyContract(entry.tradingsymbol, exchange: entry.exchange)
        : companyNameFor(entry.symbol);
    final kind = contract ? fnoKind(entry.tradingsymbol) : null;
    // A contract shows its underlying's logo; one opened from the option
    // chain or the F&O lists has the contract's own code as its symbol.
    final logoTicker = contract
        ? splitContract(entry.tradingsymbol, exchange: entry.exchange)
                ?.underlying ??
            entry.symbol
        : entry.symbol;
    // The live tick when one is flowing, else the quote.
    final ltp = tick?.ltp ?? quote?.ltp;
    final close = (tick?.close ?? 0) > 0 ? tick!.close : quote?.close;
    final pct = (ltp != null && close != null && close > 0)
        ? (ltp - close) / close * 100
        : null;
    final up = (pct ?? 0) >= 0;
    final tone = pct == null
        ? scheme.onSurface.withValues(alpha: 0.55)
        : (up ? market.up : market.down);
    return Semantics(
      button: true,
      hint: 'Long press to remove',
      child: InkWell(
        borderRadius: BorderRadius.circular(14),
        onTap: () => Navigator.of(context).push(
          MaterialPageRoute(
            builder: (_) => SymbolDetailScreen(
              symbol: entry.symbol,
              tradingsymbol: entry.tradingsymbol,
              symboltoken: entry.symboltoken,
              exchange: entry.exchange,
            ),
          ),
        ),
        onLongPress: () => _remove(context, ref, name),
        child: Ink(
          width: 164,
          padding: const EdgeInsets.fromLTRB(12, 10, 12, 10),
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
                  StockLogo(
                    symbol: logoTicker,
                    exchange: entry.exchange,
                    size: 28,
                  ),
                  const Spacer(),
                  if (kind != null)
                    FnoBadge(label: kind.label, color: kind.color)
                  else
                    Text(
                      entry.exchange,
                      style: TextStyle(
                        fontSize: 9,
                        fontWeight: FontWeight.w700,
                        letterSpacing: 0.4,
                        color: scheme.onSurface.withValues(alpha: 0.55),
                      ),
                    ),
                ],
              ),
              Text(
                name,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: const TextStyle(
                  fontWeight: FontWeight.w700,
                  fontSize: 12.5,
                  letterSpacing: -0.1,
                ),
              ),
              Row(
                children: [
                  Flexible(
                    child: PriceFlash(
                      price: ltp,
                      child: Text(
                        ltp != null ? formatInr(ltp) : '—',
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(
                          fontSize: 14,
                          fontWeight: FontWeight.w800,
                          color: ltp != null
                              ? scheme.onSurface
                              : scheme.onSurface.withValues(alpha: 0.4),
                        ),
                      ),
                    ),
                  ),
                  if (pct != null) ...[
                    const SizedBox(width: 6),
                    Icon(
                      up
                          ? Icons.arrow_drop_up_rounded
                          : Icons.arrow_drop_down_rounded,
                      size: 18,
                      color: tone,
                    ),
                    Text(
                      '${pct.abs().toStringAsFixed(2)}%',
                      style: TextStyle(
                        fontSize: 11,
                        fontWeight: FontWeight.w700,
                        color: tone,
                      ),
                    ),
                  ],
                ],
              ),
            ],
          ),
        ),
      ),
    );
  }

  Future<void> _remove(BuildContext context, WidgetRef ref, String name) async {
    final remove = await showModalBottomSheet<bool>(
      context: context,
      builder: (ctx) => Padding(
        // Above the system navigation bar (the app draws edge to edge).
        padding: EdgeInsets.only(bottom: MediaQuery.paddingOf(ctx).bottom),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            ListTile(
              title: Text(
                name,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: const TextStyle(fontWeight: FontWeight.w700),
              ),
              subtitle: const Text('Recently viewed'),
            ),
            ListTile(
              leading: const Icon(Icons.remove_circle_outline_rounded),
              title: const Text('Remove from recently viewed'),
              onTap: () => Navigator.pop(ctx, true),
            ),
          ],
        ),
      ),
    );
    if (remove == true) {
      await ref.read(recentlyViewedProvider.notifier).remove(entry.key);
    }
  }
}
