import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../../core/design/tokens.dart';
import '../../../core/money_format.dart';
import '../../../core/trading_account.dart';
import '../../../data/models/tournament.dart';
import '../screens/tournament_detail_screen.dart';
import '../tournaments_repository.dart';
import 'tournament_bits.dart';

/// The top of the Rooms › Tournaments tab: "Join with code", then the
/// hosted tournaments the person is in, then the public ones open to all.
/// The room tournaments people make themselves follow it.
class HostedTournamentsSection extends ConsumerWidget {
  const HostedTournamentsSection({super.key, required this.onJoinWithCode});

  /// Opens the code screen (rooms and tournaments share it).
  final VoidCallback onJoinWithCode;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final scheme = Theme.of(context).colorScheme;
    final muted = scheme.onSurface.withValues(alpha: 0.6);
    final mine = ref.watch(myTournamentsProvider);
    final open = ref.watch(publicTournamentsProvider);

    final mineList = mine.value ?? const <TournamentSummary>[];
    final mineIds = {for (final t in mineList) t.id};
    // Public ones the person is in already show under "You're in".
    final openList = [
      for (final t in open.value ?? const <TournamentSummary>[])
        if (!mineIds.contains(t.id)) t,
    ];
    final loading =
        (mine.isLoading && !mine.hasValue) ||
        (open.isLoading && !open.hasValue);
    final failed = mine.hasError || open.hasError;

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        const Text(
          'Hosted tournaments',
          style: TextStyle(fontSize: 16, fontWeight: FontWeight.w800),
        ),
        const SizedBox(height: 4),
        Text(
          'Run by colleges, clubs and companies. Each has its own virtual '
          'capital, rules and leaderboard, ranked by return.',
          style: TextStyle(fontSize: 12.5, height: 1.4, color: muted),
        ),
        const SizedBox(height: 12),
        OutlinedButton.icon(
          onPressed: onJoinWithCode,
          style: OutlinedButton.styleFrom(
            minimumSize: const Size.fromHeight(46),
            shape: RoundedRectangleBorder(
              borderRadius: BorderRadius.circular(12),
            ),
          ),
          icon: const Icon(Icons.qr_code_2),
          label: const Text(
            'Join with code',
            style: TextStyle(fontWeight: FontWeight.w700),
          ),
        ),
        if (loading)
          const Padding(
            padding: EdgeInsets.symmetric(vertical: 20),
            child: Center(
              child: SizedBox(
                width: 22,
                height: 22,
                child: CircularProgressIndicator(strokeWidth: 2),
              ),
            ),
          )
        else ...[
          if (mineList.isNotEmpty) ...[
            _Label('You’re in'),
            for (final t in mineList) ...[
              TournamentCard(t: t),
              const SizedBox(height: 10),
            ],
          ],
          if (openList.isNotEmpty) ...[
            _Label('Open to everyone'),
            for (final t in openList) ...[
              TournamentCard(t: t),
              const SizedBox(height: 10),
            ],
          ],
          if (failed && mineList.isEmpty && openList.isEmpty)
            Padding(
              padding: const EdgeInsets.only(top: 12),
              child: Row(
                children: [
                  Expanded(
                    child: Text(
                      'Couldn’t load hosted tournaments.',
                      style: TextStyle(fontSize: 12.5, color: muted),
                    ),
                  ),
                  TextButton(
                    onPressed: () => refreshTournaments(ref),
                    child: const Text('Retry'),
                  ),
                ],
              ),
            )
          else if (mineList.isEmpty && openList.isEmpty)
            Padding(
              padding: const EdgeInsets.only(top: 12),
              child: Text(
                'No hosted tournaments right now. Got a code from an '
                'organizer? Tap “Join with code”.',
                style: TextStyle(fontSize: 12.5, height: 1.4, color: muted),
              ),
            ),
        ],
      ],
    );
  }
}

class _Label extends StatelessWidget {
  const _Label(this.text);

  final String text;

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.only(top: 18, bottom: 8),
    child: Text(
      text.toUpperCase(),
      style: TextStyle(
        fontSize: 11,
        fontWeight: FontWeight.w800,
        letterSpacing: 0.6,
        color: Theme.of(context).colorScheme.onSurface.withValues(alpha: 0.5),
      ),
    ),
  );
}

/// A hosted tournament in a list: tap to open it; "Trade" switches straight
/// to its account when the person is in it.
class TournamentCard extends ConsumerWidget {
  const TournamentCard({super.key, required this.t});

  final TournamentSummary t;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final scheme = Theme.of(context).colorScheme;
    final muted = scheme.onSurface.withValues(alpha: 0.6);
    final me = t.me;
    final active = ref.watch(tradingAccountIdProvider) == t.id;
    final canTrade =
        t.inIt &&
        (t.phase == TournamentPhase.live ||
            t.phase == TournamentPhase.upcoming);
    final max = t.maxParticipants ?? 0;
    return Material(
      color: active
          ? scheme.primary.withValues(alpha: 0.08)
          : scheme.surfaceContainerHighest.withValues(alpha: 0.4),
      borderRadius: BorderRadius.circular(14),
      child: InkWell(
        borderRadius: BorderRadius.circular(14),
        onTap: () => Navigator.of(context).push(
          MaterialPageRoute<void>(
            builder: (_) => TournamentDetailScreen(id: t.id),
          ),
        ),
        child: Padding(
          padding: const EdgeInsets.fromLTRB(14, 12, 10, 12),
          child: Row(
            children: [
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      children: [
                        TournamentPhaseChip(phase: t.phase),
                        const SizedBox(width: 6),
                        Expanded(
                          child: Text(
                            t.organizer.name,
                            overflow: TextOverflow.ellipsis,
                            style: TextStyle(fontSize: 11.5, color: muted),
                          ),
                        ),
                      ],
                    ),
                    const SizedBox(height: 6),
                    Text(
                      t.name,
                      maxLines: 2,
                      overflow: TextOverflow.ellipsis,
                      style: const TextStyle(
                        fontSize: 15,
                        fontWeight: FontWeight.w800,
                      ),
                    ),
                    const SizedBox(height: 4),
                    Text(
                      '${tournamentPhaseLine(t)} · '
                      '${formatInrCompact(t.capital)} · '
                      '${max > 0 ? '${t.participants}/$max' : t.participants} '
                      'joined',
                      style: TextStyle(fontSize: 12, color: muted),
                    ),
                    if (me != null && me.active) ...[
                      const SizedBox(height: 4),
                      Text.rich(
                        TextSpan(
                          style: TextStyle(fontSize: 12, color: muted),
                          children: [
                            TextSpan(
                              text: me.rank != null
                                  ? 'You: #${me.rank} · '
                                  : 'You: ',
                            ),
                            TextSpan(
                              text: tournamentPct(me.returnPct),
                              style: TextStyle(
                                fontWeight: FontWeight.w800,
                                color: tournamentPctColor(
                                  context,
                                  me.returnPct,
                                ),
                              ),
                            ),
                          ],
                        ),
                      ),
                      if (t.hasCertificate) ...[
                        const SizedBox(height: 4),
                        Row(
                          children: [
                            Icon(
                              Icons.workspace_premium_rounded,
                              size: 15,
                              color: context.market.gold,
                            ),
                            const SizedBox(width: 4),
                            const Expanded(
                              child: Text(
                                'Your certificate is ready',
                                style: TextStyle(
                                  fontSize: 12,
                                  fontWeight: FontWeight.w700,
                                ),
                              ),
                            ),
                          ],
                        ),
                      ],
                    ] else if (me != null && me.status == 'REMOVED')
                      Padding(
                        padding: const EdgeInsets.only(top: 4),
                        child: Text(
                          'The organizer removed you',
                          style: TextStyle(fontSize: 12, color: muted),
                        ),
                      )
                    else if (me != null && me.status == 'LEFT')
                      Padding(
                        padding: const EdgeInsets.only(top: 4),
                        child: Text(
                          'You left',
                          style: TextStyle(fontSize: 12, color: muted),
                        ),
                      ),
                  ],
                ),
              ),
              if (canTrade)
                Padding(
                  padding: const EdgeInsets.only(left: 8),
                  child: active
                      ? const Chip(
                          label: Text('Trading'),
                          visualDensity: VisualDensity.compact,
                        )
                      : FilledButton.tonal(
                          onPressed: () => tradeInTournament(context, ref, t),
                          child: const Text('Trade'),
                        ),
                )
              else
                Icon(
                  Icons.chevron_right,
                  color: scheme.onSurface.withValues(alpha: 0.45),
                ),
            ],
          ),
        ),
      ),
    );
  }
}
