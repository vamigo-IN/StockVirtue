import 'package:material_ui/material_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/design/tokens.dart';
import '../../../widgets/ui/market_widgets.dart';
import '../news_format.dart';
import '../widgets/news_tiles.dart';
import 'live_blog_screen.dart';
import 'live_models.dart';
import 'live_repository.dart';

void openLiveBlog(BuildContext context, LiveCard card) {
  Navigator.of(context).push(
    MaterialPageRoute(
      builder: (_) => LiveBlogScreen(slug: card.slug, preview: card),
    ),
  );
}

/// "Updated 3:40 pm" today, else "Updated 24 Dec 2026".
String liveUpdatedLabel(DateTime at) {
  final today = istDate(DateTime.now()) == istDate(at);
  return 'Updated ${today ? istClock(at) : istDate(at)}';
}

/// A dot that slowly pulses while coverage runs (still when the phone asks
/// for less motion).
class LiveDot extends StatefulWidget {
  const LiveDot({super.key, required this.color, this.size = 7});
  final Color color;
  final double size;

  @override
  State<LiveDot> createState() => _LiveDotState();
}

class _LiveDotState extends State<LiveDot> with SingleTickerProviderStateMixin {
  late final AnimationController _pulse = AnimationController(
    vsync: this,
    duration: const Duration(milliseconds: 1100),
    lowerBound: 0.3,
  );

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (MediaQuery.disableAnimationsOf(context)) {
      _pulse
        ..stop()
        ..value = 1;
    } else if (!_pulse.isAnimating) {
      _pulse.repeat(reverse: true);
    }
  }

  @override
  void dispose() {
    _pulse.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return FadeTransition(
      opacity: _pulse,
      child: Container(
        width: widget.size,
        height: widget.size,
        decoration: BoxDecoration(color: widget.color, shape: BoxShape.circle),
      ),
    );
  }
}

/// LIVE (red, with a pulsing dot) while a live blog runs, ENDED after.
class LivePill extends StatelessWidget {
  const LivePill({super.key, required this.live});
  final bool live;

  @override
  Widget build(BuildContext context) {
    final m = context.market;
    final scheme = Theme.of(context).colorScheme;
    final t = Theme.of(context).textTheme.labelSmall;
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 2),
      decoration: BoxDecoration(
        color: live ? m.down : scheme.surfaceContainerHighest,
        borderRadius: BorderRadius.circular(4),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          if (live) ...[
            const LiveDot(color: Colors.white, size: 6),
            const SizedBox(width: 5),
          ],
          Text(
            live ? 'LIVE' : 'ENDED',
            style: t?.copyWith(
              color: live ? Colors.white : scheme.onSurfaceVariant,
              fontWeight: FontWeight.w800,
              letterSpacing: 0.5,
            ),
          ),
        ],
      ),
    );
  }
}

/// Running live blogs, as cards that open them: the featured ones on the
/// News screen, one section's on a commodity's screen ([category]). Takes
/// no space when none is running. [exclude] leaves one out (the live blog
/// being read).
class LiveNowStrip extends ConsumerWidget {
  const LiveNowStrip({
    super.key,
    this.category,
    this.featured = false,
    this.exclude,
    this.title,
    this.padding = const EdgeInsets.fromLTRB(16, 4, 16, 12),
  });

  final String? category;
  final bool featured;
  final String? exclude;

  /// A heading above the cards ("Also live"); none by default, as each card
  /// says LIVE.
  final String? title;
  final EdgeInsets padding;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final blogs = [
      for (final b
          in ref
                  .watch(
                    runningLiveBlogsProvider((
                      category: category,
                      featured: featured,
                    )),
                  )
                  .value ??
              const <LiveCard>[])
        if (b.slug != exclude && b.isRunning) b,
    ];
    if (blogs.isEmpty) return const SizedBox.shrink();
    final heading = title == null
        ? null
        : SectionHeader(
            title: title!,
            padding: EdgeInsets.fromLTRB(padding.left, 20, 8, 10),
          );
    if (blogs.length == 1) {
      return Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          ?heading,
          Padding(
            padding: padding,
            child: _LiveTile(card: blogs.first),
          ),
        ],
      );
    }
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        ?heading,
        // Side by side, all as tall as the tallest (with large text too).
        SingleChildScrollView(
          scrollDirection: Axis.horizontal,
          padding: padding,
          child: IntrinsicHeight(
            child: Row(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                for (var i = 0; i < blogs.length; i++) ...[
                  if (i > 0) const SizedBox(width: 10),
                  SizedBox(
                    width: 286,
                    child: _LiveTile(card: blogs[i], narrow: true),
                  ),
                ],
              ],
            ),
          ),
        ),
      ],
    );
  }
}

/// One running live blog: LIVE, its headline and its newest update.
class _LiveTile extends StatelessWidget {
  const _LiveTile({required this.card, this.narrow = false});
  final LiveCard card;

  /// One of several side by side: no picture.
  final bool narrow;

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context).textTheme;
    final m = context.market;
    final scheme = Theme.of(context).colorScheme;
    final updated = card.latestAt ?? card.lastUpdateAt;
    final latest = card.latest;
    final text = Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      mainAxisSize: MainAxisSize.min,
      children: [
        Wrap(
          spacing: 8,
          runSpacing: 4,
          crossAxisAlignment: WrapCrossAlignment.center,
          children: [
            const LivePill(live: true),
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
              Text(
                newsAgo(updated),
                style: t.labelSmall?.copyWith(color: scheme.onSurfaceVariant),
              ),
          ],
        ),
        const SizedBox(height: 6),
        Text(
          card.title,
          maxLines: 2,
          overflow: TextOverflow.ellipsis,
          style: t.titleSmall?.copyWith(
            fontWeight: FontWeight.w800,
            height: 1.3,
          ),
        ),
        if (latest != null) ...[
          const SizedBox(height: 4),
          Text.rich(
            TextSpan(
              children: [
                if (card.latestAt != null)
                  TextSpan(
                    text: '${istClock(card.latestAt!)}  ',
                    style: TextStyle(
                      color: m.down,
                      fontWeight: FontWeight.w700,
                    ),
                  ),
                TextSpan(text: latest),
              ],
            ),
            maxLines: 2,
            overflow: TextOverflow.ellipsis,
            style: t.bodySmall?.copyWith(height: 1.4),
          ),
        ],
      ],
    );
    return AppCard(
      radius: AppRadius.md,
      borderColor: m.down.withValues(alpha: 0.35),
      padding: const EdgeInsets.fromLTRB(14, 12, 12, 12),
      onTap: () => openLiveBlog(context, card),
      child: narrow || card.image == null
          ? text
          : Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Expanded(child: text),
                const SizedBox(width: 12),
                SizedBox(
                  width: 72,
                  height: 72,
                  child: NewsPicture(image: card.image!, radius: AppRadius.xs),
                ),
              ],
            ),
    );
  }
}
