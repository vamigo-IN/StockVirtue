import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../../core/design/tokens.dart';
import '../../../widgets/ui/market_widgets.dart';
import '../../announcements/announcements_repository.dart';
import '../home_tournaments.dart';
import '../tournaments_repository.dart';
import 'tournament_bits.dart';

/// Rooms' invitation to join a hosted tournament with the code an organizer
/// gave, at the top of the screen: for someone in no tournament that's on or
/// coming, until they close it (it rests [kJoinTipRest]). Nothing while
/// loading, or when the server can't be reached.
class JoinTournamentBanner extends ConsumerWidget {
  const JoinTournamentBanner({
    super.key,
    required this.onJoin,
    this.padding = EdgeInsets.zero,
  });

  /// Opens the screen for the code (and what was joined, after).
  final VoidCallback onJoin;

  /// Around the card, while it shows.
  final EdgeInsetsGeometry padding;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final mine = ref.watch(myTournamentsProvider).value;
    final closed = ref.watch(dismissedBannersProvider).value;
    // Nothing until both are in: better late than the tip for someone who
    // is in a tournament, or one they closed.
    final show =
        mine != null &&
        closed != null &&
        homeTournaments(mine).isEmpty &&
        !joinTipResting(closed, DateTime.now());
    // Growing or shrinking moves the rooms below it, whose backgrounds are
    // Ink: the notifier has the page's Material paint them again each frame
    // (else they stay where they were).
    return SizeChangedLayoutNotifier(
      child: AnimatedSize(
        duration: AppMotion.medium,
        curve: Curves.easeOutCubic,
        alignment: Alignment.topCenter,
        child: show
            ? Padding(
                padding: padding,
                child: _JoinTipCard(
                  onJoin: onJoin,
                  onClose: () => _close(context, ref),
                ),
              )
            : const SizedBox(width: double.infinity),
      ),
    );
  }

  void _close(BuildContext context, WidgetRef ref) {
    final closed = ref.read(dismissedBannersProvider.notifier);
    final key = joinTipKey(DateTime.now());
    unawaited(closed.dismiss(key));
    ScaffoldMessenger.of(context)
      ..hideCurrentSnackBar()
      ..showSnackBar(
        SnackBar(
          content: const Text('You can join any time from the Tournaments tab'),
          // With an action, a snack bar stays until tapped unless told not
          // to (Flutter 3.32+); this one goes by itself.
          persist: false,
          duration: const Duration(seconds: 4),
          action: SnackBarAction(
            label: 'Undo',
            onPressed: () => unawaited(closed.restore(key)),
          ),
        ),
      );
  }
}

/// How to join a hosted tournament with the code an organizer gave (the
/// Tournaments tab has the same button).
class _JoinTipCard extends StatelessWidget {
  const _JoinTipCard({required this.onJoin, required this.onClose});

  final VoidCallback onJoin;
  final VoidCallback onClose;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final market = context.market;
    return AppCard(
      radius: AppRadius.md,
      padding: const EdgeInsets.fromLTRB(14, 12, 2, 12),
      borderColor: market.violet.withValues(alpha: 0.35),
      onTap: onJoin,
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          TournamentIconBox(
            icon: Icons.emoji_events_rounded,
            color: market.violet,
          ),
          const SizedBox(width: 12),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              mainAxisSize: MainAxisSize.min,
              children: [
                Text(
                  'Join a tournament',
                  style: theme.textTheme.titleSmall?.copyWith(
                    fontWeight: FontWeight.w700,
                  ),
                ),
                const SizedBox(height: 2),
                Text(
                  'Got a code from a college or club? Enter it here.',
                  style: theme.textTheme.bodySmall?.copyWith(
                    color: theme.colorScheme.onSurface.withValues(alpha: 0.7),
                  ),
                ),
                const SizedBox(height: 10),
                FilledButton(
                  onPressed: onJoin,
                  style: FilledButton.styleFrom(
                    backgroundColor: market.violet.withValues(alpha: 0.16),
                    foregroundColor: market.violet,
                    elevation: 0,
                    minimumSize: const Size(0, 38),
                    padding: const EdgeInsets.symmetric(horizontal: 16),
                    visualDensity: VisualDensity.compact,
                  ),
                  child: const Text('Enter code'),
                ),
              ],
            ),
          ),
          IconButton(
            onPressed: onClose,
            icon: const Icon(Icons.close_rounded, size: 18),
            tooltip: 'Close',
            visualDensity: VisualDensity.compact,
            color: theme.colorScheme.onSurface.withValues(alpha: 0.6),
          ),
        ],
      ),
    );
  }
}
