import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../../core/app_front.dart';
import '../../../core/design/tokens.dart';
import '../../../core/money_format.dart';
import '../../../data/models/tournament.dart';
import '../../academy/bonus_quiz_format.dart';
import '../../academy/learn_repository.dart';
import '../../academy/screens/bonus_quiz_screen.dart';
import '../../academy/widgets/bonus_quizzes_section.dart';
import '../../tournaments/screens/tournament_detail_screen.dart';
import '../../tournaments/tournaments_repository.dart';
import '../announcement_actions.dart';
import '../announcement_models.dart';
import '../announcements_repository.dart';
import '../featured_quiz.dart';
import '../featured_tournaments.dart';

/// Coming back to the app asks for the banners again, at most this often.
const kBannersRefreshGap = Duration(minutes: 2);

/// How long each banner stays before the next one slides in.
const kBannerInterval = Duration(seconds: 6);

/// Home's banners, under the market indices, in one carousel: the admin's
/// public announcements, the current bonus quiz with its countdown and this
/// person's standing, and public tournaments anyone can join. With more
/// than one, they slide on by themselves (see [BannerCarousel]). Each can
/// be closed (unless the admin made an announcement permanent), with an
/// Undo, and the next one takes its place. A closed announcement stays
/// closed on this phone until the admin shows a change again; a closed quiz
/// or tournament comes back when it moves on (a quiz opens, closes, its
/// results are out or there's a reward to claim; a tournament starts).
/// Nothing at all when there's nothing to show, while loading, and if the
/// server can't be reached.
class HomeBanners extends ConsumerStatefulWidget {
  const HomeBanners({super.key});

  @override
  ConsumerState<HomeBanners> createState() => _HomeBannersState();
}

class _HomeBannersState extends ConsumerState<HomeBanners> {
  late final AppLifecycleListener _lifecycle;
  DateTime _askedAt = DateTime.now();

  /// The countdowns that already asked for the quizzes or tournaments
  /// again.
  final _reloadedFor = <String>{};

  /// Hides an announcement when its end time comes while Home is open.
  Timer? _expiry;
  DateTime? _expiryAt;

  @override
  void initState() {
    super.initState();
    _lifecycle = AppLifecycleListener(onResume: _resumed);
  }

  @override
  void dispose() {
    _lifecycle.dispose();
    _expiry?.cancel();
    super.dispose();
  }

  void _resumed() {
    if (!mounted) return;
    if (DateTime.now().difference(_askedAt) < kBannersRefreshGap) return;
    _askedAt = DateTime.now();
    ref
      ..invalidate(homeAnnouncementsProvider)
      ..invalidate(bonusQuizzesProvider)
      ..invalidate(publicTournamentsProvider);
  }

  /// A countdown ran out: a quiz opened or closed, or a tournament started.
  /// The server's status follows its clock; give it a moment.
  void _moved(String what, DateTime target, void Function() reload) {
    if (!_reloadedFor.add('$what:$target')) return;
    Future<void>.delayed(const Duration(seconds: 2), () {
      if (mounted) reload();
    });
  }

  void _close(String key, String message) {
    final dismissed = ref.read(dismissedBannersProvider.notifier);
    unawaited(dismissed.dismiss(key));
    ScaffoldMessenger.of(context)
      ..hideCurrentSnackBar()
      ..showSnackBar(
        SnackBar(
          content: Text(message),
          // With an action, a snack bar stays until tapped unless told not
          // to (Flutter 3.32+); this one goes by itself.
          persist: false,
          duration: const Duration(seconds: 4),
          action: SnackBarAction(
            label: 'Undo',
            onPressed: () => unawaited(dismissed.restore(key)),
          ),
        ),
      );
  }

  void _watchExpiry(List<Announcement> shown, Duration offset) {
    DateTime? next;
    for (final a in shown) {
      final end = a.endsAt;
      if (end != null && (next == null || end.isBefore(next))) next = end;
    }
    if (next == _expiryAt) return;
    _expiryAt = next;
    _expiry?.cancel();
    _expiry = null;
    if (next == null) return;
    final wait = next.difference(DateTime.now().add(offset));
    _expiry = Timer(
      wait.isNegative
          ? Duration.zero
          : wait + const Duration(milliseconds: 250),
      () {
        if (mounted) setState(() {});
      },
    );
  }

  @override
  Widget build(BuildContext context) {
    final data = ref.watch(homeAnnouncementsProvider).value;
    final dismissed = ref.watch(dismissedBannersProvider).value;
    final showQuiz = data?.showBonusQuiz ?? true;
    final quizzes = showQuiz ? ref.watch(bonusQuizzesProvider).value : null;
    final tournaments = ref.watch(publicTournamentsProvider).value;
    // Until this phone's closed banners are read, show none: better late
    // than flashing one that was closed.
    if (dismissed == null) return const SizedBox.shrink();

    final offset = data?.offset ?? Duration.zero;
    final now = DateTime.now().add(offset);
    final announcements = [
      for (final a in data?.items ?? const <Announcement>[])
        if (!dismissed.contains(a.dismissKey) &&
            (a.endsAt == null || a.endsAt!.isAfter(now)))
          a,
    ];
    _watchExpiry(announcements, offset);

    final featured = quizzes == null
        ? null
        : featuredQuiz(quizzes, DateTime.now().add(quizzes.offset));
    final quiz = featured != null && !dismissed.contains(featured.dismissKey)
        ? featured
        : null;
    final open = [
      for (final t in bannerTournaments(tournaments ?? const []))
        if (!dismissed.contains(tournamentDismissKey(t))) t,
    ];

    final slides = <BannerSlide>[
      for (final a in announcements)
        BannerSlide(
          id: a.dismissKey,
          child: AnnouncementCard(
            announcement: a,
            onClose: a.dismissible
                ? () => _close(a.dismissKey, 'Announcement closed')
                : null,
          ),
        ),
      if (quiz != null)
        BannerSlide(
          id: quiz.dismissKey,
          child: BonusQuizBanner(
            featured: quiz,
            offset: quizzes!.offset,
            onClose: () =>
                _close(quiz.dismissKey, 'Hidden until the quiz moves on'),
            onCountdownDone: (target) => _moved(
              'quiz',
              target,
              () => ref.invalidate(bonusQuizzesProvider),
            ),
          ),
        ),
      for (final t in open)
        BannerSlide(
          id: tournamentDismissKey(t),
          child: TournamentBanner(
            tournament: t,
            onClose: () => _close(
              tournamentDismissKey(t),
              'Hidden until the tournament starts',
            ),
            onCountdownDone: (target) => _moved(
              'tournament',
              target,
              () => ref.invalidate(publicTournamentsProvider),
            ),
          ),
        ),
    ];
    return AnimatedSize(
      duration: AppMotion.medium,
      curve: Curves.easeOutCubic,
      alignment: Alignment.topCenter,
      child: slides.isEmpty
          ? const SizedBox(width: double.infinity)
          : Padding(
              padding: const EdgeInsets.only(top: AppSpace.md),
              child: BannerCarousel(slides: slides),
            ),
    );
  }
}

/// One banner of the carousel; [id] stays the same while it's the same
/// banner (its dismiss key).
@immutable
class BannerSlide {
  const BannerSlide({required this.id, required this.child});
  final String id;
  final Widget child;
}

/// Banners one at a time, each as tall as its own content (no empty band
/// under a short one): while one slides into the next, the height goes from
/// one to the other with the slide. With more than one: swipe between them,
/// dots show where you are, and every [interval] the next slides in by
/// itself; not while a finger is on them, not while they're scrolled out of
/// view (so what you're reading lower down never moves), not while Home is
/// out of sight or the app is, and never for people who turn animations
/// off. When one goes (closed), the next takes its place.
class BannerCarousel extends StatefulWidget {
  const BannerCarousel({
    super.key,
    required this.slides,
    this.interval = kBannerInterval,
  });

  final List<BannerSlide> slides;
  final Duration interval;

  @override
  State<BannerCarousel> createState() => _BannerCarouselState();
}

class _BannerCarouselState extends State<BannerCarousel> {
  static const _pad = EdgeInsets.symmetric(horizontal: AppSpace.md);

  PageController _controller = PageController();
  int _page = 0;
  Timer? _timer;

  /// A finger is on the carousel.
  bool _held = false;

  /// Each banner's own height, by id, as last laid out.
  final _heights = <String, double>{};

  late final AppLifecycleListener _front;

  @override
  void initState() {
    super.initState();
    _front = watchAppFront((_) => _schedule());
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    _schedule();
  }

  @override
  void didUpdateWidget(BannerCarousel old) {
    super.didUpdateWidget(old);
    final before = [for (final s in old.slides) s.id];
    final now = [for (final s in widget.slides) s.id];
    if (listEquals(before, now)) return;
    _heights.removeWhere((id, _) => !now.contains(id));
    // The banner showing stays; a closed one makes way for the next (after
    // the last, the first).
    final showing = _page < before.length ? before[_page] : null;
    final at = showing == null ? -1 : now.indexOf(showing);
    final next = at >= 0 ? at : (_page < now.length ? _page : 0);
    if (next != _page) {
      final stale = _controller;
      _controller = PageController(initialPage: next);
      WidgetsBinding.instance.addPostFrameCallback((_) => stale.dispose());
      _page = next;
    }
    _schedule();
  }

  @override
  void dispose() {
    _front.dispose();
    _timer?.cancel();
    _controller.dispose();
    super.dispose();
  }

  void _schedule() {
    _timer?.cancel();
    _timer = null;
    if (widget.slides.length < 2 || _held || !appInFront) return;
    if (MediaQuery.disableAnimationsOf(context)) return;
    _timer = Timer(widget.interval, _advance);
  }

  void _advance() {
    if (!mounted || widget.slides.length < 2) return;
    if (!_controller.hasClients ||
        !TickerMode.valuesOf(context).enabled ||
        !_onScreen()) {
      // Out of sight (another tab, a page over Home, or scrolled away, where
      // a change of height would move what's being read): later.
      _schedule();
      return;
    }
    final next = (_page + 1) % widget.slides.length;
    unawaited(
      _controller.animateToPage(
        next,
        duration: const Duration(milliseconds: 600),
        curve: Curves.easeInOutCubic,
      ),
    );
  }

  void _hold(bool held) {
    _held = held;
    if (held) {
      _timer?.cancel();
      _timer = null;
    } else {
      _schedule();
    }
  }

  /// Some of the carousel is inside the screen's scrolling list.
  bool _onScreen() {
    final box = context.findRenderObject();
    if (box is! RenderBox || !box.hasSize) return false;
    final list = Scrollable.maybeOf(context, axis: Axis.vertical);
    final view = list?.context.findRenderObject();
    if (view is! RenderBox || !view.hasSize) return true;
    final top = box.localToGlobal(Offset.zero, ancestor: view).dy;
    return top < view.size.height && top + box.size.height > 0;
  }

  void _measured(String id, double height) {
    if (!mounted) return;
    final was = _heights[id];
    if (was != null && (was - height).abs() < 0.5) return;
    setState(() => _heights[id] = height);
  }

  /// The height at [page] (fractional while sliding): between two banners,
  /// part of the way from one's height to the other's. Null until the one
  /// showing has been laid out.
  double? _heightAt(double page) {
    final slides = widget.slides;
    final last = slides.length - 1;
    final from = page.floor().clamp(0, last);
    final to = page.ceil().clamp(0, last);
    final a = _heights[slides[from].id];
    final b = _heights[slides[to].id];
    if (a == null || b == null) return a ?? b;
    return a + (b - a) * (page - page.floor()).clamp(0.0, 1.0);
  }

  @override
  Widget build(BuildContext context) {
    final slides = widget.slides;
    if (slides.length == 1) {
      return Padding(
        padding: _pad,
        child: KeyedSubtree(
          key: ValueKey(slides.single.id),
          child: slides.single.child,
        ),
      );
    }
    final page = _page.clamp(0, slides.length - 1);
    final pager = PageView(
      controller: _controller,
      // The banners either side are laid out too, so their heights are
      // known before they slide in.
      allowImplicitScrolling: true,
      onPageChanged: (i) {
        setState(() => _page = i);
        _schedule();
      },
      children: [
        for (final s in slides)
          // Each page lays its banner out at the banner's own height (top
          // aligned) and reports it.
          OverflowBox(
            key: ValueKey(s.id),
            alignment: Alignment.topCenter,
            minHeight: 0,
            maxHeight: double.infinity,
            child: _MeasureHeight(
              onHeight: (h) => _measured(s.id, h),
              child: Padding(padding: _pad, child: s.child),
            ),
          ),
      ],
    );
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Listener(
          onPointerDown: (_) => _hold(true),
          onPointerUp: (_) => _hold(false),
          onPointerCancel: (_) => _hold(false),
          child: AnimatedBuilder(
            animation: _controller,
            child: pager,
            builder: (context, pager) {
              final position = _controller.hasClients
                  ? _controller.position
                  : null;
              final at = position != null && position.haveDimensions
                  ? _controller.page ?? page.toDouble()
                  : page.toDouble();
              // Nothing measured yet (the first frame): no height, and the
              // banner shows a frame later (Home's banners animate in).
              return SizedBox(height: _heightAt(at) ?? 0, child: pager);
            },
          ),
        ),
        const SizedBox(height: 10),
        _Dots(count: slides.length, index: page),
      ],
    );
  }
}

/// Reports its child's height after each layout that changes it.
class _MeasureHeight extends SingleChildRenderObjectWidget {
  const _MeasureHeight({required this.onHeight, required super.child});

  final ValueChanged<double> onHeight;

  @override
  RenderObject createRenderObject(BuildContext context) =>
      _RenderMeasureHeight(onHeight);

  @override
  void updateRenderObject(
    BuildContext context,
    _RenderMeasureHeight renderObject,
  ) {
    renderObject.onHeight = onHeight;
  }
}

class _RenderMeasureHeight extends RenderProxyBox {
  _RenderMeasureHeight(this.onHeight);

  ValueChanged<double> onHeight;
  double? _reported;

  @override
  void performLayout() {
    super.performLayout();
    final height = size.height;
    if (height == _reported) return;
    _reported = height;
    // Not during layout: the carousel rebuilds with it after this frame.
    WidgetsBinding.instance.addPostFrameCallback((_) => onHeight(height));
  }
}

/// Where the carousel is: the current banner's dot is a longer pill.
class _Dots extends StatelessWidget {
  const _Dots({required this.count, required this.index});
  final int count;
  final int index;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return Semantics(
      label: 'Banner ${index + 1} of $count',
      excludeSemantics: true,
      child: Row(
        mainAxisAlignment: MainAxisAlignment.center,
        children: [
          for (var i = 0; i < count; i++)
            AnimatedContainer(
              duration: AppMotion.medium,
              curve: AppMotion.emphasized,
              margin: const EdgeInsets.symmetric(horizontal: 3),
              width: i == index ? 18 : 6,
              height: 6,
              decoration: BoxDecoration(
                color: i == index
                    ? scheme.primary
                    : scheme.onSurface.withValues(alpha: 0.22),
                borderRadius: BorderRadius.circular(AppRadius.pill),
              ),
            ),
        ],
      ),
    );
  }
}

/// One public announcement. With a button, the whole card opens it too.
class AnnouncementCard extends StatelessWidget {
  const AnnouncementCard({super.key, required this.announcement, this.onClose});

  final Announcement announcement;

  /// Null: no close button (the admin made it permanent).
  final VoidCallback? onClose;

  @override
  Widget build(BuildContext context) {
    final a = announcement;
    final scheme = Theme.of(context).colorScheme;
    final market = context.market;
    final (Color color, IconData icon) = switch (a.tone) {
      AnnouncementTone.success => (market.up, Icons.celebration_rounded),
      AnnouncementTone.warning => (market.warning, Icons.warning_amber_rounded),
      AnnouncementTone.promo => (market.gold, Icons.local_activity_rounded),
      AnnouncementTone.info => (market.info, Icons.campaign_rounded),
    };
    final button = a.button;
    final open = button == null
        ? null
        : () => unawaited(openAnnouncementButton(context, button));
    return _BannerFrame(
      color: color,
      onTap: open,
      onClose: onClose,
      icon: icon,
      overline: 'ANNOUNCEMENT',
      action: button != null && open != null
          ? _BannerAction(label: button.label, color: color, onPressed: open)
          : null,
      children: [
        Text(
          a.title,
          maxLines: 2,
          overflow: TextOverflow.ellipsis,
          style: _titleStyle(context),
        ),
        if (a.body.isNotEmpty) ...[
          const SizedBox(height: 4),
          Text(
            a.body,
            maxLines: 3,
            overflow: TextOverflow.ellipsis,
            style: Theme.of(context).textTheme.bodyMedium?.copyWith(
              fontSize: 13.5,
              height: 1.4,
              color: scheme.onSurface.withValues(alpha: 0.78),
            ),
          ),
        ],
      ],
    );
  }
}

/// The current bonus quiz: its stage, title, countdown (to the second),
/// what it pays and where this person stands.
class BonusQuizBanner extends StatelessWidget {
  const BonusQuizBanner({
    super.key,
    required this.featured,
    required this.offset,
    this.onClose,
    this.onCountdownDone,
  });

  final FeaturedQuiz featured;

  /// The server's clock ahead of this phone's (clockOffset).
  final Duration offset;
  final VoidCallback? onClose;

  /// Called with the countdown's target when it runs out.
  final void Function(DateTime target)? onCountdownDone;

  @override
  Widget build(BuildContext context) {
    final quiz = featured.quiz;
    final scheme = Theme.of(context).colorScheme;
    final market = context.market;
    final muted = scheme.onSurface.withValues(alpha: 0.62);
    final (String status, Color statusColor) = switch (featured.stage) {
      QuizStage.claim => ('REWARD WAITING', market.gold),
      QuizStage.live => ('LIVE', market.up),
      QuizStage.upcoming => ('SOON', market.info),
      QuizStage.settling => ('RESULTS SOON', market.warning),
      QuizStage.results => ('RESULTS OUT', muted),
    };
    final chips = bonusQuizChips(context, quiz);
    final action = featuredQuizAction(featured);
    final target = quiz.isUpcoming ? quiz.startsAt : quiz.endsAt;
    void open() => Navigator.of(context).push(
      MaterialPageRoute<void>(
        builder: (_) => BonusQuizScreen(quizId: quiz.id, title: quiz.title),
      ),
    );
    return _BannerFrame(
      color: market.gold,
      onTap: open,
      onClose: onClose,
      icon: Icons.emoji_events_rounded,
      overline: 'BONUS QUIZ',
      status: QuizStatusPill(label: status, color: statusColor),
      action: action == null
          ? null
          : _BannerAction(label: action, color: market.gold, onPressed: open),
      children: [
        Text(
          quiz.title,
          maxLines: 2,
          overflow: TextOverflow.ellipsis,
          style: _titleStyle(context),
        ),
        const SizedBox(height: 4),
        _WhenLine(
          child: QuizWhenText(
            quiz: quiz,
            offset: offset,
            onCountdownDone: onCountdownDone == null
                ? null
                : () => onCountdownDone!(target),
            style: _whenStyle(context),
          ),
        ),
        if (chips.isNotEmpty) ...[
          const SizedBox(height: 10),
          Wrap(spacing: 6, runSpacing: 6, children: chips),
        ],
      ],
    );
  }
}

/// A public tournament anyone can join (featured_tournaments.dart): who
/// runs it, when it starts (or joining closes), its capital and how many
/// have joined.
class TournamentBanner extends StatelessWidget {
  const TournamentBanner({
    super.key,
    required this.tournament,
    this.onClose,
    this.onCountdownDone,
  });

  final TournamentSummary tournament;
  final VoidCallback? onClose;

  /// Called with the countdown's target when it runs out.
  final void Function(DateTime target)? onCountdownDone;

  @override
  Widget build(BuildContext context) {
    final t = tournament;
    final market = context.market;
    final scheme = Theme.of(context).colorScheme;
    final live = t.phase == TournamentPhase.live;
    final closesFirst = t.joinUntil.isBefore(t.endsAt);
    final DateTime target = live
        ? (closesFirst ? t.joinUntil : t.endsAt)
        : t.startsAt;
    String when(Duration left) {
      if (left <= Duration.zero) return live ? 'Closing…' : 'Starting…';
      if (live) {
        return closesFirst
            ? 'Joining closes in ${countdownText(left)}'
            : 'Ends in ${countdownText(left)}';
      }
      return left > const Duration(days: 2)
          ? 'Starts ${quizWhen(t.startsAt)}'
          : 'Starts in ${countdownText(left)}';
    }

    final max = t.maxParticipants ?? 0;
    void open() => Navigator.of(context).push(
      MaterialPageRoute<void>(
        builder: (_) => TournamentDetailScreen(id: t.id),
      ),
    );
    return _BannerFrame(
      color: market.violet,
      onTap: open,
      onClose: onClose,
      icon: Icons.leaderboard_rounded,
      overline: 'TOURNAMENT',
      status: QuizStatusPill(
        label: live ? 'LIVE · OPEN TO ALL' : 'OPEN TO ALL',
        color: live ? market.up : market.info,
      ),
      action: _BannerAction(
        label: 'Join the tournament',
        color: market.violet,
        onPressed: open,
      ),
      children: [
        Text(
          t.name,
          maxLines: 2,
          overflow: TextOverflow.ellipsis,
          style: _titleStyle(context),
        ),
        const SizedBox(height: 2),
        Text(
          'By ${t.organizer.name}',
          maxLines: 1,
          overflow: TextOverflow.ellipsis,
          style: Theme.of(context).textTheme.bodySmall?.copyWith(
            fontSize: 13,
            color: scheme.onSurface.withValues(alpha: 0.7),
          ),
        ),
        const SizedBox(height: 4),
        _WhenLine(
          child: ServerCountdown(
            target: target,
            offset: Duration.zero,
            onDone: onCountdownDone == null
                ? null
                : () => onCountdownDone!(target),
            builder: (context, left) =>
                Text(when(left), style: _whenStyle(context)),
          ),
        ),
        const SizedBox(height: 10),
        Wrap(
          spacing: 6,
          runSpacing: 6,
          children: [
            QuizChip(
              label: '${formatInrCompact(t.capital)} capital',
              color: market.gold,
              icon: Icons.account_balance_wallet_rounded,
            ),
            QuizChip(
              label: max > 0
                  ? '${t.participants}/$max joined'
                  : '${t.participants} joined',
              color: market.info,
              icon: Icons.groups_rounded,
            ),
          ],
        ),
      ],
    );
  }
}

TextStyle? _titleStyle(BuildContext context) => Theme.of(context)
    .textTheme
    .titleMedium
    ?.copyWith(fontSize: 16, fontWeight: FontWeight.w800, height: 1.25);

TextStyle? _whenStyle(BuildContext context) =>
    Theme.of(context).textTheme.labelMedium?.copyWith(
      fontSize: 13,
      color: Theme.of(context).colorScheme.onSurface.withValues(alpha: 0.66),
      fontWeight: FontWeight.w600,
      fontFeatures: const [FontFeature.tabularFigures()],
    );

/// A clock icon before a banner's time line.
class _WhenLine extends StatelessWidget {
  const _WhenLine({required this.child});
  final Widget child;

  @override
  Widget build(BuildContext context) {
    final muted = Theme.of(context).colorScheme.onSurface.withValues(
      alpha: 0.62,
    );
    return Row(
      children: [
        Icon(Icons.schedule_rounded, size: 15, color: muted),
        const SizedBox(width: 5),
        Flexible(child: child),
      ],
    );
  }
}

/// The card every banner shares: a tinted gradient, an icon, an overline
/// (and a status pill), the content, the call to action under it, and the
/// close button. As tall as what it holds.
class _BannerFrame extends StatelessWidget {
  const _BannerFrame({
    required this.color,
    required this.icon,
    required this.overline,
    required this.children,
    this.status,
    this.action,
    this.onTap,
    this.onClose,
  });

  final Color color;
  final IconData icon;
  final String overline;
  final Widget? status;
  final List<Widget> children;
  final Widget? action;
  final VoidCallback? onTap;
  final VoidCallback? onClose;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final scheme = theme.colorScheme;
    final dark = theme.brightness == Brightness.dark;
    final radius = BorderRadius.circular(AppRadius.lg);
    return Semantics(
      container: true,
      child: Material(
        color: Color.alphaBlend(
          color.withValues(alpha: dark ? 0.07 : 0.05),
          dark ? scheme.surfaceContainer : scheme.surface,
        ),
        shape: RoundedRectangleBorder(
          borderRadius: radius,
          side: BorderSide(color: color.withValues(alpha: dark ? 0.3 : 0.35)),
        ),
        clipBehavior: Clip.antiAlias,
        child: Ink(
          decoration: BoxDecoration(
            gradient: LinearGradient(
              colors: [
                color.withValues(alpha: dark ? 0.16 : 0.12),
                color.withValues(alpha: 0),
              ],
              begin: Alignment.topLeft,
              end: Alignment.bottomRight,
            ),
          ),
          child: InkWell(
            onTap: onTap,
            child: Padding(
              padding: EdgeInsets.fromLTRB(16, 14, onClose == null ? 16 : 4, 14),
              child: Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Container(
                    width: 42,
                    height: 42,
                    alignment: Alignment.center,
                    decoration: BoxDecoration(
                      color: color.withValues(alpha: 0.16),
                      borderRadius: BorderRadius.circular(AppRadius.sm),
                    ),
                    child: Icon(icon, color: color, size: 22),
                  ),
                  const SizedBox(width: 12),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        Padding(
                          padding: const EdgeInsets.only(top: 2),
                          child: Wrap(
                            spacing: 6,
                            runSpacing: 4,
                            crossAxisAlignment: WrapCrossAlignment.center,
                            children: [
                              Text(
                                overline,
                                style: theme.textTheme.labelSmall?.copyWith(
                                  fontSize: 10.5,
                                  fontWeight: FontWeight.w800,
                                  letterSpacing: 0.8,
                                  color: color,
                                ),
                              ),
                              ?status,
                            ],
                          ),
                        ),
                        const SizedBox(height: 6),
                        ...children,
                        if (action case final action?) ...[
                          const SizedBox(height: 12),
                          action,
                        ],
                      ],
                    ),
                  ),
                  if (onClose != null)
                    IconButton(
                      tooltip: 'Close',
                      visualDensity: VisualDensity.compact,
                      icon: Icon(
                        Icons.close_rounded,
                        size: 18,
                        color: scheme.onSurface.withValues(alpha: 0.55),
                      ),
                      onPressed: onClose,
                    ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}

/// A banner's call to action: a tinted pill in the banner's colour.
class _BannerAction extends StatelessWidget {
  const _BannerAction({
    required this.label,
    required this.color,
    required this.onPressed,
  });

  final String label;
  final Color color;
  final VoidCallback onPressed;

  @override
  Widget build(BuildContext context) {
    return FilledButton(
      onPressed: onPressed,
      style: FilledButton.styleFrom(
        backgroundColor: color.withValues(alpha: 0.16),
        foregroundColor: color,
        elevation: 0,
        minimumSize: const Size(0, 38),
        padding: const EdgeInsets.symmetric(horizontal: 14),
        visualDensity: VisualDensity.compact,
        shape: const StadiumBorder(),
        // From the theme, so the label keeps the app's font.
        textStyle: Theme.of(context).textTheme.labelLarge?.copyWith(
          fontSize: 13.5,
          fontWeight: FontWeight.w800,
        ),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Flexible(
            child: Text(label, maxLines: 1, overflow: TextOverflow.ellipsis),
          ),
          const SizedBox(width: 6),
          const Icon(Icons.arrow_forward_rounded, size: 16),
        ],
      ),
    );
  }
}
