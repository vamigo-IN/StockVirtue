import 'package:material_ui/material_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../data/models/portfolio.dart';
import '../../../data/models/user.dart';
import '../../../core/design/tokens.dart';
import '../../../widgets/page_slivers.dart';
import '../../../widgets/ui/market_widgets.dart';
import '../../academy/learn_repository.dart';
import '../../academy/screens/academy_screen.dart';
import '../../announcements/announcements_repository.dart';
import '../../announcements/widgets/home_banners.dart';
import '../../bookmarks/bookmarks_storage.dart';
import '../../bookmarks/widgets/bookmarks_rail.dart';
import '../../challenge/challenge_repository.dart';
import '../../challenge/widgets/home_challenge_card.dart';
import '../../ipo/ipo_repository.dart';
import '../../ipo/widgets/ipo_home_section.dart';
import '../../market/screens/stock_search_screen.dart';
import '../../news/news_repository.dart';
import '../../news/widgets/news_section.dart';
import '../../market/market_repository.dart';
import '../../portfolio/portfolio_live.dart';
import '../../portfolio/portfolio_providers.dart';
import '../../ticks/ticks_providers.dart';
import '../../ticks/ticks_service.dart';
import '../../tournaments/tournaments_repository.dart';
import '../../tournaments/widgets/home_tournament_cards.dart';
import '../../update/widgets/update_widgets.dart';
import '../home_providers.dart';
import '../recently_viewed_storage.dart';
import '../widgets/home_app_bar.dart';
import '../widgets/indices_strip.dart';
import '../widgets/market_status_card.dart';
import '../widgets/portfolio_hero_card.dart';
import '../widgets/quick_actions.dart';
import '../widgets/recently_viewed_carousel.dart';
import '../widgets/top_movers_section.dart';
import '../widgets/trending_stocks_carousel.dart';

/// The Groww-style landing tab. Owns the tick-subscription lifecycle for the
/// indices and trending strips: when the home data arrives we subscribe to
/// those symbols, and we tear them down on dispose. Detail screens manage
/// their own subscriptions independently.
class HomeTab extends ConsumerStatefulWidget {
  const HomeTab({super.key, required this.user});
  final AppUser user;

  @override
  ConsumerState<HomeTab> createState() => _HomeTabState();
}

class _HomeTabState extends ConsumerState<HomeTab> {
  /// Read once while mounted — `ref` is off-limits in dispose(), where
  /// the subscriptions are released.
  late final TicksService _ticks;

  @override
  void initState() {
    super.initState();
    _ticks = ref.read(ticksServiceProvider);
  }

  List<TickSubscription> _subs = const [];

  void _sync(
    List<FeedQuote> indices,
    List<FeedQuote> trending,
    List<BookmarkedSymbol> bookmarks,
    List<PortfolioPosition> positions,
  ) {
    if (!mounted) return;
    // Dedup by key — a symbol can appear in more than one strip (e.g. a
    // holding that's also trending), and we want exactly one subscription.
    final byKey = <String, TickSubscription>{};
    void put(TickSubscription s) => byKey['${s.exchange}:${s.symbol}'] = s;
    for (final q in indices) {
      put(TickSubscription(symbol: q.symbol, exchange: q.exchange));
    }
    for (final q in trending) {
      put(TickSubscription(symbol: q.symbol, exchange: q.exchange));
    }
    for (final b in bookmarks) {
      put(TickSubscription(symbol: b.symbol, exchange: b.exchange));
    }
    // Holdings too, so the live portfolio hero strip ticks without a poll.
    for (final p in positions) {
      put(subForPosition(p));
    }
    final desired = byKey.values.toList();
    final service = _ticks;
    final existing = _subs.map((s) => '${s.exchange}:${s.symbol}').toSet();
    final wanted = byKey.keys.toSet();
    final toAdd = desired
        .where((s) => !existing.contains('${s.exchange}:${s.symbol}'))
        .toList();
    final toRemove = _subs
        .where((s) => !wanted.contains('${s.exchange}:${s.symbol}'))
        .toList();
    if (toAdd.isNotEmpty) service.subscribe(toAdd);
    if (toRemove.isNotEmpty) service.unsubscribe(toRemove);
    _subs = desired;
  }

  @override
  void dispose() {
    if (_subs.isNotEmpty) {
      _ticks.unsubscribe(_subs);
    }
    super.dispose();
  }

  Future<void> _refresh() async {
    ref.invalidate(homeIndicesProvider);
    ref.invalidate(homeTrendingProvider);
    ref.invalidate(portfolioProvider);
    ref.invalidate(ipoBoardProvider);
    ref.invalidate(moversProvider);
    ref.invalidate(marketsNewsProvider);
    ref.invalidate(recentQuotesProvider);
    ref.invalidate(homeAnnouncementsProvider);
    ref.invalidate(bonusQuizzesProvider);
    ref.invalidate(publicTournamentsProvider);
    ref.invalidate(myTournamentsProvider);
    await Future.wait([
      ref.read(homeIndicesProvider.future),
      ref.read(homeTrendingProvider.future),
      ref.read(challengeProvider.notifier).refresh(),
    ]);
  }

  @override
  Widget build(BuildContext context) {
    final indices = ref.watch(homeIndicesProvider).value ?? const [];
    final trending = ref.watch(homeTrendingProvider).value ?? const [];
    final bookmarks = ref.watch(bookmarksProvider).value ?? const [];
    final positions =
        ref.watch(portfolioProvider).value?.positions ?? const [];
    if (indices.isNotEmpty ||
        trending.isNotEmpty ||
        bookmarks.isNotEmpty ||
        positions.isNotEmpty) {
      WidgetsBinding.instance.addPostFrameCallback(
        (_) => _sync(indices, trending, bookmarks, positions),
      );
    }
    return Scaffold(
      body: RefreshIndicator(
        onRefresh: _refresh,
        child: ListView(
          padding: const EdgeInsets.only(bottom: AppSpace.xxl),
          physics: const AlwaysScrollableScrollPhysics(),
          // Kept sections stay built when they scroll off. Built anew on the
          // way back, the banners came in with no height and grew (a jump),
          // the movers forgot the tab picked, and the news was asked for
          // again without the pages loaded since.
          children: [
            // Markets at a glance, right under the search bar.
            HomeAppBar(user: widget.user, bottom: const IndicesStrip()),
            // The Update button, while Google Play has a newer version.
            const UpdateCard(),
            // Public announcements and the current bonus quiz, under the
            // indices (nothing when there are none).
            const KeptSection(child: HomeBanners()),
            // The tournaments this person is in, with the switch to trade
            // in one; or how to join one with an organizer's code.
            const KeptSection(child: HomeTournaments()),
            const SizedBox(height: AppSpace.md),
            const KeptSection(child: PortfolioHeroCard()),
            const SizedBox(height: AppSpace.xs),
            const MarketStatusCard(),
            // The daily challenge, opening the Quiz tab (nothing while
            // it's off).
            const KeptSection(child: HomeChallengeCard()),
            const SizedBox(height: AppSpace.md),
            const QuickActions(),
            SectionHeader(
              title: 'Most traded',
              subtitle: 'Popular large caps on NSE',
              actionLabel: 'Explore',
              onAction: () => Navigator.of(context).push(
                MaterialPageRoute(builder: (_) => const StockSearchScreen()),
              ),
            ),
            const TrendingStocksCarousel(),
            const SectionHeader(
              title: 'Top movers',
              subtitle: 'Biggest moves on NSE today',
            ),
            const KeptSection(child: TopMoversSection()),
            const IpoHomeSection(),
            const BookmarksRail(),
            const RecentlyViewedCarousel(),
            const KeptSection(child: NewsSection()),
            const SizedBox(height: AppSpace.lg),
            const _LearnCard(),
          ],
        ),
      ),
    );
  }
}

class _LearnCard extends StatelessWidget {
  const _LearnCard();

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context).textTheme;
    final m = context.market;
    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: AppSpace.md),
      child: AppCard(
        radius: AppRadius.md,
        onTap: () => Navigator.of(context).push(
          MaterialPageRoute(builder: (_) => const AcademyScreen()),
        ),
        child: Row(
          children: [
            Container(
              width: 44,
              height: 44,
              alignment: Alignment.center,
              decoration: BoxDecoration(
                color: m.violet.withValues(alpha: 0.14),
                borderRadius: BorderRadius.circular(AppRadius.sm),
              ),
              child: Icon(Icons.school_rounded, color: m.violet, size: 22),
            ),
            const SizedBox(width: 14),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    'Learn while you trade',
                    style: t.titleSmall?.copyWith(fontWeight: FontWeight.w700),
                  ),
                  const SizedBox(height: 2),
                  Text(
                    'Bite-sized lessons in the Trading Academy. Real prices, '
                    'virtual money — zero risk.',
                    style: t.bodySmall,
                  ),
                ],
              ),
            ),
            const SizedBox(width: 8),
            Icon(
              Icons.chevron_right_rounded,
              color: Theme.of(context).colorScheme.onSurfaceVariant,
            ),
          ],
        ),
      ),
    );
  }
}
