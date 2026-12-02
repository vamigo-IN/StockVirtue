import 'package:material_ui/material_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/design/tokens.dart';
import '../../../core/market_hours.dart';
import '../../../widgets/ui/market_widgets.dart';
import '../../market/market_calendar_text.dart';
import '../../market/screens/market_calendar_screen.dart';

/// Compact market-status row: the NSE & BSE session from the live market
/// calendar with a countdown, MCX when commodities trade while equities are
/// shut, and the days that matter:
///   • "Special session today: Muhurat trading, 2:20–3:30 pm" on the day;
///   • "Upcoming: Muhurat trading, Sun 8 Nov" in the week before;
///   • "Markets closed tomorrow: Christmas" before a holiday.
/// Tapping it opens the market calendar. Redraws every 15 seconds and when
/// the calendar changes.
class MarketStatusCard extends ConsumerWidget {
  const MarketStatusCard({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final scheme = Theme.of(context).colorScheme;
    final t = Theme.of(context).textTheme;
    final m = context.market;
    final calendar = ref.watch(marketCalendarProvider);
    final summary = summarizeMarket(calendar, marketMomentOf(ref));
    final state = summary.equity;
    final color = switch (state.kind) {
      MarketStateKind.open => m.up,
      MarketStateKind.preOpen => m.warning,
      MarketStateKind.holiday => m.violet,
      MarketStateKind.closed => scheme.outline,
    };

    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: AppSpace.md),
      child: AppCard(
        radius: AppRadius.md,
        padding: const EdgeInsets.fromLTRB(14, 10, 12, 10),
        onTap: () => openMarketCalendar(context),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                _StatusDot(color: color, glow: state.isOpen),
                const SizedBox(width: 12),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Row(
                        children: [
                          Expanded(
                            child: Text.rich(
                              TextSpan(
                                children: [
                                  TextSpan(
                                    text: summary.title,
                                    style: TextStyle(
                                      color: state.isOpen ? color : null,
                                    ),
                                  ),
                                  TextSpan(
                                    text: '  NSE · BSE',
                                    style: t.labelSmall?.copyWith(
                                      color: scheme.onSurfaceVariant,
                                    ),
                                  ),
                                ],
                              ),
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: t.titleSmall?.copyWith(
                                fontWeight: FontWeight.w700,
                              ),
                            ),
                          ),
                          const SizedBox(width: 8),
                          const _CalendarCue(),
                        ],
                      ),
                      const SizedBox(height: 2),
                      Text(
                        keepTimesTogether(summary.line),
                        maxLines: 2,
                        overflow: TextOverflow.ellipsis,
                        style: t.bodySmall,
                      ),
                      if (summary.mcxLine case final mcx?) ...[
                        const SizedBox(height: 2),
                        Text(
                          keepTimesTogether(mcx),
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: t.bodySmall?.copyWith(
                            color: m.gold,
                            fontWeight: FontWeight.w600,
                          ),
                        ),
                      ],
                    ],
                  ),
                ),
              ],
            ),
            for (final note in summary.notes)
              Padding(
                padding: const EdgeInsets.fromLTRB(46, 6, 0, 0),
                child: _NoteLine(note: note),
              ),
          ],
        ),
      ),
    );
  }
}

/// "Calendar ›": the whole card opens the market calendar.
class _CalendarCue extends StatelessWidget {
  const _CalendarCue();

  @override
  Widget build(BuildContext context) {
    final color = Theme.of(context).colorScheme.primary;
    return Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        Icon(Icons.calendar_month_rounded, size: 15, color: color),
        const SizedBox(width: 4),
        Text(
          'Calendar',
          style: Theme.of(
            context,
          ).textTheme.labelMedium?.copyWith(color: color),
        ),
        Icon(Icons.chevron_right_rounded, size: 16, color: color),
      ],
    );
  }
}

class _NoteLine extends StatelessWidget {
  const _NoteLine({required this.note});
  final MarketNote note;

  @override
  Widget build(BuildContext context) {
    final m = context.market;
    final (icon, color) = switch (note.kind) {
      MarketNoteKind.specialToday => (Icons.auto_awesome_rounded, m.gold),
      MarketNoteKind.closedNext => (Icons.event_busy_rounded, m.warning),
      MarketNoteKind.upcomingSpecial => (Icons.event_available_rounded, m.info),
    };
    return Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Padding(
          padding: const EdgeInsets.only(top: 1),
          child: Icon(icon, size: 15, color: color),
        ),
        const SizedBox(width: 6),
        Expanded(
          child: Text(
            keepTimesTogether(note.text),
            maxLines: 2,
            overflow: TextOverflow.ellipsis,
            style: Theme.of(context).textTheme.bodySmall?.copyWith(
              color: color,
              fontWeight: FontWeight.w600,
            ),
          ),
        ),
      ],
    );
  }
}

class _StatusDot extends StatelessWidget {
  const _StatusDot({required this.color, required this.glow});
  final Color color;
  final bool glow;

  @override
  Widget build(BuildContext context) {
    return Container(
      width: 34,
      height: 34,
      alignment: Alignment.center,
      decoration: BoxDecoration(
        color: color.withValues(alpha: 0.14),
        shape: BoxShape.circle,
      ),
      child: Container(
        width: 10,
        height: 10,
        decoration: BoxDecoration(
          color: color,
          shape: BoxShape.circle,
          boxShadow: glow
              ? [BoxShadow(color: color.withValues(alpha: 0.6), blurRadius: 8)]
              : null,
        ),
      ),
    );
  }
}
