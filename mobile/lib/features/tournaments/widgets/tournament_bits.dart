import 'package:material_ui/material_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/design/tokens.dart';
import '../../../core/trading_account.dart';
import '../../../data/models/tournament.dart';
import '../../home/screens/shell_screen.dart';

const tournamentUp = Color(0xFF22C55E);
const tournamentDown = Color(0xFFEF4444);
const _live = Color(0xFF22C55E);
const _upcoming = Color(0xFF3B82F6);
const _cancelled = Color(0xFFEF4444);

const _months = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

/// "9 Dec, 3:30 PM" (with the year when it isn't this year).
String tournamentWhen(DateTime d) {
  final now = DateTime.now();
  final hour = d.hour % 12 == 0 ? 12 : d.hour % 12;
  final minute = d.minute.toString().padLeft(2, '0');
  final ampm = d.hour < 12 ? 'AM' : 'PM';
  final year = d.year == now.year ? '' : ' ${d.year}';
  return '${d.day} ${_months[d.month - 1]}$year, $hour:$minute $ampm';
}

/// "Live · ends 20 Dec, 3:30 PM", "Starts 12 Dec, 9:15 AM", "Ended 20 Dec,
/// 3:30 PM" or "Cancelled".
String tournamentPhaseLine(TournamentSummary t) => switch (t.phase) {
  TournamentPhase.live => 'Live · ends ${tournamentWhen(t.endsAt)}',
  TournamentPhase.upcoming => 'Starts ${tournamentWhen(t.startsAt)}',
  TournamentPhase.ended => 'Ended ${tournamentWhen(t.endsAt)}',
  TournamentPhase.cancelled => 'Cancelled',
};

/// "+2.35%" / "-1.10%".
String tournamentPct(double v) => '${v > 0 ? '+' : ''}${v.toStringAsFixed(2)}%';

Color tournamentPctColor(BuildContext context, double v) => v > 0
    ? tournamentUp
    : v < 0
    ? tournamentDown
    : Theme.of(context).colorScheme.onSurface.withValues(alpha: 0.6);

/// LIVE / UPCOMING / ENDED / CANCELLED, as the room cards' badges.
class TournamentPhaseChip extends StatelessWidget {
  const TournamentPhaseChip({super.key, required this.phase});

  final TournamentPhase phase;

  @override
  Widget build(BuildContext context) {
    final muted = Theme.of(context).colorScheme.onSurface;
    final (label, tint) = switch (phase) {
      TournamentPhase.live => ('LIVE', _live),
      TournamentPhase.upcoming => ('UPCOMING', _upcoming),
      TournamentPhase.ended => ('ENDED', muted.withValues(alpha: 0.55)),
      TournamentPhase.cancelled => ('CANCELLED', _cancelled),
    };
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
      decoration: BoxDecoration(
        color: tint.withValues(alpha: 0.14),
        borderRadius: BorderRadius.circular(4),
      ),
      child: Text(
        label,
        style: TextStyle(
          color: tint,
          fontSize: 9.5,
          fontWeight: FontWeight.w800,
          letterSpacing: 0.5,
        ),
      ),
    );
  }
}

/// The trophy's tinted square on Home's tournament cards and the Rooms
/// invitation to join one.
class TournamentIconBox extends StatelessWidget {
  const TournamentIconBox({super.key, required this.icon, required this.color});

  final IconData icon;
  final Color color;

  @override
  Widget build(BuildContext context) => Container(
    width: 36,
    height: 36,
    alignment: Alignment.center,
    decoration: BoxDecoration(
      color: color.withValues(alpha: 0.15),
      borderRadius: BorderRadius.circular(AppRadius.sm),
    ),
    child: Icon(icon, color: color, size: 20),
  );
}

TournamentAccount tournamentAccountOf(TournamentSummary t) => TournamentAccount(
  tournamentId: t.id,
  name: t.name,
  capital: t.capital,
  startsAt: t.startsAt,
  endsAt: t.endsAt,
  segmentLabels: t.segmentLabels,
);

/// Makes [t]'s account the one orders, portfolio and wallet act on, then
/// shows its portfolio.
void tradeInTournament(
  BuildContext context,
  WidgetRef ref,
  TournamentSummary t,
) {
  ref.read(tradingAccountProvider.notifier).enter(tournamentAccountOf(t));
  final messenger = ScaffoldMessenger.of(context);
  Navigator.of(context).popUntil((route) => route.isFirst);
  ref.read(shellTabIndexProvider.notifier).state = 1;
  _sayEntered(messenger, t);
}

/// Home's switch: makes [t]'s account the one orders, portfolio and wallet
/// act on, and stays where it is.
void switchToTournament(
  BuildContext context,
  WidgetRef ref,
  TournamentSummary t,
) {
  ref.read(tradingAccountProvider.notifier).enter(tournamentAccountOf(t));
  _sayEntered(ScaffoldMessenger.of(context), t);
}

void _sayEntered(ScaffoldMessengerState messenger, TournamentSummary t) {
  messenger
    ..hideCurrentSnackBar()
    ..showSnackBar(
      SnackBar(
        content: Text(
          t.phase == TournamentPhase.upcoming
              ? 'You’re in ${t.name}’s account. Trading opens when it starts.'
              : 'You’re trading in ${t.name}. Orders now go to its account.',
        ),
      ),
    );
}

/// Back to the person's own account.
void leaveTournamentAccount(BuildContext context, WidgetRef ref) {
  ref.read(tradingAccountProvider.notifier).leave();
  ScaffoldMessenger.of(context)
    ..hideCurrentSnackBar()
    ..showSnackBar(const SnackBar(content: Text('Back to your own account.')));
}
