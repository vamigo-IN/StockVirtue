import 'dart:async';

import 'package:flutter/semantics.dart';
import 'package:material_ui/material_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../data/models/tournament.dart';
import '../../../widgets/error_retry_view.dart';
import '../../academy/bonus_quiz_models.dart';
import '../../academy/screens/bonus_quiz_screen.dart';
import '../../tournaments/screens/tournament_detail_screen.dart';
import '../notifications_provider.dart';
import '../push_service.dart';
import '../../../widgets/ui/skeletons.dart';
import '../trade_summary.dart';
import 'trade_summary_screen.dart';
import '../../ads/ad_places.dart';
import '../../ads/widgets/bottom_ad_banner.dart';

class NotificationsScreen extends ConsumerStatefulWidget {
  const NotificationsScreen({super.key});

  @override
  ConsumerState<NotificationsScreen> createState() =>
      _NotificationsScreenState();
}

class _NotificationsScreenState extends ConsumerState<NotificationsScreen> {
  @override
  void initState() {
    super.initState();
    // Fetch the latest from the server (covers pushes received while the app
    // was backgrounded), then mark everything read to clear the bell badge.
    WidgetsBinding.instance.addPostFrameCallback((_) async {
      final notifier = ref.read(notificationsProvider.notifier);
      await notifier.refresh();
      await notifier.markAllRead();
    });
  }

  /// Clear all, for good (on the server, so they don't come back), and off
  /// the phone's notification shade.
  Future<void> _clear() async {
    final confirm = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Clear all notifications?'),
        content: const Text(
          'They’re deleted for good, on all your devices. This can’t be '
          'undone.',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(ctx).pop(false),
            child: const Text('Cancel'),
          ),
          FilledButton(
            style:
                FilledButton.styleFrom(backgroundColor: Colors.redAccent),
            onPressed: () => Navigator.of(ctx).pop(true),
            child: const Text('Clear'),
          ),
        ],
      ),
    );
    if (confirm != true || !mounted) return;
    final messenger = ScaffoldMessenger.of(context);
    try {
      await ref.read(notificationsProvider.notifier).clear();
      unawaited(ref.read(pushServiceProvider).clearShown());
    } catch (_) {
      if (!messenger.mounted) return;
      messenger.showSnackBar(
        const SnackBar(
          content: Text(
            'Couldn’t clear your notifications. Check your connection and '
            'try again.',
          ),
        ),
      );
    }
  }

  /// Swiped away: gone from the list at once, deleted for good once the
  /// Undo has had its few seconds.
  void _remove(AppNotification n) {
    final notifier = ref.read(notificationsProvider.notifier);
    final removed = notifier.hide(n.id);
    if (removed == null) return;
    final messenger = ScaffoldMessenger.of(context)..hideCurrentSnackBar();
    var undone = false;
    unawaited(
      messenger
          .showSnackBar(
            SnackBar(
              content: const Text('Notification deleted'),
              // With an action, a snack bar stays until tapped unless told
              // not to (Flutter 3.32+).
              persist: false,
              duration: const Duration(seconds: 4),
              action: SnackBarAction(
                label: 'Undo',
                onPressed: () {
                  undone = true;
                  notifier.restore(removed);
                },
              ),
            ),
          )
          .closed
          .then((_) async {
            if (undone) return;
            try {
              await notifier.delete(removed.id);
            } catch (_) {
              // Offline, or signed out meanwhile: it stays.
              try {
                notifier.restore(removed);
              } catch (_) {}
              if (!messenger.mounted) return;
              messenger.showSnackBar(
                const SnackBar(
                  content: Text(
                    'Couldn’t delete it. Check your connection and try again.',
                  ),
                ),
              );
            }
          }),
    );
  }

  @override
  Widget build(BuildContext context) {
    final async = ref.watch(notificationsProvider);
    return BottomAdBanner(place: AdPlaces.notifications, child: Scaffold(
      appBar: AppBar(
        title: const Text(
          'Notifications',
          style: TextStyle(fontWeight: FontWeight.w700),
        ),
        actions: [
          IconButton(
            icon: const Icon(Icons.delete_sweep_outlined),
            tooltip: 'Clear all',
            onPressed: (async.value ?? const []).isEmpty ? null : _clear,
          ),
        ],
      ),
      body: async.when(
        loading: () => const SkeletonList(),
        error: (e, _) => ErrorRetryView(
          error: e,
          onRetry: () => ref.read(notificationsProvider.notifier).refresh(),
        ),
        data: (list) {
          if (list.isEmpty) {
            return Center(
              child: Padding(
                padding: const EdgeInsets.all(32),
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Icon(
                      Icons.notifications_off_outlined,
                      size: 56,
                      color: Theme.of(context)
                          .colorScheme
                          .onSurface
                          .withValues(alpha: 0.25),
                    ),
                    const SizedBox(height: 12),
                    Text(
                      'No notifications yet',
                      style: TextStyle(
                        color: Theme.of(context)
                            .colorScheme
                            .onSurface
                            .withValues(alpha: 0.65),
                        fontWeight: FontWeight.w600,
                      ),
                    ),
                    const SizedBox(height: 4),
                    Text(
                      'Order events, price alerts, and account updates '
                      'will show up here.',
                      textAlign: TextAlign.center,
                      style: TextStyle(
                        color: Theme.of(context)
                            .colorScheme
                            .onSurface
                            .withValues(alpha: 0.5),
                        fontSize: 12.5,
                      ),
                    ),
                  ],
                ),
              ),
            );
          }
          return ListView.separated(
            padding: const EdgeInsets.fromLTRB(16, 12, 16, 24),
            itemCount: list.length,
            separatorBuilder: (_, _) => const SizedBox(height: 10),
            itemBuilder: (_, i) {
              final n = list[i];
              // Swipe either way to delete; screen readers get a Delete
              // action instead.
              return Semantics(
                customSemanticsActions: {
                  const CustomSemanticsAction(label: 'Delete'): () =>
                      _remove(n),
                },
                child: Dismissible(
                  key: ValueKey(n.id),
                  direction: DismissDirection.horizontal,
                  background: const _SwipeToDelete(
                    alignment: Alignment.centerLeft,
                  ),
                  secondaryBackground: const _SwipeToDelete(
                    alignment: Alignment.centerRight,
                  ),
                  onDismissed: (_) => _remove(n),
                  child: _NotificationTile(notification: n),
                ),
              );
            },
          );
        },
      ),
    ));
  }
}

/// What shows under a notification as it's swiped away.
class _SwipeToDelete extends StatelessWidget {
  const _SwipeToDelete({required this.alignment});
  final Alignment alignment;

  @override
  Widget build(BuildContext context) {
    final color = Theme.of(context).colorScheme.error;
    return Container(
      alignment: alignment,
      padding: const EdgeInsets.symmetric(horizontal: 20),
      decoration: BoxDecoration(
        color: color.withValues(alpha: 0.14),
        borderRadius: BorderRadius.circular(14),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(Icons.delete_outline_rounded, color: color, size: 20),
          const SizedBox(width: 6),
          Text(
            'Delete',
            style: TextStyle(color: color, fontWeight: FontWeight.w700),
          ),
        ],
      ),
    );
  }
}

class _NotificationTile extends StatelessWidget {
  const _NotificationTile({required this.notification});
  final AppNotification notification;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final (icon, color) = _stylingFor(notification.kind);
    // A daily trade summary opens its screen; it says so with a label and a
    // chevron.
    final summary = notification.kind == AppNotificationKind.tradeSummary
        ? TradeSummaryNote.tryParse(notification.data)
        : null;
    // A bonus quiz's prize note opens the quiz (its results).
    final quizId = summary == null ? bonusQuizIdOf(notification.data) : null;
    // A hosted tournament's note (or a fill in its account) opens it.
    final tournamentId = summary == null && quizId == null
        ? tournamentIdOf(notification.data)
        : null;
    // Ink, not Container: the tap ripple shows over the tile's background.
    final tile = Ink(
      padding: const EdgeInsets.fromLTRB(14, 12, 14, 12),
      decoration: BoxDecoration(
        color: summary != null
            ? color.withValues(alpha: 0.08)
            : scheme.surfaceContainerHighest.withValues(alpha: 0.4),
        borderRadius: BorderRadius.circular(14),
        border: Border.all(
          color: summary != null
              ? color.withValues(alpha: 0.35)
              : scheme.outlineVariant.withValues(alpha: 0.3),
        ),
      ),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Container(
            width: 34,
            height: 34,
            alignment: Alignment.center,
            decoration: BoxDecoration(
              color: color.withValues(alpha: 0.18),
              borderRadius: BorderRadius.circular(10),
            ),
            child: Icon(icon, color: color, size: 18),
          ),
          const SizedBox(width: 12),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                if (summary != null) ...[
                  Text(
                    'DAILY SUMMARY',
                    style: TextStyle(
                      fontSize: 10,
                      fontWeight: FontWeight.w800,
                      letterSpacing: 0.6,
                      color: color,
                    ),
                  ),
                  const SizedBox(height: 2),
                ],
                Row(
                  children: [
                    Flexible(
                      child: Text(
                        notification.title,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: const TextStyle(
                          fontWeight: FontWeight.w700,
                          fontSize: 14,
                        ),
                      ),
                    ),
                    const SizedBox(width: 8),
                    Text(
                      _relativeTime(notification.at),
                      style: TextStyle(
                        fontSize: 11,
                        color: scheme.onSurface.withValues(alpha: 0.55),
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 4),
                Text(
                  notification.body,
                  style: TextStyle(
                    fontSize: 12.5,
                    color: scheme.onSurface.withValues(alpha: 0.75),
                    height: 1.4,
                  ),
                ),
              ],
            ),
          ),
          if (summary != null || quizId != null || tournamentId != null)
            Padding(
              padding: const EdgeInsets.only(left: 6, top: 8),
              child: Icon(
                Icons.chevron_right,
                size: 20,
                color: scheme.onSurface.withValues(alpha: 0.5),
              ),
            ),
        ],
      ),
    );
    if (summary == null && quizId == null && tournamentId == null) {
      return tile;
    }
    return InkWell(
      borderRadius: BorderRadius.circular(14),
      onTap: () => Navigator.of(context).push(
        MaterialPageRoute<void>(
          builder: (_) => summary != null
              ? TradeSummaryScreen(note: summary)
              : quizId != null
                  ? BonusQuizScreen(quizId: quizId)
                  : TournamentDetailScreen(id: tournamentId!),
        ),
      ),
      child: tile,
    );
  }

  static (IconData, Color) _stylingFor(AppNotificationKind k) =>
      switch (k) {
        AppNotificationKind.orderPlaced => (
            Icons.send_outlined,
            const Color(0xFF06B6D4)
          ),
        AppNotificationKind.orderFilled => (
            Icons.check_circle_outline,
            const Color(0xFF22C55E)
          ),
        AppNotificationKind.orderCancelled => (
            Icons.cancel_outlined,
            const Color(0xFF94A3B8)
          ),
        AppNotificationKind.orderRejected => (
            Icons.error_outline,
            const Color(0xFFEF4444)
          ),
        AppNotificationKind.priceAlert => (
            Icons.notifications_active_outlined,
            const Color(0xFFF59E0B)
          ),
        AppNotificationKind.positionAutoSquare => (
            Icons.shutter_speed,
            const Color(0xFFEC4899)
          ),
        AppNotificationKind.expirySettlement => (
            Icons.event_busy_outlined,
            const Color(0xFF8B5CF6)
          ),
        AppNotificationKind.info =>
          (Icons.info_outline, const Color(0xFF6366F1)),
        AppNotificationKind.tradeSummary =>
          (Icons.summarize_outlined, const Color(0xFF14B8A6)),
      };

  static String _relativeTime(DateTime at) {
    final diff = DateTime.now().difference(at);
    if (diff.inSeconds < 60) return 'just now';
    if (diff.inMinutes < 60) return '${diff.inMinutes}m';
    if (diff.inHours < 24) return '${diff.inHours}h';
    if (diff.inDays < 7) return '${diff.inDays}d';
    return '${at.day}/${at.month}';
  }
}
