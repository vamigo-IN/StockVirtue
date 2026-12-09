import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../../core/design/tokens.dart';
import '../../academy/learn_repository.dart';
import '../../academy/screens/bonus_quiz_screen.dart';
import '../../academy/widgets/bonus_quizzes_section.dart';
import '../announcement_actions.dart';
import '../announcement_models.dart';
import '../announcements_repository.dart';
import '../featured_quiz.dart';

/// Coming back to the app asks for the banners again, at most this often.
const kBannersRefreshGap = Duration(minutes: 2);

/// Home's banners, under the market indices: the admin's public
/// announcements, then the current bonus quiz with its countdown and this
/// person's standing. Each can be closed (unless the admin made an
/// announcement permanent), with an Undo. A closed announcement stays
/// closed on this phone until the admin shows a change again; a closed
/// quiz comes back when it moves on (it opens, closes, its results are
/// out, or there's a reward to claim). Nothing at all when there's nothing
/// to show, while loading, and if the server can't be reached.
class HomeBanners extends ConsumerStatefulWidget {
  const HomeBanners({super.key});

  @override
  ConsumerState<HomeBanners> createState() => _HomeBannersState();
}

class _HomeBannersState extends ConsumerState<HomeBanners> {
  late final AppLifecycleListener _lifecycle;
  DateTime _askedAt = DateTime.now();

  /// The countdown that already asked for the quizzes again.
  DateTime? _reloadedFor;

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
      ..invalidate(bonusQuizzesProvider);
  }

  /// A quiz countdown ran out: the quiz has opened or closed.
  void _quizMoved(DateTime target) {
    if (_reloadedFor == target) return;
    _reloadedFor = target;
    // The server's status follows its clock; give it a moment.
    Future<void>.delayed(const Duration(seconds: 2), () {
      if (mounted) ref.invalidate(bonusQuizzesProvider);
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

    final cards = <Widget>[
      for (final a in announcements)
        AnnouncementCard(
          key: ValueKey(a.dismissKey),
          announcement: a,
          onClose: a.dismissible
              ? () => _close(a.dismissKey, 'Announcement closed')
              : null,
        ),
      if (quiz != null)
        BonusQuizBanner(
          key: ValueKey(quiz.dismissKey),
          featured: quiz,
          offset: quizzes!.offset,
          onClose: () =>
              _close(quiz.dismissKey, 'Hidden until the quiz moves on'),
          onCountdownDone: _quizMoved,
        ),
    ];
    return AnimatedSize(
      duration: AppMotion.medium,
      curve: Curves.easeOutCubic,
      alignment: Alignment.topCenter,
      child: cards.isEmpty
          ? const SizedBox(width: double.infinity)
          : Padding(
              padding: const EdgeInsets.fromLTRB(
                AppSpace.md,
                AppSpace.md,
                AppSpace.md,
                0,
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  for (var i = 0; i < cards.length; i++) ...[
                    if (i > 0) const SizedBox(height: AppSpace.xs),
                    cards[i],
                  ],
                ],
              ),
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
      children: [
        Text(
          a.title,
          style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 14),
        ),
        if (a.body.isNotEmpty) ...[
          const SizedBox(height: 3),
          Text(
            a.body,
            style: TextStyle(
              fontSize: 12.5,
              height: 1.35,
              color: scheme.onSurface.withValues(alpha: 0.78),
            ),
          ),
        ],
        if (button != null && open != null) ...[
          const SizedBox(height: 4),
          _BannerAction(label: button.label, color: color, onPressed: open),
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
      children: [
        Text(
          quiz.title,
          maxLines: 2,
          overflow: TextOverflow.ellipsis,
          style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 14),
        ),
        const SizedBox(height: 3),
        Row(
          children: [
            Icon(Icons.schedule_rounded, size: 13, color: muted),
            const SizedBox(width: 4),
            Flexible(
              child: QuizWhenText(
                quiz: quiz,
                offset: offset,
                onCountdownDone: onCountdownDone == null
                    ? null
                    : () => onCountdownDone!(target),
                style: TextStyle(
                  fontSize: 12,
                  color: muted,
                  fontWeight: FontWeight.w600,
                  fontFeatures: const [FontFeature.tabularFigures()],
                ),
              ),
            ),
          ],
        ),
        if (chips.isNotEmpty) ...[
          const SizedBox(height: 8),
          Wrap(spacing: 6, runSpacing: 6, children: chips),
        ],
        if (action != null) ...[
          const SizedBox(height: 4),
          _BannerAction(label: action, color: market.gold, onPressed: open),
        ],
      ],
    );
  }
}

/// The card both banners share: a tinted gradient, an icon, an overline
/// (and a status pill), the content, and the close button.
class _BannerFrame extends StatelessWidget {
  const _BannerFrame({
    required this.color,
    required this.icon,
    required this.overline,
    required this.children,
    this.status,
    this.onTap,
    this.onClose,
  });

  final Color color;
  final IconData icon;
  final String overline;
  final Widget? status;
  final List<Widget> children;
  final VoidCallback? onTap;
  final VoidCallback? onClose;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final radius = BorderRadius.circular(14);
    return Semantics(
      container: true,
      child: Material(
        type: MaterialType.transparency,
        child: InkWell(
          borderRadius: radius,
          onTap: onTap,
          child: Ink(
            padding: EdgeInsets.fromLTRB(14, 12, onClose == null ? 14 : 2, 10),
            decoration: BoxDecoration(
              gradient: LinearGradient(
                colors: [
                  color.withValues(alpha: 0.15),
                  scheme.surfaceContainerHighest.withValues(alpha: 0.4),
                ],
                begin: Alignment.topLeft,
                end: Alignment.bottomRight,
              ),
              borderRadius: radius,
              border: Border.all(color: color.withValues(alpha: 0.38)),
            ),
            child: Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Container(
                  width: 38,
                  height: 38,
                  alignment: Alignment.center,
                  decoration: BoxDecoration(
                    color: color.withValues(alpha: 0.18),
                    borderRadius: BorderRadius.circular(11),
                  ),
                  child: Icon(icon, color: color, size: 20),
                ),
                const SizedBox(width: 12),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Wrap(
                        spacing: 6,
                        runSpacing: 4,
                        crossAxisAlignment: WrapCrossAlignment.center,
                        children: [
                          Text(
                            overline,
                            style: TextStyle(
                              fontSize: 9.5,
                              fontWeight: FontWeight.w800,
                              letterSpacing: 0.6,
                              color: color,
                            ),
                          ),
                          ?status,
                        ],
                      ),
                      const SizedBox(height: 3),
                      ...children,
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
    );
  }
}

/// A banner's call to action: text in the banner's colour with an arrow.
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
    return TextButton(
      onPressed: onPressed,
      style: TextButton.styleFrom(
        foregroundColor: color,
        padding: const EdgeInsets.symmetric(horizontal: 0, vertical: 4),
        minimumSize: const Size(0, 36),
        visualDensity: VisualDensity.compact,
        textStyle: const TextStyle(fontSize: 12.5, fontWeight: FontWeight.w800),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Flexible(child: Text(label)),
          const SizedBox(width: 4),
          const Icon(Icons.arrow_forward_rounded, size: 15),
        ],
      ),
    );
  }
}
