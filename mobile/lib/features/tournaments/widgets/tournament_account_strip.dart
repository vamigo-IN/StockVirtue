import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../../core/trading_account.dart';
import '../screens/tournament_detail_screen.dart';
import 'tournament_bits.dart';

/// A strip above the bottom navigation while the person trades in a hosted
/// tournament's account, so it's never a surprise where an order goes. Tap
/// it for the tournament; "Exit" goes back to their own account.
class TournamentAccountStrip extends ConsumerWidget {
  const TournamentAccountStrip({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final account = ref.watch(tradingAccountProvider);
    if (account == null) return const SizedBox.shrink();
    final scheme = Theme.of(context).colorScheme;
    final now = DateTime.now();
    final when = now.isBefore(account.startsAt)
        ? 'Starts ${tournamentWhen(account.startsAt)}'
        : now.isBefore(account.endsAt)
        ? 'Ends ${tournamentWhen(account.endsAt)}'
        : 'Ended';
    return Material(
      color: scheme.primaryContainer,
      child: InkWell(
        onTap: () => Navigator.of(context).push(
          MaterialPageRoute<void>(
            builder: (_) => TournamentDetailScreen(id: account.tournamentId),
          ),
        ),
        child: Padding(
          padding: const EdgeInsets.fromLTRB(14, 6, 4, 6),
          child: Row(
            children: [
              Icon(
                Icons.emoji_events_rounded,
                size: 18,
                color: scheme.onPrimaryContainer,
              ),
              const SizedBox(width: 10),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Text(
                      'Trading in ${account.name}',
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(
                        fontSize: 12.5,
                        fontWeight: FontWeight.w800,
                        color: scheme.onPrimaryContainer,
                      ),
                    ),
                    Text(
                      when,
                      style: TextStyle(
                        fontSize: 11,
                        color: scheme.onPrimaryContainer.withValues(
                          alpha: 0.75,
                        ),
                      ),
                    ),
                  ],
                ),
              ),
              TextButton(
                onPressed: () => leaveTournamentAccount(context, ref),
                style: TextButton.styleFrom(
                  foregroundColor: scheme.onPrimaryContainer,
                  visualDensity: VisualDensity.compact,
                ),
                child: const Text(
                  'Exit',
                  style: TextStyle(fontWeight: FontWeight.w800),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
