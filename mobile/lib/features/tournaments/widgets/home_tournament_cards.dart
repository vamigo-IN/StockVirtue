import 'dart:async';

import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../../core/design/tokens.dart';
import '../../../core/money_format.dart';
import '../../../core/trading_account.dart';
import '../../../data/models/tournament.dart';
import '../../../widgets/ui/market_widgets.dart';
import '../../academy/bonus_quiz_format.dart';
import '../../announcements/announcements_repository.dart';
import '../home_tournaments.dart';
import '../screens/tournament_detail_screen.dart';
import '../tournaments_repository.dart';
import 'tournament_bits.dart';

/// Coming back to the app asks for the person's tournaments again, at most
/// this often, while they're in one (how they stand moves during the day).
const kMyTournamentsRefreshGap = Duration(minutes: 2);

/// Home's hosted tournaments, above the portfolio. Someone in one sees a
/// card for each that hasn't ended: a countdown to its start, and once it
/// has started, how they stand and the switch between their own account and
/// the tournament's. Someone in none sees nothing here: the invitation to
/// join one with an organizer's code is on Rooms (JoinTournamentBanner).
/// Nothing while loading or when the server can't be reached.
class HomeTournaments extends ConsumerStatefulWidget {
  const HomeTournaments({super.key});

  @override
  ConsumerState<HomeTournaments> createState() => _HomeTournamentsState();
}

class _HomeTournamentsState extends ConsumerState<HomeTournaments> {
  late final AppLifecycleListener _lifecycle;
  DateTime _askedAt = DateTime.now();

  /// The countdowns that already asked again (a start or an end).
  final _reloadedFor = <String>{};

  @override
  void initState() {
    super.initState();
    _lifecycle = AppLifecycleListener(onResume: _resumed);
  }

  @override
  void dispose() {
    _lifecycle.dispose();
    super.dispose();
  }

  void _resumed() {
    if (!mounted) return;
    final mine = ref.read(myTournamentsProvider).value;
    if (mine == null || homeTournaments(mine).isEmpty) return;
    if (DateTime.now().difference(_askedAt) < kMyTournamentsRefreshGap) return;
    _askedAt = DateTime.now();
    ref.invalidate(myTournamentsProvider);
  }

  /// A countdown ran out: the tournament started or ended. The server's
  /// phase follows its own clock; give it a moment.
  void _moved(TournamentSummary t, DateTime target) {
    if (!_reloadedFor.add('${t.id}:$target')) return;
    Future<void>.delayed(const Duration(seconds: 2), () {
      if (mounted) ref.invalidate(myTournamentsProvider);
    });
  }

  void _close(String key, String message) {
    final closed = ref.read(dismissedBannersProvider.notifier);
    unawaited(closed.dismiss(key));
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
            onPressed: () => unawaited(closed.restore(key)),
          ),
        ),
      );
  }

  @override
  Widget build(BuildContext context) {
    final mine = ref.watch(myTournamentsProvider).value;
    final closed = ref.watch(dismissedBannersProvider).value;
    Widget? body;
    // Nothing until both are in: better late than a card that was closed.
    if (mine != null && closed != null) {
      final current = homeTournaments(mine);
      final shown = [
        for (final t in current)
          if (t.phase == TournamentPhase.live ||
              !closed.contains(myTournamentDismissKey(t)))
            t,
      ];
      if (shown.isNotEmpty) {
        body = Column(
          children: [
            for (final t in shown)
              Padding(
                padding: const EdgeInsets.only(top: AppSpace.md),
                child: _MyTournamentCard(
                  t: t,
                  // Once it has started, the card holds the switch.
                  onClose: t.phase == TournamentPhase.live
                      ? null
                      : () => _close(
                          myTournamentDismissKey(t),
                          'Hidden until it starts',
                        ),
                  onCountdownDone: (target) => _moved(t, target),
                ),
              ),
          ],
        );
      }
    }
    return AnimatedSize(
      duration: AppMotion.medium,
      curve: Curves.easeOutCubic,
      alignment: Alignment.topCenter,
      child: body == null
          ? const SizedBox(width: double.infinity)
          : Padding(
              padding: const EdgeInsets.symmetric(horizontal: AppSpace.md),
              child: body,
            ),
    );
  }
}

/// A hosted tournament the person is in: its countdown, and once it has
/// started, how they stand and the account switch. Tap for the tournament
/// (its leaderboard and rules).
class _MyTournamentCard extends ConsumerWidget {
  const _MyTournamentCard({
    required this.t,
    required this.onClose,
    required this.onCountdownDone,
  });

  final TournamentSummary t;

  /// Before it starts: hides the card until it does.
  final VoidCallback? onClose;

  /// Called with the countdown's target when it runs out.
  final void Function(DateTime target) onCountdownDone;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final theme = Theme.of(context);
    final market = context.market;
    final small = theme.textTheme.bodySmall?.copyWith(
      color: theme.colorScheme.onSurface.withValues(alpha: 0.7),
    );
    final live = t.phase == TournamentPhase.live;
    final active = ref.watch(tradingAccountIdProvider) == t.id;
    final me = t.me;
    final target = live ? t.endsAt : t.startsAt;
    String when(Duration left) {
      if (left <= Duration.zero) return live ? 'Ending…' : 'Starting…';
      final far = left > const Duration(days: 2);
      if (live) {
        return far
            ? 'Started · ends ${tournamentWhen(t.endsAt)}'
            : 'Started · ends in ${countdownText(left)}';
      }
      return far
          ? 'Starts ${tournamentWhen(t.startsAt)}'
          : 'Starts in ${countdownText(left)}';
    }

    return AppCard(
      radius: AppRadius.md,
      padding: EdgeInsets.fromLTRB(
        14,
        12,
        onClose == null ? 14 : 2,
        live ? 4 : 12,
      ),
      borderColor: (active ? market.up : market.violet).withValues(alpha: 0.45),
      onTap: () => Navigator.of(context).push(
        MaterialPageRoute<void>(
          builder: (_) => TournamentDetailScreen(id: t.id),
        ),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        mainAxisSize: MainAxisSize.min,
        children: [
          Row(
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
                    Row(
                      children: [
                        Flexible(
                          child: Text(
                            'YOUR TOURNAMENT',
                            overflow: TextOverflow.ellipsis,
                            style: theme.textTheme.labelSmall?.copyWith(
                              fontSize: 10.5,
                              fontWeight: FontWeight.w800,
                              letterSpacing: 0.8,
                              color: market.violet,
                            ),
                          ),
                        ),
                        const SizedBox(width: 6),
                        TournamentPhaseChip(phase: t.phase),
                      ],
                    ),
                    const SizedBox(height: 4),
                    Text(
                      t.name,
                      maxLines: 2,
                      overflow: TextOverflow.ellipsis,
                      style: theme.textTheme.titleSmall?.copyWith(
                        fontWeight: FontWeight.w700,
                      ),
                    ),
                    const SizedBox(height: 2),
                    ServerCountdown(
                      target: target,
                      offset: Duration.zero,
                      onDone: () => onCountdownDone(target),
                      builder: (context, left) => Text(
                        when(left),
                        style: small?.copyWith(
                          fontFeatures: const [FontFeature.tabularFigures()],
                        ),
                      ),
                    ),
                    if (!live)
                      Text(
                        '${formatInrCompact(t.capital)} to trade with · '
                        '${t.participants} joined',
                        style: small,
                      )
                    else if (me != null && me.active)
                      Text.rich(
                        TextSpan(
                          style: small,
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
                            if (me.rank == null && me.tradesNeeded > 0)
                              TextSpan(
                                text:
                                    ' · ${me.tradesNeeded} more '
                                    'trade${me.tradesNeeded == 1 ? '' : 's'} '
                                    'to be ranked',
                              ),
                          ],
                        ),
                      ),
                  ],
                ),
              ),
              if (onClose != null)
                IconButton(
                  onPressed: onClose,
                  icon: const Icon(Icons.close_rounded, size: 18),
                  tooltip: 'Close',
                  visualDensity: VisualDensity.compact,
                  color: theme.colorScheme.onSurface.withValues(alpha: 0.6),
                ),
            ],
          ),
          if (live) ...[
            const SizedBox(height: 10),
            Divider(height: 1, color: market.cardBorder),
            _AccountSwitch(t: t, active: active),
          ],
        ],
      ),
    );
  }
}

/// "Trade in this tournament": on, orders, the portfolio and the wallet use
/// the tournament's account; off, the person's own. The strip above the
/// bottom navigation says the same wherever they are.
class _AccountSwitch extends ConsumerWidget {
  const _AccountSwitch({required this.t, required this.active});

  final TournamentSummary t;
  final bool active;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final theme = Theme.of(context);
    void set(bool on) {
      if (on == active) return;
      HapticFeedback.selectionClick();
      if (on) {
        switchToTournament(context, ref, t);
      } else {
        leaveTournamentAccount(context, ref);
      }
    }

    return MergeSemantics(
      child: InkWell(
        onTap: () => set(!active),
        borderRadius: BorderRadius.circular(AppRadius.sm),
        child: Padding(
          padding: const EdgeInsets.only(top: 4),
          child: Row(
            children: [
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Text(
                      'Trade in this tournament',
                      style: theme.textTheme.labelLarge?.copyWith(
                        fontWeight: FontWeight.w700,
                      ),
                    ),
                    const SizedBox(height: 1),
                    Text(
                      active
                          ? 'On: orders go to the tournament’s account'
                          : 'Off: orders go to your own account',
                      style: theme.textTheme.bodySmall?.copyWith(
                        color: theme.colorScheme.onSurface.withValues(
                          alpha: 0.7,
                        ),
                      ),
                    ),
                  ],
                ),
              ),
              const SizedBox(width: 8),
              Switch(value: active, onChanged: set),
            ],
          ),
        ),
      ),
    );
  }
}
