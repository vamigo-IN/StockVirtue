import 'package:material_ui/material_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/design/tokens.dart';
import '../../../widgets/ui/market_widgets.dart';
import '../../ads/ad_places.dart';
import '../../ads/ads_providers.dart';
import '../../ads/widgets/ad_slot.dart';
import '../live/live_widgets.dart';
import '../news_format.dart';
import '../news_repository.dart';
import '../screens/article_screen.dart';
import '../screens/news_screen.dart';
import 'news_tiles.dart';

/// News on the home tab and the symbol screen. StockVirtue's own stories
/// come first; until the newsroom has published any (or on an older
/// backend) it shows the headline feed as before. On the home tab it pages
/// 10 at a time with "Load more"; on a symbol screen it shows stories tagged
/// with that company, else headlines mentioning it, and hides itself when
/// there are none. An index's screen shows the home tab's list
/// ([MarketsNewsSliver]).
class NewsSection extends ConsumerWidget {
  const NewsSection({super.key, this.symbol});

  /// When set, only news about this NSE symbol.
  final String? symbol;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final sym = symbol;
    if (sym != null) {
      return ref.watch(symbolNewsProvider(sym)).maybeWhen(
            data: (news) {
              if (news.stories.isEmpty && news.headlines.isEmpty) {
                return const SizedBox.shrink();
              }
              // A commodity's stories come from its news category
              // (Gold & Silver, MCX…), which "See all" opens.
              final topic = news.topic;
              return Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  // The detail screen already spaces its sections.
                  SectionHeader(
                    title: topic == null ? 'News on $sym' : '${topic.name} news',
                    padding: const EdgeInsets.fromLTRB(16, 0, 8, 10),
                    actionLabel: topic == null ? null : 'See all',
                    onAction: topic == null
                        ? null
                        : () => Navigator.of(context).push(
                              MaterialPageRoute(
                                builder: (_) =>
                                    NewsScreen(category: topic.slug),
                              ),
                            ),
                  ),
                  // A live blog running on the commodity (Gold & Silver).
                  if (topic != null)
                    LiveNowStrip(
                      category: topic.slug,
                      padding: const EdgeInsets.fromLTRB(16, 0, 16, 10),
                    ),
                  for (final c in news.stories) NewsListTile(card: c),
                  for (final h in news.headlines) _HeadlineTile(headline: h),
                ],
              );
            },
            orElse: () => const SizedBox.shrink(),
          );
    }

    const headerPadding = EdgeInsets.fromLTRB(16, 20, 8, 10);
    return ref.watch(marketsNewsProvider).when(
          loading: () => const _NewsShell(
            headerPadding: headerPadding,
            child: _LoadingRow(),
          ),
          error: (_, _) => const _Unavailable(headerPadding: headerPadding),
          data: (feed) => feed.isEmpty
              ? const _NoNews(headerPadding: headerPadding)
              : Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    _FeedHeader(feed: feed, padding: headerPadding),
                    ..._withAd(
                      [
                        for (var i = 0; i < _length(feed); i++) _tile(feed, i),
                      ],
                      ref.watch(adsProvider.select((s) => s.config.newsAfter)),
                    ),
                    if (feed.hasMore) _LoadMore(feed: feed),
                  ],
                ),
        );
  }
}

/// All the news, as on the home tab, for an index's screen: stories are
/// tagged with companies, never with an index, so there are none "on NIFTY"
/// to ask for. A sliver of that screen's page, so only the stories on screen
/// are built. Without the home tab's ad: the screen has its own.
class MarketsNewsSliver extends ConsumerWidget {
  const MarketsNewsSliver({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    // The detail screen already spaces its sections.
    const headerPadding = EdgeInsets.fromLTRB(16, 0, 8, 10);
    return ref.watch(marketsNewsProvider).when(
          loading: () => const SliverToBoxAdapter(
            child: _NewsShell(
              headerPadding: headerPadding,
              child: _LoadingRow(),
            ),
          ),
          error: (_, _) => const SliverToBoxAdapter(
            child: _Unavailable(headerPadding: headerPadding),
          ),
          data: (feed) {
            if (feed.isEmpty) {
              return const SliverToBoxAdapter(
                child: _NoNews(headerPadding: headerPadding),
              );
            }
            final stories = _length(feed);
            return SliverList.builder(
              itemCount: 1 + stories + (feed.hasMore ? 1 : 0),
              itemBuilder: (context, i) => i == 0
                  ? _FeedHeader(feed: feed, padding: headerPadding)
                  : i <= stories
                      ? _tile(feed, i - 1)
                      : _LoadMore(feed: feed),
            );
          },
        );
  }
}

int _length(MarketsNewsFeed feed) =>
    feed.stories.length + feed.headlines.length;

/// The [i]th of the feed: our own stories, then headlines.
Widget _tile(MarketsNewsFeed feed, int i) => i < feed.stories.length
    ? NewsListTile(card: feed.stories[i])
    : _HeadlineTile(headline: feed.headlines[i - feed.stories.length]);

class _FeedHeader extends StatelessWidget {
  const _FeedHeader({required this.feed, required this.padding});
  final MarketsNewsFeed feed;
  final EdgeInsets padding;

  @override
  Widget build(BuildContext context) {
    final ownStories = feed.stories.isNotEmpty;
    return SectionHeader(
      title: 'Markets news',
      padding: padding,
      actionLabel: ownStories ? 'All news' : null,
      onAction: ownStories
          ? () => Navigator.of(context).push(
                MaterialPageRoute(builder: (_) => const NewsScreen()),
              )
          : null,
    );
  }
}

class _LoadMore extends ConsumerWidget {
  const _LoadMore({required this.feed});
  final MarketsNewsFeed feed;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 2, 16, 0),
      child: NewsLoadMoreButton(
        loading: feed.loadingMore,
        failed: feed.loadMoreFailed,
        onPressed: () => ref.read(marketsNewsProvider.notifier).loadMore(),
      ),
    );
  }
}

class _Unavailable extends ConsumerWidget {
  const _Unavailable({required this.headerPadding});
  final EdgeInsets headerPadding;

  @override
  Widget build(BuildContext context, WidgetRef ref) => _NewsShell(
        headerPadding: headerPadding,
        child: _MessageRow(
          text: 'News is unavailable right now.',
          onRetry: () => ref.invalidate(marketsNewsProvider),
        ),
      );
}

class _NoNews extends StatelessWidget {
  const _NoNews({required this.headerPadding});
  final EdgeInsets headerPadding;

  @override
  Widget build(BuildContext context) => _NewsShell(
        headerPadding: headerPadding,
        child: const _MessageRow(text: 'No market news at the moment.'),
      );
}

/// The home feed's one ad, after [after] items (none in a shorter feed).
List<Widget> _withAd(List<Widget> items, int after) {
  if (items.length < after) return items;
  return [
    ...items.take(after),
    const AdSlot(
      place: AdPlaces.homeNews,
      padding: EdgeInsets.fromLTRB(16, 8, 16, 12),
    ),
    ...items.skip(after),
  ];
}

class _NewsShell extends StatelessWidget {
  const _NewsShell({required this.headerPadding, required this.child});
  final EdgeInsets headerPadding;
  final Widget child;

  @override
  Widget build(BuildContext context) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        SectionHeader(title: 'Markets news', padding: headerPadding),
        Padding(
          padding: const EdgeInsets.symmetric(horizontal: AppSpace.md),
          child: child,
        ),
      ],
    );
  }
}

/// A headline from another publisher, opened in the in-app browser.
class _HeadlineTile extends StatelessWidget {
  const _HeadlineTile({required this.headline});
  final NewsHeadline headline;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final t = Theme.of(context).textTheme;
    final m = context.market;
    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 0, 16, 10),
      child: AppCard(
        radius: AppRadius.md,
        padding: const EdgeInsets.fromLTRB(14, 12, 14, 12),
        onTap: () => Navigator.of(context).push(
          MaterialPageRoute(
            builder: (_) => ArticleScreen(
              title: headline.title,
              url: headline.link,
            ),
          ),
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              headline.title,
              maxLines: 2,
              overflow: TextOverflow.ellipsis,
              style: t.titleSmall?.copyWith(
                fontWeight: FontWeight.w700,
                height: 1.3,
              ),
            ),
            if (headline.summary.isNotEmpty) ...[
              const SizedBox(height: 4),
              Text(
                headline.summary,
                maxLines: 2,
                overflow: TextOverflow.ellipsis,
                style: t.bodySmall?.copyWith(height: 1.4),
              ),
            ],
            const SizedBox(height: 8),
            Row(
              children: [
                Expanded(
                  child: Row(
                    children: [
                      Flexible(
                        child: Text(
                          headline.source,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: t.labelSmall?.copyWith(
                            color: m.info,
                            fontWeight: FontWeight.w700,
                          ),
                        ),
                      ),
                      if (headline.publishedAt != null)
                        Text(
                          '  ·  ${newsAgo(headline.publishedAt!)}',
                          style: t.labelSmall?.copyWith(
                            color: scheme.onSurfaceVariant,
                          ),
                        ),
                    ],
                  ),
                ),
                const SizedBox(width: 8),
                Icon(
                  Icons.arrow_outward_rounded,
                  size: 14,
                  color: scheme.onSurfaceVariant,
                ),
              ],
            ),
          ],
        ),
      ),
    );
  }
}

class _LoadingRow extends StatelessWidget {
  const _LoadingRow();

  @override
  Widget build(BuildContext context) {
    return Row(
      children: [
        const SizedBox(
          width: 16,
          height: 16,
          child: CircularProgressIndicator(strokeWidth: 2),
        ),
        const SizedBox(width: 10),
        Text(
          'Loading the latest headlines…',
          style: Theme.of(context).textTheme.bodySmall,
        ),
      ],
    );
  }
}

class _MessageRow extends StatelessWidget {
  const _MessageRow({required this.text, this.onRetry});
  final String text;
  final VoidCallback? onRetry;

  @override
  Widget build(BuildContext context) {
    return Row(
      children: [
        Expanded(
          child: Text(text, style: Theme.of(context).textTheme.bodySmall),
        ),
        if (onRetry != null)
          TextButton(onPressed: onRetry, child: const Text('Retry')),
      ],
    );
  }
}
