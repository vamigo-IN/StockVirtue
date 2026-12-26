import 'dart:async';

import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart' show ValueListenable;
import 'package:flutter/rendering.dart' show RenderAbstractViewport;
import 'package:material_ui/material_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:share_plus/share_plus.dart';

import '../../../core/app_front.dart';
import '../../../core/design/tokens.dart';
import '../../../widgets/error_retry_view.dart';
import '../../../widgets/page_slivers.dart';
import '../../../widgets/ui/market_widgets.dart';
import '../../ads/ad_places.dart';
import '../../ads/ads_providers.dart';
import '../../ads/widgets/ad_slot.dart';
import '../../ads/widgets/bottom_ad_banner.dart';
import '../news_format.dart';
import '../news_models.dart';
import '../news_repository.dart';
import '../reader/doc_view.dart';
import '../reader/story_widgets.dart';
import '../screens/news_reader_screen.dart' show kReaderDocVersion;
import '../widgets/news_tiles.dart';
import 'live_models.dart';
import 'live_repository.dart';
import 'live_widgets.dart';

/// A live blog, drawn natively: LIVE and the headline, the newsroom's key
/// points at the very top, then the updates, newest first, with the pinned
/// ones above the rest. While it runs it checks every half minute (only
/// while the app is on the screen) and brings new updates in: at once when
/// the reader is at the top of the updates, else behind an "N new updates"
/// button, so nothing moves under the reader's eyes. Each part of the page
/// is its own steady sliver: a chart or an ad that loads late above the
/// reader keeps their place.
class LiveBlogScreen extends ConsumerStatefulWidget {
  const LiveBlogScreen({
    super.key,
    required this.slug,
    this.preview,
    this.campaignId,
  });

  final String slug;

  /// The card the reader tapped, shown while the live blog loads.
  final LiveCard? preview;

  /// Set when opened from a push, to count the open.
  final String? campaignId;

  @override
  ConsumerState<LiveBlogScreen> createState() => _LiveBlogScreenState();
}

class _LiveBlogScreenState extends ConsumerState<LiveBlogScreen> {
  /// How often a running live blog asks whether anything changed.
  static const _checkEvery = Duration(seconds: 30);

  late final LiveRepository _repo;
  late final FrontTimer _timer;
  final _scroll = ScrollController();
  final _timelineKey = GlobalKey();

  /// The time "5m ago" labels count from, moved on every check.
  final _now = ValueNotifier<DateTime>(DateTime.now());
  Timer? _freshTimer;

  LiveBlog? _blog;

  /// The timeline, newest first (the pinned updates are in [_blog]).
  List<LiveUpdate> _updates = const [];

  /// New updates waiting for the reader to come back up for them.
  List<LiveUpdate> _pending = const [];
  int _pendingShown = 0;

  /// Updates that just came in, lit up for a moment.
  Set<String> _fresh = const {};
  bool _hasMore = false;
  bool _loadingOlder = false;
  bool _olderFailed = false;
  int _olderPages = 0;

  /// The updates an ad follows. An ad stays with its update, so new ones
  /// coming in at the top never move it.
  final Set<String> _adAfter = {};
  Object? _error;
  bool _checking = false;
  bool _revealQueued = false;

  @override
  void initState() {
    super.initState();
    _repo = ref.read(liveRepositoryProvider);
    final campaign = widget.campaignId;
    if (campaign != null) ref.read(newsRepositoryProvider).pushOpened(campaign);
    _scroll.addListener(_onScroll);
    _timer = FrontTimer(_checkEvery, _tick);
    _load();
  }

  @override
  void dispose() {
    _timer.cancel();
    _freshTimer?.cancel();
    _scroll.dispose();
    _now.dispose();
    super.dispose();
  }

  // ── Loading and keeping up ──────────────────────────────────────────

  Future<void> _load() async {
    try {
      final b = await _repo.blog(widget.slug);
      if (!mounted) return;
      setState(() {
        _error = null;
        _blog = b;
        _updates = b.updates;
        _pending = const [];
        _hasMore = b.hasMore;
        _placeAds();
      });
    } catch (e) {
      if (mounted) setState(() => _error = e);
    }
  }

  void _tick() {
    _now.value = DateTime.now();
    // Asked while the server last said it runs: past its end here, it may
    // have been given a new one.
    if (_blog?.card.isLive == true) _check();
  }

  Future<void> _check() async {
    if (_checking) return;
    _checking = true;
    try {
      final rev = await _repo.revision(widget.slug);
      final b = _blog;
      if (!mounted || b == null) return;
      if (rev.revision == b.card.revision && rev.isLive == b.card.isLive) {
        return;
      }
      final next = await _repo.blog(widget.slug);
      if (!mounted) return;
      setState(() => _merge(next, atTop: _nearTimelineTop()));
    } on DioException catch (e) {
      // Taken down meanwhile.
      if (e.response?.statusCode == 404 && mounted) {
        setState(() => _error = e);
      }
    } catch (_) {
      // Offline for a moment: the next check tries again.
    } finally {
      _checking = false;
    }
  }

  Future<void> _refresh() async {
    try {
      final next = await _repo.blog(widget.slug);
      if (!mounted) return;
      setState(() => _merge(next, atTop: true));
    } catch (e) {
      if (!mounted) return;
      if (e is DioException && e.response?.statusCode == 404) {
        setState(() => _error = e);
        return;
      }
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          content: Text(
            'Couldn’t refresh. Check your connection and try again.',
          ),
        ),
      );
    }
  }

  /// Takes in a fresh first page: edited updates change in place, removed
  /// (or newly pinned) ones go, and new ones come in at the top, or wait in
  /// [_pending] unless the reader is [atTop]. Older pages already loaded
  /// stay.
  void _merge(LiveBlog next, {required bool atTop}) {
    final fetched = {for (final u in next.updates) u.id: u};
    // The fresh page covers everything down to its oldest update.
    final floor = next.hasMore && next.updates.isNotEmpty
        ? next.updates.last.publishedAt
        : null;
    final kept = <LiveUpdate>[];
    for (final u in _updates) {
      final fresh = fetched[u.id];
      if (fresh != null) {
        kept.add(fresh);
      } else if (floor != null &&
          u.publishedAt != null &&
          u.publishedAt!.isBefore(floor)) {
        kept.add(u);
      }
    }
    final shown = {
      for (final u in _updates) u.id,
      for (final u in _pending) u.id,
    };
    final top = _updates.isEmpty ? null : _updates.first.publishedAt;
    final newer = <LiveUpdate>[];
    final between = <LiveUpdate>[];
    for (final u in next.updates) {
      if (shown.contains(u.id)) continue;
      final isNewer =
          top == null || u.publishedAt == null || u.publishedAt!.isAfter(top);
      (isNewer ? newer : between).add(u);
    }
    // Waiting ones removed or pinned since drop out too.
    final pending = [...newer, for (final u in _pending) ?fetched[u.id]]
      ..sort(_newestFirst);
    final timeline = [...kept, ...between]..sort(_newestFirst);
    _blog = next;
    if (atTop || pending.isEmpty) {
      _updates = [...pending, ...timeline];
      _pending = const [];
      _markFresh(pending);
    } else {
      _updates = timeline;
      _pending = pending;
      _pendingShown = pending.length;
    }
    // Older pages loaded earlier may reach further down than the fresh one.
    final oldest = _updates.isEmpty ? null : _updates.last;
    if (oldest == null || fetched.containsKey(oldest.id)) {
      _hasMore = next.hasMore;
    }
  }

  Future<void> _loadOlder() async {
    final oldest = _updates.isEmpty ? null : _updates.last;
    if (_loadingOlder || oldest == null) return;
    setState(() {
      _loadingOlder = true;
      _olderFailed = false;
    });
    try {
      final page = await _repo.blog(widget.slug, before: oldest.id);
      if (!mounted) return;
      setState(() {
        final seen = {for (final u in _updates) u.id};
        _updates = [
          ..._updates,
          for (final u in page.updates)
            if (!seen.contains(u.id)) u,
        ];
        _hasMore = page.hasMore;
        _loadingOlder = false;
        _olderPages++;
        _placeAds();
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _loadingOlder = false;
        _olderFailed = true;
      });
    }
  }

  /// Ads between the updates, as in the news list: one after every
  /// newsListEvery updates, never after the last one shown, and at most
  /// storyMax for each page loaded.
  void _placeAds() {
    final config = ref.read(adsProvider).config;
    final every = config.newsListEvery;
    final cap = config.storyMax * (1 + _olderPages);
    if (every < 1) return;
    var since = 0;
    for (var i = 0; i < _updates.length - 1; i++) {
      final id = _updates[i].id;
      since++;
      if (_adAfter.contains(id)) {
        since = 0;
      } else if (since >= every && _adAfter.length < cap) {
        _adAfter.add(id);
        since = 0;
      }
    }
  }

  void _markFresh(List<LiveUpdate> arrived) {
    if (arrived.isEmpty) return;
    _fresh = {..._fresh, for (final u in arrived) u.id};
    _freshTimer?.cancel();
    _freshTimer = Timer(const Duration(seconds: 8), () {
      if (mounted) setState(() => _fresh = const {});
    });
  }

  // ── Where the reader is ─────────────────────────────────────────────

  /// The top of the updates is on the screen or below it: new updates go
  /// in under the reader's view, so nothing they are reading moves.
  bool _nearTimelineTop() {
    if (!_scroll.hasClients) return true;
    final box = _timelineKey.currentContext?.findRenderObject();
    final viewport = box == null ? null : RenderAbstractViewport.maybeOf(box);
    if (box is! RenderBox || !box.hasSize || viewport == null) {
      return _scroll.offset < 400;
    }
    final reveal = viewport.getOffsetToReveal(box, 0).offset;
    return _scroll.offset <= reveal + 8;
  }

  /// Back up at the top of the updates: the waiting ones come in.
  void _onScroll() {
    if (_pending.isEmpty || _revealQueued || !_nearTimelineTop()) return;
    _revealQueued = true;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      _revealQueued = false;
      if (mounted && _pending.isNotEmpty) _showPending(scroll: false);
    });
    WidgetsBinding.instance.ensureVisualUpdate();
  }

  void _showPending({bool scroll = true}) {
    if (_pending.isEmpty) return;
    setState(() {
      _markFresh(_pending);
      _updates = [..._pending, ..._updates]..sort(_newestFirst);
      _pending = const [];
    });
    if (!scroll) return;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      final ctx = _timelineKey.currentContext;
      if (ctx == null || !ctx.mounted) return;
      Scrollable.ensureVisible(
        ctx,
        duration: const Duration(milliseconds: 350),
        curve: Curves.easeOutCubic,
      );
    });
  }

  void _share(String title, String url) {
    SharePlus.instance.share(ShareParams(text: '$title\n$url', subject: title));
  }

  // ── The page ────────────────────────────────────────────────────────

  @override
  Widget build(BuildContext context) {
    final b = _blog;
    final card = b?.card ?? widget.preview;
    final error = _error;
    return BottomAdBanner(
      place: AdPlaces.story,
      child: Scaffold(
        appBar: AppBar(
          title: Text(
            card?.category?.name ?? 'Live',
            style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 16),
          ),
          actions: [
            if (card != null)
              IconButton(
                tooltip: 'Share',
                icon: const Icon(Icons.ios_share_rounded),
                onPressed: () => _share(card.title, liveBlogUrl(card.slug)),
              ),
          ],
        ),
        body: error != null
            ? _errorView(error)
            : b != null
            ? _page(b)
            : card == null
            ? const Center(child: CircularProgressIndicator())
            : ListView(
                children: [
                  Padding(
                    padding: const EdgeInsets.fromLTRB(16, 14, 16, 0),
                    child: _Head(card: card, now: _now),
                  ),
                  const Padding(
                    padding: EdgeInsets.all(32),
                    child: Center(child: CircularProgressIndicator()),
                  ),
                ],
              ),
      ),
    );
  }

  Widget _errorView(Object error) {
    final gone = error is DioException && error.response?.statusCode == 404;
    return SafeArea(
      child: ErrorRetryView(
        error: gone
            ? 'This live blog isn’t available. It may have been taken down.'
            : error,
        errorContext: 'news',
        onRetry: gone
            ? null
            : () {
                setState(() => _error = null);
                _load();
              },
      ),
    );
  }

  Widget _page(LiveBlog b) {
    final card = b.card;
    final running = card.isRunning;
    const side = EdgeInsets.symmetric(horizontal: 16);
    final slivers = <Widget>[
      SliverSection(
        padding: const EdgeInsets.fromLTRB(16, 14, 16, 0),
        child: _Head(card: card, author: b.author, now: _now),
      ),
      if (card.keyPoints.isNotEmpty)
        SliverSection(
          padding: const EdgeInsets.fromLTRB(16, 16, 16, 0),
          child: _KeyPoints(points: card.keyPoints),
        ),
      if (card.image != null)
        SliverSection(
          padding: const EdgeInsets.only(top: 16),
          child: _Picture(image: card.image!),
        ),
      if (b.pinned.isNotEmpty)
        SliverSection(
          padding: const EdgeInsets.fromLTRB(16, 20, 16, 0),
          child: _Pinned(
            updates: b.pinned,
            card: (u) => _UpdateCard(
              update: u,
              slug: card.slug,
              blogTitle: card.title,
              running: running,
              now: _now,
              pinned: true,
              onShare: _share,
            ),
          ),
        ),
      SliverSection(
        padding: const EdgeInsets.fromLTRB(16, 22, 16, 8),
        child: KeyedSubtree(
          key: _timelineKey,
          child: _TimelineHeading(count: b.updateCount, running: running),
        ),
      ),
      if (_updates.isEmpty)
        SliverSection(
          padding: const EdgeInsets.fromLTRB(16, 4, 16, 0),
          child: _NoUpdates(running: running),
        ),
      ..._timeline(card, running, side),
      SliverSection(
        padding: const EdgeInsets.fromLTRB(16, 4, 16, 0),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            if (_hasMore && _updates.isNotEmpty)
              _OlderButton(
                loading: _loadingOlder,
                failed: _olderFailed,
                onPressed: _loadOlder,
              ),
            if (!running) ...[
              const SizedBox(height: 16),
              InfoBanner(
                icon: Icons.flag_outlined,
                title: 'This live blog has ended',
                message: _endedNote(card),
              ),
            ],
          ],
        ),
      ),
      SliverToBoxAdapter(
        child: LiveNowStrip(title: 'Also live', exclude: card.slug),
      ),
      const SliverToBoxAdapter(child: SizedBox(height: 40)),
    ];
    return Stack(
      children: [
        RefreshIndicator(
          onRefresh: _refresh,
          child: SelectionArea(
            child: CustomScrollView(
              controller: _scroll,
              physics: const AlwaysScrollableScrollPhysics(),
              slivers: slivers,
            ),
          ),
        ),
        Positioned(
          top: 10,
          left: 0,
          right: 0,
          child: Center(
            child: _NewUpdatesButton(
              count: _pending.isEmpty ? _pendingShown : _pending.length,
              visible: _pending.isNotEmpty,
              onTap: _showPending,
            ),
          ),
        ),
      ],
    );
  }

  /// The updates under day headings, with the ads between them. Every row
  /// has a key, so new updates at the top leave the rest as they are, and is
  /// built when the reader first comes near it.
  List<Widget> _timeline(LiveCard card, bool running, EdgeInsets side) {
    final out = <Widget>[];
    String? day;
    for (var i = 0; i < _updates.length; i++) {
      final u = _updates[i];
      final at = u.publishedAt;
      final thisDay = at == null ? day : istDate(at);
      if (at != null && thisDay != day) {
        out.add(
          SliverSection(
            key: ValueKey('day-$thisDay'),
            padding: EdgeInsets.fromLTRB(16, i == 0 ? 4 : 14, 16, 12),
            child: _DayHeading(at: at, now: _now),
          ),
        );
      }
      day = thisDay;
      out.add(
        LazySliver(
          key: ValueKey('u-${u.id}'),
          sliver: SliverSection(
            padding: side,
            child: _UpdateCard(
              update: u,
              slug: card.slug,
              blogTitle: card.title,
              running: running,
              now: _now,
              fresh: _fresh.contains(u.id),
              onShare: _share,
            ),
          ),
        ),
      );
      if (_adAfter.contains(u.id) && i < _updates.length - 1) {
        out.add(
          LazySliver(
            key: ValueKey('ad-${u.id}'),
            sliver: const SliverSection(
              // Kept out of a text selection, as in stories.
              child: SelectionContainer.disabled(
                child: AdSlot(
                  place: AdPlaces.storyInline,
                  largeNative: true,
                  padding: EdgeInsets.fromLTRB(16, 0, 16, 18),
                ),
              ),
            ),
          ),
        );
      }
    }
    return out;
  }
}

int _newestFirst(LiveUpdate a, LiveUpdate b) {
  final x = a.publishedAt;
  final y = b.publishedAt;
  if (x == null || y == null) {
    return x == null ? (y == null ? 0 : -1) : 1;
  }
  final byTime = y.compareTo(x);
  return byTime != 0 ? byTime : b.id.compareTo(a.id);
}

String _endedNote(LiveCard card) {
  final start = card.startsAt;
  final end = card.endsAt;
  if (start == null || end == null) {
    return 'Its updates stay here for the record.';
  }
  return 'Coverage ran from ${istDateTime(start)} to ${istDateTime(end)}. '
      'Its updates stay here for the record.';
}

const _weekdays = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

/// "Today", "Yesterday", else "Thu 24 Dec 2026" (India time).
String _dayLabel(DateTime at, DateTime now) {
  final day = istDate(at);
  if (day == istDate(now)) return 'Today';
  if (day == istDate(now.subtract(const Duration(days: 1)))) {
    return 'Yesterday';
  }
  final ist = at.toUtc().add(const Duration(hours: 5, minutes: 30));
  return '${_weekdays[ist.weekday - 1]} $day';
}

// ── Parts ───────────────────────────────────────────────────────────────

/// LIVE, the section and when it last changed; the headline, summary and
/// byline.
class _Head extends StatelessWidget {
  const _Head({required this.card, required this.now, this.author});
  final LiveCard card;
  final ValueListenable<DateTime> now;
  final NewsAuthorRef? author;

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context).textTheme;
    final scheme = Theme.of(context).colorScheme;
    final m = context.market;
    final running = card.isRunning;
    final updated = card.lastUpdateAt;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Wrap(
          spacing: 8,
          runSpacing: 4,
          crossAxisAlignment: WrapCrossAlignment.center,
          children: [
            LivePill(live: running),
            if (card.category != null)
              Text(
                card.category!.name.toUpperCase(),
                style: t.labelSmall?.copyWith(
                  color: m.info,
                  fontWeight: FontWeight.w800,
                  letterSpacing: 0.4,
                ),
              ),
            if (updated != null)
              ValueListenableBuilder<DateTime>(
                valueListenable: now,
                builder: (context, at, _) => Text(
                  running
                      ? 'Updated ${newsAgo(updated, now: at)}'
                      : liveUpdatedLabel(updated),
                  style: t.labelSmall?.copyWith(color: scheme.onSurfaceVariant),
                ),
              ),
          ],
        ),
        const SizedBox(height: 10),
        Text(
          card.title,
          style: t.headlineSmall?.copyWith(
            fontWeight: FontWeight.w800,
            height: 1.2,
          ),
        ),
        if (card.summary.isNotEmpty) ...[
          const SizedBox(height: 10),
          Text(
            card.summary,
            style: t.titleMedium?.copyWith(
              color: scheme.onSurfaceVariant,
              height: 1.4,
              fontWeight: FontWeight.w500,
            ),
          ),
        ],
        const SizedBox(height: 14),
        _Byline(card: card, author: author),
      ],
    );
  }
}

class _Byline extends StatelessWidget {
  const _Byline({required this.card, this.author});
  final LiveCard card;
  final NewsAuthorRef? author;

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context).textTheme;
    final scheme = Theme.of(context).colorScheme;
    final start = card.startsAt;
    final end = card.endsAt;
    final String meta;
    if (card.isRunning) {
      meta = [
        if (start != null) 'Started ${istDateTime(start)}',
        if (end != null) 'Until ${istDate(end)}, ${istClock(end)}',
      ].join(' · ');
    } else if (start != null && end != null) {
      meta = istDate(start) == istDate(end)
          ? '${istDate(start)}, ${istClock(start)} – ${istClock(end)} IST'
          : '${istDate(start)} – ${istDate(end)}';
    } else {
      meta = start == null ? '' : 'Started ${istDateTime(start)}';
    }
    return Row(
      children: [
        _Avatar(author: author, size: 32),
        const SizedBox(width: 10),
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(
                author?.name ?? 'StockVirtue Newsroom',
                style: t.labelLarge?.copyWith(fontWeight: FontWeight.w700),
              ),
              if (meta.isNotEmpty) ...[
                const SizedBox(height: 2),
                Text(
                  meta,
                  style: t.labelSmall?.copyWith(color: scheme.onSurfaceVariant),
                ),
              ],
            ],
          ),
        ),
      ],
    );
  }
}

/// The writer's picture or initial; the newsroom's mark without a byline.
class _Avatar extends StatelessWidget {
  const _Avatar({required this.author, required this.size});
  final NewsAuthorRef? author;
  final double size;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final a = author;
    final fallback = CircleAvatar(
      radius: size / 2,
      backgroundColor: scheme.primary.withValues(alpha: 0.15),
      child: a == null || a.name.isEmpty
          ? Icon(
              Icons.newspaper_rounded,
              size: size * 0.5,
              color: scheme.primary,
            )
          : Text(
              a.name[0].toUpperCase(),
              style: TextStyle(
                color: scheme.primary,
                fontWeight: FontWeight.w800,
                fontSize: size * 0.42,
              ),
            ),
    );
    final url = a?.avatarUrl;
    if (url == null) return fallback;
    return ClipOval(
      child: Image.network(
        url,
        width: size,
        height: size,
        fit: BoxFit.cover,
        errorBuilder: (_, _, _) => fallback,
      ),
    );
  }
}

/// The newsroom's summary of where things stand.
class _KeyPoints extends StatelessWidget {
  const _KeyPoints({required this.points});
  final List<String> points;

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context).textTheme;
    final scheme = Theme.of(context).colorScheme;
    return Container(
      padding: const EdgeInsets.fromLTRB(14, 12, 14, 6),
      decoration: BoxDecoration(
        color: scheme.primary.withValues(alpha: 0.06),
        borderRadius: BorderRadius.circular(AppRadius.md),
        border: Border.all(color: scheme.primary.withValues(alpha: 0.22)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Icon(Icons.bolt_rounded, size: 18, color: scheme.primary),
              const SizedBox(width: 6),
              Text(
                'Key points',
                style: t.titleSmall?.copyWith(fontWeight: FontWeight.w800),
              ),
            ],
          ),
          const SizedBox(height: 10),
          for (final p in points)
            Padding(
              padding: const EdgeInsets.only(bottom: 8),
              child: Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Container(
                    width: 6,
                    height: 6,
                    margin: const EdgeInsets.only(top: 8),
                    decoration: BoxDecoration(
                      color: scheme.primary,
                      shape: BoxShape.circle,
                    ),
                  ),
                  const SizedBox(width: 10),
                  Expanded(
                    child: Text(p, style: t.bodyMedium?.copyWith(height: 1.45)),
                  ),
                ],
              ),
            ),
        ],
      ),
    );
  }
}

class _Picture extends StatelessWidget {
  const _Picture({required this.image});
  final NewsImage image;

  @override
  Widget build(BuildContext context) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        NewsPicture(image: image, radius: 0, aspectRatio: 16 / 9),
        if (image.credit != null)
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 6, 16, 0),
            child: Text(
              image.credit!,
              style: Theme.of(context).textTheme.bodySmall,
            ),
          ),
      ],
    );
  }
}

class _Pinned extends StatelessWidget {
  const _Pinned({required this.updates, required this.card});
  final List<LiveUpdate> updates;
  final Widget Function(LiveUpdate update) card;

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context).textTheme;
    final scheme = Theme.of(context).colorScheme;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Row(
          children: [
            Icon(Icons.push_pin_rounded, size: 16, color: scheme.primary),
            const SizedBox(width: 6),
            Text(
              'Pinned',
              style: t.titleSmall?.copyWith(fontWeight: FontWeight.w800),
            ),
          ],
        ),
        const SizedBox(height: 10),
        for (final u in updates)
          Padding(
            key: ValueKey('pin-${u.id}'),
            padding: const EdgeInsets.only(bottom: 10),
            child: card(u),
          ),
      ],
    );
  }
}

class _TimelineHeading extends StatelessWidget {
  const _TimelineHeading({required this.count, required this.running});
  final int? count;
  final bool running;

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context).textTheme;
    final scheme = Theme.of(context).colorScheme;
    final n = count;
    return Row(
      children: [
        Text(
          running ? 'Live updates' : 'Updates',
          style: t.titleMedium?.copyWith(fontWeight: FontWeight.w800),
        ),
        if (n != null && n > 0) ...[
          const SizedBox(width: 8),
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 1),
            decoration: BoxDecoration(
              color: scheme.surfaceContainerHighest,
              borderRadius: BorderRadius.circular(AppRadius.pill),
            ),
            child: Text(
              '$n',
              style: t.labelSmall?.copyWith(fontWeight: FontWeight.w700),
            ),
          ),
        ],
        const Spacer(),
        if (running) ...[
          LiveDot(color: context.market.down, size: 6),
          const SizedBox(width: 6),
          Text(
            'Updates automatically',
            style: t.labelSmall?.copyWith(color: scheme.onSurfaceVariant),
          ),
        ],
      ],
    );
  }
}

class _DayHeading extends StatelessWidget {
  const _DayHeading({required this.at, required this.now});
  final DateTime at;
  final ValueListenable<DateTime> now;

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context).textTheme;
    final scheme = Theme.of(context).colorScheme;
    return Row(
      children: [
        ValueListenableBuilder<DateTime>(
          valueListenable: now,
          builder: (context, today, _) => Text(
            _dayLabel(at, today),
            style: t.labelLarge?.copyWith(
              fontWeight: FontWeight.w800,
              color: scheme.onSurfaceVariant,
              letterSpacing: 0.2,
            ),
          ),
        ),
        const SizedBox(width: 10),
        Expanded(child: Divider(height: 1, color: scheme.outlineVariant)),
      ],
    );
  }
}

class _NoUpdates extends StatelessWidget {
  const _NoUpdates({required this.running});
  final bool running;

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context).textTheme;
    final scheme = Theme.of(context).colorScheme;
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 24),
      child: Column(
        children: [
          Icon(
            Icons.dynamic_feed_rounded,
            size: 32,
            color: scheme.onSurfaceVariant,
          ),
          const SizedBox(height: 8),
          Text(
            running
                ? 'Updates will appear here as they come in.'
                : 'No updates were posted.',
            textAlign: TextAlign.center,
            style: t.bodyMedium?.copyWith(color: scheme.onSurfaceVariant),
          ),
        ],
      ),
    );
  }
}

/// One update: its time, then its headline and text (or the story it
/// brings in). In the timeline it hangs on a rail; pinned, it sits in a
/// tinted box.
class _UpdateCard extends StatelessWidget {
  const _UpdateCard({
    required this.update,
    required this.slug,
    required this.blogTitle,
    required this.running,
    required this.now,
    required this.onShare,
    this.pinned = false,
    this.fresh = false,
  });

  final LiveUpdate update;
  final String slug;
  final String blogTitle;
  final bool running;
  final ValueListenable<DateTime> now;
  final void Function(String title, String url) onShare;
  final bool pinned;

  /// Just came in: lit up for a moment.
  final bool fresh;

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context).textTheme;
    final scheme = Theme.of(context).colorScheme;
    final m = context.market;
    final u = update;
    final url = liveBlogUrl(slug, u.id);
    final Widget body = switch (u.kind) {
      LiveUpdateKind.story => _StoryUpdate(card: u.story!),
      LiveUpdateKind.post =>
        u.doc == null || u.docVersion > kReaderDocVersion
            ? Padding(
                padding: const EdgeInsets.only(bottom: 12),
                child: StoryFallbackCard(url: url),
              )
            : StoryDocView(doc: u.doc!, articleUrl: url),
    };
    final content = Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        _UpdateTime(
          update: u,
          now: now,
          running: running,
          withDate: pinned,
          onShare: () => onShare(u.title ?? u.story?.title ?? blogTitle, url),
        ),
        if (u.title != null)
          Padding(
            padding: const EdgeInsets.only(bottom: 8),
            child: Text(
              u.title!,
              style: t.titleMedium?.copyWith(
                fontWeight: FontWeight.w800,
                height: 1.3,
              ),
            ),
          )
        else
          const SizedBox(height: 2),
        body,
        if (u.editedAt != null)
          Padding(
            padding: const EdgeInsets.only(bottom: 4),
            child: Text(
              'Updated ${istClock(u.editedAt!)}',
              style: t.labelSmall?.copyWith(color: scheme.onSurfaceVariant),
            ),
          ),
      ],
    );
    if (pinned) {
      return Container(
        padding: const EdgeInsets.fromLTRB(14, 6, 12, 4),
        decoration: BoxDecoration(
          color: scheme.primary.withValues(alpha: 0.05),
          borderRadius: BorderRadius.circular(AppRadius.md),
          border: Border.all(color: scheme.primary.withValues(alpha: 0.25)),
        ),
        child: content,
      );
    }
    final at = u.publishedAt;
    final recent =
        running &&
        at != null &&
        DateTime.now().difference(at) < const Duration(minutes: 15);
    return _Fresh(
      active: fresh,
      child: Stack(
        clipBehavior: Clip.none,
        children: [
          Container(
            margin: const EdgeInsets.only(left: 5),
            padding: const EdgeInsets.fromLTRB(16, 0, 0, 12),
            decoration: BoxDecoration(
              border: Border(
                left: BorderSide(
                  color: scheme.outline.withValues(alpha: 0.3),
                  width: 2,
                ),
              ),
            ),
            child: content,
          ),
          Positioned(
            left: 0,
            top: 14,
            child: Container(
              width: 12,
              height: 12,
              decoration: BoxDecoration(
                color: recent ? m.down : scheme.primary,
                shape: BoxShape.circle,
                border: Border.all(color: scheme.surface, width: 2),
              ),
            ),
          ),
        ],
      ),
    );
  }
}

/// "3:40 pm · 5m ago" (red while fresh), and a share button.
class _UpdateTime extends StatelessWidget {
  const _UpdateTime({
    required this.update,
    required this.now,
    required this.running,
    required this.withDate,
    required this.onShare,
  });

  final LiveUpdate update;
  final ValueListenable<DateTime> now;
  final bool running;

  /// The date as well when not today (pinned updates have no day heading).
  final bool withDate;
  final VoidCallback onShare;

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context).textTheme;
    final scheme = Theme.of(context).colorScheme;
    final m = context.market;
    final at = update.publishedAt;
    return Row(
      children: [
        if (at != null)
          Expanded(
            child: ValueListenableBuilder<DateTime>(
              valueListenable: now,
              builder: (context, current, _) {
                final age = current.difference(at);
                final recent = running && age < const Duration(minutes: 15);
                final clock = withDate && istDate(at) != istDate(current)
                    ? '${istDate(at)}, ${istClock(at)}'
                    : istClock(at);
                return Text.rich(
                  TextSpan(
                    children: [
                      TextSpan(
                        text: clock,
                        style: TextStyle(
                          fontWeight: FontWeight.w800,
                          color: recent ? m.down : scheme.onSurface,
                        ),
                      ),
                      if (age < const Duration(hours: 24))
                        TextSpan(
                          text: '  ${newsAgo(at, now: current)}',
                          style: TextStyle(color: scheme.onSurfaceVariant),
                        ),
                    ],
                  ),
                  style: t.labelLarge,
                );
              },
            ),
          )
        else
          const Spacer(),
        IconButton(
          tooltip: 'Share this update',
          visualDensity: VisualDensity.compact,
          icon: Icon(
            Icons.share_outlined,
            size: 18,
            color: scheme.onSurfaceVariant,
          ),
          onPressed: onShare,
        ),
      ],
    );
  }
}

/// A story added to the live blog: opens in the reader.
class _StoryUpdate extends StatelessWidget {
  const _StoryUpdate({required this.card});
  final NewsCard card;

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context).textTheme;
    final m = context.market;
    return Padding(
      padding: const EdgeInsets.only(bottom: 12),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              Icon(Icons.article_outlined, size: 14, color: m.info),
              const SizedBox(width: 4),
              Text(
                'STORY',
                style: t.labelSmall?.copyWith(
                  color: m.info,
                  fontWeight: FontWeight.w800,
                  letterSpacing: 0.4,
                ),
              ),
            ],
          ),
          const SizedBox(height: 6),
          AppCard(
            radius: AppRadius.md,
            padding: const EdgeInsets.symmetric(horizontal: 12),
            child: NewsListTile(card: card, dense: true),
          ),
        ],
      ),
    );
  }
}

/// A short glow on an update that has just come in.
class _Fresh extends StatelessWidget {
  const _Fresh({required this.active, required this.child});
  final bool active;
  final Widget child;

  @override
  Widget build(BuildContext context) {
    final glow = context.market.down;
    // The tween's start counts only when first built: an update shown
    // before stays unlit, and later rebuilds don't light it again.
    return TweenAnimationBuilder<double>(
      tween: Tween(begin: active ? 1 : 0, end: 0),
      duration: const Duration(seconds: 6),
      curve: Curves.easeInQuad,
      builder: (context, v, child) => DecoratedBox(
        decoration: BoxDecoration(
          color: v <= 0 ? null : glow.withValues(alpha: 0.08 * v),
          borderRadius: BorderRadius.circular(AppRadius.sm),
        ),
        child: child,
      ),
      child: child,
    );
  }
}

class _OlderButton extends StatelessWidget {
  const _OlderButton({
    required this.loading,
    required this.failed,
    required this.onPressed,
  });

  final bool loading;
  final bool failed;
  final VoidCallback onPressed;

  @override
  Widget build(BuildContext context) {
    return OutlinedButton(
      onPressed: loading ? null : onPressed,
      style: OutlinedButton.styleFrom(minimumSize: const Size.fromHeight(46)),
      child: loading
          ? const SizedBox(
              width: 18,
              height: 18,
              child: CircularProgressIndicator(strokeWidth: 2),
            )
          : Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                Icon(
                  failed ? Icons.refresh_rounded : Icons.expand_more_rounded,
                  size: 18,
                ),
                const SizedBox(width: 6),
                Flexible(
                  child: Text(
                    failed ? 'Couldn’t load. Try again' : 'Show older updates',
                    textAlign: TextAlign.center,
                  ),
                ),
              ],
            ),
    );
  }
}

/// "↑ 3 new updates", over the page while new ones wait.
class _NewUpdatesButton extends StatelessWidget {
  const _NewUpdatesButton({
    required this.count,
    required this.visible,
    required this.onTap,
  });

  /// Kept while it slides away, so the label doesn't change as it goes.
  final int count;
  final bool visible;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context).textTheme;
    const shape = StadiumBorder();
    return IgnorePointer(
      ignoring: !visible,
      child: AnimatedSlide(
        offset: visible ? Offset.zero : const Offset(0, -1.8),
        duration: const Duration(milliseconds: 250),
        curve: Curves.easeOutCubic,
        child: AnimatedOpacity(
          opacity: visible ? 1 : 0,
          duration: const Duration(milliseconds: 200),
          child: Semantics(
            liveRegion: true,
            button: true,
            child: Material(
              color: context.market.down,
              shape: shape,
              elevation: 3,
              child: InkWell(
                customBorder: shape,
                onTap: onTap,
                child: Padding(
                  padding: const EdgeInsets.symmetric(
                    horizontal: 14,
                    vertical: 8,
                  ),
                  child: Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      const Icon(
                        Icons.arrow_upward_rounded,
                        size: 16,
                        color: Colors.white,
                      ),
                      const SizedBox(width: 6),
                      Text(
                        count == 1 ? '1 new update' : '$count new updates',
                        style: t.labelLarge?.copyWith(
                          color: Colors.white,
                          fontWeight: FontWeight.w700,
                        ),
                      ),
                    ],
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}
